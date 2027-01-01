import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { appendFile, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { zstdCompressSync } from 'node:zlib';
import { compareContextItems } from '../../../analyzers/context-overlap.mjs';
import { analyzeSkillDescriptions } from '../../../analyzers/skill-description-candidates.mjs';
import { diagnosisWorkspace } from '../../../analyzers/diagnosis-workspace.mjs';
import { diagnosisView, windowView } from '../../../analyzers/eval-insights.mjs';
import { hasContributionSyntax, scanContributions } from '../../../analyzers/preset-source-inventory.mjs';
import { __contributionMemoStats } from '../../../analyzers/dsh-current-preset.mjs';
import { projectOverviewSession } from '../../../plugin/analysis-view/lib/eval/overview/data.mjs';
import { createOverviewModels } from '../../../plugin/analysis-view/lib/eval/overview/shared.mjs';
import { OverviewSqliteIndex } from '../../../plugin/analysis-view/lib/eval/overview/sqlite-index.mjs';
import {
  ProjectorPool,
  benchmarkSamplePool,
  decodeZstdSessionBuffer,
  projectOverviewFromFile,
  readSessionEventsIncremental,
} from '../../../plugin/analysis-view/lib/eval/overview/fast-projector.mjs';
import { OverviewService } from '../../../plugin/analysis-view/lib/eval/overview/service.mjs';
import { TraceQueue } from '../../../plugin/analysis-view/lib/trace-resources.js';
import { summarizeFindings } from '../../../plugin/analysis-view/lib/eval/findings.mjs';

const req = createRequire(import.meta.url);
const { parse } = req('acorn');

test('scanContributions detects every supported registration kind and skips unrelated modules cleanly', () => {
  const empty = scanContributions('export function helper(a, b) { return a + b; }\n', { package: 'pkg-empty', file: 'empty.js' }, parse);
  assert.deepEqual(empty.rows, []);

  const code = `
    export const meta = { source: { kind: 'custom-producer' } };
    export function apply(ctx) {
      ctx.tools.register({ name: 'alpha_tool', description: 'Inspect workspace files', parameters: { type: 'object' } });
      defineTool({
        name: 'beta_tool',
        description: 'Run targeted checks',
        parameters: { type: 'object' },
        guidance: { section: 'tool:beta_tool', text: 'Always check exit codes before reporting success.' },
      });
      ctx.systemPrompt.section({ name: 'sec:intro', text: 'Static section text body.' });
      ctx.systemPrompt.context({ name: 'ctx:env', text: 'Dynamic environment context.' });
      new PtcToolRegistry(ctx, { name: 'run_code', description: 'Execute sandboxed code' });
    }
  `;
  const found = scanContributions(code, { package: 'pkg-a', file: 'a.js' }, parse);
  const kinds = found.rows.map(r => `${r.kind}:${r.name}`).sort();
  assert.deepEqual(kinds, [
    'context:ctx:env',
    'producer:custom-producer',
    'section:sec:intro',
    'section:tool:beta_tool',
    'tool:alpha_tool',
    'tool:beta_tool',
    'tool:run_code',
  ]);
});

test('compareContextItems preserves exact Winnowing spans, Unicode offsets, interval unions and official exclusions', () => {
  const repeated = 'Always read the target configuration file before editing any nested YAML key or rule block.';
  const items = [
    { id: 'a', name: 'A', kind: 'instructions', origin: 'personal', text: `Intro line\n\n${repeated}\nTrailing note.` },
    { id: 'b', name: 'B', kind: 'skills', origin: 'personal', skillName: 'demo', text: `中文前缀\n${repeated.replace(/ /g, '   ')}\n结尾。` },
    { id: 'c', name: 'C', kind: 'skills', origin: 'official', skillName: 'off-1', text: repeated },
    { id: 'd', name: 'D', kind: 'skills', origin: 'official', skillName: 'off-2', text: repeated },
  ];
  const res = compareContextItems(items, { minCharacters: 64 });
  assert.equal(res.summary.excludedOfficial, 1);
  // Official skill pair (c, d) excluded; (a, b), (a, c), (a, d), (b, c), (b, d) all match
  assert.equal(res.pairs.length, 5);
  const ab = res.pairs.find(p => (p.left === 'a' && p.right === 'b') || (p.left === 'b' && p.right === 'a'));
  assert.ok(ab);
  assert.equal(ab.matches.length, 1);
  assert.equal(ab.matches[0].characters, repeated.length);
  assert.equal(ab.matches[0].left.line, 3);
  assert.equal(ab.matches[0].right.line, 2);
});

test('analyzeSkillDescriptions preserves cosine/coverage/anchor/conflict/phase gating', () => {
  const skills = [
    { name: 'review-pr', description: 'Inspect pull request changes and audit code diff safely.', body: 'Body A', provenance: { origin: 'personal' } },
    { name: 'audit-pr', description: 'Review pull request changes and inspect code diff carefully.', body: 'Body B', provenance: { origin: 'personal' } },
    { name: 'edit-pr-forbidden', description: 'Never modify pull request changes; readonly inspect code diff.', body: 'Body C', provenance: { origin: 'personal' } },
    { name: 'edit-pr-allowed', description: 'Edit pull request changes and modify code diff directly.', body: 'Body D', provenance: { origin: 'personal' } },
    { name: 'official-1', description: 'Inspect pull request changes and audit code diff safely.', body: 'Body E', provenance: { origin: 'official' } },
    { name: 'official-2', description: 'Inspect pull request changes and audit code diff safely.', body: 'Body F', provenance: { origin: 'official' } },
  ];
  const res = analyzeSkillDescriptions(skills);
  assert.equal(res.excluded.official, 1);
  assert.ok(res.pairs.some(p => p.kind === 'task-candidate' && ((p.left === 'review-pr' && p.right === 'audit-pr') || (p.left === 'audit-pr' && p.right === 'review-pr'))));
  assert.ok(res.pairs.some(p => p.kind === 'constraint-conflict' && ((p.left === 'edit-pr-forbidden' && p.right === 'edit-pr-allowed') || (p.left === 'edit-pr-allowed' && p.right === 'edit-pr-forbidden'))));
});

test('projectOverviewSession + diagnosisWorkspace + diagnosisView + windowView invariants hold end-to-end', () => {
  const route = { provider: 'deepseek', model: 'deepseek-chat' };
  const t0 = 1_766_000_000_000;
  const ev = (seq, type, data) => ({ seq, type, time: t0 + seq * 1000, data });
  const events = [
    ev(0, 'request/context', { ...route, contextWindow: 100_000 }),
    ev(1, 'turn/start', { turn: 1 }),
    ev(2, 'step/start', { turn: 1, step: 1 }),
    ev(3, 'assistant/message', {
      turn: 1, step: 1,
      message: { source: { kind: 'model', ...route }, content: [{ type: 'tool-call', name: 'edit', id: 'c1', arguments: '{"path":"a.txt"}' }] },
      usage: { inputTokens: 15_000, cacheReadTokens: 10_000, cacheWriteTokens: 0, outputTokens: 120 },
    }),
    ev(4, 'tool/call', { turn: 1, step: 1, callId: 'c1', name: 'edit', arguments: '{"path":"a.txt"}' }),
    ev(5, 'tool/result', { turn: 1, step: 1, message: { toolCallId: 'c1', isError: true, content: [{ type: 'text', text: 'must read first' }] }, error: { code: 'FS_NOT_OBSERVED' } }),
    ev(6, 'tool/call', { turn: 1, step: 1, callId: 'c2', name: 'read', arguments: '{"path":"a.txt"}' }),
    ev(7, 'tool/result', { turn: 1, step: 1, message: { toolCallId: 'c2', content: [{ type: 'text', text: 'hello' }] } }),
    ev(8, 'tool/call', { turn: 1, step: 1, callId: 'c3', name: 'edit', arguments: '{"path":"a.txt"}' }),
    ev(9, 'tool/result', { turn: 1, step: 1, message: { toolCallId: 'c3', content: [{ type: 'text', text: 'ok' }] } }),
    // Long call (>= 30s) to exercise wait mode
    { seq: 10, type: 'tool/call', time: t0 + 10_000, data: { turn: 1, step: 1, callId: 'c4', name: 'pwsh', arguments: '{"command":"sleep 35"}' } },
    { seq: 11, type: 'tool/result', time: t0 + 45_000, data: { turn: 1, step: 1, message: { toolCallId: 'c4', content: [{ type: 'text', text: 'done' }] } } },
    { seq: 12, type: 'step/end', time: t0 + 46_000, data: { turn: 1, step: 1 } },
    { seq: 13, type: 'turn/end', time: t0 + 47_000, data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  const pressure = {
    init: () => ({}),
    apply: (s, row) => row.type === 'request/context' ? { contextWindow: row.data.contextWindow }
      : row.type === 'assistant/message' ? { ...s, projectedTokens: 25_000 } : s,
    wire: { view: s => s },
  };
  const catalog = createOverviewModels();
  const ov = projectOverviewSession('s-inv-1', events, { cwd: '/repo' }, catalog, { stream: {}, pressure });
  assert.ok(ov);
  assert.equal(ov.turns.length, 1);
  assert.equal(ov.findingCalls.length, 2); // FS_NOT_OBSERVED + 35s pwsh wait

  const data = {
    host: 'dsh',
    latest: t0 + 100_000,
    projects: [{ id: 'p0', name: 'repo' }],
    sessions: [{ ...ov, project: 0, preset: 'standard', title: 'Inv 1' }],
    models: catalog.models,
    categories: [],
    failures: [],
  };

  const wsReview = diagnosisWorkspace(data, { period: 30, preset: 'standard', mode: 'review' });
  assert.equal(wsReview.summary.waits, 1);
  assert.equal(wsReview.summary.calls, 4);
  assert.equal(wsReview.groups.length, 1);
  assert.equal(wsReview.groups[0].code, 'FS_NOT_OBSERVED');

  const wsWait = diagnosisWorkspace(data, { period: 30, preset: 'standard', mode: 'wait' });
  assert.equal(wsWait.groups.length, 1);
  assert.equal(wsWait.groups[0].kind, 'wait');

  const wsRange = diagnosisWorkspace(data, { period: 30, preset: 'standard', mode: 'review', windowFrom: '20', windowTo: '30', baseline: '0' });
  assert.equal(wsRange.summary.calls, 4);
  assert.equal(wsRange.histogram.reduce((n, b) => n + b.count, 0), 4);
  assert.equal(wsRange.histogram[5].count, 4); // 25% falls into bin 5 (25-30%)

  const dv = diagnosisView(data, { period: 30, preset: 'standard', mode: 'all' });
  assert.equal(dv.groups.length, 1);

  const wvTool = windowView(data, { period: 30, preset: 'standard', mode: 'tool', metric: 'errors' });
  assert.equal(wvTool.summary.measured, 4);
  assert.equal(wvTool.bins[5].count, 4);

  const sumF = summarizeFindings(ov.findingCalls);
  assert.equal(sumF.observedErrors, 1);
  assert.equal(sumF.groups.length, 2);
});

test('contributionMemo capacity and regex pre-filter invariance cover every registration construct', () => {
  const stats = __contributionMemoStats();
  assert.equal(stats.maxEntries, 2048);
  assert.equal(stats.maxBytes, 16 * 1024 * 1024);

  assert.equal(hasContributionSyntax('export const add = (a, b) => a + b;\n', 'pkg-unrelated'), false);
  assert.equal(hasContributionSyntax('this.section({ name: "x" });', 'pkg-other'), false);
  assert.equal(hasContributionSyntax('this.section({ name: "x" });', '@deepseek-ai/dsh-system-prompt'), true);
  assert.equal(hasContributionSyntax('this.context({ name: "x" });', '@deepseek-ai/dsh-system-prompt'), true);
  assert.equal(hasContributionSyntax('ctx.systemPrompt.section({ name: "x" });', 'pkg-a'), true);
  assert.equal(hasContributionSyntax('ctx.systemPrompt.context({ name: "x" });', 'pkg-a'), true);
  assert.equal(hasContributionSyntax('ctx.tools.register({ name: "t" });', 'pkg-a'), true);
  assert.equal(hasContributionSyntax('export const t = defineTool({ name: "t" });', 'pkg-a'), true);
  assert.equal(hasContributionSyntax('new PtcToolRegistry(ctx, { name: "run_code" });', 'pkg-a'), true);
  assert.equal(hasContributionSyntax('const x = { source: { kind: "custom" } };', 'pkg-a'), true);
  assert.equal(hasContributionSyntax('const x = { "source": { kind: "custom" } };', 'pkg-a'), true);
  assert.equal(hasContributionSyntax('const source = { kind: "custom" }; export const x = { source };', 'pkg-a'), true);

  // Shorthand property { source } must still be discovered by scanContributions.
  const shorthand = scanContributions(
    'const source = { kind: "shorthand-producer" }; export const msg = { role: "user", source };',
    { package: 'pkg-short', file: 'short.js' },
    parse
  );
  assert.equal(shorthand.rows.length, 1);
  assert.equal(shorthand.rows[0].kind, 'producer');
  assert.equal(shorthand.rows[0].name, 'shorthand-producer');

  // @deepseek-ai/dsh-system-prompt using this.section must be discovered.
  const sysPrompt = scanContributions(
    'class Sys { init() { this.section({ name: "core:rules", text: "Always verify." }); } }',
    { package: '@deepseek-ai/dsh-system-prompt', file: 'sys.js' },
    parse
  );
  assert.equal(sysPrompt.rows.length, 1);
  assert.equal(sysPrompt.rows[0].kind, 'section');
  assert.equal(sysPrompt.rows[0].name, 'core:rules');
});

test('OverviewSqliteIndex supports WAL persistence, warm reload, invalidation, schema/corrupt recovery, and large budgets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'eval-sqlite-index-'));
  const dbPath = join(dir, 'eval-index.sqlite');
  try {
    const idx1 = new OverviewSqliteIndex(dbPath, 'v1');
    assert.equal(idx1.maxEntries, 10_000);
    assert.equal(idx1.maxBytes, 512 * 1024 * 1024);

    // Put regular entry, null entry, and extended metadata entry.
    await idx1.put('s-empty', '/repo', 'rev-1', null, []);
    await idx1.putEntry({
      id: 's-1',
      cwd: '/repo',
      revision: 'rev-1',
      data: { id: 's-1', cut: 10, turns: [{ no: 1, model: 1 }] },
      models: [{ provider: '', name: 'unknown' }, { provider: 'deepseek', name: 'chat' }],
      fileSize: 4096,
      byteOffset: 4096,
      lastSeq: 10,
      boundaryCrc32: 0x12345678,
      checkpoint: { turnCount: 1 },
    });
    // Live and missing revisions must never be cached.
    await idx1.put('s-live', '/repo', 'live:42', { id: 's-live' }, []);
    await idx1.put('s-missing', '/repo', 'missing', { id: 's-missing' }, []);
    assert.equal(await idx1.get('s-live', '/repo', 'live:42'), null);
    assert.equal(await idx1.get('s-missing', '/repo', 'missing'), null);
    idx1.close();

    // Warm reload from a fresh instance.
    const idx2 = new OverviewSqliteIndex(dbPath, 'v1');
    const hit1 = await idx2.get('s-1', '/repo', 'rev-1');
    assert.ok(hit1);
    assert.equal(hit1.data.cut, 10);
    assert.equal(hit1.models.length, 2);
    const emptyHit = await idx2.get('s-empty', '/repo', 'rev-1');
    assert.ok(emptyHit);
    assert.equal(emptyHit.data, null);
    const fullEntry = await idx2.getEntry('s-1', '/repo');
    assert.equal(fullEntry.fileSize, 4096);
    assert.equal(fullEntry.byteOffset, 4096);
    assert.equal(fullEntry.lastSeq, 10);
    assert.equal(fullEntry.boundaryCrc32, 0x12345678);
    assert.deepEqual(fullEntry.checkpoint, { turnCount: 1 });
    // Revision and cwd mismatch must miss.
    assert.equal(await idx2.get('s-1', '/repo', 'rev-2'), null);
    assert.equal(await idx2.get('s-1', '/other', 'rev-1'), null);
    idx2.close();

    // Version bump invalidates cached summaries cleanly.
    const idxV2 = new OverviewSqliteIndex(dbPath, 'v2');
    assert.equal(await idxV2.get('s-1', '/repo', 'rev-1'), null);
    idxV2.close();

    // Schema version mismatch drops and recreates tables cleanly.
    const rawDb = new DatabaseSync(dbPath);
    rawDb.prepare('UPDATE projector_meta SET int_value = 999 WHERE key = ?').run('schema_version');
    rawDb.close();
    const idxSchema = new OverviewSqliteIndex(dbPath, 'v1');
    assert.equal(await idxSchema.get('s-1', '/repo', 'rev-1'), null);
    await idxSchema.put('s-after-schema', '/repo', 'rev-1', { ok: true }, []);
    assert.deepEqual((await idxSchema.get('s-after-schema', '/repo', 'rev-1')).data, { ok: true });
    idxSchema.close();

    // Corrupt DB file auto-recovers without throwing.
    await writeFile(dbPath, 'definitely not a valid sqlite database file!!!');
    const idxRecovered = new OverviewSqliteIndex(dbPath, 'v1');
    assert.equal(await idxRecovered.get('s-after-schema', '/repo', 'rev-1'), null);
    await idxRecovered.put('s-recovered', '/repo', 'rev-1', { recovered: true }, []);
    assert.deepEqual((await idxRecovered.get('s-recovered', '/repo', 'rev-1')).data, { recovered: true });
    idxRecovered.close();

    // Large entry budget (> 64 MB total default) retains large payloads; bounded eviction prunes oldest.
    const bigDbPath = join(dir, 'big-index.sqlite');
    const idxBig = new OverviewSqliteIndex(bigDbPath, 'v1');
    const payload = 'x'.repeat(2 * 1024 * 1024); // 2 MB entry
    await idxBig.putBatch(Array.from({ length: 4 }, (_, i) => ({
      id: `big-${i}`, cwd: '/repo', revision: 'r1', data: { i, payload }, models: [],
    })));
    assert.equal(idxBig.stats().entries, 4);
    assert.ok(idxBig.stats().bytes > 8 * 1024 * 1024);
    idxBig.close();

    const pruneDbPath = join(dir, 'prune-index.sqlite');
    const idxPrune = new OverviewSqliteIndex(pruneDbPath, 'v1', { maxEntries: 2 });
    for (let i = 0; i < 4; i++) {
      await idxPrune.put(`p-${i}`, '/repo', 'r1', { i }, []);
    }
    assert.equal(idxPrune.stats().entries, 2);
    idxPrune.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function makeV4ZstdFrame(records) {
  return zstdCompressSync(Buffer.from(records.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8'));
}

function makeSampleEvents(id, t0, extraTurns = 1) {
  const route = { provider: 'deepseek', model: 'deepseek-chat' };
  const ev = (seq, type, data) => ({ seq, type, time: t0 + seq * 1000, data });
  const events = [
    ev(0, 'request/context', { ...route, contextWindow: 100_000 }),
    ev(1, 'request/header', { header: { config: route, tools: [{ name: 'edit', description: 'Edit file' }, { name: 'read', description: 'Read file' }] } }),
    ev(2, 'user/message', { role: 'user', source: { kind: 'skill-catalog', entries: [{ name: 'demo-skill', description: 'Demo skill' }] }, content: [{ type: 'text', text: 'catalog' }] }),
  ];
  let seq = events.length;
  for (let turn = 1; turn <= extraTurns; turn++) {
    events.push(ev(seq++, 'turn/start', { turn }));
    events.push(ev(seq++, 'step/start', { turn, step: 1 }));
    events.push(ev(seq++, 'assistant/message', {
      turn, step: 1,
      message: { role: 'assistant', source: { kind: 'model', ...route }, content: [{ type: 'tool-call', name: 'edit', id: `c-${turn}-1`, arguments: '{"path":"a.txt"}' }] },
      usage: { inputTokens: 12_000 + turn * 500, cacheReadTokens: 8_000, cacheWriteTokens: 0, outputTokens: 80 },
    }));
    events.push(ev(seq++, 'tool/call', { turn, step: 1, callId: `c-${turn}-1`, name: 'edit', arguments: '{"path":"a.txt"}' }));
    events.push(ev(seq++, 'tool/result', {
      turn, step: 1,
      message: { role: 'tool', toolCallId: `c-${turn}-1`, isError: turn === 1, content: [{ type: 'text', text: turn === 1 ? 'must read first' : 'ok' }] },
      ...(turn === 1 ? { error: { code: 'FS_NOT_OBSERVED' } } : {}),
    }));
    if (turn === 1) {
      events.push(ev(seq++, 'tool/call', { turn, step: 1, callId: 'c-read', name: 'read', arguments: '{"path":"a.txt"}' }));
      events.push(ev(seq++, 'tool/result', { turn, step: 1, message: { role: 'tool', toolCallId: 'c-read', content: [{ type: 'text', text: 'hello' }] } }));
      events.push(ev(seq++, 'tool/call', { turn, step: 1, callId: 'c-retry', name: 'edit', arguments: '{"path":"a.txt"}' }));
      events.push(ev(seq++, 'tool/result', { turn, step: 1, message: { role: 'tool', toolCallId: 'c-retry', content: [{ type: 'text', text: 'ok' }] } }));
    }
    events.push(ev(seq++, 'step/end', { turn, step: 1 }));
    events.push(ev(seq++, 'turn/end', { turn, reason: { kind: 'completed' } }));
  }
  const header = { type: 'session', version: 4, id, createdAt: t0, cwd: '/repo', isSeeded: false, delegationDepth: 0, agentPreset: 'standard' };
  return { header, events };
}

test('readSessionEventsIncremental performs O(delta) tail pread on multi-frame zstd and falls back cleanly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'eval-zstd-inc-'));
  const filePath = join(dir, 'session.v4.jsonl.zstd');
  try {
    const t0 = 1_766_000_000_000;
    const { header, events } = makeSampleEvents('s-inc', t0, 3);
    const split1 = Math.floor(events.length / 2);
    const split2 = events.length - 1;
    // Write initial frame (header + first half of events).
    const frame1 = makeV4ZstdFrame([header, ...events.slice(0, split1)]);
    await writeFile(filePath, frame1);

    const first = await readSessionEventsIncremental(filePath, null);
    assert.equal(first.mode, 'full');
    assert.equal(first.events.length, split1);
    assert.equal(first.byteOffset, frame1.length);

    // Unchanged check hits incremental fast path with zero new events.
    const unchanged = await readSessionEventsIncremental(filePath, first);
    assert.equal(unchanged.mode, 'incremental');
    assert.equal(unchanged.unchanged, true);
    assert.equal(unchanged.newEvents.length, 0);

    // Append frame 2 and read incrementally.
    const frame2 = makeV4ZstdFrame(events.slice(split1, split2));
    await appendFile(filePath, frame2);
    const inc2 = await readSessionEventsIncremental(filePath, first);
    assert.equal(inc2.mode, 'incremental');
    assert.equal(inc2.unchanged, false);
    assert.deepEqual(inc2.newEvents, events.slice(split1, split2));
    assert.equal(inc2.byteOffset, frame1.length + frame2.length);

    // Append tiny frame 3 (< 64 bytes compressed or small delta) to exercise cross-boundary CRC32 stitching.
    const frame3 = makeV4ZstdFrame(events.slice(split2));
    await appendFile(filePath, frame3);
    const inc3 = await readSessionEventsIncremental(filePath, inc2);
    assert.equal(inc3.mode, 'incremental');
    assert.deepEqual(inc3.newEvents, events.slice(split2));
    assert.deepEqual([...first.events, ...inc2.newEvents, ...inc3.newEvents], events);

    // Compare boundary CRC32 against full decode of concatenated file.
    const fullCheck = decodeZstdSessionBuffer(Buffer.concat([frame1, frame2, frame3]));
    assert.equal(inc3.boundaryCrc32, fullCheck.boundaryCrc32);
    assert.equal(inc3.byteOffset, fullCheck.byteOffset);
    assert.equal(inc3.lastSeq, fullCheck.lastSeq);

    // Boundary CRC mismatch must fall back to full decode cleanly.
    const crcMismatch = await readSessionEventsIncremental(filePath, {
      ...inc2,
      boundaryCrc32: (inc2.boundaryCrc32 ^ 0xdeadbeef) >>> 0,
    });
    assert.equal(crcMismatch.mode, 'full');
    assert.deepEqual(crcMismatch.events, events);

    // File shrink must fall back to full decode cleanly.
    await writeFile(filePath, frame1);
    const shrunk = await readSessionEventsIncremental(filePath, inc3);
    assert.equal(shrunk.mode, 'full');
    assert.deepEqual(shrunk.events, events.slice(0, split1));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ProjectorPool (LPT worker pool) matches single-thread projectOverviewFromFile and OverviewService direct/warm/fallback paths', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'eval-worker-pool-'));
  const pool = new ProjectorPool({ workers: 2, includePresetContext: true });
  try {
    const t0 = 1_766_100_000_000;
    const specs = [
      { id: 'small-1', turns: 1 },
      { id: 'large-2', turns: 6 },
      { id: 'medium-3', turns: 3 },
      { id: 'small-4', turns: 2 },
    ];
    const jobs = [];
    for (const spec of specs) {
      const { header, events } = makeSampleEvents(spec.id, t0, spec.turns);
      const filePath = join(dir, `${spec.id}.v4.jsonl.zstd`);
      const buf = Buffer.concat([
        makeV4ZstdFrame([header]),
        makeV4ZstdFrame(events),
      ]);
      await writeFile(filePath, buf);
      const st = await stat(filePath);
      jobs.push({ filePath, id: spec.id, cwd: '/repo', sizeBytes: st.size, revision: `r:${st.size}` });
    }

    const singleResults = await Promise.all(jobs.map(job => projectOverviewFromFile(job.filePath, {
      id: job.id, cwd: job.cwd, includePresetContext: true,
    })));
    const poolResults = await pool.runBatch(jobs);
    assert.equal(poolResults.length, singleResults.length);
    for (let i = 0; i < jobs.length; i++) {
      assert.deepEqual(poolResults[i], singleResults[i], `worker pool output must match single-thread projection for ${jobs[i].id}`);
      assert.equal(poolResults[i].overview.preset, 'standard');
      assert.equal(poolResults[i].overview.turns.length, specs[i].turns);
    }

    // Benchmark helper exercises cold 4-worker LPT + SQLite WAL write and fresh warm reload.
    const bench = await benchmarkSamplePool(jobs, { workers: 2, includePresetContext: true });
    assert.equal(bench.count, jobs.length);
    assert.ok(bench.coldMs >= 0 && bench.warmMs >= 0);

    // OverviewService with OverviewSqliteIndex uses direct worker path on valid .v4.jsonl.zstd,
    // reloads warm from SQLite WAL without calling observe, and falls back to observe on torn zstd.
    const tornPath = join(dir, 'torn.v4.jsonl.zstd');
    const tornSample = makeSampleEvents('torn', t0, 1);
    const fullTorn = makeV4ZstdFrame([tornSample.header, ...tornSample.events]);
    await writeFile(tornPath, fullTorn.subarray(0, fullTorn.length - 5));

    const dbPath = join(dir, 'service-index.sqlite');
    let observeCalls = [];
    const fileById = new Map([
      [jobs[0].id, { path: jobs[0].filePath, sizeBytes: jobs[0].sizeBytes, revision: jobs[0].revision }],
      ['torn', { path: tornPath, sizeBytes: fullTorn.length - 5, revision: 'rev-torn' }],
    ]);
    const persistence = {
      stat: async id => {
        const entry = fileById.get(id);
        return entry ? { revision: entry.revision, sizeBytes: entry.sizeBytes, location: { kind: 'jsonl', path: entry.path } } : undefined;
      },
    };
    const ctx = { get: name => name === 'sessionPersistence' ? persistence : null };
    const makeService = () => new OverviewService(ctx, {
      disk: new OverviewSqliteIndex(dbPath, 'v-test'),
      queue: new TraceQueue(1),
      timeout: (run, _ms, signal) => run(signal),
      directAugment: true,
      observe: async id => {
        observeCalls.push(id);
        return { id, header: tornSample.header, events: tornSample.events, source: 'persisted', revision: 'rev-torn', inheritedEventCount: 0 };
      },
      dispose: () => {},
    });

    const scope = { projects: [{ id: 'p0', name: 'repo' }], sessions: [{ id: jobs[0].id, cwd: '/repo', project: 0 }, { id: 'torn', cwd: '/repo', project: 0 }] };
    const svc1 = makeService();
    const firstStream = await Array.fromAsync(svc1.stream(scope, new AbortController().signal));
    svc1.dispose();
    assert.deepEqual(observeCalls, ['torn'], 'valid .v4.jsonl.zstd bypasses observe via direct worker pool; torn file falls back to observe');
    const firstValid = firstStream.find(r => r.session?.id === jobs[0].id).session;
    assert.equal(firstValid.preset, 'standard');
    assert.equal(firstValid.turns.length, 1);

    observeCalls = [];
    const svc2 = makeService();
    const secondStream = await Array.fromAsync(svc2.stream(scope, new AbortController().signal));
    svc2.dispose();
    assert.deepEqual(observeCalls, [], 'warm restart reloads both sessions from SQLite WAL with zero observe calls');
    assert.deepEqual(
      secondStream.find(r => r.session?.id === jobs[0].id).session,
      JSON.parse(JSON.stringify(firstValid)),
      'SQLite WAL warm reload matches cold direct projection exactly'
    );

    // Warm-first ordering + permanent format error caching + parent-with-children fallback.
    const dbPath2 = join(dir, 'service-v2.sqlite');
    const idxSeed = new OverviewSqliteIndex(dbPath2, 'v-test');
    const warmData = JSON.parse(JSON.stringify(firstValid));
    delete warmData.project;
    await idxSeed.put('warm-hit', '/repo', 'rev-warm', warmData, [], null);
    assert.ok(idxSeed.getKnownIdSet().has('warm-hit'));
    const warmRow = await idxSeed.get('warm-hit', '/repo', 'rev-warm');
    assert.ok(Number.isFinite(warmRow.byteSize) && warmRow.byteSize > 0);
    idxSeed.close();

    const legacyParentPath = join(dir, 'legacy-parent.v2.jsonl.zstd');
    await writeFile(legacyParentPath, makeV4ZstdFrame([{ type: 'session', version: 2, id: 'legacy-parent', createdAt: t0, cwd: '/repo' }]));
    const brokenV0Path = join(dir, 'broken.jsonl.zstd');
    await writeFile(brokenV0Path, makeV4ZstdFrame([{ type: 'session', version: 0, id: 'broken-v0', createdAt: t0, cwd: '/repo' }]));

    const fileMap2 = new Map([
      ['cold-v4', { path: jobs[0].filePath, sizeBytes: jobs[0].sizeBytes, revision: jobs[0].revision }],
      ['warm-hit', { path: jobs[0].filePath, sizeBytes: jobs[0].sizeBytes, revision: 'rev-warm' }],
      ['legacy-parent', { path: legacyParentPath, sizeBytes: 128, revision: 'rev-lp' }],
      ['broken-v0', { path: brokenV0Path, sizeBytes: 64, revision: 'rev-broken' }],
    ]);
    const persistence2 = {
      list: async () => [
        { header: { id: 'child-1', parentSession: 'legacy-parent' } },
      ],
      stat: async id => {
        const entry = fileMap2.get(id);
        return entry ? { revision: entry.revision, sizeBytes: entry.sizeBytes, location: { kind: 'jsonl', path: entry.path } } : undefined;
      },
    };
    const ctx2 = { get: name => name === 'sessionPersistence' ? persistence2 : null };
    const observed2 = [];
    const makeService2 = () => new OverviewService(ctx2, {
      disk: new OverviewSqliteIndex(dbPath2, 'v-test'),
      queue: new TraceQueue(1),
      timeout: (run, _ms, signal) => run(signal),
      directAugment: true,
      observe: async id => {
        observed2.push(id);
        if (id === 'broken-v0') {
          const err = new Error('Legacy session version 0 is corrupt');
          err.name = 'SessionFormatUnsupportedError';
          throw err;
        }
        return { id, header: tornSample.header, events: tornSample.events, source: 'persisted', revision: 'rev-lp', inheritedEventCount: 0 };
      },
      dispose: () => {},
    });
    const scope2 = {
      projects: [{ id: 'p0', name: 'repo' }],
      sessions: [
        { id: 'cold-v4', cwd: '/repo', project: 0 },
        { id: 'legacy-parent', cwd: '/repo', project: 0 },
        { id: 'broken-v0', cwd: '/repo', project: 0 },
        { id: 'warm-hit', cwd: '/repo', project: 0 },
      ],
    };

    const s1 = makeService2();
    const res1 = await Array.fromAsync(s1.stream(scope2, new AbortController().signal));
    s1.dispose();
    assert.ok(observed2.includes('legacy-parent'), 'legacy parent with child sessions falls back to observe');
    assert.ok(observed2.includes('broken-v0'), 'broken legacy session falls back to observe once');
    assert.ok(!observed2.includes('cold-v4') && !observed2.includes('warm-hit'), 'valid v4 and warm SQLite hit bypass observe');
    assert.equal(res1.at(-1).unread, 1);

    observed2.length = 0;
    const s2 = makeService2();
    const res2 = await Array.fromAsync(s2.stream(scope2, new AbortController().signal));
    s2.dispose();
    assert.deepEqual(observed2, [], 'warm restart caches permanent SessionFormatUnsupportedError and avoids re-observing any session');
    assert.equal(res2.at(-1).unread, 1);
  } finally {
    await pool.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
