import assert from 'node:assert/strict';
import { buildTracePayload } from '../../../plugin/analysis-view/lib/trace-build.js';
import { traceContext } from '../../../plugin/analysis-view/lib/trace-context.js';
import { collectToolResults, toolResultLabel, toolResultEndpoint } from '../../../plugin/analysis-view/lib/trace/models/tool-result-model.mjs';
import { describeOperation, familyOf } from '../../../lib/tool-operation-model.mjs';

const text = text => [{ type: 'text', text }];
let seq = 0;
const event = (type, data, surfaceOp) => ({ type, seq: seq++, time: seq * 10, data, ...(surfaceOp ? { surfaceOp } : {}) });
const rows = [
  event('turn/start', { turn: 1 }), event('step/start', { turn: 1, step: 1 }),
  event('tool/call', { turn: 1, step: 1, callId: 'root', name: 'run_code', arguments: '{"code":"dispatch tools"}' }),
  event('tool/ptc-dispatch-start', { rootCallId: 'root', parentCallId: 'root', subCallId: 'read', name: 'read', arguments: { file_path: 'src/a.ts' } }),
  event('tool/ptc-dispatch', { rootCallId: 'root', parentCallId: 'root', subCallId: 'read', name: 'read', arguments: { file_path: 'src/a.ts' }, content: text('1: alpha\n2: beta'), isError: false }),
  event('tool/ptc-dispatch', { rootCallId: 'root', parentCallId: 'root', subCallId: 'grep', name: 'grep', arguments: { path: 'src', pattern: 'beta' }, content: text('Found 1 of 30 matches\n\nsrc/a.ts\nLine 2: beta\n\n(Full grep result stored at: spill.txt)'), isError: false }),
  event('tool/result', { turn: 1, step: 1, message: { toolCallId: 'root', content: text('done') } }),
  event('step/end', { turn: 1, step: 1 }), event('turn/end', { turn: 1 }),
  event('turn/start', { turn: 2 }), event('step/start', { turn: 2, step: 1 }),
  event('tool/call', { turn: 2, step: 1, callId: 'failed-root', name: 'run_code', arguments: '{"code":"wait"}' }),
  event('tool/ptc-dispatch-start', { rootCallId: 'failed-root', subCallId: 'waiting', name: 'job_output', arguments: { job_id: 'job' } }),
  event('tool/result', { turn: 2, step: 1, error: { code: 'ROOT_ERROR' }, message: { toolCallId: 'failed-root', content: text('parent failed') } }),
  event('tool/call', { turn: 2, step: 1, callId: 'glob', name: 'glob', arguments: '{"pattern":"*.ts","path":"src"}' }),
  event('tool/result', { turn: 2, step: 1, message: { toolCallId: 'glob', content: text('src/a.ts\nsrc/b.ts') } }),
  event('tool/call', { turn: 2, step: 1, callId: 'pure', name: 'run_code', arguments: '{"code":"1+1"}' }),
  event('tool/result', { turn: 2, step: 1, message: { toolCallId: 'pure', content: text('2') } }),
  event('step/end', { turn: 2, step: 1 }), event('turn/end', { turn: 2 }),
];
const payload = buildTracePayload(rows, 'fixture', { cwd: 'D:/work' }), session = payload.sessions[0];
assert.deepEqual(session.turns[0].steps[0].calls.map(c => c.name), ['read', 'grep']);
assert.equal(session.totals.calls, 6);
assert.equal(session.totals.errors, 1, 'a failed wrapper keeps its own recorded error');
assert.equal(session.diagnostics.unresolvedCalls, 1);
const read = session.turns[0].steps[0].calls[0], grep = session.turns[0].steps[0].calls[1];
assert.equal(read.startSeq, 3); assert.equal(read.seq, 4); assert.equal(read.resultSeq, 4); assert.equal(read.rootSeq, 2);
assert.equal(grep.startSeq, null, 'older dispatches must not invent a start event');
const context = traceContext(rows, payload);
assert.deepEqual(context.fileOperations.map(op => [op.path, op.access]), [['D:/work/src/a.ts', 'read'], ['D:/work/src/a.ts', 'match']]);
assert.equal(context.fileOperations[1].matchLines, 1);
assert.equal(context.callFacts[grep.seq].operation.search.total, 30);
assert.equal(context.callFacts[grep.seq].operation.search.truncated, true);
assert.equal(context.callFacts[read.seq].operation.family, 'read');
const outcomes = collectToolResults(session, context.callFacts, context.fileOperations);
assert.ok(outcomes.some(result => result.kind === 'pending' && /待返回/.test(toolResultLabel(result))));
const members = outcomes.filter(result => result.turn === 2).map(result => ({ result }));
assert.equal(toolResultEndpoint(members).kind, 'incident', 'an error replaces the normal endpoint rather than adding a second symbol');
assert.ok(outcomes.some(result => result.calls.some(call => call.name === 'run_code' && call.id === 'pure')), 'pure Code Mode remains visible');

const structured = [...rows];
structured[grep.seq] = { ...structured[grep.seq], data: { ...structured[grep.seq].data, content: text(''), meta: { shape: 'matches', total: 2, files: [{ path: 'other.ts', matches: [{ lineNumber: 8, line: 'one' }, { lineNumber: 9, line: 'two' }] }] } } };
const projected = traceContext(structured, payload);
assert.deepEqual(projected.fileOperations.filter(op => op.access === 'match').map(op => [op.path, op.matchLines]), [['D:/work/other.ts', 2]]);

const dispatch = (type, id, result = {}) => event(type, {
  rootCallId: 'ptc', parentCallId: 'ptc', subCallId: id, name: 'web_fetch',
  arguments: { url: 'https://example.com/' }, ...result,
});
const start = id => dispatch('tool/ptc-dispatch-start', id);
const settle = (id, result) => dispatch('tool/ptc-dispatch', id, result);
const head = [
  event('turn/start', { turn: 3 }), event('step/start', { turn: 3, step: 1 }),
  event('tool/call', { turn: 3, step: 1, callId: 'ptc', name: 'run_code', arguments: {} }),
  start('failed'), start('parallel'),
];
const failed = settle('failed', { isError: true, error: { code: 'TOOL_TIMEOUT' } });
const parallel = settle('parallel', { isError: false });
const retryStart = start('retry');
const retry = settle('retry', { isError: false });
const followup = [event('tool/result', { turn: 3, step: 1, message: { toolCallId: 'ptc', content: text('done') } }),
  event('step/end', { turn: 3, step: 1 }), event('turn/end', { turn: 3 })];
const episode = buildTracePayload([...head, failed, parallel, retryStart, retry, ...followup], 'parallel-ptc')
  .sessions[0].overview.episodes[0];
assert.deepEqual(episode.pairs.map(({ failedSeq, successSeq }) => [failedSeq, successSeq]), [[failed.seq, retry.seq]],
  'a later result from a concurrent PTC subcall is not a retry');

// DSH 0.4 tool-operation-model direct coverage
const patchInput = '*** Begin Patch\n*** Add File: src/a.js\n+hi\n*** Update File: src/b.js\n*** Move to: src/c.js\n@@\n-x\n+y\n*** Delete File: src/d.js\n*** End Patch';
const patchOp = describeOperation({ name: 'apply_patch', status: 'returned' }, { input: patchInput }, 'Applied patch', { diffs: [{ path: 'src/b.js', oldText: 'x', newText: 'y' }] }, 'D:/work');
assert.deepEqual(patchOp.files.map(f => f.path), ['D:/work/src/b.js', 'D:/work/src/a.js', 'D:/work/src/c.js', 'D:/work/src/d.js']);
assert.equal(describeOperation({ name: 'web_search', status: 'returned' }, { queries: ['dsh 0.4', 'ptc repl'] }, 'ok', null, '').subject, 'dsh 0.4 / ptc repl');
assert.equal(describeOperation({ name: 'send_message', status: 'returned' }, { agent: 'worker-1', message: 'hi' }, 'sent', null, '').subject, 'worker-1');
assert.equal(describeOperation({ name: 'interrupt_agent', status: 'returned' }, { agent: 'worker-1' }, 'ok', null, '').subject, 'worker-1');
assert.equal(describeOperation({ name: 'present', status: 'returned' }, { files: [{ path: 'out/report.pdf' }] }, 'ok', null, '').subject, 'report.pdf');
assert.equal(describeOperation({ name: 'bash', status: 'returned' }, { command: 'false' }, 'err\n[exit code: 2]', null, '').summary, '进程退出码 2');
assert.equal(familyOf('cua_run_code'), 'command');
assert.equal(familyOf('str_replace_editor', { command: 'view' }), 'read');
assert.equal(familyOf('str_replace_editor', { command: 'str_replace' }), 'write');
assert.equal(familyOf('team_task_update'), 'coordination');
assert.equal(familyOf('user_terminal_read'), 'process');
assert.equal(familyOf('document_render'), 'read');
assert.equal(familyOf('document_convert'), 'write');
assert.equal(familyOf('lsp'), 'search');
assert.equal(familyOf('session_trace'), 'search');

// DSH 0.4 trace-build coverage: targets, cua_run_code, str_replace_editor recovery, markers, turn stop reasons
const rc2Events = [
  event('turn/start', { turn: 1 }), event('step/start', { turn: 1, step: 1 }),
  event('tool/call', { turn: 1, step: 1, callId: 'ap1', name: 'apply_patch', arguments: JSON.stringify({ input: '*** Begin Patch\n*** Update File: src/x.ts\n@@\n-1\n+2\n*** End Patch' }) }),
  event('tool/result', { turn: 1, step: 1, message: { toolCallId: 'ap1', content: text('Updated: src/x.ts') } }),
  event('tool/call', { turn: 1, step: 1, callId: 'doc1', name: 'document_render', arguments: JSON.stringify({ input: 'docs/deck.pptx', pages: [1] }) }),
  event('tool/result', { turn: 1, step: 1, message: { toolCallId: 'doc1', content: text('rendered') } }),
  event('tool/call', { turn: 1, step: 1, callId: 'pr1', name: 'present', arguments: JSON.stringify({ files: [{ path: 'out/summary.xlsx' }] }) }),
  event('tool/result', { turn: 1, step: 1, message: { toolCallId: 'pr1', content: text('presented') } }),
  event('tool/call', { turn: 1, step: 1, callId: 'cua1', name: 'cua_run_code', arguments: JSON.stringify({ code: 'click()' }) }),
  event('tool/ptc-dispatch-start', { rootCallId: 'cua1', subCallId: 'sub1', name: 'read', arguments: { file_path: 'src/x.ts' } }),
  event('tool/ptc-dispatch', { rootCallId: 'cua1', subCallId: 'sub1', name: 'read', arguments: { file_path: 'src/x.ts' }, content: text('1: ok'), isError: false }),
  event('tool/result', { turn: 1, step: 1, message: { toolCallId: 'cua1', content: text('done') } }),
  event('compaction/prune', { turn: 1 }), event('compaction/summary', { turn: 1 }),
  event('image/offload', { turn: 1 }), event('environment/change', { turn: 1 }),
  event('step/end', { turn: 1, step: 1 }), event('turn/end', { turn: 1, reason: { kind: 'max-tokens' } }),
  event('turn/start', { turn: 2 }), event('step/start', { turn: 2, step: 1 }),
  event('tool/call', { turn: 2, step: 1, callId: 'sre1', name: 'str_replace_editor', arguments: JSON.stringify({ command: 'str_replace', path: 'src/sre.py', old_str: 'a', new_str: 'b' }) }),
  event('tool/result', { turn: 2, step: 1, error: { code: 'FS_NOT_OBSERVED' }, message: { toolCallId: 'sre1', isError: true, content: text('Read first') } }),
  event('tool/call', { turn: 2, step: 1, callId: 'sre2', name: 'str_replace_editor', arguments: JSON.stringify({ command: 'view', path: 'src/sre.py' }) }),
  event('tool/result', { turn: 2, step: 1, message: { toolCallId: 'sre2', content: text('1: a') } }),
  event('tool/call', { turn: 2, step: 1, callId: 'sre3', name: 'str_replace_editor', arguments: JSON.stringify({ command: 'str_replace', path: 'src/sre.py', old_str: 'a', new_str: 'b' }) }),
  event('tool/result', { turn: 2, step: 1, message: { toolCallId: 'sre3', content: text('ok') } }),
  event('step/end', { turn: 2, step: 1 }), event('turn/end', { turn: 2, reason: { kind: 'blocked' } }),
];
const rc2Session = buildTracePayload(rc2Events, 'rc2-fixture').sessions[0];
const t1Calls = rc2Session.turns[0].steps[0].calls;
assert.equal(t1Calls.find(c => c.name === 'apply_patch').target, 'src/x.ts');
assert.equal(t1Calls.find(c => c.name === 'document_render').target, 'docs/deck.pptx');
assert.equal(t1Calls.find(c => c.name === 'present').target, 'out/summary.xlsx');
assert.ok(!t1Calls.some(c => c.name === 'cua_run_code'), 'successful cua_run_code wrapper unfolds when native child events exist');
assert.deepEqual(rc2Session.turns[0].markers.map(m => m.type), ['compaction/prune', 'compaction/summary', 'image/offload', 'environment/change']);
assert.equal(rc2Session.overview.turns[0].stop, 'max-tokens');
assert.equal(rc2Session.overview.turns[1].stop, 'blocked');
assert.equal(rc2Session.overview.episodes[0].readConfirmed, true, 'str_replace_editor view confirms read-before-edit recovery');
console.log('PASS native dispatch identity/timing, wrapper folding and own errors, pending bodies, grep evidence, path-only exclusions, PTC retry ordering, and DSH 0.4 operations');
