import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { skillContents, directlyInvokedScripts, replaySkillEvidence } from '../../analyzers/dsh-skill-evidence.mjs';

const content = skillContents('<skill_instructions>Use `read` for evidence. Mentioning readline is not read.\npython scripts/check.py input\nnode scripts/report.mjs\n</skill_instructions>', ['read', 'readline', 'edit']);
assert.deepEqual(content.tools.map(t => t.name), ['read']);
assert.deepEqual(content.scripts.map(s => s.path), ['scripts/check.py', 'scripts/report.mjs']);
assert.deepEqual(directlyInvokedScripts('echo "python scripts/check.py"'), [], 'quoted prose is not command execution');
assert.deepEqual(directlyInvokedScripts('rg "node scripts/report.mjs" README.md'), [], 'searching a command is not execution');
assert.deepEqual(directlyInvokedScripts('python scripts/check.py; node scripts/report.mjs'), ['scripts/check.py', 'scripts/report.mjs']);
if (existsSync('.dsh/layout-review/actor-data.json')) {
  const analysis = JSON.parse(readFileSync('.dsh/layout-review/actor-data.json', 'utf8')).skillAnalysis;
  assert.equal(analysis.source, '@deepseek-ai/dsh-session/surface');
  assert.equal(analysis.records.length, 3);
  for (const record of analysis.records) {
    assert.equal(record.intervals.length, 1);
    assert.equal(record.intervals[0].fromSeq, record.resultSeq);
    assert.equal(record.intervals[0].toSeq, 5039, 'canonical replacement removes the body, not merely a compaction-start marker');
    assert.equal(record.intervals[0].endReason, 'surface-replaced');
    assert.ok(record.intervals[0].requests > 0);
    assert.equal(record.matches.length, 0, 'scope must not invent generic tool ownership or use');
  }
  assert.equal(analysis.records.find(r => r.name === 'plugin-compat').scripts.length, 2);
  assert.equal(analysis.records.find(r => r.name === 'agent-experience').mentions[0].turn, 3);
}

// DSH 0.4 foldSurface + deriveEventMessage + image/offload projections
const [sessionMod, storeMod, catalogMod, llmMod] = await Promise.all([
  import('@deepseek-ai/dsh-session'),
  import('@deepseek-ai/dsh-session-store'),
  import('@deepseek-ai/dsh-session-format-catalog/message-projections'),
  import('@deepseek-ai/dsh-llm'),
]);
const v4SkillEvents = [
  { seq: 0, time: 1000, type: 'request/header', data: { turn: 1, step: 1, header: { config: { provider: 'deepseek', model: 'deepseek-v4-pro' }, tools: [{ name: 'read', description: 'read', parameters: { type: 'object', properties: {} } }] } } },
  { seq: 1, time: 1001, type: 'user/message', surfaceOp: 'append', data: llmMod.createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'pic' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }] }) },
  { seq: 2, time: 1002, type: 'tool/result', surfaceOp: 'append', data: { turn: 1, step: 1, message: llmMod.createToolResultMessage({ callId: 's1', content: [{ type: 'text', text: '<skill_instructions>Use `read` carefully.</skill_instructions>' }], isError: false }) } },
  { seq: 3, time: 1003, type: 'image/offload', data: { targets: [{ seq: 1, imageIndexes: [0] }] } },
  { seq: 4, time: 1004, type: 'request/header', data: { turn: 1, step: 2, header: { config: { provider: 'deepseek', model: 'deepseek-v4-pro' }, tools: [{ name: 'read', description: 'read', parameters: { type: 'object', properties: {} } }] } } },
  { seq: 5, time: 1005, type: 'user/message', surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 }, sourceEventSeqs: [1, 2], data: llmMod.createUserMessage({ source: { kind: 'compact-checkpoint', compactionId: 'c1' }, content: [{ type: 'text', text: 'compacted' }] }) },
];
const v4Skill = replaySkillEvidence(v4SkillEvents, [{ id: 'skill:2', name: 'demo', seq: 2, resultSeq: 2, turn: 1 }], [0, 4], {
  foldSurface: storeMod.foldSurface,
  deriveEventMessage: sessionMod.deriveEventMessage,
  projections: catalogMod.currentSessionMessageProjections,
});
assert.equal(v4Skill.source, '@deepseek-ai/dsh-session-store');
assert.equal(v4Skill.records.length, 1);
assert.equal(v4Skill.records[0].intervals.length, 1);
assert.equal(v4Skill.records[0].intervals[0].fromSeq, 2);
assert.equal(v4Skill.records[0].intervals[0].toSeq, 5);
assert.equal(v4Skill.records[0].intervals[0].endReason, 'surface-replaced');
assert.equal(v4Skill.records[0].intervals[0].requests, 1);
console.log('PASS native retained-body boundaries, historical skill content, literal tool references and executable script positions; no temporal-to-causal attribution');
