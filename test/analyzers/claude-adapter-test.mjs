import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readClaudeTranscript } from '../../analyzers/claude-reader.mjs';
import { projectClaudeTranscript, finalizeClaudeDataset } from '../../analyzers/claude-adapter.mjs';
import { datasetFromNative } from '../../plugin/portable-tools/sources.mjs';
import { PortableService } from '../../plugin/portable-tools/service.mjs';
import { commandReport } from '../../plugin/portable-tools/command-diagnosis.mjs';
import { adaptPiSession } from '../../analyzers/pi-adapter.mjs';

const dir = await mkdtemp(join(tmpdir(), 'trajectory-claude-'));
try {
  const file = join(dir, 'session.jsonl');
  const base = { sessionId: 'test', timestamp: '2026-01-01T00:00:00Z', cwd: dir };
  const rows = [
    { ...base, type: 'user', message: { content: 'inspect' } },
    { ...base, uuid: 'a1', type: 'assistant', message: { id: 'm1', usage: { input_tokens: 7, cache_read_input_tokens: 8 }, content: [{ type: 'tool_use', id: 'c1', name: 'Read', input: { file_path: 'a.txt', signature: 'literal' } }] } },
    { ...base, uuid: 'u2', type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'long'.repeat(10000) }] } },
    { ...base, uuid: 'a2', type: 'assistant', message: { id: 'm1', usage: { input_tokens: null, output_tokens: 3, cache_creation_input_tokens: 2 }, content: [{ type: 'tool_use', id: 'c1', name: 'Read', input: { file_path: 'a.txt', signature: 'literal' } }, { type: 'text', text: 'done' }] } },
  ];
  await writeFile(file, rows.map(JSON.stringify).join('\n') + '\n');
  const native = await readClaudeTranscript(file), data = finalizeClaudeDataset(datasetFromNative('pi', projectClaudeTranscript(native)), native);
  assert.equal(data.host, 'claude'); assert.equal(data.session, 'test');
  assert.equal(data.payload.sessions[0].totals.calls, 1);
  assert.equal(data.payload.sessions[0].turns[0].steps[0].calls[0].status, 'returned');
  assert.equal(data.payload.sessions[0].turns[0].steps[0].calls[0].measure.lines, 1);
  const call = data.records.find(r => r.kind === 'call'), result = data.records.find(r => r.kind === 'result');
  assert.equal(call.name, 'Read'); assert.deepEqual(call.arguments, { file_path: 'a.txt', signature: 'literal' });
  assert.equal(call.native.uuid, 'a1'); assert.equal(call.native.line, 2); assert.equal(result.body.content.length, 40000);
  const service = new PortableService({ load: async () => data });
  let offset = 0, reconstructed = '';
  do {
    const part = await service.call('trajectory_read', { seq: call.seq, field: 'result', offset, maxChars: 10000 });
    reconstructed += part.text; offset = part.nextRead?.offset ?? null;
  } while (offset !== null);
  assert.equal(JSON.parse(reconstructed).content, 'long'.repeat(10000));
  const errors = await service.call('trajectory_inspect', { view: 'io', outcome: 'error' });
  assert.equal(errors.summary.calls, 0);
  assert.equal(errors.summary.toolOutcomes.returned, 1);
  service.dispose();
  assert.deepEqual(data.payload.context.usage.map(x => x.usage), [{ input: 7, output: 3, cacheRead: 8, cacheWrite: 2 }]);
  const firstFingerprint = data.fingerprint;
  assert.deepEqual(data.payload.context.requests, []); assert.equal(data.payload.context.current, null);
  await assert.rejects(readClaudeTranscript(), /explicit transcript/);
  await writeFile(file, rows.map(JSON.stringify).join('\n') + '\n{"partial"');
  assert.equal((await readClaudeTranscript(file)).source.incompleteTail, true);
  const changed = await readClaudeTranscript(file);
  assert.notEqual(finalizeClaudeDataset(datasetFromNative('pi', projectClaudeTranscript(changed)), changed).fingerprint, firstFingerprint);
  await writeFile(file, [rows[0], { ...rows[1], sessionId: 'other' }].map(JSON.stringify).join('\n'));
  await assert.rejects(readClaudeTranscript(file), /exactly one session/);
  rows[2].message.content[0].is_error = true;
  await writeFile(file, rows.map(JSON.stringify).join('\n'));
  const failed = await readClaudeTranscript(file), errorData = finalizeClaudeDataset(datasetFromNative('pi', projectClaudeTranscript(failed)), failed);
  const episode = errorData.payload.sessions[0].overview.episodes[0];
  assert.equal(episode.condition, 'CLAUDE_TOOL_ERROR'); assert.equal(episode.source, 'claude-transcript'); assert.match(episode.id, /^claude-/);
  assert.deepEqual(episode.targets, ['a.txt']);

  const assistant = (uuid, content, usage, cwd = dir) => ({ ...base, cwd, uuid, type: 'assistant', message: { id: uuid, content, usage } });
  const use = (id, input) => ({ type: 'tool_use', id, name: 'Read', input });
  const returned = (id, is_error) => ({ ...base, type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error, content: id }] } });
  const ownCwd = join(dir, 'work');
  const completeInput = { file_path: 'a.txt', limit: 2 };
  const evalRows = [
    rows[0],
    returned('failed', false), // A result before its invocation cannot settle it.
    assistant('batch', [use('failed', completeInput), use('parallel', completeInput)], { input_tokens: 0, output_tokens: 5 }, ownCwd),
    returned('failed', true),
    returned('failed', false), // A duplicate must not replace the first paired result.
    returned('parallel', false),
    assistant('repeated-stream', [use('failed', completeInput)]),
    assistant('retry-record', [use('retry', { limit: 2, file_path: 'a.txt' }), use('incomplete'), use('pending', {})], { cache_read_input_tokens: 3, input_tokens: -1 }),
    returned('retry', false),
    returned('incomplete', true),
    assistant('hidden-only', [{ type: 'thinking', thinking: 'hidden' }], { output_tokens: 1 }),
  ];
  await writeFile(file, evalRows.map(JSON.stringify).join('\n'));
  const evalData = datasetFromNative('claude', await readClaudeTranscript(file));
  const evalSession = evalData.payload.sessions[0];
  const [evalTurn] = evalSession.turns;
  const [failedCall, parallelCall, retryCall, incompleteCall, pendingCall] = evalTurn.steps.flatMap(step => step.calls);
  assert.equal(evalData.payload.evidence.logId, evalData.logId);
  assert.equal(evalData.payload.evidence.unplacedAssistantUsageRecords, 1);
  assert.equal(evalTurn.native.line, 1);
  assert.equal(evalTurn.endObserved, false);
  assert.equal(evalTurn.reason.kind, 'unknown');
  assert.equal(evalTurn.steps[0].native.uuid, 'batch');
  assert.equal(evalTurn.steps.length, 2);
  assert.equal(evalSession.diagnostics.unmatchedResults, 1);
  assert.equal(evalSession.diagnostics.duplicateResults, 1);
  assert.equal(failedCall.status, 'error');
  assert.equal(failedCall.native.line, 3);
  assert.equal(failedCall.resultNative.line, 4);
  assert.equal(evalData.records.filter(row => row.kind === 'result' && row.native.callId === 'failed').length, 1);
  assert.ok(evalData.records.some(row => row.native.line === 2)); // Orphan remains available as raw evidence.
  assert.equal(failedCall.observedStart, null);
  assert.equal(failedCall.durationMs, null);
  assert.equal(parallelCall.native.line, failedCall.native.line);
  assert.equal(retryCall.signature, failedCall.signature);
  assert.deepEqual(evalSession.overview.episodes.map(row => row.pairs.map(pair => pair.successSeq)), [[retryCall.seq], []]);
  assert.equal(incompleteCall.signature, null);
  assert.equal(incompleteCall.args, null);
  assert.equal(pendingCall.status, 'unknown');
  assert.equal(pendingCall.resultNative, null);
  assert.ok(pendingCall.signature);
  assert.equal(pendingCall.attribution, undefined);
  assert.equal(evalData.payload.context.fileOperations.find(row => row.seq === failedCall.seq).path, join(ownCwd, 'a.txt'));
  const shellFile = join(dir, 'shell.jsonl');
  const bash = id => ({ type: 'tool_use', id, name: 'Bash', input: { command: 'git ls-remote local' } });
  const failure = id => ({ type: 'tool_result', tool_use_id: id, is_error: true, content: '' });
  const toolUseResult = { exitCode: 1, stderr: 'fatal: failed to connect to local' };
  await writeFile(shellFile, [rows[0], assistant('shell', [bash('shell'), bash('parallel-a'), bash('parallel-b')]),
    { ...base, type: 'user', toolUseResult, message: { content: [failure('shell')] } },
    { ...base, type: 'user', toolUseResult, message: { content: [failure('parallel-a'), failure('parallel-b')] } },
  ].map(JSON.stringify).join('\n'));
  const shellData = datasetFromNative('claude', await readClaudeTranscript(shellFile));
  const [shellCall, ...parallelCalls] = shellData.payload.sessions[0].turns[0].steps[0].calls;
  assert.equal(shellCall.error.code, 'CLAUDE_TOOL_ERROR');
  assert.equal(shellCall.attribution.code, 'COMMAND_CONNECTION_FAILED');
  assert.equal(shellCall.attribution.basis, 'native-stderr');
  assert.deepEqual(shellData.records.find(record => record.seq === shellCall.resultSeq).body.toolUseResult, toolUseResult);
  assert.ok(parallelCalls.every(call => call.attribution.basis === 'no-output' && call.attribution.exitCode === null));
  const shellReport = await commandReport(shellData, { seqs: [shellCall.seq] });
  assert.equal(shellReport.rows[0].exitCode, 1);
  assert.equal(shellReport.rows[0].attribution.code, 'COMMAND_CONNECTION_FAILED');
  assert.deepEqual(evalData.payload.context.usage.map(row => row.usage), [
    { input: 0, output: 5, cacheRead: null, cacheWrite: null },
    { input: null, output: null, cacheRead: 3, cacheWrite: null },
  ]);
  const editFile = join(dir, 'edit.jsonl');
  const edits = [
    { type: 'tool_use', id: 'edit', name: 'Edit', input: { file_path: 'a.txt', old_string: 'old', new_string: 'new\nextra', replace_all: true } },
    { type: 'tool_use', id: 'write', name: 'Write', input: { file_path: 'b.txt', content: 'a\nb\n' } },
    { type: 'tool_use', id: 'output', name: 'Bash', input: { command: 'echo output' } },
  ];
  await writeFile(editFile, [rows[0], assistant('edits', edits),
    { ...base, type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 'edit', is_error: true, content: 'denied' },
      { type: 'tool_result', tool_use_id: 'output', content: 'x'.repeat(20000) },
    ] } },
  ].map(JSON.stringify).join('\n'));
  const editData = datasetFromNative('claude', await readClaudeTranscript(editFile));
  const [editCall, writeCall, outputCall] = editData.payload.sessions[0].turns[0].steps[0].calls;
  assert.deepEqual(editCall.measure, { kind: 'change', added: 2, removed: 1, basis: 'replacement-input', state: 'attempted' });
  assert.equal(writeCall.measure.state, 'pending');
  assert.equal(writeCall.measure.added, 2);
  assert.equal(outputCall.measure.chars, 20000, 'Measure full recorded output before preview truncation');
  assert.equal(outputCall.result.omitted, 20000);
  const editNative = await readClaudeTranscript(editFile), editProjected = projectClaudeTranscript(editNative);
  const editPage = finalizeClaudeDataset({ session: editNative.sessionId, records: [], payload: adaptPiSession(editProjected) }, editNative, editProjected).payload;
  assert.deepEqual(editPage.context.callFacts[editCall.seq].preview,
    { before: 'old', after: 'new\nextra', partial: true });
  assert.equal(editPage.context.callFacts[writeCall.seq].title, '写入 b.txt');
  assert.equal(writeCall.durationMs, null);
  const diagnosticFile = join(dir, 'diagnostic.jsonl');
  await writeFile(diagnosticFile, [rows[0], assistant('compiler', [bash('compiler')]),
    { ...base, type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 'compiler', is_error: true, content: 'src/a.ts(9,3): error TS1005: Expected a closing brace.' },
    ] } },
  ].map(JSON.stringify).join('\n'));
  const diagnosticData = datasetFromNative('claude', await readClaudeTranscript(diagnosticFile));
  const [diagnosticCall] = diagnosticData.payload.sessions[0].turns[0].steps[0].calls;
  assert.equal(diagnosticCall.codeFrames[0].file, 'src/a.ts');
  assert.equal(diagnosticCall.codeFrames[0].line, 9);
  assert.equal(diagnosticCall.codeFrames[0].column, 3);
  assert.deepEqual(diagnosticCall.codeFrames[0].lines, [], 'External file locations never highlight an unrelated command');
  console.log('Claude transcript adapter checks passed');
} finally { await rm(dir, { recursive: true, force: true }); }
