import { existsSync, statSync } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, posix, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';
import { scanZstdFrames } from '../lib/zstd-frames.mjs';
import { listCodexThreads } from './codex-reader.mjs';
import {
  conversationCatalog,
  conversationEntryMeta,
  conversationVersion,
  findAppDataDirs,
  listConversations,
  searchConversationSummaries,
} from './antigravity-store.mjs';

export const SUPPORTED_HOSTS = Object.freeze(['dsh', 'claude', 'codex', 'pi', 'antigravity']);

const HEAD_BYTES = 32 * 1024;
const TITLE_HEAD_BYTES = 256 * 1024;
const ZSTD_HEAD_BYTES = 256 * 1024;
const ZSTD_FALLBACK_MAX_BYTES = 2 * 1024 * 1024;
const DSH_SESSION_FILE_RE = /^session(?:\.v(\d+))?\.jsonl(?:\.zstd)?$/i;
const UUID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const zstdDecompressSync = typeof zlib.zstdDecompressSync === 'function' ? zlib.zstdDecompressSync : null;

export function normalizeProjectPath(value) {
  if (typeof value !== 'string' || !value.trim()) return { projectKey: '', projectName: '', cwd: null };
  let raw = value.trim();
  if (raw.startsWith('file://')) {
    try {
      let decoded = decodeURIComponent(new URL(raw).pathname);
      if (/^\/[A-Za-z]:\//.test(decoded)) decoded = decoded.slice(1);
      raw = decoded;
    } catch { /* keep raw */ }
  }
  const isWin = /^[A-Za-z]:[\\/]|^\\\\/.test(raw);
  const api = isWin ? win32 : posix;
  const full = api.normalize(raw).replace(/[\\/]+$/, '') || api.parse(raw).root;
  return {
    projectKey: isWin ? full.toLowerCase() : full,
    projectName: api.basename(full) || full,
    cwd: full,
  };
}

function compactTitle(value, maxLength = 120) {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, ' ')
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, ' ')
    .replace(/<\/?USER_REQUEST>/gi, ' ')
    .replace(/<skill\b[^>]*>[\s\S]*?<\/skill>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength - 1) + '…' : cleaned;
}

function extractTextContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(block => block && typeof block === 'object' && typeof block.text === 'string' && (!block.type || block.type === 'text' || block.type === 'input_text'))
    .map(block => block.text)
    .join('\n');
}

async function readHeadSlice(file, maxBytes = HEAD_BYTES, signal) {
  signal?.throwIfAborted();
  const handle = await open(file, 'r');
  try {
    const info = await handle.stat();
    const length = Math.min(info.size, maxBytes);
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = length > 0 ? await handle.read(buffer, 0, length, 0) : { bytesRead: 0 };
    return {
      buffer: buffer.subarray(0, bytesRead),
      size: info.size,
      mtimeMs: info.mtimeMs,
      truncated: info.size > bytesRead,
    };
  } finally {
    await handle.close();
  }
}

function parseHeadJsonLines(text, truncated) {
  const lines = text.split(/\r?\n/);
  if (truncated && !text.endsWith('\n')) lines.pop();
  const rows = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* skip partial or malformed row */ }
  }
  return rows;
}

async function walkFiles(root, { maxDepth = 3, predicate, signal } = {}) {
  const results = [];
  async function visit(dir, depth) {
    signal?.throwIfAborted();
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) await visit(full, depth + 1);
      } else if (entry.isFile() && (!predicate || predicate(entry.name, full))) {
        results.push(full);
      }
    }
  }
  if (root && existsSync(root)) await visit(root, 0);
  return results;
}

async function withCache(cache, host, id, locatorKey, revision, compute, signal) {
  if (cache && revision) {
    const cached = await cache.get(host, id, locatorKey, revision, signal);
    if (cached.hit) return cached.value;
  }
  const value = await compute();
  if (cache && revision && value !== undefined) {
    await cache.put(host, id, locatorKey, revision, value, signal);
  }
  return value;
}

function resolveAntigravityDirs(env, home, explicit) {
  if (explicit !== undefined) return explicit;
  const hasStore = dir => Boolean(dir) && (existsSync(join(dir, 'brain')) || existsSync(join(dir, 'conversations')));
  const candidates = findAppDataDirs(env, home, { includeAllProfiles: !env?.ANTIGRAVITY_APP_DATA_DIR });
  return candidates.filter(hasStore);
}

function defaultRoots({ env = process.env, home = homedir(), ...options } = {}) {
  const claudeBase = env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const piBase = env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent');
  const codexBase = env.CODEX_HOME || join(home, '.codex');
  const dshHome = options.dshHome || env.DSH_HOME || join(home, '.dsh');
  return {
    claudeDir: options.claudeDir ?? join(claudeBase, 'projects'),
    piDir: options.piDir ?? join(piBase, 'sessions'),
    codexDir: options.codexDir ?? join(codexBase, 'sessions'),
    dshHome,
    dshSessionsDir: options.dshSessionsDir ?? env.DSH_SESSIONS_ROOT ?? join(dshHome, 'sessions'),
    antigravityDirs: resolveAntigravityDirs(env, home, options.antigravityDirs),
  };
}

export async function discoverClaudeSessions(options = {}) {
  const { claudeDir } = defaultRoots(options);
  const { cache, signal } = options;
  const files = await walkFiles(claudeDir, { maxDepth: 2, predicate: name => /\.jsonl$/i.test(name), signal });
  const sessions = [];
  for (const file of files) {
    signal?.throwIfAborted();
    const info = await stat(file).catch(() => null);
    if (!info) continue;
    const revision = `file:${info.mtimeMs}:${info.size}`;
    const entry = await withCache(cache, 'claude', basename(file, '.jsonl'), file, revision, async () => {
      const head = await readHeadSlice(file, HEAD_BYTES, signal);
      const rows = parseHeadJsonLines(head.buffer.toString('utf8'), head.truncated);
      const idRow = rows.find(r => typeof r?.sessionId === 'string' && r.sessionId);
      if (!idRow) return null;
      const cwdRow = rows.find(r => typeof r?.cwd === 'string' && r.cwd);
      let title = '';
      for (const row of rows) {
        if (row?.type !== 'user' || row.isMeta === true || !row.message) continue;
        const candidate = compactTitle(extractTextContent(row.message.content));
        if (candidate && !/^<(?:local-command-caveat|command-name)>/.test(candidate)) {
          title = candidate;
          break;
        }
      }
      const project = normalizeProjectPath(cwdRow?.cwd);
      const startedAt = Date.parse(rows.find(r => r?.timestamp)?.timestamp ?? '') || null;
      return {
        host: 'claude',
        id: idRow.sessionId,
        title: title || idRow.sessionId,
        ...project,
        updatedAt: Math.round(info.mtimeMs),
        startedAt,
        sizeBytes: info.size,
        revision,
        source: 'claude-transcript-scan',
        locator: { file },
        capabilities: ['trace', 'eval', 'code-execution', 'context-estimate', 'message-usage'],
      };
    }, signal);
    if (entry) sessions.push(entry);
  }
  return { host: 'claude', root: claudeDir, exists: existsSync(claudeDir), sessions };
}

export async function discoverPiSessions(options = {}) {
  const { piDir } = defaultRoots(options);
  const { cache, signal } = options;
  const files = await walkFiles(piDir, { maxDepth: 3, predicate: name => /\.jsonl$/i.test(name), signal });
  const sessions = [];
  for (const file of files) {
    signal?.throwIfAborted();
    const info = await stat(file).catch(() => null);
    if (!info) continue;
    const revision = `file:${info.mtimeMs}:${info.size}`;
    const entry = await withCache(cache, 'pi', basename(file, '.jsonl'), file, revision, async () => {
      const head = await readHeadSlice(file, HEAD_BYTES, signal);
      const rows = parseHeadJsonLines(head.buffer.toString('utf8'), head.truncated);
      const header = rows[0];
      if (header?.type !== 'session' || header.version !== 3 || !header.id) return null;
      let title = '';
      for (const row of rows.slice(1)) {
        if (row?.type !== 'message' || row.message?.role !== 'user') continue;
        const candidate = compactTitle(extractTextContent(row.message.content));
        if (candidate) { title = candidate; break; }
      }
      const project = normalizeProjectPath(header.cwd);
      const startedAt = Date.parse(header.timestamp ?? '') || null;
      return {
        host: 'pi',
        id: String(header.id),
        title: title || String(header.id),
        ...project,
        updatedAt: Math.round(info.mtimeMs),
        startedAt,
        sizeBytes: info.size,
        revision,
        source: 'pi-session-scan',
        locator: { file },
        capabilities: ['trace', 'eval', 'code-execution', 'context-estimate', 'tool-intervals'],
      };
    }, signal);
    if (entry) sessions.push(entry);
  }
  return { host: 'pi', root: piDir, exists: existsSync(piDir), sessions };
}

const CODEX_INJECTED_USER_RE = /^(?:# AGENTS\.md instructions\b|<(?:environment_context|INSTRUCTIONS|permissions instructions|collaboration_mode|skills_instructions|subagent_notification|turn_aborted)\b)/i;

function parseCodexRolloutRows(rows) {
  const meta = rows.find(r => r?.type === 'session_meta' && r.payload?.id);
  if (!meta) return null;
  let title = '';
  for (const row of rows) {
    if (row?.type === 'event_msg' && row.payload?.type === 'user_message' && typeof row.payload.message === 'string') {
      const candidate = compactTitle(row.payload.message);
      if (candidate) { title = candidate; break; }
    }
  }
  if (!title) {
    for (const row of rows) {
      if (row?.type === 'response_item' && row.payload?.role === 'user') {
        const candidate = compactTitle(extractTextContent(row.payload.content));
        if (candidate && !CODEX_INJECTED_USER_RE.test(candidate)) { title = candidate; break; }
      }
    }
  }
  return {
    id: String(meta.payload.id),
    cwd: meta.payload.cwd || null,
    provider: meta.payload.model_provider || null,
    startedAt: Date.parse(meta.payload.timestamp ?? meta.timestamp ?? '') || null,
    title,
  };
}

async function readCodexRolloutMeta(file, info, signal) {
  if (/\.zst$/i.test(file)) {
    if (zstdDecompressSync && info.size <= ZSTD_FALLBACK_MAX_BYTES) {
      try {
        const compressed = await readFile(file, { signal });
        const raw = zstdDecompressSync(compressed, { maxOutputLength: 16 * 1024 * 1024 });
        const rows = parseHeadJsonLines(raw.subarray(0, TITLE_HEAD_BYTES).toString('utf8'), raw.length > TITLE_HEAD_BYTES);
        const parsed = parseCodexRolloutRows(rows);
        if (parsed) return parsed;
      } catch { /* fall back to filename UUID below */ }
    }
    const idMatch = UUID_RE.exec(basename(file));
    return idMatch ? { id: idMatch[1], cwd: null, provider: null, startedAt: null, title: '' } : null;
  }
  const head = await readHeadSlice(file, HEAD_BYTES, signal);
  let parsed = parseCodexRolloutRows(parseHeadJsonLines(head.buffer.toString('utf8'), head.truncated));
  if (parsed && !parsed.title && head.truncated) {
    const wider = await readHeadSlice(file, TITLE_HEAD_BYTES, signal);
    parsed = parseCodexRolloutRows(parseHeadJsonLines(wider.buffer.toString('utf8'), wider.truncated)) || parsed;
  }
  return parsed;
}

export async function discoverCodexSessions(options = {}) {
  const { codexDir } = defaultRoots(options);
  const { cache, signal, useCodexAppServer = false, codexLister = listCodexThreads } = options;
  const files = await walkFiles(codexDir, { maxDepth: 4, predicate: name => /\.jsonl(?:\.zst)?$/i.test(name), signal });
  const byId = new Map();

  for (const file of files) {
    signal?.throwIfAborted();
    const info = await stat(file).catch(() => null);
    if (!info) continue;
    const revision = `file:${info.mtimeMs}:${info.size}`;
    const entry = await withCache(cache, 'codex', basename(file), file, revision, async () => {
      const meta = await readCodexRolloutMeta(file, info, signal);
      if (!meta) return null;
      const project = normalizeProjectPath(meta.cwd);
      return {
        host: 'codex',
        id: meta.id,
        title: meta.title || meta.id,
        ...project,
        updatedAt: Math.round(info.mtimeMs),
        startedAt: meta.startedAt,
        sizeBytes: info.size,
        revision,
        source: 'codex-rollout-scan',
        locator: { threadId: meta.id, rolloutFile: file },
        capabilities: ['trace', 'eval', 'code-execution', 'context-estimate', 'file-diffs'],
      };
    }, signal);
    if (entry && (!byId.has(entry.id) || entry.updatedAt > byId.get(entry.id).updatedAt)) {
      byId.set(entry.id, entry);
    }
  }

  let appServerWarning = null;
  if (useCodexAppServer) {
    try {
      const listed = await codexLister({ cwd: options.project, limit: Math.min(20, options.limit || 20), signal });
      for (const row of listed?.sessions ?? []) {
        const existing = byId.get(row.session);
        const project = normalizeProjectPath(row.cwd ?? existing?.cwd);
        const updatedAt = Number.isFinite(Date.parse(row.updatedAt)) ? Date.parse(row.updatedAt) : (existing?.updatedAt ?? 0);
        byId.set(row.session, {
          host: 'codex',
          id: row.session,
          title: compactTitle(row.title) || existing?.title || row.session,
          ...project,
          updatedAt,
          startedAt: existing?.startedAt ?? null,
          sizeBytes: existing?.sizeBytes ?? null,
          revision: existing?.revision ?? `rpc:${updatedAt}`,
          source: 'codex-app-server',
          locator: { threadId: row.session, ...(existing?.locator?.rolloutFile ? { rolloutFile: existing.locator.rolloutFile } : {}) },
          capabilities: ['trace', 'eval', 'code-execution', 'context-estimate', 'file-diffs'],
        });
      }
    } catch (error) {
      appServerWarning = error.message;
    }
  }

  return {
    host: 'codex',
    root: codexDir,
    exists: existsSync(codexDir),
    ...(appServerWarning ? { warning: appServerWarning } : {}),
    sessions: [...byId.values()],
  };
}

async function readDshHeaderRows(file, info, signal) {
  if (!/\.zstd$/i.test(file)) {
    const head = await readHeadSlice(file, TITLE_HEAD_BYTES, signal);
    return parseHeadJsonLines(head.buffer.toString('utf8'), head.truncated);
  }
  if (!zstdDecompressSync) return [];
  const head = await readHeadSlice(file, ZSTD_HEAD_BYTES, signal);
  let scan = scanZstdFrames(head.buffer, 1);
  let sourceBuf = head.buffer;
  if (!scan.frames.length && head.truncated && info.size <= ZSTD_FALLBACK_MAX_BYTES) {
    sourceBuf = await readFile(file, { signal });
    scan = scanZstdFrames(sourceBuf, 1);
  }
  if (!scan.frames.length) return [];
  const first = scan.frames[0];
  const decompressed = zstdDecompressSync(sourceBuf.subarray(first.start, first.end), { maxOutputLength: 8 * 1024 * 1024 });
  const text = decompressed.subarray(0, TITLE_HEAD_BYTES).toString('utf8');
  return parseHeadJsonLines(text, decompressed.length > TITLE_HEAD_BYTES);
}

export async function discoverDshSessions(options = {}) {
  const { dshHome, dshSessionsDir } = defaultRoots(options);
  const { cache, signal } = options;
  const allFiles = await walkFiles(dshSessionsDir, {
    maxDepth: 3,
    predicate: name => DSH_SESSION_FILE_RE.test(name),
    signal,
  });

  // Pick only the highest-version session artifact per directory.
  const byDir = new Map();
  for (const file of allFiles) {
    const match = DSH_SESSION_FILE_RE.exec(basename(file));
    const version = match?.[1] ? Number(match[1]) : -1;
    const dir = dirname(file);
    const prev = byDir.get(dir);
    if (!prev || version > prev.version) byDir.set(dir, { file, version, dir });
  }

  const sessions = [];
  for (const { file, dir } of byDir.values()) {
    signal?.throwIfAborted();
    const info = await stat(file).catch(() => null);
    if (!info) continue;
    const folderId = basename(dir);
    const revision = `file:${info.mtimeMs}:${info.size}`;
    const entry = await withCache(cache, 'dsh', folderId, file, revision, async () => {
      let rows = [];
      try { rows = await readDshHeaderRows(file, info, signal); } catch { /* graceful metadata fallback */ }
      const header = rows.find(r => r?.type === 'session');
      const id = String(header?.id || folderId);
      let title = compactTitle(header?.title);
      if (!title) {
        const promptRow = rows.find(r => r?.type === 'user/message' || (r?.type === 'turn/start' && r.data?.input));
        title = compactTitle(extractTextContent(promptRow?.data?.content ?? promptRow?.data?.message?.content ?? promptRow?.data?.input));
      }
      const project = normalizeProjectPath(header?.cwd);
      const rawStarted = header?.createdAt ?? header?.timestamp;
      const startedAt = typeof rawStarted === 'number' && Number.isFinite(rawStarted) && rawStarted > 0
        ? Math.round(rawStarted)
        : (Date.parse(rawStarted ?? '') || null);
      return {
        host: 'dsh',
        id,
        title: title || id,
        ...project,
        ...(header?.agentPreset ? { preset: header.agentPreset } : {}),
        updatedAt: Math.round(info.mtimeMs),
        startedAt,
        sizeBytes: info.size,
        revision,
        source: 'dsh-session-scan',
        locator: { file, dshHome },
        capabilities: ['trace', 'eval', 'code-execution', 'context-composition', 'cache-compaction', 'subagents'],
      };
    }, signal);
    if (entry) sessions.push(entry);
  }
  return { host: 'dsh', root: dshSessionsDir, exists: existsSync(dshSessionsDir), sessions };
}

const SKIP_ANTIGRAVITY_BRAIN_DIRS = new Set([
  '.system_generated',
  'browser_sandbox',
  'browser_evidence',
  'scratch',
  'node_modules',
  '.git',
]);

async function listNestedAntigravityLogs(dirs, existingIds, signal) {
  const extra = [];
  for (const appData of dirs) {
    const brainDir = join(appData, 'brain');
    if (!existsSync(brainDir)) continue;
    const byId = new Map();
    async function visit(dir, depth) {
      signal?.throwIfAborted();
      let entries;
      try { entries = await readdir(dir, { withFileTypes: true }); }
      catch { return; }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const name = entry.name;
        if (SKIP_ANTIGRAVITY_BRAIN_DIRS.has(name)) continue;
        const full = join(dir, name);
        if (UUID_RE.test(name)) {
          // Flat depth-0 UUID directories are already enumerated by listConversations;
          // never descend into UUID directories (which contain huge browser_sandbox/step trees).
          if (depth >= 1 && !existingIds.has(name) && !byId.has(name)) {
            const logsDir = join(full, '.system_generated', 'logs');
            const fullFile = join(logsDir, 'transcript_full.jsonl');
            let file = fullFile;
            let info = await stat(fullFile).catch(() => null);
            if (!info) {
              file = join(logsDir, 'transcript.jsonl');
              info = await stat(file).catch(() => null);
            }
            if (info && info.isFile()) {
              byId.set(name, {
                id: name,
                path: file,
                dbPath: join(appData, 'conversations', name + '.db'),
                mtime: info.mtimeMs,
                appData,
              });
            }
          }
          continue;
        }
        if (depth < 4) await visit(full, depth + 1);
      }
    }
    await visit(brainDir, 0);
    for (const entry of byId.values()) extra.push(entry);
  }
  return extra;
}

function sumExistingBytes(paths) {
  let total = 0;
  let any = false;
  for (const p of paths) {
    if (!p) continue;
    try {
      const info = statSync(p);
      total += info.size;
      any = true;
    } catch { /* ignore absent file */ }
  }
  return any ? total : null;
}

export async function discoverAntigravitySessions(options = {}) {
  const { antigravityDirs } = defaultRoots(options);
  const { signal, query } = options;
  signal?.throwIfAborted();
  const dirs = Array.isArray(antigravityDirs) ? antigravityDirs.filter(d => d && existsSync(d)) : [];
  if (!dirs.length) {
    return { host: 'antigravity', root: antigravityDirs?.[0] ?? null, exists: false, sessions: [] };
  }
  const flat = listConversations(dirs);
  const nested = await listNestedAntigravityLogs(dirs, new Set(flat.map(e => e.id)), signal);
  const conversations = [...flat, ...nested].sort((a, b) => b.mtime - a.mtime);
  let catalog = new Map();
  let ftsHits = new Map();
  if (dirs.some(dir => existsSync(join(dir, 'conversation_summaries.db')))) {
    try { catalog = await conversationCatalog(dirs); } catch { /* optional sqlite title index */ }
    if (typeof query === 'string' && query.trim()) {
      try {
        const hits = await searchConversationSummaries(dirs, query, { limit: 200 });
        ftsHits = new Map(hits.map(h => [h.id, h]));
      } catch { /* optional FTS5 lookup */ }
    }
  }

  const sessions = conversations.map(entry => {
    const meta = catalog.get(join(entry.appData, entry.id));
    const fts = ftsHits.get(entry.id);
    const workspaceOrProject = meta?.workspace || meta?.project || '';
    const project = workspaceOrProject && /^[a-zA-Z]:|^\/|^file:\/\//.test(workspaceOrProject)
      ? normalizeProjectPath(workspaceOrProject)
      : { projectKey: meta?.project || '', projectName: meta?.projectName || '', cwd: null };
    if (meta?.projectName) project.projectName = meta.projectName;
    const preStat = conversationEntryMeta(entry);
    const sizeBytes = preStat ? preStat.sizeBytes : sumExistingBytes([entry.dbPath, entry.dbPath + '-wal', entry.path]);
    const revision = preStat ? preStat.version : conversationVersion(entry);
    const dbExists = preStat ? preStat.dbExists : existsSync(entry.dbPath);
    return {
      host: 'antigravity',
      id: entry.id,
      title: compactTitle(meta?.title || fts?.title) || entry.id,
      ...project,
      ...(meta?.parent ? { parentId: meta.parent } : {}),
      ...(meta?.agentName ? { agentName: meta.agentName } : {}),
      ...(fts?.excerpt ? { ftsExcerpt: fts.excerpt } : {}),
      updatedAt: Math.round(entry.mtime),
      startedAt: meta?.createdAt ?? null,
      sizeBytes,
      revision,
      source: 'antigravity-local-store',
      locator: { file: dbExists ? entry.dbPath : entry.path, id: entry.id, dbPath: entry.dbPath, transcriptPath: entry.path, appData: entry.appData },
      capabilities: ['trace', 'eval', 'code-execution', 'context-matrix', 'request-usage', 'cache-compaction'],
    };
  });
  return { host: 'antigravity', root: dirs[0], roots: dirs, exists: true, sessions };
}

export async function detectHostFromFile(filePath, { signal } = {}) {
  const full = resolve(filePath);
  const info = await stat(full);
  if (/\.db$/i.test(full)) {
    const head = await readHeadSlice(full, 32, signal);
    if (head.buffer.subarray(0, 15).toString('utf8') === 'SQLite format 3') return 'antigravity';
  }
  if (/\.zstd$/i.test(full) || DSH_SESSION_FILE_RE.test(basename(full))) {
    const rows = await readDshHeaderRows(full, info, signal).catch(() => []);
    if (rows.some(r => r?.type === 'session') || /\.zstd$/i.test(full)) return 'dsh';
  }
  if (/\.zst$/i.test(full)) return 'codex';
  const head = await readHeadSlice(full, HEAD_BYTES, signal);
  const text = head.buffer.toString('utf8').trimStart();
  if (!text) return null;
  if (!head.truncated) {
    try {
      const parsed = JSON.parse(text);
      if (parsed?.thread?.id && Array.isArray(parsed.thread.turns)) return 'codex';
    } catch { /* continue as JSONL */ }
  }
  const rows = parseHeadJsonLines(text, head.truncated);
  if (!rows.length) return null;
  const first = rows[0];
  if (first?.type === 'session' && first.version === 3) return 'pi';
  if (first?.type === 'session_meta' && first.payload?.id) return 'codex';
  if (first?.type === 'session' && first.id) return 'dsh';
  if (rows.some(r => Number.isInteger(r?.step_index) && typeof r?.type === 'string')) return 'antigravity';
  if (rows.some(r => typeof r?.sessionId === 'string' && ['user', 'assistant', 'api-request', 'system'].includes(r.type))) return 'claude';
  return null;
}

const DISCOVERERS = {
  dsh: discoverDshSessions,
  claude: discoverClaudeSessions,
  codex: discoverCodexSessions,
  pi: discoverPiSessions,
  antigravity: discoverAntigravitySessions,
};

function matchesFilters(session, { projectKey, projectQuery, sinceMs, query }) {
  if (sinceMs && session.updatedAt < sinceMs) return false;
  if (projectKey) {
    const samePath = session.projectKey && session.projectKey === projectKey;
    const sameName = projectQuery && session.projectName.toLowerCase() === projectQuery;
    const pathIncludes = projectQuery && (session.projectKey.toLowerCase().includes(projectQuery) || session.projectName.toLowerCase().includes(projectQuery));
    if (!samePath && !sameName && !pathIncludes) return false;
  }
  if (query) {
    if (session.ftsExcerpt) return true;
    const needle = query.toLowerCase();
    const hay = `${session.id} ${session.title} ${session.projectName} ${session.cwd ?? ''} ${session.host}`.toLowerCase();
    if (!hay.includes(needle)) return false;
  }
  return true;
}

export async function discoverAllSessions(options = {}) {
  const hosts = (options.hosts?.length ? options.hosts : SUPPORTED_HOSTS)
    .map(h => String(h).toLowerCase())
    .filter(h => SUPPORTED_HOSTS.includes(h));
  const uniqueHosts = [...new Set(hosts)];
  options.cache?.resetStats?.();

  const results = await Promise.all(uniqueHosts.map(async host => {
    try {
      return await DISCOVERERS[host](options);
    } catch (error) {
      return { host, root: null, exists: false, sessions: [], error: error.message };
    }
  }));

  const byHost = {};
  const errors = [];
  const rawSessions = [];
  for (const res of results) {
    byHost[res.host] = {
      root: res.root ?? null,
      exists: Boolean(res.exists),
      total: res.sessions.length,
      ...(res.warning ? { warning: res.warning } : {}),
      ...(res.error ? { error: res.error } : {}),
    };
    if (res.error) errors.push({ host: res.host, error: res.error });
    rawSessions.push(...res.sessions);
  }

  const sinceMs = Number.isFinite(options.sinceMs)
    ? options.sinceMs
    : Number.isFinite(options.days) && options.days > 0
      ? Date.now() - options.days * 86_400_000
      : null;
  const normalizedProject = options.project ? normalizeProjectPath(options.project) : null;
  const filters = {
    projectKey: normalizedProject?.projectKey || '',
    projectQuery: options.project ? String(options.project).trim().toLowerCase() : '',
    sinceMs,
    query: options.query ? String(options.query).trim() : '',
  };

  const filtered = rawSessions
    .filter(session => matchesFilters(session, filters))
    .sort((a, b) => b.updatedAt - a.updatedAt || a.host.localeCompare(b.host) || a.id.localeCompare(b.id));

  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : null;
  return {
    sessions: limit ? filtered.slice(0, limit) : filtered,
    totalMatched: filtered.length,
    totalDiscovered: rawSessions.length,
    byHost,
    errors,
    scannedAt: Date.now(),
    ...(options.cache ? { cache: options.cache.stats() } : {}),
  };
}

export function findBinaryOnPath(name, env = process.env) {
  const pathEnv = env.PATH || env.Path || '';
  if (!pathEnv) return null;
  const exts = process.platform === 'win32'
    ? (env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  for (const dir of pathEnv.split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const candidate = join(dir, ext && !name.toLowerCase().endsWith(ext.toLowerCase()) ? name + ext : name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export async function detectEnvironment(options = {}) {
  const env = options.env || process.env;
  const home = options.home || homedir();
  const repoRoot = options.repoRoot || resolve(fileURLToPath(new URL('../', import.meta.url)));
  const major = Number(process.versions.node.split('.')[0]);
  const sqliteAvailable = isBuiltin('node:sqlite');

  const binaryNames = ['dsh', 'codex', 'claude', 'pi', 'agy', 'cargo', 'pwsh', 'powershell', 'bash'];
  const binaries = Object.fromEntries(binaryNames.map(name => [name, findBinaryOnPath(name, env)]));
  const discovery = await discoverAllSessions({ ...options, env, home, limit: null });
  const cacheInfo = options.cache ? await options.cache.inspectDisk() : null;

  const antigravityDest = join(home, '.gemini', 'config', 'plugins', 'trajectory-tree');
  const repo = {
    root: repoRoot,
    portableDepsInstalled: existsSync(join(repoRoot, 'plugin', 'portable-tools', 'node_modules')),
    packagesBuilt: {
      codex: existsSync(join(repoRoot, 'dist', 'trajectory-tree-codex')),
      claude: existsSync(join(repoRoot, 'dist', 'trajectory-tree-claude')),
      pi: existsSync(join(repoRoot, 'dist', 'trajectory-tree-pi')),
    },
    antigravityInstalled: existsSync(join(antigravityDest, 'plugin.json')),
  };

  return {
    node: {
      version: process.version,
      major,
      portableReady: major >= 20,
      nativeReady: major >= 24,
      zstdAvailable: Boolean(zstdDecompressSync),
      sqliteAvailable,
    },
    binaries,
    hosts: discovery.byHost,
    totalSessions: discovery.totalDiscovered,
    repo,
    ...(cacheInfo ? { cache: cacheInfo } : {}),
    checkedAt: Date.now(),
  };
}
