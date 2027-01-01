import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { CONTEXT_CATEGORIES } from '../lib/context-categories.mjs';
import { outputRate, readRequests, requestRoute } from './antigravity-records.mjs';
import { toolVisualFamily } from '../lib/tool-behavior.mjs';

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cache = new Map(), bodies = new WeakMap(), requestsByTurn = new WeakMap();
const entryMeta = new WeakMap();
const catalogCache = new Map();
const CATALOG_CACHE_MAX = 8;
const transcriptCache = new Map();
const TRANSCRIPT_CACHE_MAX = 16;
const CHECK_BYTES = 64;

let cachedDatabaseSync = null;
async function loadDatabaseSync() {
  if (!cachedDatabaseSync) cachedDatabaseSync = (await import('node:sqlite')).DatabaseSync;
  return cachedDatabaseSync;
}

const emptyTotals = () => ({ total: 0, ...Object.fromEntries(CONTEXT_CATEGORIES.map(c => [c.key, 0])) });
const readDir = path => { try { return readdirSync(path); } catch { return []; } };
const statSafe = path => { try { return statSync(path); } catch { return null; } };
const stampFromStat = (stat, isWal) => (!stat || (isWal && stat.size <= 32)) ? (isWal ? 'no-wal' : 'missing') : `${stat.mtimeMs}:${stat.size}`;
const stamp = path => stampFromStat(statSafe(path), path.endsWith('-wal'));

export function findAppDataDirs(env = process.env, home = homedir(), { includeAllProfiles = false } = {}) {
  if (env.ANTIGRAVITY_APP_DATA_DIR && !includeAllProfiles) return [env.ANTIGRAVITY_APP_DATA_DIR];
  const out = [];
  const seen = new Set();
  const pushDir = dir => {
    if (!dir) return;
    const key = process.platform === 'win32' ? resolve(dir).toLowerCase() : resolve(dir);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(dir);
    }
  };
  if (env.ANTIGRAVITY_APP_DATA_DIR) pushDir(env.ANTIGRAVITY_APP_DATA_DIR);
  for (let d = env.ANTIGRAVITY_EXECUTABLE_DATA_DIR; d && d !== dirname(d); d = dirname(d)) {
    if (basename(d) === 'sidecar_data') { pushDir(dirname(d)); break; }
  }
  for (const name of readDir(join(home, '.gemini')).sort()) {
    const candidate = join(home, '.gemini', name);
    if (existsSync(join(candidate, 'brain')) || existsSync(join(candidate, 'conversations'))) {
      pushDir(candidate);
    }
  }
  return out;
}

export function conversationCatalogStamp(dirs = findAppDataDirs()) {
  if (!dirs.length) return '';
  let sig = '';
  for (let i = 0; i < dirs.length; i++) {
    const dir = dirs[i];
    const dbPath = join(dir, 'conversation_summaries.db');
    const projectsDir = join(dirname(dir), 'config', 'projects');
    if (i) sig += '\n';
    sig += `${dir}\0${stamp(dbPath)}\0${stamp(dbPath + '-wal')}\0${stamp(projectsDir)}`;
  }
  return sig;
}

export async function conversationCatalog(dirs = findAppDataDirs()) {
  const sig = conversationCatalogStamp(dirs);
  const hit = catalogCache.get(sig);
  if (hit) {
    catalogCache.delete(sig);
    catalogCache.set(sig, hit);
    return hit;
  }
  const DatabaseSync = await loadDatabaseSync();
  const titles = new Map();
  let hadError = false;
  for (const dir of dirs) {
    const path = join(dir, 'conversation_summaries.db');
    if (!existsSync(path)) continue;
    let db;
    try {
      db = new DatabaseSync(path, { readOnly: true });
      const columns = new Set(db.prepare('PRAGMA table_info(conversation_summaries)').all().map(r => r.name));
      const extra = ['project_id', 'workspace_uris', 'parent_conversation_id', 'agent_name', 'step_count', 'last_modified_time'].filter(key => columns.has(key));
      const names = new Map();
      for (const row of db.prepare('SELECT ' + ['conversation_id', 'substr(title,1,160) AS title', ...extra].join(',') + ' FROM conversation_summaries').iterate()) {
        let workspace = '';
        try { workspace = JSON.parse(row.workspace_uris || '[]')[0] || ''; } catch {}
        const project = row.project_id || workspace;
        if (project && !names.has(project)) {
          let label;
          if (/^[a-f0-9-]{36}$/i.test(row.project_id || '')) {
            try { label = JSON.parse(readFileSync(join(dirname(dir), 'config/projects', row.project_id + '.json'), 'utf8')).name; } catch {}
          }
          try { label ||= basename(decodeURIComponent(new URL(workspace).pathname)); } catch {}
          names.set(project, label || project);
        }
        titles.set(join(dir, row.conversation_id), {
          title: row.title || '',
          project,
          workspace,
          projectName: names.get(project),
          parent: row.parent_conversation_id || '',
          agentName: row.agent_name || '',
          stepCount: Number.isInteger(row.step_count) ? row.step_count : null,
          modifiedAt: row.last_modified_time ? Date.parse(row.last_modified_time) || null : null,
        });
      }
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversation_parents'").get()) {
        for (const row of db.prepare('SELECT conversation_id,parent_id FROM conversation_parents').iterate()) {
          const key = join(dir, row.conversation_id), info = titles.get(key) || {};
          if (!info.parent) titles.set(key, { ...info, parent: row.parent_id });
        }
      }
    } catch { hadError = true; /* Older or busy title indices fall back to short conversation IDs. */ }
    finally { db?.close(); }
  }
  if (!hadError) {
    catalogCache.set(sig, titles);
    while (catalogCache.size > CATALOG_CACHE_MAX) catalogCache.delete(catalogCache.keys().next().value);
  }
  return titles;
}

export async function searchConversationSummaries(dirs = findAppDataDirs(), query = '', { limit = 25 } = {}) {
  const trimmed = typeof query === 'string' ? query.trim() : '';
  if (!trimmed) return [];
  const tokens = trimmed.split(/\s+/).map(part => part.replace(/["*^():]/g, '')).filter(Boolean);
  if (!tokens.length) return [];
  const ftsQuery = tokens.map(token => `"${token}"*`).join(' AND ');
  const DatabaseSync = await loadDatabaseSync();
  const matches = new Map();
  for (const dir of dirs) {
    const path = join(dir, 'conversation_summaries.db');
    if (!existsSync(path)) continue;
    let db;
    try {
      db = new DatabaseSync(path, { readOnly: true });
      const hasFts = db.prepare("SELECT 1 FROM sqlite_master WHERE name='conversations_fts'").get();
      if (!hasFts) continue;
      const rows = db.prepare(
        "SELECT conversation_id, substr(title, 1, 160) AS title, snippet(conversations_fts, -1, '[', ']', '…', 18) AS excerpt " +
        'FROM conversations_fts WHERE conversations_fts MATCH ? LIMIT ?'
      ).all(ftsQuery, Math.max(20, Math.min(800, limit * 4)));
      for (const row of rows) {
        if (row?.conversation_id && !matches.has(row.conversation_id)) {
          matches.set(row.conversation_id, {
            id: row.conversation_id,
            appData: dir,
            title: row.title || '',
            excerpt: row.excerpt || '',
          });
        }
      }
    } catch { /* FTS5 unavailable or busy; caller falls back to metadata matching. */ }
    finally { db?.close(); }
  }
  return [...matches.values()].slice(0, limit);
}

export function listConversations(dirs = findAppDataDirs(), { skipTranscriptStats = null } = {}) {
  const entries = new Map();
  for (const appData of dirs) {
    const convFiles = readDir(join(appData, 'conversations'));
    const dbIds = new Set();
    const walIds = new Set();
    for (let i = 0; i < convFiles.length; i++) {
      const name = convFiles[i];
      if (name.endsWith('.db')) dbIds.add(name.slice(0, -3));
      else if (name.endsWith('.db-wal')) walIds.add(name.slice(0, -7));
    }
    const brainIds = new Set(readDir(join(appData, 'brain')));
    const ids = new Set([...brainIds, ...dbIds]);
    for (const id of ids) {
      if (!ID_RE.test(id)) continue;
      const dbPath = join(appData, 'conversations', id + '.db');
      const dbStat = dbIds.has(id) ? statSafe(dbPath) : null;
      const walStat = walIds.has(id) ? statSafe(dbPath + '-wal') : null;
      const skipTx = Boolean(dbStat && skipTranscriptStats && skipTranscriptStats.has(dbPath));
      let path = '';
      let pathStat = null;
      if (skipTx) {
        path = skipTranscriptStats.get(dbPath) || '';
      } else {
        const logs = join(appData, 'brain', id, '.system_generated', 'logs');
        path = join(logs, 'transcript.jsonl');
        if (brainIds.has(id)) {
          const fullPath = join(logs, 'transcript_full.jsonl');
          const fullStat = statSafe(fullPath);
          if (fullStat) {
            path = fullPath;
            pathStat = fullStat;
          } else {
            pathStat = statSafe(path);
          }
        }
      }
      const pathMtime = pathStat ? pathStat.mtimeMs : 0;
      const dbMtime = dbStat ? dbStat.mtimeMs : 0;
      const walMtime = walStat && walStat.size > 32 ? walStat.mtimeMs : 0;
      const mtime = Math.max(pathMtime, dbMtime, walMtime);
      if (mtime > (entries.get(id)?.mtime ?? 0)) {
        const entry = { id, path, dbPath, mtime, appData };
        const anyFile = Boolean(dbStat || walStat || pathStat);
        const sizeBytes = anyFile ? (dbStat?.size || 0) + (walStat?.size || 0) + (pathStat?.size || 0) : null;
        const dbStamp = `${stampFromStat(dbStat, false)}:${stampFromStat(walStat, true)}`;
        entryMeta.set(entry, {
          version: skipTx ? `${id}:db:${dbStamp}` : `${id}:${stampFromStat(pathStat, false)}:${dbStamp}`,
          dbVersion: `${id}:db:${dbStamp}`,
          sizeBytes,
          dbSize: dbStat?.size ?? 0,
          pathSize: pathStat?.size ?? 0,
          dbExists: Boolean(dbStat),
        });
        entries.set(id, entry);
      }
    }
  }
  return [...entries.values()].sort((a, b) => b.mtime - a.mtime);
}

export function conversationEntryMeta(entry) {
  return entry ? entryMeta.get(entry) || null : null;
}

export const conversationVersion = entry => `${entry.id}:${[entry.path, entry.dbPath, entry.dbPath + '-wal'].map(stamp).join(':')}`;

export function resolveConversation(id, entries = listConversations()) {
  // An explicit or host-bound session must never fall through to another chat.
  return id && id !== 'auto' && ID_RE.test(id) ? entries.find(e => e.id === id) || null : null;
}

function estimate(text) {
  const len = text.length;
  if (!len) return 0;
  let cjk = 0;
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x3400 && code <= 0x9fff) cjk++;
  }
  return Math.max(1, Math.round(cjk * 0.68 + (len - cjk) / 3.8));
}

function parseJsonlChunk(text, out) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    try {
      const row = JSON.parse(line);
      if (row && Number.isInteger(row.step_index)) out.push(row);
    } catch {}
  }
}

function readExact(fd, buffer, position) {
  let offset = 0;
  while (offset < buffer.length) {
    const n = readSync(fd, buffer, offset, buffer.length - offset, position + offset);
    if (n <= 0) break;
    offset += n;
  }
  return offset === buffer.length ? buffer : buffer.subarray(0, offset);
}

function buildTranscriptCacheEntry(buf, size, mtimeMs) {
  const lastNl = buf.lastIndexOf(0x0a);
  const committedOffset = lastNl >= 0 ? lastNl + 1 : 0;
  const committedRows = [];
  if (committedOffset > 0) parseJsonlChunk(buf.subarray(0, committedOffset).toString('utf8'), committedRows);
  const rows = committedOffset < buf.length ? committedRows.slice() : committedRows;
  if (committedOffset < buf.length) parseJsonlChunk(buf.subarray(committedOffset).toString('utf8'), rows);
  const headBuf = Buffer.from(buf.subarray(0, Math.min(CHECK_BYTES, buf.length)));
  const tailStart = Math.max(0, committedOffset - CHECK_BYTES);
  const tailCheckBuf = Buffer.from(buf.subarray(tailStart, committedOffset));
  return { size, mtimeMs, committedOffset, committedRows, rows, headBuf, tailCheckBuf };
}

function setTranscriptCache(path, entry) {
  transcriptCache.delete(path);
  transcriptCache.set(path, entry);
  while (transcriptCache.size > TRANSCRIPT_CACHE_MAX) {
    transcriptCache.delete(transcriptCache.keys().next().value);
  }
}

export function transcriptRows(path) {
  const info = statSafe(path);
  if (!info || !info.isFile()) {
    transcriptCache.delete(path);
    return [];
  }
  const prev = transcriptCache.get(path);
  if (prev && prev.size === info.size && prev.mtimeMs === info.mtimeMs) {
    setTranscriptCache(path, prev);
    return prev.rows.slice();
  }
  if (prev && info.size > prev.size && prev.committedOffset > 0 && prev.committedOffset <= info.size) {
    let fd;
    try {
      fd = openSync(path, 'r');
      const headProbe = readExact(fd, Buffer.allocUnsafe(prev.headBuf.length), 0);
      if (headProbe.equals(prev.headBuf)) {
        const tailCheckLen = prev.tailCheckBuf.length;
        const readFrom = prev.committedOffset - tailCheckLen;
        const deltaBuf = readExact(fd, Buffer.allocUnsafe(info.size - readFrom), readFrom);
        if (deltaBuf.length >= tailCheckLen && deltaBuf.subarray(0, tailCheckLen).equals(prev.tailCheckBuf)) {
          const appended = deltaBuf.subarray(tailCheckLen);
          const lastNl = appended.lastIndexOf(0x0a);
          const newCommittedLen = lastNl >= 0 ? lastNl + 1 : 0;
          const committedRows = prev.committedRows.slice();
          if (newCommittedLen > 0) parseJsonlChunk(appended.subarray(0, newCommittedLen).toString('utf8'), committedRows);
          const rows = newCommittedLen < appended.length ? committedRows.slice() : committedRows;
          if (newCommittedLen < appended.length) parseJsonlChunk(appended.subarray(newCommittedLen).toString('utf8'), rows);
          const committedOffset = prev.committedOffset + newCommittedLen;
          const tailCheckEnd = tailCheckLen + newCommittedLen;
          const tailCheckStart = Math.max(0, tailCheckEnd - CHECK_BYTES);
          const tailCheckBuf = Buffer.from(deltaBuf.subarray(tailCheckStart, tailCheckEnd));
          const updated = {
            size: info.size,
            mtimeMs: info.mtimeMs,
            committedOffset,
            committedRows,
            rows,
            headBuf: prev.headBuf,
            tailCheckBuf,
          };
          setTranscriptCache(path, updated);
          return updated.rows.slice();
        }
      }
    } catch { /* Fall through to full read on transient race or I/O error. */ }
    finally { if (fd !== undefined) closeSync(fd); }
  }
  const buf = readFileSync(path);
  const fresh = buildTranscriptCacheEntry(buf, info.size, info.mtimeMs);
  setTranscriptCache(path, fresh);
  return fresh.rows.slice();
}

function skillCall(call) {
  if (!/^(?:read_file|view_file|read)$/i.test(call.name)) return false;
  let args; try { args = JSON.parse(call.args); } catch { return false; }
  const path = args.Path || args.path || args.file_path || args.AbsolutePath || '';
  return /(?:^|[\\/])SKILL\.md$/i.test(path) || /[\\/](?:\.agents[\\/]skills|builtin[\\/]skills)[\\/]/i.test(path);
}

function summarizeCallNames(calls = []) {
  const counts = new Map();
  for (const call of calls) {
    const name = typeof call?.name === 'string' && call.name.trim() ? call.name.trim() : '';
    if (!name) continue;
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  if (!counts.size) return '';
  const entries = [...counts.entries()].map(([name, count]) => (count > 1 ? `${name} ×${count}` : name));
  if (entries.length <= 4) return entries.join(' · ');
  return `${entries.slice(0, 4).join(' · ')} 等 ${entries.length} 项`;
}

export function projectContext(request, stepTypes = new Map()) {
  const items = [], fullBodies = new Map(), totals = emptyTotals();
  function add(id, category, name, body, seq = null) {
    if (!body) return;
    const tokens = estimate(body);
    items.push({ id, category, name, seq, tokens, preview: body.slice(0, 280) });
    fullBodies.set(id, body); totals[category] += tokens; totals.total += tokens;
  }
  if (request?.hasPrompt) {
    let offset = 0, part = 0;
    // Sections are metadata for the same system string. Split exact ranges;
    // never count both the whole prompt and its sections.
    for (const section of request.sections) {
      const at = section.content ? request.system.indexOf(section.content, offset) : -1;
      if (at < 0) continue;
      add(`system-${part++}`, 'system', '系统提示 · 片段', request.system.slice(offset, at));
      const catalog = section.title === 'skills';
      const category = catalog || section.tokenType === 5 ? 'skill' : [2, 4].includes(section.tokenType) ? 'tools' : 'system';
      add(`system-${part++}`, category, catalog ? 'Skill catalog · 目录' : section.title || '系统提示', section.content);
      offset = at + section.content.length;
    }
    add(`system-${part}`, 'system', '系统提示', request.system.slice(offset));
    request.tools.forEach((t, index) => add(`tool-${index}`, 'tools', t.name || '工具定义', [t.name, t.description, t.schema].filter(Boolean).join('\n')));
    const calls = new Map();
    for (const message of request.messages) for (const call of message.calls) if (call.id) calls.set(call.id, call);
    request.messages.forEach((m, index) => {
      const type = stepTypes.get(m.seq), call = calls.get(m.toolCallId);
      const rawContent = m.content || '';
      const contentInject = m.source === 1 && /^\s*(?:<CONTEXT_SUMMARY>|The following is a <SYSTEM_MESSAGE>|Error:\s*The stream was interrupted\b)/i.test(rawContent);
      const isCheckpoint = type === 'CHECKPOINT' || /^\s*<CONTEXT_SUMMARY>/i.test(rawContent);
      const category = isCheckpoint || type === 'SYSTEM_MESSAGE' || type === 'ERROR_MESSAGE' || contentInject || [0, 3, 6].includes(m.source) ? 'inject'
        : m.source === 4 ? (call && skillCall(call) ? 'skill' : 'tool')
          : m.source === 1 ? 'user' : m.source === 5 ? 'system' : 'assistant';
      if (category === 'user' && /<ADDITIONAL_METADATA>/i.test(rawContent)) {
        const metaChunks = [];
        const userBody = rawContent.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, chunk => { metaChunks.push(chunk); return ''; })
          .replace(/<\/?USER_REQUEST>/gi, '').trim();
        add(`message-${index}`, 'user', `用户输入 · #${m.seq ?? '?'}`, userBody, m.seq);
        if (metaChunks.length) add(`message-${index}-meta`, 'inject', `运行时注入 · 附加元数据 · #${m.seq ?? '?'}`, metaChunks.join('\n'), m.seq);
        return;
      }
      const label = category === 'tool' || category === 'skill' ? call?.name || '工具输出'
        : category === 'user' ? '用户输入' : category === 'system' ? '系统提示' : category === 'inject' ? (isCheckpoint ? '压缩摘要' : '运行时注入') : '模型输出';
      const callSummary = summarizeCallNames(m.calls);
      const itemTitle = callSummary ? `${label} · #${m.seq ?? '?'} · ${callSummary}` : `${label} · #${m.seq ?? '?'}`;
      add(`message-${index}`, category, itemTitle,
        [m.content, ...m.calls.map(c => `${c.name}\n${c.args}`)].filter(Boolean).join('\n\n'), m.seq);
    });
  }
  return { context: { available: Boolean(request?.hasPrompt), bodyAvailable: true, contextWindow: null, totals, items }, fullBodies };
}

export function transcriptTokens(row) {
  const count = value => (typeof value === 'number' || (typeof value === 'string' && value.trim())) &&
    Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;
  const input = count(row.input_tokens), read = count(row.cache_read_tokens), write = count(row.cache_write_tokens);
  const reported = input != null || read != null || write != null;
  return { inputTokens: reported ? input ?? 0 : null, cacheReadTokens: reported ? read ?? 0 : null,
    cacheWriteTokens: reported ? write ?? 0 : null, outputTokens: count(row.output_tokens) };
}
export function transcriptRoute(row) {
  return { mode: typeof row.model_display_name === 'string' ? row.model_display_name.trim() || null : null,
    responseModel: typeof row.model === 'string' ? row.model.trim() || null : null };
}
function transcriptRequest(row, index) {
  const tokens = transcriptTokens(row);
  return { index, seq: row.step_index, at: row.created_at || '',
    ...tokens, ...transcriptRoute(row), windowTokens: tokens.inputTokens == null ? null : tokens.inputTokens + tokens.cacheReadTokens + tokens.cacheWriteTokens,
    hasPrompt: false, messages: [], tools: [], sections: [] };
}

// A turn starts at a user input, even if intermediate transcript steps are missing.
// Bucket zero keeps unassigned requests inspectable without inventing a user turn.
function turnAt(boundaries, seq) {
  if (seq == null) return 0;
  let lo = 0, hi = boundaries.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (boundaries[mid] <= seq) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function summarizeTurns(series, boundaries, checkpoints) {
  const groups = new Map(boundaries.map((_, i) => [i + 1, []]));
  for (const row of series) {
    if (!groups.has(row.turn)) groups.set(row.turn, []);
    groups.get(row.turn).push(row);
  }
  const compressions = new Map();
  for (const seq of checkpoints) {
    const turn = turnAt(boundaries, seq);
    const cuts = compressions.get(turn) || [];
    cuts.push({seq, before:series.findLast(r => r.seq != null && r.seq < seq)?.windowTokens ?? null,
      after:series.find(r => r.seq != null && r.seq > seq)?.windowTokens ?? null});
    compressions.set(turn, cuts);
  }
  const turns = [];
  for (const turn of [...groups.keys()].sort((a, b) => a - b)) {
    const rows = groups.get(turn), last = rows.at(-1);
    let peak = null, metered = 0;
    for (const row of rows) {
      if (row.windowTokens == null) continue;
      metered++;
      peak = Math.max(peak ?? 0, row.windowTokens);
    }
    const previous = turns.at(-1);
    const comparable = turn > 1 && previous?.turn === turn - 1 && previous.windowTokens != null && last?.windowTokens != null;
    turns.push({ turn, requests: rows.length, metered, endSeq: last?.seq ?? null,
      windowTokens: last?.windowTokens ?? null, peak, checkpoints: compressions.get(turn)?.length || 0, cuts: compressions.get(turn) || [],
      inputTokens: last?.inputTokens ?? null, cacheReadTokens: last?.cacheReadTokens ?? null, cacheWriteTokens: last?.cacheWriteTokens ?? null,
      deltaTokens: comparable ? last.windowTokens - previous.windowTokens : null,
      deltaBySource: comparable ? Object.fromEntries(['inputTokens','cacheReadTokens','cacheWriteTokens'].map(k => [k, last[k] - previous[k]])) : null });
  }
  return { groups, turns };
}

function toolEvaluation(calls, boundaries) {
  const byTurn = new Map(), all = new Map();
  const aliases = {run_command:'commandExecution',edit_file:'edit',search_web:'web_search',swarm:'subagent',manage_task:'todo_write'};
  function add(buckets, call) {
    let bucket = buckets.get(call.name);
    if (!bucket) {
      bucket = {name:call.name, family:toolVisualFamily({name:aliases[call.name] || call.name}), calls:0,
        done:0, error:0, stopped:0, unknown:0, timed:0, seconds:0, errors:[]};
      buckets.set(call.name,bucket);
    }
    bucket.calls++; bucket[call.outcome]++;
    if (call.outcome === 'error' && bucket.errors.length < 6) bucket.errors.push(call.seq);
    if (call.seconds != null) { bucket.timed++; bucket.seconds += call.seconds; }
  }
  for (const call of calls) {
    const turn = turnAt(boundaries,call.seq);
    if (!byTurn.has(turn)) byTurn.set(turn,new Map());
    add(byTurn.get(turn),call); add(all,call);
  }
  return {all:[...all.values()], byTurn:Object.fromEntries([...byTurn].map(([turn,tools]) => [turn,[...tools.values()]]))};
}

function windowOccupancy(request) {
  const capacity = request?.contextWindow;
  if (!(capacity > 0)) return null;
  const estimated = request.estimatedTokensUsed != null;
  const used = estimated ? request.estimatedTokensUsed : request.windowTokens;
  return { used, capacity, basis: estimated ? 'host-estimate' : 'reported-input', percent: used == null ? null : used / capacity * 100 };
}

export async function buildConversationSnapshot(entry) {
  const fileVersion = conversationVersion(entry);
  const prior = cache.get(entry.path);
  if (prior?.version === fileVersion) return prior;
  const bySeq = new Map(transcriptRows(entry.path).map(r => [r.step_index, r]));
  const rows = [...bySeq.values()].sort((a, b) => a.step_index - b.step_index);
  const stepTypes = new Map(rows.map(r => [r.step_index, r.type]));
  const boundaries = rows.filter(r => r.type === 'USER_INPUT').map(r => r.step_index);
  let requests = [], sourceError = '';
  const evidence = {};
  if (existsSync(entry.dbPath)) {
    try { requests = await readRequests(entry.dbPath, evidence, { onlyLatestPrompt: true }); }
    catch { sourceError = '请求数据库暂不可读；仅展示 transcript 已记录用量。'; }
  }
  if (!requests.length) requests = rows.filter(r => r.type === 'PLANNER_RESPONSE').map(transcriptRequest);
  // A read lock can clear without changing the files. Retry on the next poll
  // and let clients distinguish the recovered snapshot from this fallback.
  const version = sourceError ? fileVersion + ':transcript-fallback' : fileVersion;
  const current = requests.at(-1), projected = projectContext(current, stepTypes);
  projected.context.version = version;
  const currentRow = bySeq.get(current?.seq);
  const checkpointRow = rows.findLast(r => r.type === 'CHECKPOINT' && r.step_index <= (current?.seq ?? Infinity));
  const beforeCP = checkpointRow && requests.findLast(r => r.seq < checkpointRow.step_index);
  const afterCP = checkpointRow && requests.find(r => r.seq > checkpointRow.step_index);
  const retained = new Set(projected.context.items.map(item => item.seq).filter(seq => seq != null));
  let timedOutput = 0, streamSeconds = 0, timedRequests = 0;
  const series = requests.map(r => {
    const row = bySeq.get(r.seq), tools = (Array.isArray(row?.tool_calls) ? row.tool_calls : []).map(c => c.name).filter(Boolean);
    const tps = outputRate(r.outputTokens, r.streamSeconds);
    if (tps != null) { timedRequests++; timedOutput += r.outputTokens; streamSeconds += r.streamSeconds; }
    return { ...Object.fromEntries(['index', 'seq', 'inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens', 'windowTokens'].map(k => [k, r[k]])),
      at: r.at || row?.created_at || '', tps, mode: r.mode ?? null, retained: retained.has(r.seq),
      turn: turnAt(boundaries, r.seq), checkpoint: row?.type === 'CHECKPOINT',
      label: row?.type === 'CHECKPOINT' ? '压缩请求' : tools.length ? tools.join(' · ') : `请求 #${r.seq ?? r.index}` };
  });
  series.forEach((r, i) => {
    r.deltaTokens = i && r.windowTokens != null && series[i - 1].windowTokens != null ? r.windowTokens - series[i - 1].windowTokens : null;
    r.deltaBySource = r.deltaTokens == null ? null : Object.fromEntries(['inputTokens', 'cacheReadTokens', 'cacheWriteTokens'].map(key => [key, r[key] - series[i - 1][key]]));
  });
  const intervals = series.map(r => ({ s: r.seq, index: r.index, cat: 'assistant', t: r.turn, at: r.at, w: r.windowTokens, o: r.outputTokens,
    d: r.deltaTokens, tl: r.label, retained: r.retained, tps: r.tps, mode: r.mode }));
  const perTurn = summarizeTurns(series, boundaries, rows.filter(r => r.type === 'CHECKPOINT').map(r => r.step_index));
  const nativeTools = evidence.tools?.length > 0;
  const toolCalls = nativeTools ? evidence.tools : rows.flatMap(r => r.type === 'PLANNER_RESPONSE' && Array.isArray(r.tool_calls)
    ? r.tool_calls.filter(c => typeof c?.name === 'string').map(c => ({name:c.name,seq:r.step_index,outcome:'unknown',seconds:null})) : []);
  const sum = key => requests.some(r => r[key] != null) ? requests.reduce((n, r) => n + (r[key] ?? 0), 0) : null;
  const totalIn = sum('inputTokens'), totalCache = sum('cacheReadTokens'), totalWrite = sum('cacheWriteTokens');
  const stride = Math.max(1, Math.ceil(series.length / 160));
  const data = {
    version, etag: version, conversationId: entry.id, shortId: entry.id.slice(0, 8),
    cutSeq: rows.at(-1)?.step_index ?? current?.seq ?? 0, turns: boundaries.length, plannerSteps: requests.length,
    turnSeries: perTurn.turns, currentTurn: turnAt(boundaries, current?.seq),
    toolEval: { ...toolEvaluation(toolCalls,boundaries), source:nativeTools ? 'steps' : 'transcript' },
    currentRoute:requestRoute(current?.mode,current?.responseModel), currentResponseModel:current?.responseModel,
    currentOutput:current?.outputTokens, currentStreamSeconds:current?.streamSeconds,
    occupancy: windowOccupancy(current), currentTps: outputRate(current?.outputTokens, current?.streamSeconds),
    averageTps: outputRate(timedOutput, streamSeconds), timedRequests,
    currentWindow: current?.windowTokens ?? null, currentCached: current?.cacheReadTokens ?? null,
    currentUncached: current?.inputTokens ?? null, currentWrite: current?.cacheWriteTokens ?? null,
    usageSeq: current?.seq ?? null, usageAt: current?.at || currentRow?.created_at || '',
    peakWindow: requests.some(r => r.windowTokens != null) ? Math.max(0, ...requests.map(r => r.windowTokens || 0)) : null,
    checkpoint: checkpointRow ? { step: checkpointRow.step_index, turn: turnAt(boundaries, checkpointRow.step_index), beforeWindow: beforeCP?.windowTokens ?? null, afterWindow: afterCP?.windowTokens ?? null } : null,
    totalIn, totalCache, totalWrite, totalOut: requests.some(r => r.outputTokens != null) ? sum('outputTokens') : null,
    cacheHitRate: totalIn + totalCache + totalWrite > 0 ? +(totalCache / (totalIn + totalCache + totalWrite) * 100).toFixed(1) : null,
    currentContext: projected.context,
    source: { kind: current?.hasPrompt ? 'recorded-request' : 'unavailable', error: sourceError,
      note: current?.hasPrompt ? `最近请求 #${current.seq ?? current.index} 的可见来源文本 · 面积为文本估算，不含思考、媒体与服务商封装。` : sourceError || '最新请求未保留完整提示；用量来自已记录请求。' },
    trendSeries: series.filter((r, i) => i % stride === 0 || i === series.length - 1 || r.checkpoint || series[i + 1]?.checkpoint),
    comparison: series.length ? { before: series.find(r => r.seq > (checkpointRow?.step_index ?? -1)) || series[0], after: series.at(-1) } : null,
    topSteps: intervals.filter(r => r.d > 0).sort((a, b) => b.d - a.d).slice(0, 8),
    recentSteps: intervals.slice(-60).reverse(),
  };
  bodies.set(data, projected.fullBodies);
  requestsByTurn.set(data, perTurn.groups);
  if (sourceError) return data;
  cache.delete(entry.path); cache.set(entry.path, data);
  while (cache.size > 4) cache.delete(cache.keys().next().value);
  return data;
}

export function turnRequests(snapshot, turn) {
  return requestsByTurn.get(snapshot)?.get(turn) ?? [];
}

export function readContextBody(snapshot, itemId, version) {
  if (version !== snapshot.version) return { status: 409, error: '内容快照已更新，请刷新后重试。' };
  const text = bodies.get(snapshot)?.get(itemId);
  return text === undefined ? { status: 404, error: '未找到该片段正文' } : { text };
}
