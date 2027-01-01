import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { compareContextItems } from './context-overlap.mjs';
import { readRequests } from './antigravity-records.mjs';
import {
  buildConversationSnapshot,
  conversationCatalog,
  findAppDataDirs,
  listConversations,
  resolveConversation,
} from './antigravity-store.mjs';
import { findBinaryOnPath, normalizeProjectPath } from './host-discovery.mjs';

const execFileAsync = promisify(execFile);
const CUSTOMIZATION_ROOT_NAMES = ['.agents', '.agent', '_agents', '_agent'];

function estimateTokens(text) {
  if (!text || typeof text !== 'string') return 0;
  let cjk = 0;
  for (const ch of text) if (/[\u3400-\u9fff]/u.test(ch)) cjk++;
  return Math.max(1, Math.round(cjk * 0.68 + (text.length - cjk) / 3.8));
}

function itemHash(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 20);
}

function safeReadText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function safeListDir(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function parseSkillDocument(text, fallbackName) {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match) return { name: fallbackName, description: '', body: text };
  const frontmatter = match[1];
  const body = text.slice(match[0].length);
  const readField = key => {
    const block = new RegExp(`^${key}:\\s*(?:>-?|\\|-?)\\r?\\n((?:[ \\t]+.*(?:\\r?\\n|$))+)`, 'm').exec(frontmatter);
    if (block) {
      return block[1].split(/\r?\n/).map(line => line.trim()).filter(Boolean).join(' ');
    }
    const single = new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(frontmatter);
    if (!single) return '';
    let raw = single[1].trim();
    if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
      try { raw = JSON.parse(raw); } catch { raw = raw.slice(1, -1); }
    }
    return String(raw).trim();
  };
  return {
    name: readField('name') || fallbackName,
    description: readField('description'),
    whenToUse: readField('whenToUse'),
    disableSlashCommand: /^disable-slash-command:\s*true\s*$/m.test(frontmatter),
    body,
  };
}

function ancestorChain(workspace) {
  const chain = [];
  let cur = resolve(workspace);
  for (;;) {
    chain.push(cur);
    if (existsSync(join(cur, '.git'))) break;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return chain;
}

export async function readAgyQuota({ env = process.env, agyBin, timeoutMs = 12000, retries = 1, exec = execFileAsync } = {}) {
  const bin = agyBin || findBinaryOnPath('agy', env);
  if (!bin) return { available: false, reason: 'agy CLI not found on PATH', groups: [] };
  const isCmd = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(bin);
  const cmd = isCmd ? 'cmd.exe' : bin;
  const args = isCmd ? ['/d', '/s', '/c', bin, 'usage', '--json'] : ['usage', '--json'];
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const { stdout } = await exec(cmd, args, {
        env,
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      });
      const parsed = JSON.parse(stdout);
      const groupsRaw = parsed?.command?.data?.groups ?? parsed?.groups ?? [];
      const groups = groupsRaw.map(group => ({
        name: group.name || '',
        description: group.description || '',
        buckets: (group.buckets || []).map(b => ({
          id: b.id || '',
          name: b.name || '',
          window: b.window || '',
          disabled: Boolean(b.disabled),
          remainingFraction: typeof b.remaining_fraction === 'number' ? b.remaining_fraction : null,
          remainingPercent: typeof b.remaining_fraction === 'number' ? Math.round(b.remaining_fraction * 1000) / 10 : null,
          resetTime: b.reset_time || null,
          description: b.description || '',
        })),
      }));
      return {
        available: true,
        status: parsed?.status || 'SUCCESS',
        description: parsed?.command?.data?.description || '',
        groups,
      };
    } catch (error) {
      lastError = error;
      const retryable = Boolean(error?.killed || error?.signal === 'SIGTERM' || error?.code === 'ETIMEDOUT' || /timed?\s*out/i.test(String(error?.message || '')));
      if (!retryable || attempt >= retries) break;
    }
  }
  return { available: false, reason: lastError?.message || 'agy usage failed', groups: [] };
}

export async function buildAntigravityCtxReport({
  sessionId,
  workspace = process.cwd(),
  env = process.env,
  home = homedir(),
  dirs,
  quotaReader = readAgyQuota,
} = {}) {
  const appDirs = dirs ?? findAppDataDirs(env, home, { includeAllProfiles: !env?.ANTIGRAVITY_APP_DATA_DIR });
  const entries = listConversations(appDirs);
  const catalog = await conversationCatalog(appDirs);
  const explicitId = sessionId || env?.ANTIGRAVITY_CONVERSATION_ID || '';

  let target = explicitId ? resolveConversation(explicitId, entries) : null;
  if (!target && explicitId) {
    const prefixHits = entries.filter(e => e.id.startsWith(explicitId));
    if (prefixHits.length === 1) target = prefixHits[0];
  }
  let selectionBasis = target ? (sessionId ? 'explicit-session' : 'active-conversation-env') : 'none';

  if (!target && entries.length) {
    const normWs = normalizeProjectPath(workspace).projectKey;
    const ids = new Set(entries.map(e => e.id));
    const roots = entries.filter(e => !ids.has(catalog.get(join(e.appData, e.id))?.parent));
    if (normWs) {
      target = roots.find(e => {
        const meta = catalog.get(join(e.appData, e.id));
        const key = normalizeProjectPath(meta?.workspace || meta?.project || '').projectKey;
        return key && key === normWs;
      }) || null;
      if (target) selectionBasis = 'latest-workspace-conversation';
    }
    if (!target) {
      target = roots[0] || entries[0];
      selectionBasis = 'latest-local-conversation';
    }
  }

  const [snapshot, quota] = await Promise.all([
    target ? buildConversationSnapshot(target) : Promise.resolve(null),
    quotaReader({ env }),
  ]);
  const meta = target ? catalog.get(join(target.appData, target.id)) : null;

  return {
    host: 'antigravity',
    sidecarLink: '[轨迹树](sidecar://trajectory-tree/context_board/)',
    selectionBasis,
    conversation: target && snapshot ? {
      id: target.id,
      title: meta?.title || '未命名对话',
      projectName: meta?.projectName || '',
      turns: snapshot.turns,
      requests: snapshot.plannerSteps,
      currentWindowTokens: snapshot.currentWindow,
      occupancy: snapshot.occupancy,
      cacheHitRate: snapshot.cacheHitRate,
      currentTps: snapshot.currentTps,
      averageTps: snapshot.averageTps,
      source: snapshot.source,
      contextTotals: snapshot.currentContext?.available ? snapshot.currentContext.totals : null,
      topContextItems: snapshot.currentContext?.available
        ? [...snapshot.currentContext.items]
          .sort((a, b) => b.tokens - a.tokens)
          .slice(0, 8)
          .map(({ id, category, name, seq, tokens }) => ({ id, category, name, seq, tokens }))
        : [],
    } : null,
    quota,
  };
}

async function collectRecentAntigravityUsage(dirs, { days = 30, maxConversations = 60, now = Date.now() } = {}) {
  const cutoff = days > 0 ? now - days * 86_400_000 : 0;
  const entries = listConversations(dirs)
    .filter(e => !cutoff || e.mtime >= cutoff)
    .slice(0, maxConversations);

  const toolCalls = new Map();
  const skillReads = new Map();
  const declaredTools = new Map();
  let observedSessions = 0;

  for (const entry of entries) {
    if (!existsSync(entry.dbPath)) continue;
    const evidence = {};
    let requests;
    try {
      requests = await readRequests(entry.dbPath, evidence);
    } catch {
      continue;
    }
    observedSessions++;
    for (const call of evidence.tools || []) {
      const prev = toolCalls.get(call.name) || { calls: 0, errors: 0, sessions: new Set() };
      prev.calls++;
      if (call.outcome === 'error') prev.errors++;
      prev.sessions.add(entry.id);
      toolCalls.set(call.name, prev);
    }
    const latestWithPrompt = requests.findLast(r => r.hasPrompt);
    if (latestWithPrompt) {
      for (const tool of latestWithPrompt.tools || []) {
        if (!tool.name) continue;
        const text = [tool.name, tool.description, tool.schema].filter(Boolean).join('\n');
        const prev = declaredTools.get(tool.name) || { tokens: estimateTokens(text), sessions: 0, description: tool.description || '' };
        prev.sessions++;
        prev.tokens = Math.max(prev.tokens, estimateTokens(text));
        declaredTools.set(tool.name, prev);
      }
      for (const msg of latestWithPrompt.messages || []) {
        for (const call of msg.calls || []) {
          if (!/^(?:read_file|view_file|read)$/i.test(call.name)) continue;
          let args;
          try { args = JSON.parse(call.args); } catch { continue; }
          const path = String(args?.Path || args?.path || args?.file_path || args?.AbsolutePath || '').replace(/\\/g, '/');
          if (!/(?:^|\/)SKILL\.md$/i.test(path)) continue;
          const parts = path.split('/').filter(Boolean);
          const idx = parts.findLastIndex(p => /^SKILL\.md$/i.test(p));
          const skillName = idx > 0 ? parts[idx - 1] : '';
          if (!skillName) continue;
          const prev = skillReads.get(skillName) || { reads: 0, sessions: new Set(), lastPath: path };
          prev.reads++;
          prev.sessions.add(entry.id);
          skillReads.set(skillName, prev);
        }
      }
    }
  }

  return {
    windowDays: days,
    observedSessions,
    tools: Object.fromEntries([...toolCalls.entries()].map(([name, v]) => [name, { calls: v.calls, errors: v.errors, sessions: v.sessions.size }])),
    declaredTools: Object.fromEntries(declaredTools.entries()),
    skills: Object.fromEntries([...skillReads.entries()].map(([name, v]) => [name, { reads: v.reads, sessions: v.sessions.size, lastPath: v.lastPath }])),
  };
}

export async function scanAntigravityContextProfile({
  workspace = process.cwd(),
  env = process.env,
  home = homedir(),
  days = 30,
  dirs,
  minCharacters = 64,
} = {}) {
  const resolvedWorkspace = resolve(workspace);
  const appDirs = dirs ?? findAppDataDirs(env, home, { includeAllProfiles: !env?.ANTIGRAVITY_APP_DATA_DIR });
  const seenFiles = new Set();
  const items = [];
  const rules = [];
  const skills = [];
  const plugins = [];

  const recordFile = file => {
    const key = process.platform === 'win32' ? resolve(file).toLowerCase() : resolve(file);
    if (seenFiles.has(key)) return false;
    seenFiles.add(key);
    return true;
  };

  const addRuleFile = (file, scope, origin, pluginDir = null) => {
    if (!existsSync(file) || !recordFile(file)) return;
    const text = safeReadText(file);
    if (!text?.trim()) return;
    const tokens = estimateTokens(text);
    const info = statSync(file);
    const id = itemHash(`instructions:${file}`);
    rules.push({ id, name: basename(file), path: file, scope, origin, pluginDir, tokens, modifiedAt: Math.round(info.mtimeMs) });
    items.push({
      id,
      name: pluginDir ? `${pluginDir}/rules/${basename(file)}` : `${scope}:${basename(file)}`,
      kind: 'instructions',
      field: 'body',
      path: file,
      package: pluginDir,
      origin,
      phase: 'startup',
      tokens,
      text,
    });
  };

  const addSkillFile = (file, scope, origin, pluginDir = null) => {
    if (!existsSync(file) || !recordFile(file)) return;
    const text = safeReadText(file);
    if (!text?.trim()) return;
    const folderName = basename(dirname(file));
    const parsed = parseSkillDocument(text, folderName);
    const catalogText = [parsed.description, parsed.whenToUse].filter(Boolean).join('\n');
    const catalogTokens = estimateTokens(catalogText);
    const bodyTokens = estimateTokens(parsed.body);
    const info = statSync(file);
    skills.push({
      name: parsed.name,
      folderName,
      path: file,
      scope,
      origin,
      pluginDir,
      catalogTokens,
      bodyTokens,
      descriptionLength: catalogText.length,
      modifiedAt: Math.round(info.mtimeMs),
      _catalogText: catalogText,
      _bodyText: parsed.body,
    });
  };

  const scanPluginDir = (pluginRoot, scope, origin) => {
    const manifestPath = join(pluginRoot, 'plugin.json');
    if (!existsSync(manifestPath)) return;
    const dir = basename(pluginRoot);
    let manifest = {};
    try { manifest = JSON.parse(safeReadText(manifestPath) || '{}'); } catch {}
    const mcpPath = join(pluginRoot, 'mcp_config.json');
    let mcpServers = [];
    if (existsSync(mcpPath)) {
      try {
        const mcp = JSON.parse(safeReadText(mcpPath) || '{}');
        mcpServers = Object.keys(mcp.mcpServers || {});
      } catch {}
    }
    const hooksPresent = existsSync(join(pluginRoot, 'hooks.json'));
    const sidecars = safeListDir(join(pluginRoot, 'sidecars')).filter(e => e.isDirectory()).map(e => e.name);
    const pluginSkills = [];
    for (const entry of safeListDir(join(pluginRoot, 'skills'))) {
      if (!entry.isDirectory()) continue;
      const skillFile = join(pluginRoot, 'skills', entry.name, 'SKILL.md');
      if (existsSync(skillFile)) {
        pluginSkills.push(entry.name);
        if (manifest.disabled !== true) addSkillFile(skillFile, `${scope}-plugin`, origin, dir);
      }
    }
    const pluginRules = [];
    for (const entry of safeListDir(join(pluginRoot, 'rules'))) {
      if (entry.isFile() && /\.md$/i.test(entry.name)) {
        const ruleFile = join(pluginRoot, 'rules', entry.name);
        pluginRules.push(ruleFile);
        if (manifest.disabled !== true) addRuleFile(ruleFile, `${scope}-plugin`, origin, dir);
      }
    }
    plugins.push({
      dir,
      name: manifest.name || dir,
      version: manifest.version || null,
      scope,
      origin,
      defaultDisabled: manifest.disabled === true,
      customizationLink: `[${manifest.name || dir}](customization://${dir})`,
      skills: pluginSkills,
      rulesCount: pluginRules.length,
      mcpServers,
      hooks: hooksPresent,
      sidecars,
    });
  };

  // 1. Hierarchical workspace walk (CWD -> repo root)
  for (const dir of ancestorChain(resolvedWorkspace)) {
    for (const ruleName of ['GEMINI.md', 'AGENTS.md']) {
      addRuleFile(join(dir, ruleName), 'workspace', 'personal');
    }
    for (const rootName of CUSTOMIZATION_ROOT_NAMES) {
      const custRoot = join(dir, rootName);
      if (!existsSync(custRoot)) continue;
      for (const entry of safeListDir(join(custRoot, 'rules'))) {
        if (entry.isFile() && /\.md$/i.test(entry.name)) addRuleFile(join(custRoot, 'rules', entry.name), 'workspace', 'personal');
      }
      for (const entry of safeListDir(join(custRoot, 'skills'))) {
        if (entry.isDirectory()) addSkillFile(join(custRoot, 'skills', entry.name, 'SKILL.md'), 'workspace', 'personal');
      }
      for (const entry of safeListDir(join(custRoot, 'plugins'))) {
        if (entry.isDirectory()) scanPluginDir(join(custRoot, 'plugins', entry.name), 'workspace', 'personal');
      }
    }
  }

  // 2. Global customizations (~/.gemini/, never reading ~/.gemini/config/config.json)
  const geminiRoot = join(home, '.gemini');
  for (const ruleName of ['GEMINI.md', 'AGENTS.md']) {
    addRuleFile(join(geminiRoot, ruleName), 'global', 'personal');
  }
  const globalConfig = join(geminiRoot, 'config');
  for (const entry of safeListDir(join(globalConfig, 'rules'))) {
    if (entry.isFile() && /\.md$/i.test(entry.name)) addRuleFile(join(globalConfig, 'rules', entry.name), 'global', 'personal');
  }
  for (const entry of safeListDir(join(globalConfig, 'skills'))) {
    if (entry.isDirectory()) addSkillFile(join(globalConfig, 'skills', entry.name, 'SKILL.md'), 'global', 'personal');
  }
  for (const entry of safeListDir(join(globalConfig, 'plugins'))) {
    if (entry.isDirectory()) scanPluginDir(join(globalConfig, 'plugins', entry.name), 'global', 'user-plugin');
  }

  // 3. Builtin skills & plugins (origin: 'official' so official-vs-official pairs are skipped)
  for (const appDir of appDirs) {
    const builtinRoot = join(appDir, 'builtin');
    for (const entry of safeListDir(join(builtinRoot, 'skills'))) {
      if (entry.isDirectory()) addSkillFile(join(builtinRoot, 'skills', entry.name, 'SKILL.md'), 'builtin', 'official');
    }
    for (const entry of safeListDir(join(builtinRoot, 'plugins'))) {
      if (entry.isDirectory()) scanPluginDir(join(builtinRoot, 'plugins', entry.name), 'builtin', 'official');
    }
  }

  // Antigravity resolves same-name skill collisions by discovery precedence
  // (workspace > global > builtin): only the highest-precedence definition is active.
  const skillsByName = new Map();
  for (const s of skills) {
    if (!skillsByName.has(s.name)) skillsByName.set(s.name, []);
    skillsByName.get(s.name).push(s);
  }
  const activeSkills = [];
  for (const list of skillsByName.values()) {
    list.forEach((s, idx) => {
      s.shadowedBy = idx === 0 ? null : list[0].path;
      if (idx === 0) activeSkills.push(s);
    });
  }
  for (const s of activeSkills) {
    if (s._catalogText.trim()) {
      items.push({
        id: itemHash(`catalog:${s.path}`),
        name: `${s.name} (catalog)`,
        kind: 'catalog',
        field: 'description',
        path: s.path,
        package: s.pluginDir,
        origin: s.origin,
        phase: 'startup',
        skillName: s.name,
        tokens: s.catalogTokens,
        text: s._catalogText,
      });
    }
    if (s._bodyText.trim()) {
      items.push({
        id: itemHash(`skills:${s.path}`),
        name: `${s.name} (SKILL.md)`,
        kind: 'skills',
        field: 'body',
        path: s.path,
        package: s.pluginDir,
        origin: s.origin,
        phase: 'on-demand',
        skillName: s.name,
        tokens: s.bodyTokens,
        text: s._bodyText,
      });
    }
  }

  const overlap = compareContextItems(items, { minCharacters });
  const itemById = new Map(overlap.items.map(i => [i.id, i]));
  const usage = await collectRecentAntigravityUsage(appDirs, { days });

  const duplicateSkills = [...skillsByName.entries()]
    .filter(([, list]) => list.length > 1 && list.some(s => s.origin !== 'official'))
    .map(([name, list]) => ({
      name,
      effectiveScope: list[0].scope,
      occurrences: list.map(({ scope, origin, pluginDir, path, shadowedBy }) => ({ scope, origin, pluginDir, path, active: !shadowedBy })),
    }));

  const enrichedSkills = skills.map(({ _catalogText, _bodyText, ...s }) => {
    const observed = usage.skills[s.name];
    return {
      ...s,
      active: !s.shadowedBy,
      reads: observed?.reads ?? 0,
      observedInSessions: observed?.sessions ?? 0,
      unusedCandidate: !s.shadowedBy && s.origin !== 'official' && usage.observedSessions >= 3 && !(observed?.reads > 0),
    };
  });

  const overlapPairs = overlap.pairs.map(p => {
    const left = itemById.get(p.left);
    const right = itemById.get(p.right);
    return {
      id: p.id,
      kind: p.kind,
      characters: p.characters,
      reference: p.reference,
      left: { name: left.name, kind: left.kind, phase: left.phase, origin: left.origin, path: left.path, coverage: Math.round(p.leftCoverage * 1000) / 10 },
      right: { name: right.name, kind: right.kind, phase: right.phase, origin: right.origin, path: right.path, coverage: Math.round(p.rightCoverage * 1000) / 10 },
      matches: p.matches.slice(0, 5).map(m => ({
        characters: m.characters,
        leftLines: `L${m.left.line}${m.left.endLine !== m.left.line ? '–' + m.left.endLine : ''}`,
        rightLines: `L${m.right.line}${m.right.endLine !== m.right.line ? '–' + m.right.endLine : ''}`,
        excerpt: left.text.slice(m.left.start, Math.min(m.left.end, m.left.start + 160)).replace(/\s+/g, ' ').trim(),
      })),
    };
  });

  const startupRuleTokens = rules.reduce((n, r) => n + r.tokens, 0);
  const startupCatalogTokens = activeSkills.filter(s => s.origin !== 'official').reduce((n, s) => n + s.catalogTokens, 0);

  return {
    schema: 'trajectory-antigravity-context-profile/1',
    host: 'antigravity',
    workspace: resolvedWorkspace,
    basis: 'disk-manifests-and-recorded-requests (config.json intentionally untouched)',
    summary: {
      rules: rules.length,
      userSkills: skills.filter(s => s.origin !== 'official').length,
      builtinSkills: skills.filter(s => s.origin === 'official').length,
      plugins: plugins.length,
      startupRuleTokens,
      userSkillCatalogTokens: startupCatalogTokens,
      overlapPairs: overlapPairs.filter(p => !p.reference).length,
      referencePairs: overlapPairs.filter(p => p.reference).length,
      duplicateSkills: duplicateSkills.length,
      observedSessions: usage.observedSessions,
      windowDays: days,
    },
    rules,
    plugins,
    skills: enrichedSkills,
    duplicateSkills,
    overlaps: overlapPairs,
    usage,
    method: overlap.method,
  };
}
