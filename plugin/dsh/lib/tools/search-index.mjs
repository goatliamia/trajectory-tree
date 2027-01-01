// Turn-level code-aware BM25F + structured Facet search index for DSH trajectories.
// Co-resides inside the shared OverviewSqliteIndex SQLite WAL database so a single
// 4-Worker Zstd decompression pass feeds both Eval Overview and cross-session search.
import { createHash } from 'node:crypto';

const INJECTED_PREFIX = '<system-reminder>';
const HUMAN_DIALOGUE_KINDS = new Set(['user', 'user-question-reply', 'im']);
const CJK_RUN_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const ASCII_TOKEN_RE = /[A-Za-z0-9_./:-]+/g;
const PATH_KEYS = ['path', 'file_path', 'filePath', 'AbsolutePath', 'TargetFile', 'Path', 'target', 'file', 'filename', 'directory', 'SearchPath'];
const RECENCY_HALF_LIFE_MS = 45 * 86_400_000;
const RRF_K = 60;

const MAX_PROMPT_CHARS = 1200;
const MAX_CONCLUSION_CHARS = 1600;
const MAX_DIAGNOSTIC_CHARS = 1600;
const MAX_ACTION_CHARS = 800;
const MAX_COMPACTION_CHARS = 1000;
const MAX_FILES_PER_TURN = 32;
const MAX_TOOLS_PER_TURN = 32;
const MAX_ERRORS_PER_TURN = 16;

function clipMiddle(text, maxChars) {
  const s = String(text ?? '').trim();
  if (s.length <= maxChars) return s;
  const half = Math.max(64, Math.floor((maxChars - 16) / 2));
  return s.slice(0, half) + '\n…[omitted]…\n' + s.slice(s.length - half);
}

function clipEnd(text, maxChars) {
  const s = String(text ?? '').trim();
  return s.length <= maxChars ? s : s.slice(0, maxChars) + '…';
}

export function normalizePathValue(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim().replace(/^['"`]|['"`]$/g, '');
  if (!s || s.length > 320 || /[\r\n\0]/.test(s)) return '';
  s = s.replace(/\\+/g, '/').replace(/\/+/g, '/');
  if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

export function pathVariants(normalizedPath) {
  if (!normalizedPath) return [];
  const lower = normalizedPath.toLowerCase();
  const parts = lower.split('/').filter(Boolean);
  const out = new Set([lower]);
  if (parts.length >= 1) out.add(parts[parts.length - 1]);
  if (parts.length >= 2) out.add(parts.slice(-2).join('/'));
  return [...out];
}

function splitCamelAndSeparators(raw) {
  const spaced = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-zA-Z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([a-zA-Z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ');
  return spaced.toLowerCase().split(/\s+/).filter(Boolean);
}

function safeToken(raw) {
  return raw.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').replace(/_+/g, '_');
}

/**
 * Code-aware hybrid tokenizer producing FTS5-safe space-separated tokens:
 * - Preserves full identifiers (`err_worker_invalid_exec_argv`) AND splits camelCase / snake_case / kebab-case subtokens
 * - Normalizes Windows/POSIX paths and extracts basenames + trailing path segments
 * - Emits CJK bigrams + unigrams so 1-char, 2-char, and N-char CJK queries all hit FTS5 with true IDF
 * - Preserves 1-2 char ASCII/numeric tokens (`v2`, `ci`, `pr`, `ui`) without degrading to full-table scan
 */
export function tokenizeForIndex(rawText, maxTokens = 900) {
  if (typeof rawText !== 'string' || !rawText.trim()) return '';
  const text = rawText
    .normalize('NFC')
    .replace(/\\+/g, '/')
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'");
  const out = [];
  const push = tok => {
    if (tok && out.length < maxTokens) out.push(tok);
  };

  for (const match of text.matchAll(ASCII_TOKEN_RE)) {
    if (out.length >= maxTokens) break;
    const raw = match[0];
    if (raw.length > 160) continue;
    const joined = safeToken(raw);
    if (joined && joined.length <= 80) push(joined);

    if (raw.includes('/')) {
      const normP = normalizePathValue(raw);
      const parts = normP.split('/').filter(Boolean);
      const base = parts.at(-1);
      if (base) {
        const baseTok = safeToken(base);
        if (baseTok && baseTok !== joined) push(baseTok);
      }
      if (parts.length >= 2) {
        const tail2 = safeToken(parts.slice(-2).join('_'));
        if (tail2 && tail2 !== joined) push(tail2);
      }
    }

    const subs = splitCamelAndSeparators(raw);
    if (subs.length > 1) {
      const seenSub = new Set();
      for (const sub of subs) {
        if (sub === joined || seenSub.has(sub)) continue;
        seenSub.add(sub);
        push(sub);
      }
    }
  }

  for (const match of text.matchAll(CJK_RUN_RE)) {
    if (out.length >= maxTokens) break;
    const pts = Array.from(match[0]);
    for (let i = 0; i + 1 < pts.length && out.length < maxTokens; i++) {
      push(pts[i] + pts[i + 1]);
    }
    // Emit the run's trailing character alone so any 1-char prefix query ("字"*)
    // matches every position in the run while cutting CJK postings nearly in half.
    if (pts.length > 0) push(pts[pts.length - 1]);
  }

  return out.join(' ');
}

function parseQueryTerms(query) {
  const normalized = String(query ?? '')
    .normalize('NFC')
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .trim();
  if (!normalized) return { terms: [], phrases: [] };
  const terms = [];
  const phrases = [];
  for (const m of normalized.matchAll(/"([^"]+)"|(\S+)/gu)) {
    const quoted = m[1] !== undefined;
    const val = (m[1] ?? m[2] ?? '').trim();
    if (!val) continue;
    terms.push(val);
    if (quoted) phrases.push(val);
  }
  return { terms, phrases };
}

/**
 * Compile a user/model query string into a syntax-safe FTS5 MATCH expression.
 * Returns null if no searchable tokens can be extracted.
 */
export function compileFtsMatch(query) {
  const { terms, phrases } = parseQueryTerms(query);
  if (!terms.length) return { ftsMatch: null, terms: [], phrases: [] };
  const clauses = [];

  for (const rawTerm of terms) {
    const termClauses = [];
    const cleaned = rawTerm.replace(/\\+/g, '/');

    for (const m of cleaned.matchAll(ASCII_TOKEN_RE)) {
      const piece = m[0];
      const joined = safeToken(piece);
      const subs = splitCamelAndSeparators(piece);
      if (joined && subs.length > 1 && subs.length <= 6) {
        const subExpr = subs.map(s => `"${s}"`).join(' AND ');
        termClauses.push(`("${joined}" OR (${subExpr}))`);
      } else if (joined) {
        termClauses.push(`"${joined}"`);
      }
    }

    for (const m of cleaned.matchAll(CJK_RUN_RE)) {
      const pts = Array.from(m[0]);
      if (pts.length === 1) {
        termClauses.push(`"${pts[0]}"*`);
      } else {
        const bigrams = [];
        for (let i = 0; i + 1 < pts.length; i++) bigrams.push(`"${pts[i] + pts[i + 1]}"`);
        termClauses.push(bigrams.length > 1 ? `(${bigrams.join(' AND ')})` : bigrams[0]);
      }
    }

    if (termClauses.length === 1) clauses.push(termClauses[0]);
    else if (termClauses.length > 1) clauses.push(`(${termClauses.join(' AND ')})`);
  }

  return {
    ftsMatch: clauses.length ? clauses.join(' AND ') : null,
    terms,
    phrases,
  };
}

function isInjectedText(text) {
  return String(text ?? '').trimStart().startsWith(INJECTED_PREFIX);
}

function isPluginContext(event) {
  if (!event || typeof event !== 'object') return false;
  if (event.type === 'system/message' || event.type === 'developer/message') return true;
  const data = event.data || {};
  const source = data.source || (data.message && data.message.source);
  const kind = source && typeof source.kind === 'string' ? source.kind : null;
  if (kind === null) return false;
  if (kind === 'plugin' || kind.startsWith('plugin:')) return true;
  if (event.type === 'user/message' && !HUMAN_DIALOGUE_KINDS.has(kind)) return true;
  return false;
}

function isTrajectoryTool(name) {
  return typeof name === 'string' && name.startsWith('trajectory_');
}

function blocksToText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push(block.text.trim());
    } else if (block.type === 'tool-result' && Array.isArray(block.content)) {
      const nested = blocksToText(block.content);
      if (nested) parts.push(nested);
    }
  }
  return parts.join('\n');
}

function firstToolResultCallId(message) {
  if (message && message.toolCallId !== undefined) return message.toolCallId;
  for (const block of (message && message.content) || []) {
    if (block && block.type === 'tool-result' && block.toolCallId !== undefined) return block.toolCallId;
  }
  return undefined;
}

function extractPathsFromArgs(argsValue, out) {
  if (!argsValue) return;
  let obj = argsValue;
  if (typeof argsValue === 'string') {
    const trimmed = argsValue.trim();
    if (trimmed.startsWith('{')) {
      try { obj = JSON.parse(trimmed); } catch { obj = null; }
    } else {
      obj = null;
    }
  }
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    for (const key of PATH_KEYS) {
      const val = obj[key];
      if (typeof val === 'string') {
        const norm = normalizePathValue(val);
        if (norm) out.add(norm);
      } else if (Array.isArray(val)) {
        for (const item of val) {
          if (typeof item === 'string') {
            const norm = normalizePathValue(item);
            if (norm) out.add(norm);
          }
        }
      }
    }
    if (typeof obj.command === 'string' || typeof obj.CommandLine === 'string') {
      const cmd = obj.command || obj.CommandLine;
      for (const m of cmd.matchAll(/(?:[A-Za-z]:[\\/]|(?:\.\.?\/|\/)?)[\w./\\-]+\.(?:mjs|js|cjs|ts|tsx|jsx|json|yml|yaml|md|py|rs|toml|sql|css|html|sh|ps1)\b/g)) {
        const norm = normalizePathValue(m[0]);
        if (norm) out.add(norm);
      }
    }
  }
}

function compactActionSnippet(name, rawArgs) {
  if (!name) return '';
  let summary = '';
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim();
    if (trimmed.startsWith('{')) {
      try {
        const obj = JSON.parse(trimmed);
        const picks = [];
        for (const k of ['path', 'file_path', 'filePath', 'AbsolutePath', 'TargetFile', 'Path', 'command', 'CommandLine', 'pattern', 'query', 'Query', 'url', 'Url', 'name']) {
          if (typeof obj[k] === 'string' && obj[k].trim()) {
            picks.push(`${k}=${clipEnd(obj[k].trim(), 180)}`);
          }
        }
        summary = picks.join(' ');
      } catch {
        summary = clipEnd(trimmed, 180);
      }
    } else {
      summary = clipEnd(trimmed, 180);
    }
  } else if (rawArgs && typeof rawArgs === 'object') {
    summary = clipEnd(JSON.stringify(rawArgs), 180);
  }
  return summary ? `${name} ${summary}` : name;
}

function computeLogId(sessionId, events) {
  const first = (events || []).find(e => e && typeof e.seq === 'number') || null;
  const parts = [sessionId, first ? first.seq : -1, first ? first.type : '', first ? first.time : 0].join('|');
  return createHash('sha256').update(parts).digest('hex').slice(0, 12);
}

function collectShadowedState(events) {
  const ranges = [];
  const seqSet = new Set();
  for (const ev of events || []) {
    if (!ev || typeof ev.seq !== 'number') continue;
    const data = ev.data || {};
    if (ev.type === 'compaction/summary' || ev.type === 'compaction/prune') {
      const r = data.shadowedRange;
      if (r && Number.isSafeInteger(r.start) && Number.isSafeInteger(r.end)) {
        ranges.push([r.start, r.end]);
      }
      if (Array.isArray(data.shadowedSeqs)) {
        for (const s of data.shadowedSeqs) if (Number.isSafeInteger(s)) seqSet.add(s);
      }
    }
    const op = ev.surfaceOp;
    if (op && typeof op === 'object') {
      if (Array.isArray(op.replaces)) {
        for (const s of op.replaces) if (Number.isSafeInteger(s)) seqSet.add(s);
      }
      if (op.range && Number.isSafeInteger(op.range.start) && Number.isSafeInteger(op.range.end)) {
        ranges.push([op.range.start, op.range.end]);
      }
    }
  }
  return seq => {
    if (seqSet.has(seq)) return true;
    for (let i = 0; i < ranges.length; i++) {
      if (seq >= ranges[i][0] && seq <= ranges[i][1]) return true;
    }
    return false;
  };
}

/**
 * Single O(n) pass over session events producing compact Turn-level search records
 * ready to persist into OverviewSqliteIndex (Schema v2) or query in-memory.
 */
export function extractSearchDocument(sessionId, header, events, { title: titleOverride } = {}) {
  const list = Array.isArray(events) ? events : [];
  const cwd = typeof header?.cwd === 'string' ? header.cwd : '';
  const createdAt = Number.isFinite(header?.createdAt) ? header.createdAt : 0;
  const logId = computeLogId(sessionId, list);
  const isShadowed = collectShadowedState(list);

  const selfCallIds = new Set();
  const toolByCallId = new Map();
  let title = typeof titleOverride === 'string' ? titleOverride : '';
  for (const ev of list) {
    if (!ev) continue;
    if (ev.type === 'session/title' && typeof ev.data?.title === 'string' && ev.data.title.trim()) {
      title = ev.data.title.trim();
    } else if (ev.type === 'tool/call' && ev.data?.callId !== undefined) {
      const name = String(ev.data.name || '');
      toolByCallId.set(String(ev.data.callId), name);
      if (isTrajectoryTool(name)) selfCallIds.add(String(ev.data.callId));
    }
  }

  const turns = [];
  const usedTurnNos = new Set();
  let cur = null;
  let turnCounter = 0;

  const allocTurnNo = preferred => {
    let n = Number.isSafeInteger(preferred) && preferred > 0 ? preferred : (turnCounter + 1);
    while (usedTurnNos.has(n)) n++;
    usedTurnNos.add(n);
    if (n > turnCounter) turnCounter = n;
    return n;
  };

  const startTurn = (preferredNo, seq, time) => {
    const turnNo = allocTurnNo(preferredNo);
    cur = {
      turnNo,
      startSeq: seq,
      endSeq: seq,
      timeMs: Number.isFinite(time) ? time : createdAt,
      outcome: 'in-progress',
      semanticCount: 0,
      shadowedCount: 0,
      promptParts: [],
      conclusionParts: [],
      actionParts: [],
      diagnosticParts: [],
      compactionParts: [],
      files: new Set(),
      tools: new Set(),
      errorCodes: new Set(),
      anchors: {},
    };
    turns.push(cur);
    return cur;
  };

  const ensureTurn = ev => {
    if (cur) return cur;
    const explicit = Number.isSafeInteger(ev?.data?.turn) && ev.data.turn > 0 ? ev.data.turn : null;
    return startTurn(explicit, ev.seq, ev.time);
  };

  for (const ev of list) {
    if (!ev || typeof ev.seq !== 'number') continue;
    if (ev.type === 'turn/start') {
      const explicit = Number.isSafeInteger(ev.data?.turn) && ev.data.turn > 0 ? ev.data.turn : null;
      startTurn(explicit, ev.seq, ev.time);
      continue;
    }
    if (ev.type === 'turn/end') {
      const t = ensureTurn(ev);
      t.endSeq = Math.max(t.endSeq, ev.seq);
      if (Number.isFinite(ev.time)) t.timeMs = Math.max(t.timeMs, ev.time);
      const kind = ev.data?.reason?.kind;
      t.outcome = typeof kind === 'string' && kind ? kind : 'completed';
      if (kind === 'error') {
        const msg = ev.data?.reason?.error?.message;
        const code = ev.data?.reason?.error?.code || ev.data?.reason?.error?.name;
        if (code) t.errorCodes.add(String(code));
        if (msg) {
          t.diagnosticParts.push(`turn/end error: ${clipEnd(msg, 400)}`);
          t.anchors.diagnostic ??= { seq: ev.seq, type: ev.type };
        }
      }
      cur = null;
      continue;
    }

    if (ev.type === 'compaction/summary' || ev.type === 'compaction/prune') {
      // Between-turn compactions (e.g. /compact) attach to the preceding turn instead of
      // allocating a synthetic turn number that could collide with the next turn/start.
      const t = cur ?? turns.at(-1) ?? ensureTurn(ev);
      t.endSeq = Math.max(t.endSeq, ev.seq);
      if (Number.isFinite(ev.time)) t.timeMs = Math.max(t.timeMs, ev.time);
      const data = ev.data || {};
      const range = data.shadowedRange ? `${data.shadowedRange.start}..${data.shadowedRange.end}` : '';
      const body = ev.type === 'compaction/summary'
        ? (typeof data.summary === 'string' ? data.summary : blocksToText(data.summary))
        : `compaction/prune ${range}`;
      if (body.trim()) {
        t.compactionParts.push(clipEnd(body, 1200));
        t.anchors.compaction ??= { seq: ev.seq, type: ev.type };
      }
      continue;
    }

    const t = ensureTurn(ev);
    t.endSeq = Math.max(t.endSeq, ev.seq);
    if (Number.isFinite(ev.time)) t.timeMs = Math.max(t.timeMs, ev.time);

    if (ev.type === 'user/message') {
      if (isPluginContext(ev)) continue;
      const text = blocksToText(ev.data?.content);
      if (!text || isInjectedText(text)) continue;
      t.semanticCount++;
      if (isShadowed(ev.seq)) t.shadowedCount++;
      t.promptParts.push(text);
      t.anchors.prompt ??= { seq: ev.seq, type: ev.type };
      continue;
    }

    if (ev.type === 'assistant/message') {
      const content = ev.data?.message?.content;
      const text = blocksToText(content);
      if (!text || isInjectedText(text)) continue;
      t.semanticCount++;
      if (isShadowed(ev.seq)) t.shadowedCount++;
      t.conclusionParts.push(text);
      t.anchors.conclusion = { seq: ev.seq, type: ev.type };
      continue;
    }

    if (ev.type === 'tool/call' || ev.type === 'tool/ptc-dispatch') {
      const name = String(ev.data?.name || '');
      if (isTrajectoryTool(name)) continue;
      t.semanticCount++;
      if (isShadowed(ev.seq)) t.shadowedCount++;
      if (name && t.tools.size < MAX_TOOLS_PER_TURN) t.tools.add(name);
      if (t.files.size < MAX_FILES_PER_TURN) extractPathsFromArgs(ev.data?.arguments, t.files);
      const snippet = compactActionSnippet(name, ev.data?.arguments);
      if (snippet) {
        t.actionParts.push(snippet);
        t.anchors.action ??= { seq: ev.seq, type: ev.type };
      }
      continue;
    }

    if (ev.type === 'tool/result') {
      const msg = ev.data?.message || {};
      const callId = (msg.source && msg.source.callId) ?? firstToolResultCallId(msg);
      if (callId !== undefined && selfCallIds.has(String(callId))) continue;
      t.semanticCount++;
      if (isShadowed(ev.seq)) t.shadowedCount++;
      const err = ev.data?.error;
      const isErr = Boolean(err || msg.isError === true);
      const toolName = callId !== undefined ? (toolByCallId.get(String(callId)) || '') : '';
      if (isErr) {
        for (const c of [err?.code, err?.name, err?.reason]) {
          if (typeof c === 'string' && c.trim() && t.errorCodes.size < MAX_ERRORS_PER_TURN) {
            t.errorCodes.add(c.trim());
          }
        }
        const body = blocksToText(msg.content);
        const head = [toolName, err?.code || err?.name || 'error'].filter(Boolean).join(': ');
        const diag = body ? `${head}\n${clipMiddle(body, 1600)}` : head;
        if (diag.trim()) {
          t.diagnosticParts.push(diag.trim());
          t.anchors.diagnostic ??= { seq: ev.seq, type: ev.type };
        }
      } else {
        // Selective indexing: keep short error-like or command-summary signals only;
        // do not dump 50 KB read_file bodies into the inverted index.
        const body = blocksToText(msg.content);
        if (body && /(?:exit code [1-9]|ERR_[A-Z0-9_]+|FAIL\b|Exception\b|Traceback)/i.test(body)) {
          t.diagnosticParts.push(`${toolName || 'tool'}: ${clipMiddle(body, 600)}`);
          t.anchors.diagnostic ??= { seq: ev.seq, type: ev.type };
          for (const m of body.matchAll(/\b(ERR_[A-Z0-9_]{3,40}|SQLITE_[A-Z0-9_]{3,30}|FS_[A-Z0-9_]{3,30})\b/g)) {
            if (t.errorCodes.size < MAX_ERRORS_PER_TURN) t.errorCodes.add(m[1]);
          }
        }
      }
    }
  }

  const finalTurns = [];
  for (const t of turns) {
    const promptText = clipEnd(t.promptParts.join('\n'), MAX_PROMPT_CHARS);
    // Keep the closing assistant responses (most conclusive) within budget.
    const conclusionJoined = t.conclusionParts.length <= 2
      ? t.conclusionParts.join('\n')
      : [t.conclusionParts[0], ...t.conclusionParts.slice(-2)].join('\n');
    const conclusionText = clipMiddle(conclusionJoined, MAX_CONCLUSION_CHARS);
    const actionText = clipEnd(t.actionParts.join('\n'), MAX_ACTION_CHARS);
    const diagnosticText = clipMiddle(t.diagnosticParts.join('\n'), MAX_DIAGNOSTIC_CHARS);
    const compactionText = clipEnd(t.compactionParts.join('\n'), MAX_COMPACTION_CHARS);
    if (!promptText && !conclusionText && !actionText && !diagnosticText && !compactionText) continue;

    const files = [...t.files].slice(0, MAX_FILES_PER_TURN);
    const tools = [...t.tools].slice(0, MAX_TOOLS_PER_TURN);
    const errorCodes = [...t.errorCodes].slice(0, MAX_ERRORS_PER_TURN);
    const shadowed = t.semanticCount > 0 && t.shadowedCount * 2 >= t.semanticCount ? 1 : 0;

    const anchor = t.anchors.prompt ?? t.anchors.diagnostic ?? t.anchors.conclusion ?? t.anchors.action ?? t.anchors.compaction ?? { seq: t.startSeq, type: 'turn/start' };
    const artifactsRaw = [files.join(' '), tools.join(' '), actionText].filter(Boolean).join('\n');
    const diagnosticsRaw = [errorCodes.join(' '), diagnosticText].filter(Boolean).join('\n');

    finalTurns.push({
      turnNo: t.turnNo,
      startSeq: t.startSeq,
      endSeq: t.endSeq,
      anchorSeq: anchor.seq,
      anchorType: anchor.type,
      timeMs: t.timeMs,
      outcome: t.outcome,
      shadowed,
      files,
      tools,
      errorCodes,
      promptText,
      conclusionText,
      diagnosticText: [diagnosticText, actionText].filter(Boolean).join('\n').slice(0, MAX_DIAGNOSTIC_CHARS + MAX_ACTION_CHARS),
      compactionText,
      anchors: t.anchors,
      tokens: {
        title: tokenizeForIndex(title, 64),
        prompt: tokenizeForIndex(promptText, 200),
        artifacts: tokenizeForIndex(artifactsRaw, 200),
        diagnostics: tokenizeForIndex(diagnosticsRaw, 220),
        conclusion: tokenizeForIndex(conclusionText, 240),
        compaction: tokenizeForIndex(compactionText, 120),
      },
    });
  }

  return {
    sessionId,
    cwd,
    logId,
    title,
    createdAt,
    turns: finalTurns,
  };
}

export const SEARCH_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS search_sessions (
    session_id TEXT PRIMARY KEY,
    cwd TEXT NOT NULL,
    revision TEXT NOT NULL,
    log_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS search_turns (
    rowid INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    cwd TEXT NOT NULL,
    turn_no INTEGER NOT NULL,
    start_seq INTEGER NOT NULL,
    end_seq INTEGER NOT NULL,
    anchor_seq INTEGER NOT NULL,
    anchor_type TEXT NOT NULL,
    time_ms INTEGER NOT NULL,
    outcome TEXT NOT NULL,
    shadowed INTEGER NOT NULL DEFAULT 0,
    files_json TEXT NOT NULL,
    tools_json TEXT NOT NULL,
    error_codes_json TEXT NOT NULL,
    prompt_text TEXT NOT NULL,
    conclusion_text TEXT NOT NULL,
    diagnostic_text TEXT NOT NULL,
    compaction_text TEXT NOT NULL,
    anchors_json TEXT NOT NULL,
    UNIQUE(session_id, turn_no)
  );
  CREATE INDEX IF NOT EXISTS idx_search_turns_session ON search_turns(session_id);
  CREATE INDEX IF NOT EXISTS idx_search_turns_cwd_time ON search_turns(cwd, time_ms DESC);
  CREATE INDEX IF NOT EXISTS idx_search_turns_time ON search_turns(time_ms DESC);
  CREATE TABLE IF NOT EXISTS search_facets (
    turn_rowid INTEGER NOT NULL,
    kind TEXT NOT NULL,
    value TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_search_facets_kv ON search_facets(kind, value, turn_rowid);
  CREATE INDEX IF NOT EXISTS idx_search_facets_turn ON search_facets(turn_rowid);
  CREATE VIRTUAL TABLE IF NOT EXISTS search_turns_fts USING fts5(
    title_tok,
    prompt_tok,
    artifacts_tok,
    diagnostics_tok,
    conclusion_tok,
    compaction_tok,
    tokenize="unicode61 tokenchars '_' remove_diacritics 0"
  );
`;

export function prepareSearchStatements(db) {
  return {
    getSessionRev: db.prepare('SELECT revision, log_id, title FROM search_sessions WHERE session_id = ?'),
    upsertSession: db.prepare(
      'INSERT INTO search_sessions (session_id, cwd, revision, log_id, title, created_at, updated_at) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?) '
      + 'ON CONFLICT(session_id) DO UPDATE SET '
      + 'cwd=excluded.cwd, revision=excluded.revision, log_id=excluded.log_id, title=excluded.title, '
      + 'created_at=excluded.created_at, updated_at=excluded.updated_at'
    ),
    delFtsForSession: db.prepare('DELETE FROM search_turns_fts WHERE rowid IN (SELECT rowid FROM search_turns WHERE session_id = ?)'),
    delFacetsForSession: db.prepare('DELETE FROM search_facets WHERE turn_rowid IN (SELECT rowid FROM search_turns WHERE session_id = ?)'),
    delTurnsForSession: db.prepare('DELETE FROM search_turns WHERE session_id = ?'),
    delSession: db.prepare('DELETE FROM search_sessions WHERE session_id = ?'),
    insertTurn: db.prepare(
      'INSERT INTO search_turns '
      + '(session_id, cwd, turn_no, start_seq, end_seq, anchor_seq, anchor_type, time_ms, outcome, shadowed, '
      + 'files_json, tools_json, error_codes_json, prompt_text, conclusion_text, diagnostic_text, compaction_text, anchors_json) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ),
    insertFacet: db.prepare('INSERT INTO search_facets (turn_rowid, kind, value) VALUES (?, ?, ?)'),
    insertFts: db.prepare(
      'INSERT INTO search_turns_fts (rowid, title_tok, prompt_tok, artifacts_tok, diagnostics_tok, conclusion_tok, compaction_tok) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?)'
    ),
    countSearchSessions: db.prepare('SELECT COUNT(*) AS cnt FROM search_sessions'),
    countSearchTurns: db.prepare('SELECT COUNT(*) AS cnt FROM search_turns'),
  };
}

/** Write one extracted search document inside an active SQLite transaction. */
export function writeSearchDocumentTx(stmts, doc, revision) {
  if (!doc || !doc.sessionId) return;
  const rev = typeof revision === 'string' && revision ? revision : 'ephemeral';
  stmts.delFtsForSession.run(doc.sessionId);
  stmts.delFacetsForSession.run(doc.sessionId);
  stmts.delTurnsForSession.run(doc.sessionId);
  stmts.upsertSession.run(
    doc.sessionId,
    doc.cwd || '',
    rev,
    doc.logId || '',
    doc.title || '',
    Number.isFinite(doc.createdAt) ? doc.createdAt : 0,
    Date.now()
  );

  for (const t of doc.turns || []) {
    const res = stmts.insertTurn.run(
      doc.sessionId,
      doc.cwd || '',
      t.turnNo,
      t.startSeq,
      t.endSeq,
      t.anchorSeq,
      t.anchorType,
      t.timeMs,
      t.outcome,
      t.shadowed ? 1 : 0,
      JSON.stringify(t.files || []),
      JSON.stringify(t.tools || []),
      JSON.stringify(t.errorCodes || []),
      t.promptText || '',
      t.conclusionText || '',
      t.diagnosticText || '',
      t.compactionText || '',
      JSON.stringify(t.anchors || {})
    );
    const rowid = Number(res.lastInsertRowid);
    const tok = t.tokens || {};
    stmts.insertFts.run(
      rowid,
      tok.title || '',
      tok.prompt || '',
      tok.artifacts || '',
      tok.diagnostics || '',
      tok.conclusion || '',
      tok.compaction || ''
    );
    const addedFacets = new Set();
    const addFacet = (kind, val) => {
      if (!val) return;
      const key = `${kind}\0${val}`;
      if (addedFacets.has(key)) return;
      addedFacets.add(key);
      stmts.insertFacet.run(rowid, kind, val);
    };
    for (const file of t.files || []) {
      for (const variant of pathVariants(file)) addFacet('file', variant);
    }
    for (const tool of t.tools || []) addFacet('tool', tool.toLowerCase());
    for (const code of t.errorCodes || []) addFacet('error', code.toLowerCase());
  }
}

function normForVerify(text, normalize = true) {
  let s = String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (normalize) {
    s = s.replace(/\\+/g, '/').replace(/[\u201C\u201D]/g, '"').replace(/[\u2018\u2019]/g, "'");
  }
  return s;
}

function pickBestFieldAndAnchor(row, terms, normalize) {
  const anchors = row.anchors_json ? JSON.parse(row.anchors_json) : {};
  const fields = [
    { key: 'diagnostic', text: row.diagnostic_text, anchor: anchors.diagnostic ?? anchors.action },
    { key: 'prompt', text: row.prompt_text, anchor: anchors.prompt },
    { key: 'conclusion', text: row.conclusion_text, anchor: anchors.conclusion },
    { key: 'compaction', text: row.compaction_text, anchor: anchors.compaction },
  ].filter(f => f.text);

  if (!fields.length) {
    return { text: '', seq: row.anchor_seq, type: row.anchor_type, matchTerm: terms[0] || '' };
  }
  if (!terms.length) {
    const f = fields[0];
    return { text: f.text, seq: f.anchor?.seq ?? row.anchor_seq, type: f.anchor?.type ?? row.anchor_type, matchTerm: '' };
  }

  let best = null;
  for (const f of fields) {
    const hay = normForVerify(f.text, normalize);
    let hits = 0;
    let matchedTerm = '';
    for (const term of terms) {
      const needle = normForVerify(term, normalize);
      if (needle && hay.includes(needle)) {
        hits++;
        if (!matchedTerm) matchedTerm = term;
      }
    }
    if (!best || hits > best.hits) {
      best = { hits, field: f, matchedTerm };
    }
  }
  const chosen = best.field;
  return {
    text: chosen.text,
    seq: chosen.anchor?.seq ?? row.anchor_seq,
    type: chosen.anchor?.type ?? row.anchor_type,
    matchTerm: best.matchedTerm || terms[0] || '',
  };
}

function recencyFactor(timeMs, nowMs) {
  const age = Math.max(0, nowMs - (Number.isFinite(timeMs) ? timeMs : 0));
  return 0.5 + 0.5 * Math.pow(2, -age / RECENCY_HALF_LIFE_MS);
}

/**
 * Execute Turn-level BM25F + Facet + RRF search over the SQLite WAL index.
 */
export function queryTurnSearchIndex(db, {
  query = '',
  terms: extraTerms = [],
  sessionId = null,
  cwd = null,
  file = null,
  tool = null,
  errorCode = null,
  outcome = null,
  surface = null,
  from = null,
  to = null,
  timeFrom = null,
  timeTo = null,
  normalize = true,
  limit = 10,
  offset = 0,
  maxPerSession = null,
  now = Date.now(),
} = {}) {
  const whereClauses = [];
  const baseParams = [];

  if (sessionId) {
    whereClauses.push('t.session_id = ?');
    baseParams.push(sessionId);
  }
  if (cwd !== null && cwd !== undefined && !sessionId) {
    whereClauses.push('t.cwd = ?');
    baseParams.push(cwd);
  }
  if (Number.isFinite(from)) {
    whereClauses.push('t.end_seq >= ?');
    baseParams.push(Number(from));
  }
  if (Number.isFinite(to)) {
    whereClauses.push('t.start_seq <= ?');
    baseParams.push(Number(to));
  }
  if (Number.isFinite(timeFrom)) {
    whereClauses.push('t.time_ms >= ?');
    baseParams.push(Number(timeFrom));
  }
  if (Number.isFinite(timeTo)) {
    whereClauses.push('t.time_ms <= ?');
    baseParams.push(Number(timeTo));
  }
  if (surface === 'shadowed') {
    whereClauses.push('t.shadowed = 1');
  } else if (surface === 'current') {
    whereClauses.push('t.shadowed = 0');
  }
  if (outcome === 'error') {
    whereClauses.push("(t.outcome = 'error' OR t.error_codes_json != '[]')");
  } else if (typeof outcome === 'string' && outcome) {
    whereClauses.push('t.outcome = ?');
    baseParams.push(outcome);
  }

  const buildFacetClause = (kind, rawVal, exactCandidates) => {
    const exactSql = exactCandidates.map(() => '?').join(', ');
    const exactHit = db.prepare(`SELECT 1 FROM search_facets WHERE kind = ? AND value IN (${exactSql}) LIMIT 1`).get(kind, ...exactCandidates);
    if (exactHit) {
      whereClauses.push(`t.rowid IN (SELECT f.turn_rowid FROM search_facets f WHERE f.kind = ? AND f.value IN (${exactSql}))`);
      baseParams.push(kind, ...exactCandidates);
    } else {
      whereClauses.push(`t.rowid IN (SELECT f.turn_rowid FROM search_facets f WHERE f.kind = ? AND f.value LIKE ?)`);
      baseParams.push(kind, `%${rawVal}%`);
    }
  };

  if (typeof file === 'string' && file.trim()) {
    const normFile = normalizePathValue(file).toLowerCase();
    const baseName = normFile.split('/').filter(Boolean).at(-1) || normFile;
    const candidates = baseName !== normFile ? [normFile, baseName] : [normFile];
    buildFacetClause('file', normFile, candidates);
  }
  if (typeof tool === 'string' && tool.trim()) {
    const normTool = tool.trim().toLowerCase();
    buildFacetClause('tool', normTool, [normTool]);
  }
  if (typeof errorCode === 'string' && errorCode.trim()) {
    const normErr = errorCode.trim().toLowerCase();
    buildFacetClause('error', normErr, [normErr]);
  }

  const filterSql = whereClauses.length ? `AND ${whereClauses.join(' AND ')}` : '';
  const mainCompiled = compileFtsMatch(query);
  const channels = [];
  if (mainCompiled.ftsMatch) {
    channels.push({ weight: 1.5, compiled: mainCompiled, primary: true });
  }
  if (Array.isArray(extraTerms)) {
    for (const extra of extraTerms.slice(0, 4)) {
      if (typeof extra !== 'string' || !extra.trim()) continue;
      const c = compileFtsMatch(extra);
      if (c.ftsMatch) channels.push({ weight: 1.0, compiled: c, primary: false });
    }
  }

  const selectCols =
    't.rowid, t.session_id, t.cwd, t.turn_no, t.start_seq, t.end_seq, t.anchor_seq, t.anchor_type, '
    + 't.time_ms, t.outcome, t.shadowed, t.files_json, t.tools_json, t.error_codes_json, '
    + 't.prompt_text, t.conclusion_text, t.diagnostic_text, t.compaction_text, t.anchors_json, '
    + 's.log_id, s.title';

  const rowMap = new Map();
  const rrfScores = new Map();
  const allTerms = [...mainCompiled.terms];
  for (const ch of channels) {
    if (!ch.primary) allTerms.push(...ch.compiled.terms);
  }

  if (channels.length > 0) {
    const sql =
      `SELECT ${selectCols}, `
      + '(-bm25(search_turns_fts, 2.5, 3.0, 4.0, 3.5, 2.0, 2.5)) AS bm25_score '
      + 'FROM search_turns_fts '
      + 'JOIN search_turns t ON t.rowid = search_turns_fts.rowid '
      + 'LEFT JOIN search_sessions s ON s.session_id = t.session_id '
      + `WHERE search_turns_fts MATCH ? ${filterSql} `
      + 'ORDER BY bm25_score DESC, t.time_ms DESC LIMIT 200';
    const stmt = db.prepare(sql);
    for (const ch of channels) {
      const rows = stmt.all(ch.compiled.ftsMatch, ...baseParams);
      for (let rank = 0; rank < rows.length; rank++) {
        const row = rows[rank];
        rowMap.set(row.rowid, row);
        const rrf = ch.weight / (RRF_K + rank + 1);
        rrfScores.set(row.rowid, (rrfScores.get(row.rowid) || 0) + rrf);
      }
    }
  } else {
    // Pure facet / range query (no text query): order by recency directly.
    const whereOnly = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const sql =
      `SELECT ${selectCols}, 1.0 AS bm25_score `
      + 'FROM search_turns t '
      + 'LEFT JOIN search_sessions s ON s.session_id = t.session_id '
      + `${whereOnly} `
      + 'ORDER BY t.time_ms DESC, t.turn_no DESC LIMIT 200';
    const rows = db.prepare(sql).all(...baseParams);
    for (let rank = 0; rank < rows.length; rank++) {
      const row = rows[rank];
      rowMap.set(row.rowid, row);
      rrfScores.set(row.rowid, 1 / (RRF_K + rank + 1));
    }
  }

  // Exact verification for quoted phrases or normalize=false literal checks.
  const phrasesToVerify = mainCompiled.phrases;
  const scored = [];
  for (const [rowid, row] of rowMap.entries()) {
    if (phrasesToVerify.length > 0) {
      const combined = normForVerify(
        [row.title, row.prompt_text, row.conclusion_text, row.diagnostic_text, row.compaction_text, row.files_json].join('\n'),
        normalize
      );
      let ok = true;
      for (const ph of phrasesToVerify) {
        if (!combined.includes(normForVerify(ph, normalize))) { ok = false; break; }
      }
      if (!ok) continue;
    }
    const base = rrfScores.get(rowid) || 0;
    const score = base * recencyFactor(row.time_ms, now);
    scored.push({ row, score });
  }

  // Session-level affinity boost: sessions with multiple relevant turns get a gentle
  // diminishing boost (max + 0.2 * next 3) so deep work outranks one-off mentions.
  if (!sessionId) {
    const bySession = new Map();
    for (const item of scored) {
      const sid = item.row.session_id;
      let list = bySession.get(sid);
      if (!list) { list = []; bySession.set(sid, list); }
      list.push(item);
    }
    const sessionBoost = new Map();
    for (const [sid, items] of bySession.entries()) {
      items.sort((a, b) => b.score - a.score);
      let extra = 0;
      for (let i = 1; i < Math.min(4, items.length); i++) extra += 0.2 * items[i].score;
      sessionBoost.set(sid, extra);
    }
    for (const item of scored) {
      item.rankScore = item.score + (sessionBoost.get(item.row.session_id) || 0) * 0.5;
    }
  } else {
    for (const item of scored) item.rankScore = item.score;
  }

  scored.sort((a, b) => b.rankScore - a.rankScore || b.row.time_ms - a.row.time_ms || a.row.turn_no - b.row.turn_no);

  const perSessionCap = Number.isSafeInteger(maxPerSession) && maxPerSession > 0
    ? maxPerSession
    : (sessionId ? Infinity : 2);
  const perSessionCount = new Map();
  const deduped = [];
  for (const item of scored) {
    const sid = item.row.session_id;
    const count = perSessionCount.get(sid) || 0;
    if (count >= perSessionCap) continue;
    perSessionCount.set(sid, count + 1);
    deduped.push(item);
  }

  const totalHits = deduped.length;
  const page = deduped.slice(offset, offset + limit).map(({ row, rankScore }) => {
    const files = row.files_json ? JSON.parse(row.files_json) : [];
    const errorCodes = row.error_codes_json ? JSON.parse(row.error_codes_json) : [];
    const picked = pickBestFieldAndAnchor(row, allTerms, normalize);
    return {
      session: row.session_id,
      title: row.title || null,
      cwd: row.cwd || null,
      turn: row.turn_no,
      seq: picked.seq,
      type: picked.type,
      time: row.time_ms,
      log: row.log_id || null,
      turnOutcome: row.outcome,
      shadowed: row.shadowed === 1,
      files: files.slice(0, 6),
      errorCodes: errorCodes.slice(0, 4),
      rawText: picked.text,
      matchTerm: picked.matchTerm,
      score: Number(rankScore.toFixed(6)),
    };
  });

  return {
    totalHits,
    nextOffset: offset + page.length < totalHits ? offset + page.length : null,
    items: page,
  };
}
