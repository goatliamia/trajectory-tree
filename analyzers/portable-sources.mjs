import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { adaptPiSession, piSessionPath } from './pi-adapter.mjs';
import { readPiSession } from './pi-reader.mjs';
import { adaptCodexThread } from './codex-adapter.mjs';
import { readCodexSnapshot, readCodexThread } from './codex-reader.mjs';
import { omitCodexImages, omitCodexImageValues } from './codex-images.mjs';
import { readCodexRollout, validateCodexRollout } from './codex-rollout.mjs';
import { readClaudeTranscript } from './claude-reader.mjs';
import { projectClaudeTranscript, finalizeClaudeDataset } from './claude-adapter.mjs';
import { buildAntigravityDataset } from './antigravity-adapter.mjs';
import { findAppDataDirs, listConversations, resolveConversation } from './antigravity-store.mjs';
import { discoverAntigravitySessions } from './host-discovery.mjs';
import { commandScript, powerShellScript } from '../lib/tool-attribution.mjs';
import {readEvidenceFile} from './evidence-file.mjs';

export const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
export function visible(value, parameters = false) {
  if (Array.isArray(value)) return value.map(v => visible(v, parameters)).filter(v => v !== undefined);
  if (!value || typeof value !== 'object') return value;
  if (!parameters && /^(thinking|reasoning|redacted_thinking)$/.test(value.type || '')) return undefined;
  if (/^(?:input_|output_)?(?:image|audio|video)(?:_url)?$/.test(value.type || '')) return { type: value.type, mimeType: value.mimeType, path: value.path, mediaOmitted: true };
  return Object.fromEntries(Object.entries(value).filter(([k]) => parameters || !/^(encrypted_content|encryptedContent|signature)$/.test(k)).map(([k, v]) => [k, visible(v, parameters || k === 'arguments')]).filter(([, v]) => v !== undefined));
}
const strings = value => typeof value === 'string' ? value : Array.isArray(value) ? value.map(strings).join('\n') : value && typeof value === 'object' ? Object.values(value).map(strings).filter(Boolean).join('\n') : '';
export const recordText = record => strings(record.body);
function compactPresentation(payload) {
  const excerpt = value => value == null ? value : {text:'',omitted:(value.text?.length || 0)+(value.omitted || 0)};
  for (const turn of payload.sessions[0].turns) {
    turn.prompts = turn.prompts.map(p => ({...p,text:p.text.slice(0,1000),omitted:(p.omitted || 0)+Math.max(0,p.text.length-1000)}));
    for (const step of turn.steps) { step.reply=excerpt(step.reply); for (const call of step.calls) {call.args=excerpt(call.args);call.result=excerpt(call.result);} }
  }
  delete payload.context.callFacts; delete payload.context.declarations;
  for (const file of payload.context.fileOperations) if (file.diff) {file.diffCharacters=(file.diff.text?.length || 0)+(file.diff.omitted || 0);delete file.diff;}
}
export function compactPortableDataset(data) {
  const payload=structuredClone(data.payload); compactPresentation(payload); return {...data,payload};
}

// An Eval draft can be sent after the host has appended another turn. Verify
// the same projected prefix instead of treating any append as a new log.
export function datasetAtCut(data, cut) {
  const source = data.payload.sessions[0], context = data.payload.context;
  if (!Number.isSafeInteger(cut) || cut < 0 || cut > source.lastSeq) throw Error('The selected log cut is unavailable; reopen Eval');
  const inside = seq => Number.isSafeInteger(seq) && seq <= cut;
  const turns = source.turns.filter(t => inside(t.seq));
  if (turns.some(t => t.steps.some(s => !inside(s.seq) || s.calls.some(c => !inside(c.seq) || c.resultSeq != null && !inside(c.resultSeq))))) {
    throw Error('The selected turn changed after the cut; reopen Eval');
  }
  const numbers = new Set(turns.map(t => t.number)), ids = new Set(turns.map(t => t.id));
  const contextLine = context.requests.reduce((last,row) => numbers.has(row.turn) && inside(row.seq) ? Math.max(last,row.contextLine || 0) : last,0);
  const records = data.records.filter(r => inside(r.seq));
  const scoped = {
    ...context, cutoffSeq: cut, current: null, scope: null,
    usage: context.usage.filter(r => data.host === 'codex' ? ids.has(r.turnId) : numbers.has(r.turn) && inside(r.seq)),
    requests: context.requests.filter(r => numbers.has(r.turn) && inside(r.seq)),
    timeline: context.timeline?.filter(row => row.ordinal <= contextLine),
    fileOperations: context.fileOperations.filter(r => numbers.has(r.turn) && inside(r.seq)),
    boundaries: context.boundaries.filter(r => inside(r.seq)),
    skillEvents: context.skillEvents.filter(r => inside(r.seq)),
  };
  const episodes = (source.overview?.episodes ?? []).filter(r => numbers.has(r.turn) &&
    r.failureSeqs.every(inside) && r.pairs.every(p => inside(p.successSeq)));
  const fingerprint = hash({ host: data.host, session: data.session, cut,
    records: records.map(r => [r.seq, r.kind, r.native, r.nativeHash]),
    timings: turns.map(t => [t.id, t.start, t.end, t.durationMs, t.endObserved, t.reason, t.steps.map(s =>
      [s.seq, s.start, s.end, s.stopReason, s.calls.map(c => [c.seq, c.resultSeq, c.startSeq, c.start, c.end, c.durationMs, c.status])])]),
    usage: scoped.usage, requests: scoped.requests });
  const logId = data.host + ':' + data.session + ':cut:' + fingerprint.slice(0, 24);
  const session = { ...source, lastSeq: cut, turns, overview: { ...source.overview, episodes } };
  return { ...data, cut, logId, fingerprint, records, payload: { ...data.payload, sessions: [session], context: scoped } };
}

function parseJsonOrRaw(raw) {
  if (raw == null || typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return raw; }
}

export function datasetFromAntigravity(ds, options = {}) {
  const payload = structuredClone(ds.payload);
  const session = payload.sessions[0];
  const records = new Map();
  const commandScripts = options.commandDiagnostics ? new Map() : null;
  function add(seq, body, metadata = {}, original = body) {
    if (!Number.isSafeInteger(seq)) return;
    const safe = visible(body);
    const { arguments: _arguments, ...rest } = metadata;
    records.set(seq, { seq, body: safe, nativeHash: hash(original), ...rest });
  }
  for (const b of payload.context.boundaries || []) {
    const text = ds.checkpointsBySeq?.get(b.seq) ?? '';
    add(b.seq, { text, summaryUsage: b.detail?.summaryUsage ?? null }, {
      kind: 'checkpoint',
      turn: b.turn,
      time: b.time,
      native: { stepIndex: b.seq, type: 'CHECKPOINT' },
      source: 'antigravity-transcript',
    });
  }
  for (const turn of session.turns) {
    for (const prompt of turn.prompts) {
      const text = ds.promptsBySeq?.get(prompt.seq) ?? prompt.text ?? '';
      add(prompt.seq, { text }, {
        kind: 'user',
        turn: turn.number,
        time: prompt.time ?? turn.start,
        native: { stepIndex: prompt.seq, type: 'USER_INPUT' },
        source: 'antigravity-transcript',
      });
    }
    for (const step of turn.steps) {
      const reply = ds.repliesBySeq?.get(step.seq) ?? step.reply?.text ?? '';
      add(step.seq, {
        text: reply,
        model: step.model,
        mode: step.mode,
        ...(step.declaredTools?.length ? { declaredTools: step.declaredTools } : {}),
      }, {
        kind: 'assistant',
        turn: turn.number,
        step: step.number,
        time: step.start,
        native: { stepIndex: step.seq, type: 'PLANNER_RESPONSE' },
        source: ds.nativeUnavailable ? 'antigravity-transcript' : 'antigravity-db',
      });
      for (const call of step.calls) {
        const rawArgs = ds.argumentsBySeq?.get(call.seq) ?? call.args?.text ?? '';
        const parsedArgs = parseJsonOrRaw(rawArgs);
        const fullOutput = ds.outputsBySeq?.get(call.seq) ?? ds.resultsBySeq?.get(call.seq) ?? call.result?.text ?? '';
        if (commandScripts && call.nativeName === 'run_command') {
          const cmdText = parsedArgs && typeof parsedArgs === 'object' ? parsedArgs.CommandLine : undefined;
          const script = powerShellScript(cmdText, 'run_command', 'pwsh');
          if (script) commandScripts.set(call.id, { line: call.seq, ...script });
        }
        add(call.seq, {
          name: call.nativeName,
          arguments: visible(parsedArgs, true),
          content: fullOutput,
          result: fullOutput,
          status: call.status,
          error: call.error ?? null,
        }, {
          kind: 'call',
          name: call.nativeName,
          turn: turn.number,
          step: step.number,
          time: call.start,
          resultSeq: call.resultSeq,
          arguments: visible(parsedArgs, true),
          native: { stepIndex: call.seq, callId: call.id, type: 'GENERIC' },
          source: call.source || 'antigravity-db',
        }, { name: call.nativeName, arguments: rawArgs, result: fullOutput, status: call.status });
      }
    }
  }
  const scope = payload.context.scope;
  if (scope?.tools?.length) {
    const scopeHash = hash(scope);
    const { tools, ...metadata } = scope;
    add(session.lastSeq + 1, {
      ...metadata,
      configuredTools: tools.map(t => ({ name: t.name, active: t.active, exposure: t.exposure })),
    }, { kind: 'scope', source: scope.source, native: { scopeHash, observedAt: scope.observedAt } });
    tools.forEach((tool, i) => add(session.lastSeq + 2 + i, tool, {
      kind: 'definition',
      name: tool.name,
      source: scope.source,
      native: { scopeHash, tool: tool.name, observedAt: scope.observedAt },
    }));
  }
  const all = [...records.values()].sort((a, b) => a.seq - b.seq);
  if (!options.presentation) compactPresentation(payload);
  const fingerprint = hash({
    host: 'antigravity',
    session: session.id,
    records: all.map(r => [r.seq, r.nativeHash]),
    usage: payload.context.usage,
    current: payload.context.current,
  });
  return {
    host: 'antigravity',
    session: session.id,
    payload,
    records: all,
    fingerprint,
    logId: `antigravity:${session.id}:${fingerprint.slice(0, 16)}`,
    synthetic: false,
    ...(ds.cacheCompaction ? { cacheCompaction: ds.cacheCompaction } : {}),
    ...(commandScripts ? { commandScripts: Object.fromEntries(commandScripts) } : {}),
  };
}

async function resolveAntigravityLocator(spec, signal) {
  if (spec.locator?.dbPath || spec.locator?.transcriptPath) {
    return {
      conversationId: spec.locator.id || spec.session || spec.thread,
      dbPath: spec.locator.dbPath,
      transcriptPath: spec.locator.transcriptPath,
      title: spec.title || '',
    };
  }
  if (spec.file) {
    const full = resolve(spec.file);
    if (/\.db$/i.test(full)) {
      const id = basename(full, '.db');
      const appData = dirname(dirname(full));
      const logs = join(appData, 'brain', id, '.system_generated', 'logs');
      const fullLog = join(logs, 'transcript_full.jsonl');
      const compactLog = join(logs, 'transcript.jsonl');
      return {
        conversationId: id,
        dbPath: full,
        transcriptPath: existsSync(fullLog) ? fullLog : existsSync(compactLog) ? compactLog : null,
        title: spec.title || '',
      };
    }
    const logsDir = dirname(full);
    const id = basename(logsDir) === 'logs' && basename(dirname(logsDir)) === '.system_generated'
      ? basename(dirname(dirname(logsDir)))
      : (spec.session || spec.thread || basename(full, '.jsonl'));
    let appData = dirname(logsDir);
    while (appData && appData !== dirname(appData) && basename(appData) !== 'brain') appData = dirname(appData);
    const rootDir = basename(appData) === 'brain' ? dirname(appData) : null;
    const dbCandidate = rootDir ? join(rootDir, 'conversations', `${id}.db`) : null;
    return {
      conversationId: id,
      dbPath: dbCandidate && existsSync(dbCandidate) ? dbCandidate : null,
      transcriptPath: full,
      title: spec.title || '',
    };
  }
  const target = spec.session || spec.thread || spec.env?.ANTIGRAVITY_CONVERSATION_ID || process.env.ANTIGRAVITY_CONVERSATION_ID;
  if (!target) throw Error('Provide --session/--thread/--file or run inside an Antigravity conversation');
  const fastDirs = spec.antigravityDirs ?? findAppDataDirs(spec.env, spec.home, { includeAllProfiles: !spec.env?.ANTIGRAVITY_APP_DATA_DIR });
  const fastHit = resolveConversation(target, listConversations(fastDirs));
  if (fastHit) {
    return {
      conversationId: fastHit.id,
      dbPath: fastHit.dbPath,
      transcriptPath: fastHit.path,
      title: spec.title || '',
    };
  }
  const discovered = await discoverAntigravitySessions({
    env: spec.env,
    home: spec.home,
    antigravityDirs: spec.antigravityDirs,
    signal,
  });
  const exact = discovered.sessions.filter(s => s.id === target);
  const matches = exact.length ? exact : discovered.sessions.filter(s => s.id.startsWith(target));
  if (!matches.length) throw Error(`No Antigravity conversation found matching "${target}"`);
  if (matches.length > 1) throw Error(`Ambiguous Antigravity conversation prefix "${target}" (${matches.length} matches)`);
  const hit = matches[0];
  return {
    conversationId: hit.id,
    dbPath: hit.locator.dbPath,
    transcriptPath: hit.locator.transcriptPath,
    title: hit.title,
  };
}

export function datasetFromNative(host, native, options = {}) {
  if (host === 'claude') {
    const projected = projectClaudeTranscript(native);
    return finalizeClaudeDataset(datasetFromNative('pi', projected, options), native, projected);
  }
  if (!['pi', 'codex'].includes(host)) throw Error('Unsupported native host');
  if (host === 'codex') native = omitCodexImageValues(native);
  const payload = host === 'pi' ? adaptPiSession(native) : adaptCodexThread(native, options);
  const session = payload.sessions[0], records = new Map();
  const commandScripts = options.commandDiagnostics && host === 'codex' ? new Map() : null;
  function add(seq, body, metadata = {}, original = body) {
    if (!Number.isSafeInteger(seq)) return;
    const safe = visible(body);
    const { arguments: _arguments, ...rest } = metadata;
    records.set(seq, { seq, body: safe, nativeHash: hash(original), ...rest });
  }
  if (host === 'pi') {
    const path = piSessionPath(native.entries, native.leafId), byId = new Map(path.map(e => [e.id, e]));
    const calls = new Map(), results = new Map();
    for (const entry of path) {
      if (entry.message?.role === 'assistant') for (const call of (Array.isArray(entry.message.content) ? entry.message.content : []).filter(c => c.type === 'toolCall')) calls.set(call.id, { call, entry });
      if (entry.message?.role === 'toolResult') results.set(entry.message.toolCallId, entry);
    }
    for (const event of payload.events) {
      const entry = byId.get(event.id);
      add(event.seq, entry, { kind: entry.message?.role || entry.type, time: event.time, native: { entryId: entry.id, parentId: entry.parentId }, source: 'pi-session-v3' });
    }
    for (const turn of session.turns) {
      const user = byId.get(turn.id);
      for (const prompt of turn.prompts) add(prompt.seq, user, { kind: 'user', turn: turn.number, time: turn.start, native: { entryId: user.id }, source: 'pi-session-v3' });
      for (const step of turn.steps) {
        const event = payload.events.find(e => e.seq === step.seq), entry = event && byId.get(event.id);
        if (entry) add(step.seq, entry, { kind: 'assistant', turn: turn.number, step: step.number, time: step.start, native: { entryId: entry.id }, source: 'pi-session-v3' });
        for (const call of step.calls) {
          const actual = calls.get(call.id), result = results.get(call.id);
          add(call.seq, { name: actual.call.name, arguments: actual.call.arguments }, { kind: 'call', name: call.nativeName, turn: turn.number, step: step.number, time: call.start, resultSeq: call.resultSeq, arguments: visible(actual.call.arguments), native: { entryId: actual.entry.id, callId: call.id }, source: 'pi-session-v3' }, actual.call);
          if (result) add(call.resultSeq, result.message, { kind: 'result', name: call.nativeName, turn: turn.number, step: step.number, time: call.end, callSeq: call.seq, native: { entryId: result.id, callId: call.id }, source: 'pi-session-v3' }, result);
        }
      }
    }
  } else {
    const items = new Map(native.thread.turns.flatMap(t => t.items.map(item => [item.id, { item, turnId: t.id }])));
    const localCalls = new Map(), localResults = new Map();
    for (const [line, text] of String(options.rollout || '').split(/\r?\n/).entries()) {
      if (!text.trim()) continue;
      let row; try { row = JSON.parse(omitCodexImages(text)); } catch { continue; }
      if (native.capturedAt && Date.parse(row.timestamp) > Date.parse(native.capturedAt)) continue;
      const item = row.payload;
      if (commandScripts && row.type === 'event_msg' && item?.type === 'item_completed' && Number.isFinite(Date.parse(row.timestamp))) {
        const completed = item.item, script = commandScript(completed?.command);
        if (items.get(completed?.id)?.item.type === 'commandExecution' && script && !script.text.includes('[inline image omitted ')) {
          const previous = commandScripts.get(completed.id);
          if (!commandScripts.has(completed.id)) commandScripts.set(completed.id, { line: line + 1, ...script });
          else if (previous?.text !== script.text || previous?.edition !== script.edition || previous?.language !== script.language) commandScripts.set(completed.id, null);
        }
      }
      if (row.type !== 'response_item' || !item) continue;
      if (item.type === 'function_call' && item.namespace === 'collaboration') localCalls.set(item.id || item.call_id, { item, line: line + 1 });
      if (item.type === 'function_call_output') localResults.set(item.call_id, { item, line: line + 1 });
    }
    for (const turn of session.turns) {
      const original = native.thread.turns.find(t => t.id === turn.id), { items: _, ...metadata } = original;
      add(turn.seq, metadata, { kind: 'turn-boundary', turn: turn.number, native: { turnId: turn.id }, source: 'official-api' });
      for (const step of turn.steps.filter(s => s.semanticUnit === 'turn-boundary')) add(step.seq, metadata, { kind: 'turn-boundary', turn: turn.number, step: step.number, native: { turnId: turn.id }, source: 'official-api' });
    }
    for (const event of payload.events) {
      const actual = items.get(event.id);
      if (actual) add(event.seq, actual.item, { kind: actual.item.type, turn: event.turn, time: event.start, native: { itemId: event.id, turnId: actual.turnId }, source: 'official-api' });
    }
    for (const turn of session.turns) for (const step of turn.steps) for (const call of step.calls) {
      const actual = items.get(call.id);
      if (!actual) {
        const local = localCalls.get(call.id); if (!local) continue;
        const returned = localResults.get(local.item.call_id);
        let args = local.item.arguments; try { args = JSON.parse(args); } catch {}
        const metadata = { name: 'collaboration.' + local.item.name, turn: turn.number, step: step.number, source: 'local-rollout', native: { callId: local.item.call_id, line: local.line, turnId: turn.id } };
        add(call.seq, { name: metadata.name, arguments: args }, { ...metadata, kind: 'call', time: call.start, arguments: visible(args), resultSeq: call.resultSeq }, local.item);
        if (returned && call.resultSeq != null) add(call.resultSeq, { result: returned.item.output }, { ...metadata, kind: 'result', time: call.end, callSeq: call.seq, native: { ...metadata.native, line: returned.line } }, returned.item);
        continue;
      }
      const item = actual.item;
      const args = item.type === 'commandExecution' ? { command: item.command, cwd: item.cwd, commandActions: item.commandActions } : item.arguments ?? (item.type === 'fileChange' ? { changes: item.changes } : item);
      const result = item.type === 'commandExecution' ? { output: item.aggregatedOutput, exitCode: item.exitCode } : item.type === 'mcpToolCall' ? item.result : item.type === 'dynamicToolCall' ? item.contentItems : item.changes ?? item.results ?? item.states ?? item.agentsStates;
      const metadata = { name: call.nativeName, turn: turn.number, step: step.number, native: { itemId: item.id, turnId: actual.turnId }, source: 'official-api' };
      add(call.seq, { type: item.type, arguments: args, status: item.status }, { ...metadata, kind: 'call', time: step.endObserved ? call.start : null, arguments: visible(args), resultSeq: call.resultSeq }, item);
      if (call.resultSeq != null) add(call.resultSeq, { result, status: item.status, error: item.error ?? null }, { ...metadata, kind: 'result', time: step.endObserved ? call.end : null, callSeq: call.seq }, item);
    }
  }
  const scope = payload.context.scope;
  for (const declaration of payload.context.declarations || []) {
    add(session.lastSeq + 1 + records.size, declaration, { kind: 'declaration', source: declaration.source, native: { line: declaration.line }, time: declaration.time });
    const appendDefinitions = (tools, prefix = '') => {
      for (const tool of Array.isArray(tools) ? tools : []) {
        if (tool.type === 'namespace' && Array.isArray(tool.tools)) { appendDefinitions(tool.tools, prefix + tool.name + '.'); continue; }
        const body = tool.function || tool, name = prefix + (body.name || tool.type || 'unidentified');
        add(session.lastSeq + 1 + records.size, tool, { kind: 'historical-definition', name, source: declaration.source, native: { line: declaration.line, tool: name }, time: declaration.time });
      }
    };
    appendDefinitions(declaration.tools);
  }
  if (scope) {
    const scopeHash = hash(scope), { tools, ...metadata } = scope;
    add(session.lastSeq + 1, { ...metadata, configuredTools: tools.map(t => ({ name: t.name, active: t.active, exposure: t.exposure })) }, { kind: 'scope', source: scope.source || 'pi-sdk-current-scope', native: { scopeHash, observedAt: scope.observedAt } });
    tools.forEach((tool, i) => add(session.lastSeq + 2 + i, tool, { kind: 'definition', name: tool.name, source: scope.source || 'pi-sdk-current-scope', native: { scopeHash, tool: tool.name, observedAt: scope.observedAt } }));
  }
  const all = [...records.values()].sort((a, b) => a.seq - b.seq);
  // Tools retain full native bodies above. The renderer's duplicated excerpts
  // and diffs are unnecessary in this query cache; keep their exact sizes.
  if (!options.presentation) compactPresentation(payload);
  const fingerprint = hash({ host, session: session.id, records: all.map(r => [r.seq, r.nativeHash]), usage: payload.context.usage, current: payload.context.current });
  return { host, session: session.id, payload, records: all, fingerprint, logId: host + ':' + session.id + ':' + fingerprint.slice(0, 16), synthetic: payload.synthetic === true,
    ...(commandScripts ? { commandScripts: Object.fromEntries(commandScripts) } : {}) };
}

export async function loadPortableSource(spec, signal) {
  signal?.throwIfAborted();
  if (spec.evidenceFile) return readEvidenceFile(spec.evidenceFile,spec.host,signal);
  if (spec.host === 'pi') return datasetFromNative('pi', spec.input || await readPiSession(spec.file, { ...spec, signal }));
  if (spec.host === 'claude') return datasetFromNative('claude', spec.input || await readClaudeTranscript(spec.file, { signal }));
  if (spec.host === 'antigravity') {
    const loc = await resolveAntigravityLocator(spec, signal);
    const ds = await buildAntigravityDataset(loc);
    return datasetFromAntigravity(ds, { presentation: spec.presentation, commandDiagnostics: spec.commandDiagnostics });
  }
  if (spec.host !== 'codex') throw Error('Supported hosts: pi, codex, claude, antigravity');
  const snapshot = spec.snapshot || (spec.file ? await readCodexSnapshot(spec.file, { signal }) : await readCodexThread(spec.thread, { signal }));
  let rollout = spec.rolloutText;
  if (!spec.apiOnly && rollout === undefined) rollout = await readCodexRollout(spec.rollout || snapshot.thread.path, { required: !!spec.rollout, signal });
  if (!spec.apiOnly) validateCodexRollout(rollout, snapshot.thread.id);
  return datasetFromNative('codex', snapshot, { rollout: spec.apiOnly ? null : rollout, commandDiagnostics: spec.commandDiagnostics });
}
