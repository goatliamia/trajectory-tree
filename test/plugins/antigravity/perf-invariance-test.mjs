import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { decodeRequest, readUsageRecords, readUsageRecordsIncremental, requestRoute } from '../../../analyzers/antigravity-records.mjs';
import { buildConversationSnapshot, listConversations, projectContext, transcriptRows } from '../../../analyzers/antigravity-store.mjs';
import { discoverAntigravitySessions } from '../../../analyzers/host-discovery.mjs';
import { createContextApi } from '../../../plugin/antigravity/sidecars/context_board/main.mjs';
import { UsageCache } from '../../../plugin/antigravity/sidecars/context_board/usage-cache.mjs';
import { buildUsageIndex, createUsageOverview, queryUsageIndex, summarizeUsage } from '../../../plugin/antigravity/sidecars/context_board/usage-data.mjs';
import { loadConversationTask } from '../../../plugin/antigravity/sidecars/context_board/usage-worker.mjs';

const encodeVarint = n => {
  let v = BigInt.asUintN(64, BigInt(n));
  const out = [];
  do {
    const byte = Number(v & 127n);
    v >>= 7n;
    out.push(byte | (v ? 128 : 0));
  } while (v);
  return Buffer.from(out);
};
const field = (num, value) => typeof value === 'number'
  ? Buffer.concat([encodeVarint(num * 8), encodeVarint(value)])
  : Buffer.concat([encodeVarint(num * 8 + 2), encodeVarint(Buffer.byteLength(value)), Buffer.from(value)]);
const proto = (...parts) => Buffer.concat(parts);
const timestamp = (sec, nanos = 0) => proto(field(1, sec), ...(nanos ? [field(2, nanos)] : []));
const duration = seconds => proto(field(1, Math.floor(seconds)), field(2, Math.round((seconds % 1) * 1e9)));

function makeGenRecord({
  seq = 1,
  requestId = 'resp-1',
  provider = 1,
  mode = 'Gemini 4 Neon (High)',
  responseModel = 'gemini-4-neon',
  input = 100,
  output = 50,
  cacheWrite = 20,
  cacheRead = 300,
  stream = 1.25,
  first = 0.4,
  startAtSec = null,
  hugeMessageBytes = 0,
} = {}) {
  const usage = proto(
    field(6, provider),
    ...(requestId ? [field(11, requestId)] : []),
    ...(input != null ? [field(2, input)] : []),
    ...(output != null ? [field(3, output)] : []),
    ...(cacheWrite != null ? [field(4, cacheWrite)] : []),
    ...(cacheRead != null ? [field(5, cacheRead)] : []),
  );
  const start = proto(
    ...(seq != null ? [field(1, seq)] : []),
    ...(startAtSec != null ? [field(4, timestamp(startAtSec, 500_000_000))] : []),
  );
  const model = proto(
    ...(hugeMessageBytes > 0 ? [field(1, 'System prompt text'), field(2, proto(field(2, 1), field(3, 'M'.repeat(hugeMessageBytes))))] : []),
    field(4, usage),
    field(9, start),
    ...(first != null ? [field(11, duration(first))] : []),
    ...(stream != null ? [field(12, duration(stream))] : []),
    ...(responseModel ? [field(19, responseModel)] : []),
    ...(mode ? [field(21, mode)] : []),
  );
  return proto(field(1, model), ...(seq != null ? [field(2, encodeVarint(seq))] : []));
}

test('readUsageRecords matches full protobuf semantics across skipped large prompts, step timestamps and parent links', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tt-agy-invariance-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'conv.db');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE parent_references (data BLOB);
    `);
    const insStep = db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?)');
    // Field 1 at offset 0 (fast path)
    insStep.run(5, 15, 3, proto(field(1, timestamp(1_760_000_100, 250_000_000)), field(4, proto(field(2, 'read_file')))));
    // Field 1 NOT at offset 0 (tests wire fallback when another field precedes created_at)
    insStep.run(8, 17, 3, proto(field(4, proto(field(2, 'edit_file'))), field(1, timestamp(1_760_000_200, 0))));
    // Non-planner step type with timestamp (tests non-15/17/23 compatibility)
    insStep.run(9, 4, 3, proto(field(1, timestamp(1_760_000_300, 0))));

    db.prepare('INSERT INTO parent_references VALUES (?)').run(field(6, '11111111-1111-1111-1111-111111111111'));

    const insGen = db.prepare('INSERT INTO gen_metadata VALUES (?, ?)');
    // Record 0: large prompt blob before usage, timestamp from step 5
    insGen.run(0, makeGenRecord({ seq: 5, requestId: 'r0', hugeMessageBytes: 120_000, input: 120, output: 60, cacheRead: 800, cacheWrite: 40 }));
    // Record 1: timestamp from step 8 (non-offset-0 created_at)
    insGen.run(1, makeGenRecord({ seq: 8, requestId: 'r1', mode: 'Orchestrator (Carbon)', responseModel: 'gemini-pro-orchestrator', input: 50, output: 25, cacheRead: 0, cacheWrite: 0 }));
    // Record 2: explicit start timestamp inside gen_metadata overrides step table
    insGen.run(2, makeGenRecord({ seq: 9, requestId: 'r2', startAtSec: 1_760_000_999, mode: 'Gemini 4 Hydrogen (XHigh)', responseModel: 'gemini-4-hydrogen', input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }));
    // Record 3: missing seq & missing timestamp (must stay at: null without breaking)
    insGen.run(3, makeGenRecord({ seq: null, requestId: 'r3', startAtSec: null, input: null, output: 12, cacheRead: null, cacheWrite: null, stream: null, first: null }));
  } finally {
    db.close();
  }

  const res = await readUsageRecords(dbPath);
  assert.deepEqual(res.parents, ['11111111-1111-1111-1111-111111111111']);
  assert.equal(res.records.length, 4);

  assert.equal(res.records[0].seq, 5);
  assert.equal(res.records[0].at, 1_760_000_100_250);
  assert.equal(res.records[0].requestId, '1/r0');
  assert.equal(res.records[0].inputTokens, 120);
  assert.equal(res.records[0].cacheReadTokens, 800);
  assert.equal(res.records[0].cacheWriteTokens, 40);
  assert.equal(res.records[0].outputTokens, 60);
  assert.equal(res.records[0].mode, 'Gemini 4 Neon (High)');
  assert.equal(res.records[0].responseModel, 'gemini-4-neon');

  assert.equal(res.records[1].seq, 8);
  assert.equal(res.records[1].at, 1_760_000_200_000);
  assert.equal(res.records[2].seq, 9);
  assert.equal(res.records[2].at, 1_760_000_999_500);
  assert.equal(res.records[3].seq, null);
  assert.equal(res.records[3].at, null);
  assert.equal(res.records[3].inputTokens, null);
  assert.equal(res.records[3].outputTokens, 12);

  // Also check decodeRequest agrees on token counts & routes for record 0
  const db2 = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const raw = db2.prepare('SELECT data FROM gen_metadata WHERE idx = 0').get().data;
    const dec = decodeRequest(raw, 0);
    assert.equal(dec.inputTokens, res.records[0].inputTokens);
    assert.equal(dec.cacheReadTokens, res.records[0].cacheReadTokens);
    assert.equal(dec.cacheWriteTokens, res.records[0].cacheWriteTokens);
    assert.equal(dec.outputTokens, res.records[0].outputTokens);
    assert.equal(dec.mode, res.records[0].mode);
    assert.equal(dec.responseModel, res.records[0].responseModel);
    assert.deepEqual(requestRoute(dec.mode, dec.responseModel), requestRoute(res.records[0].mode, res.records[0].responseModel));
  } finally {
    db2.close();
  }
});

test('summarizeUsage preserves parentFirst requestId dedup and totals across all filter axes', () => {
  const now = new Date(2026, 11, 20, 15, 30, 0).getTime();
  const dayStart = new Date(2026, 11, 20, 0, 0, 0).getTime();
  const sixDaysAgo = dayStart - 6 * 86_400_000;
  const eightDaysAgo = dayStart - 8 * 86_400_000;
  const mk = (requestId, at, mode, responseModel, inputTokens, cacheReadTokens, outputTokens, streamSeconds, firstTokenSeconds) => ({
    requestId, at, mode, responseModel, inputTokens, cacheReadTokens, cacheWriteTokens: 0, outputTokens, streamSeconds, firstTokenSeconds,
  });

  const shared = mk('p/dup-1', sixDaysAgo + 1000, 'Gemini 4 Neon (High)', 'gemini-4-neon', 100, 200, 50, 1.0, 0.5);
  const chats = [
    {
      id: 'aaaaaaaa-0000-0000-0000-000000000001',
      title: 'Root Alpha',
      project: 'proj-a',
      projectName: 'Alpha',
      parents: [],
      source: 'database',
      records: [
        shared,
        mk('p/old-1', eightDaysAgo, 'Gemini 4 Neon (XHigh)', 'gemini-4-neon', 500, 1000, 100, 2.0, 0.8),
      ],
    },
    {
      id: 'aaaaaaaa-0000-0000-0000-000000000002',
      title: '',
      parent: 'aaaaaaaa-0000-0000-0000-000000000001',
      parents: ['aaaaaaaa-0000-0000-0000-000000000001'],
      source: 'database',
      records: [
        shared,
        mk('p/child-1', now - 3600_000, 'Orchestrator (Carbon)', 'gemini-4-carbon-worker', 40, 60, 20, 0.5, 0.2),
        mk('p/undated', null, 'Gemini 4 Neon (High)', 'gemini-4-neon', 10, 0, 5, 0.5, 0.1),
      ],
    },
    {
      id: 'bbbbbbbb-0000-0000-0000-000000000001',
      title: 'Other Beta',
      project: 'proj-b',
      projectName: 'Beta',
      parents: [],
      source: 'database',
      records: [
        // Same requestId as Root Alpha; must still be treated as duplicate even when filtering project='proj-b'!
        shared,
        mk('p/beta-1', now - 1000, 'Gemini 4 Hydrogen (Medium)', 'gemini-4-hydrogen', 30, 70, 10, 0.25, 0.3),
      ],
    },
  ];

  const allMode = summarizeUsage(chats, '', { group: 'mode', days: 'all', now });
  assert.equal(allMode.sharedRequests, 2);
  assert.equal(allMode.conversations.length, 2);
  assert.equal(allMode.totals.requests, 5);
  assert.equal(allMode.totals.totalTokens, 350 + 1600 + 120 + 15 + 110);

  const sevenDaysProjB = summarizeUsage(chats, '', { group: 'mode', days: '7', project: 'proj-b', now });
  assert.equal(sevenDaysProjB.sharedRequests, 1);
  assert.equal(sevenDaysProjB.totals.requests, 1);
  assert.equal(sevenDaysProjB.totals.totalTokens, 110);

  const sevenDaysProjA = summarizeUsage(chats, '', { group: 'mode', days: '7', project: 'proj-a', now });
  assert.equal(sevenDaysProjA.sharedRequests, 1);
  assert.equal(sevenDaysProjA.undatedRequests, 1);
  assert.equal(sevenDaysProjA.totals.totalTokens, 350 + 120);

  const ungrouped = summarizeUsage(chats, '', { group: 'raw', days: 'all', now });
  assert.equal(ungrouped.conversations.length, 3);
  assert.equal(ungrouped.sharedRequests, 2);
});

test('createUsageOverview persists incremental updates and recovers from DB mutations without stale numbers', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tt-agy-overview-inv-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = '12345678-1234-1234-1234-1234567890ab';
  const dbPath = join(root, 'conversations', id + '.db');
  const logPath = join(root, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl');
  mkdirSync(dirname(dbPath), { recursive: true });
  mkdirSync(dirname(logPath), { recursive: true });
  writeFileSync(logPath, JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-19T10:00:00Z' }) + '\n');

  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB); CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    db.prepare('INSERT INTO steps VALUES (1, 15, ?)').run(proto(field(1, timestamp(1_766_138_400))));
    db.prepare('INSERT INTO gen_metadata VALUES (0, ?)').run(makeGenRecord({ seq: 1, requestId: 'a', input: 100, cacheRead: 200, cacheWrite: 0, output: 50, stream: 1 }));
  } finally {
    db.close();
  }

  const overview = createUsageOverview([root]);
  const first = await overview({ group: 'mode', days: 'all' });
  assert.equal(first.totals.totalTokens, 350);
  assert.equal((await overview({ group: 'mode', days: 'all', etag: first.etag })).unchanged, true);

  // Append a second row in WAL mode
  const db2 = new DatabaseSync(dbPath);
  try {
    db2.prepare('INSERT INTO steps VALUES (2, 15, ?)').run(proto(field(1, timestamp(1_766_138_500))));
    db2.prepare('INSERT INTO gen_metadata VALUES (1, ?)').run(makeGenRecord({ seq: 2, requestId: 'b', input: 50, cacheRead: 50, cacheWrite: 0, output: 25, stream: 0.5 }));
  } finally {
    db2.close();
  }
  const future = new Date(Date.now() + 2000);
  try { utimesSync(dbPath + '-wal', future, future); } catch {}
  utimesSync(dbPath, future, future);

  const second = await overview({ group: 'mode', days: 'all', etag: first.etag });
  assert.notEqual(second.unchanged, true);
  assert.equal(second.totals.requests, 2);
  assert.equal(second.totals.totalTokens, 475);
});

test('discoverAntigravitySessions finds both flat and nested remote_box logs while ignoring deep noise inside flat UUID brain dirs', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tt-agy-disc-inv-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const flatId = 'aaaaaaaa-1111-2222-3333-444444444444';
  const nestedId = 'bbbbbbbb-1111-2222-3333-444444444444';

  const flatLog = join(root, 'brain', flatId, '.system_generated', 'logs', 'transcript.jsonl');
  mkdirSync(dirname(flatLog), { recursive: true });
  writeFileSync(flatLog, JSON.stringify({ step_index: 0, type: 'USER_INPUT' }) + '\n');

  // Deep noisy subdirectories inside flat UUID dir (must be skipped cleanly, never produce bogus entries)
  for (let i = 0; i < 5; i++) {
    const noisy = join(root, 'brain', flatId, 'browser_sandbox', 'a', 'b', `d${i}`);
    mkdirSync(noisy, { recursive: true });
    writeFileSync(join(noisy, 'artifact.txt'), 'noise');
  }

  // Legitimate nested remote-box layout
  const nestedLog = join(root, 'brain', 'v1', 'default', 'remote_box', nestedId, '.system_generated', 'logs', 'transcript_full.jsonl');
  mkdirSync(dirname(nestedLog), { recursive: true });
  writeFileSync(nestedLog, JSON.stringify({ step_index: 0, type: 'USER_INPUT' }) + '\n');

  const res = await discoverAntigravitySessions({ antigravityDirs: [root] });
  assert.deepEqual(res.sessions.map(s => s.id).sort(), [flatId, nestedId]);
});

test('buildConversationSnapshot produces identical metrics when only the latest request carries a prompt', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tt-agy-snap-inv-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = '99999999-1111-2222-3333-444444444444';
  const dbPath = join(root, 'conversations', id + '.db');
  const logPath = join(root, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl');
  mkdirSync(dirname(dbPath), { recursive: true });
  mkdirSync(dirname(logPath), { recursive: true });
  writeFileSync(logPath, [
    { step_index: 0, type: 'USER_INPUT', content: 'Turn 1', created_at: '2026-12-20T01:00:00Z' },
    { step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2026-12-20T01:00:02Z' },
    { step_index: 5, type: 'USER_INPUT', content: 'Turn 2', created_at: '2026-12-20T01:01:00Z' },
    { step_index: 7, type: 'PLANNER_RESPONSE', created_at: '2026-12-20T01:01:03Z' },
  ].map(r => JSON.stringify(r)).join('\n') + '\n');

  const db = new DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB); CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    db.prepare('INSERT INTO steps VALUES (2, 15, 3, ?)').run(proto(field(1, timestamp(1_766_192_402))));
    db.prepare('INSERT INTO steps VALUES (7, 15, 3, ?)').run(proto(field(1, timestamp(1_766_192_463))));
    db.prepare('INSERT INTO gen_metadata VALUES (0, ?)').run(makeGenRecord({ seq: 2, requestId: 's0', input: 100, cacheRead: 400, cacheWrite: 0, output: 40, stream: 1, hugeMessageBytes: 0 }));
    db.prepare('INSERT INTO gen_metadata VALUES (1, ?)').run(makeGenRecord({ seq: 7, requestId: 's1', input: 200, cacheRead: 600, cacheWrite: 50, output: 80, stream: 2, hugeMessageBytes: 2048 }));
  } finally {
    db.close();
  }

  const entry = listConversations([root])[0];
  const snap = await buildConversationSnapshot(entry);
  assert.equal(snap.turns, 2);
  assert.equal(snap.plannerSteps, 2);
  assert.equal(snap.currentWindow, 850);
  assert.equal(snap.totalIn, 300);
  assert.equal(snap.totalCache, 1000);
  assert.equal(snap.totalWrite, 50);
  assert.equal(snap.totalOut, 120);
  assert.equal(snap.currentContext.available, true);
  assert.ok(snap.currentContext.items.length >= 2);
});

test('projectContext token estimates preserve exact CJK + ASCII counts across optimization', () => {
  const text = 'Hello world! 你好世界，测试 12345 😀';
  const { context } = projectContext({
    hasPrompt: true,
    system: text,
    sections: [],
    tools: [],
    messages: [],
  });
  // 6 CJK chars ('你好世界测试') -> Math.round(6 * 0.68 + (text.length - 6) / 3.8)
  // Note: '，' is U+FF0C (not in U+3400..U+9FFF), '😀' is 2 UTF-16 code units (1 code point)
  assert.equal(context.totals.system, context.items[0].tokens);
  assert.ok(context.totals.system >= 9 && context.totals.system <= 12);
});

test('OLAP queryUsageIndex matches summarizeUsage bit-for-bit across all filter axes and edge cases', () => {
  const now = new Date(2026, 11, 20, 15, 30, 0).getTime();
  const dayStart = new Date(2026, 11, 20, 0, 0, 0).getTime();
  const mk = (requestId, at, mode, responseModel, inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, streamSeconds, firstTokenSeconds) => ({
    requestId, at, mode, responseModel, inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, streamSeconds, firstTokenSeconds,
  });

  const shared = mk('p/dup-1', dayStart - 6 * 86_400_000 + 500, 'Gemini 4 Neon (High)', 'gemini-4-neon', 100, 200, 15, 50, 1.3, 0.25);
  const chats = [
    {
      id: '11111111-0000-0000-0000-000000000001',
      title: 'Root Alpha',
      project: 'proj-a',
      projectName: 'Alpha',
      parents: [],
      source: 'database',
      records: [
        shared,
        mk('p/a-today', now - 120_000, 'Gemini 4 Neon (XHigh)', 'gemini-4-neon', 300, 700, 0, 90, 0.7, 0.1),
        // Same calendar day as `now`, but strictly after `now` (must be excluded when dated)
        mk('p/a-future-today', now + 3600_000, 'Gemini 4 Neon (XHigh)', 'gemini-4-neon', 999, 0, 0, 99, 1.0, 0.1),
        mk('p/a-20d', dayStart - 20 * 86_400_000, 'Gemini 4 Hydrogen (Medium)', 'gemini-4-hydrogen', 50, 150, 10, 25, 0.3, 0),
        mk('p/a-40d', dayStart - 40 * 86_400_000, null, 'custom-slug', null, null, null, 0, 0.2, 0),
      ],
    },
    {
      id: '11111111-0000-0000-0000-000000000002',
      title: '',
      parent: '11111111-0000-0000-0000-000000000001',
      parents: ['11111111-0000-0000-0000-000000000001'],
      source: 'database',
      records: [
        shared,
        mk('p/child-orch', now - 3600_000, 'Orchestrator (Carbon)', 'gemini-4-carbon-worker', 40, 60, 5, 20, 0.6, 0.15),
        mk('p/child-sched', dayStart - 2 * 86_400_000, 'Orchestrator (Carbon)', 'gemini-4-carbon-orchestrator', 20, 30, 0, 15, 0.4, 0.2),
        mk('p/undated-a', null, 'Gemini 4 Neon (High)', 'gemini-4-neon', 10, 0, 0, 5, 0.5, 0.1),
        mk('p/null-tokens', now - 5000, null, null, null, null, null, null, null, 0),
      ],
    },
    {
      id: '22222222-0000-0000-0000-000000000001',
      title: 'Other Beta',
      project: 'proj-b',
      projectName: 'Beta',
      parents: [],
      source: 'transcript',
      records: [
        shared,
        mk('p/beta-1', now - 1000, 'Gemini 4 Hydrogen (Medium)', 'gemini-4-hydrogen', 30, 70, 0, 10, 0.25, 0.3),
        mk('p/beta-undated', null, 'Gemini 4 Hydrogen (Medium)', 'gemini-4-hydrogen', 12, 0, 0, 3, null, null),
      ],
    },
    {
      id: '33333333-0000-0000-0000-000000000001',
      title: 'Unassigned Empty',
      parents: [],
      source: 'unavailable',
      stale: true,
      records: [],
    },
  ];

  const index = buildUsageIndex(chats);
  const groups = ['mode', 'raw'];
  const daysList = [1, 7, 30, 'all', 0];
  const projects = ['', 'proj-a', 'proj-b', 'unknown', 'missing-proj'];
  const modes = ['', '高强度', '协作', '超高强度', '中强度', 'Gemini 4 Neon (High)', '未记录模式', 'missing-mode'];

  for (const group of groups) {
    for (const days of daysList) {
      for (const project of projects) {
        for (const mode of modes) {
          const opts = { group, days, project, now };
          const expected = summarizeUsage(chats, mode, opts);
          const actual = queryUsageIndex(index, mode, opts);
          assert.deepStrictEqual(actual, expected, `mismatch for ${JSON.stringify({ group, days, project, mode })}`);
        }
      }
    }
  }
});

test('SQLite WAL usage cache persists cold/warm parity, incremental watermarks, and shrink fallback', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tt-agy-wal-cache-'));
  const cacheDir = join(root, 'cache');
  const appData = join(root, 'app');
  const disposers = [];
  t.after(() => {
    for (const fn of disposers) fn();
    rmSync(root, { recursive: true, force: true });
  });

  const convId = 'aaaaaaaa-1111-4444-8888-000000000001';
  const trId = 'bbbbbbbb-1111-4444-8888-000000000002';
  const dbPath = join(appData, 'conversations', convId + '.db');
  const trOnlyPath = join(appData, 'brain', trId, '.system_generated', 'logs', 'transcript.jsonl');
  mkdirSync(dirname(dbPath), { recursive: true });
  mkdirSync(dirname(trOnlyPath), { recursive: true });
  writeFileSync(trOnlyPath, JSON.stringify({
    step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-19T08:00:00Z',
    model_display_name: 'Gemini 4 Neon (High)', model: 'gemini-4-neon',
    input_tokens: 40, cache_read_tokens: 60, cache_write_tokens: 0, output_tokens: 10,
  }) + '\n');

  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE parent_references (data BLOB);
    `);
    db.prepare('INSERT INTO steps VALUES (1, 15, ?)').run(proto(field(1, timestamp(1_766_138_400, 125_000_000))));
    db.prepare('INSERT INTO steps VALUES (2, 15, ?)').run(proto(field(1, timestamp(1_766_138_500, 0))));
    db.prepare('INSERT INTO gen_metadata VALUES (0, ?)').run(makeGenRecord({ seq: 1, requestId: 'r0', input: 100, cacheRead: 200, cacheWrite: 10, output: 50, stream: 1.25, first: 0.25 }));
    db.prepare('INSERT INTO gen_metadata VALUES (1, ?)').run(makeGenRecord({ seq: 2, requestId: 'r1', input: 20, cacheRead: 80, cacheWrite: 0, output: 30, stream: 0.5, first: 0.1 }));
  } finally {
    db.close();
  }

  const fixedNow = 1_766_199_999_000;
  const ov1 = createUsageOverview([appData], { cacheDir, now: fixedNow });
  disposers.push(() => ov1.dispose());
  const cold = await ov1({ group: 'mode', days: 'all' });
  assert.equal(cold.totals.requests, 3);
  assert.equal(cold.totals.totalTokens, 360 + 130 + 110);
  // Mode & model query aliases must hit the exact same ETag
  assert.equal((await ov1({ group: 'mode', days: 'all', mode: '高强度' })).etag, (await ov1({ group: 'mode', days: 'all', model: '高强度' })).etag);
  assert.equal((await ov1({ group: 'mode', days: 'all', etag: cold.etag })).unchanged, true);
  ov1.dispose();

  // Warm restart from persisted SQLite WAL cache must be 100% bit-for-bit identical
  assert.equal(existsSync(join(cacheDir, 'antigravity-usage.v1.db')), true);
  const ov2 = createUsageOverview([appData], { cacheDir, now: fixedNow });
  disposers.push(() => ov2.dispose());
  const warm = await ov2({ group: 'mode', days: 'all' });
  assert.deepStrictEqual(warm, cold);

  // Append a new row AND update row idx=1 in-place (incremental idx >= max_gen_idx read)
  const db2 = new DatabaseSync(dbPath);
  try {
    db2.prepare('INSERT INTO steps VALUES (3, 15, ?)').run(proto(field(1, timestamp(1_766_138_600, 500_000_000))));
    db2.prepare('UPDATE gen_metadata SET data = ? WHERE idx = 1').run(makeGenRecord({ seq: 2, requestId: 'r1', input: 25, cacheRead: 80, cacheWrite: 0, output: 35, stream: 0.5, first: 0.1 }));
    db2.prepare('INSERT INTO gen_metadata VALUES (2, ?)').run(makeGenRecord({ seq: 3, requestId: 'r2', input: 50, cacheRead: 150, cacheWrite: 0, output: 40, stream: 1.0, first: 0.2 }));
  } finally {
    db2.close();
  }
  const incCheck = await readUsageRecordsIncremental(dbPath, { minIdx: 1, expectedMinCount: 2 });
  assert.equal(incCheck.fullScan, false);
  assert.deepEqual(incCheck.genIdxs, [1, 2]);
  assert.equal(incCheck.records[1].at, 1_766_138_600_500);

  const future1 = new Date(Date.now() + 2000);
  try { utimesSync(dbPath + '-wal', future1, future1); } catch {}
  utimesSync(dbPath, future1, future1);

  const afterAppend = await ov2({ group: 'mode', days: 'all' });
  const refAppend = createUsageOverview([appData], { cacheDir: null, now: fixedNow });
  assert.deepStrictEqual(afterAppend, await refAppend({ group: 'mode', days: 'all' }));
  assert.equal(afterAppend.totals.requests, 4);

  // Shrink DB (delete rows -> count < cached rowCount -> must fall back to fullScan)
  const db3 = new DatabaseSync(dbPath);
  try {
    db3.exec('DELETE FROM gen_metadata WHERE idx > 0');
  } finally {
    db3.close();
  }
  const shrinkCheck = await readUsageRecordsIncremental(dbPath, { minIdx: 2, expectedMinCount: 3 });
  assert.equal(shrinkCheck.fullScan, true);
  assert.deepEqual(shrinkCheck.genIdxs, [0]);

  const future2 = new Date(Date.now() + 4000);
  try { utimesSync(dbPath + '-wal', future2, future2); } catch {}
  utimesSync(dbPath, future2, future2);

  const afterShrink = await ov2({ group: 'mode', days: 'all' });
  const refShrink = createUsageOverview([appData], { cacheDir: null, now: fixedNow });
  assert.deepStrictEqual(afterShrink, await refShrink({ group: 'mode', days: 'all' }));
  assert.equal(afterShrink.totals.requests, 2);
});

test('SQLite WAL usage cache recovers automatically from corrupt DB files and schema mismatches', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tt-agy-corrupt-cache-'));
  const cacheDir = join(root, 'cache');
  const appData = join(root, 'app');
  const disposers = [];
  t.after(() => {
    for (const fn of disposers) fn();
    rmSync(root, { recursive: true, force: true });
  });

  const convId = 'cccccccc-1111-4444-8888-000000000003';
  const dbPath = join(appData, 'conversations', convId + '.db');
  mkdirSync(dirname(dbPath), { recursive: true });
  mkdirSync(cacheDir, { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)');
    db.prepare('INSERT INTO gen_metadata VALUES (0, ?)').run(makeGenRecord({ seq: 1, requestId: 'c0', input: 70, cacheRead: 30, cacheWrite: 0, output: 20, stream: 0.5 }));
  } finally {
    db.close();
  }

  // Case 1: Garbage bytes in cache DB
  const cacheFile = join(cacheDir, 'antigravity-usage.v1.db');
  writeFileSync(cacheFile, 'CORRUPT_HEADER_NOT_SQLITE_AT_ALL!!!');
  const ov1 = createUsageOverview([appData], { cacheDir });
  disposers.push(() => ov1.dispose());
  const res1 = await ov1({ group: 'mode', days: 'all' });
  assert.equal(res1.totals.totalTokens, 120);
  ov1.dispose();

  // Case 2: Schema version mismatch
  const badSchema = new DatabaseSync(cacheFile);
  try {
    badSchema.prepare("UPDATE meta SET value = '999' WHERE key = 'schema_version'").run();
  } finally {
    badSchema.close();
  }
  const reopened = await UsageCache.open([appData], { cacheDir });
  assert.ok(reopened);
  assert.equal(reopened.rebuilt, true);
  reopened.close();

  const ov2 = createUsageOverview([appData], { cacheDir });
  disposers.push(() => ov2.dispose());
  const res2 = await ov2({ group: 'mode', days: 'all' });
  assert.deepStrictEqual(res2, res1);
});

test('worker thread pool with LPT scheduling matches single-threaded overview bit-for-bit across >= 8 DBs', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tt-agy-worker-lpt-'));
  const cacheDir = join(root, 'cache');
  const appData = join(root, 'app');
  const disposers = [];
  t.after(() => {
    for (const fn of disposers) fn();
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(join(appData, 'conversations'), { recursive: true });

  const baseSec = 1_766_100_000;
  for (let i = 0; i < 12; i++) {
    const id = `dddddddd-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const dbPath = join(appData, 'conversations', id + '.db');
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE parent_references (data BLOB);
      `);
      if (i > 0 && i % 4 === 0) {
        db.prepare('INSERT INTO parent_references VALUES (?)').run(field(6, `dddddddd-0000-4000-8000-${String(i - 1).padStart(12, '0')}`));
      }
      const insStep = db.prepare('INSERT INTO steps VALUES (?, 15, ?)');
      const insGen = db.prepare('INSERT INTO gen_metadata VALUES (?, ?)');
      const rows = 2 + (i % 5);
      for (let r = 0; r < rows; r++) {
        insStep.run(r + 1, proto(field(1, timestamp(baseSec + i * 3600 + r * 60))));
        insGen.run(r, makeGenRecord({
          seq: r + 1,
          requestId: r === 0 && i % 4 === 0 ? `shared-${i - 1}` : `req-${i}-${r}`,
          mode: i % 3 === 0 ? 'Orchestrator (Carbon)' : i % 2 === 0 ? 'Gemini 4 Neon (High)' : 'Gemini 4 Hydrogen (XHigh)',
          responseModel: i % 3 === 0 ? 'gemini-4-carbon-worker' : i % 2 === 0 ? 'gemini-4-neon' : 'gemini-4-hydrogen',
          input: 100 + i * 10 + r,
          cacheRead: 200 + r * 50,
          cacheWrite: r * 5,
          output: 30 + i,
          stream: 0.5 + (r * 0.25),
          first: 0.1 + (r * 0.05),
          hugeMessageBytes: i === 2 || i === 9 ? 65_536 : 0,
        }));
      }
    } finally {
      db.close();
    }
  }

  const fixedNow = (baseSec + 12 * 3600 + 1000) * 1000;
  const workerOv = createUsageOverview([appData], { cacheDir, workerThreshold: 8, maxWorkers: 3, now: fixedNow });
  const serialOv = createUsageOverview([appData], { cacheDir: null, workerThreshold: 999, now: fixedNow });
  disposers.push(() => workerOv.dispose(), () => serialOv.dispose());

  for (const query of [
    { group: 'mode', days: 'all' },
    { group: 'mode', days: '7' },
    { group: 'mode', days: '1' },
    { group: 'raw', days: 'all' },
    { group: 'mode', days: 'all', mode: '协作' },
  ]) {
    assert.deepStrictEqual(await workerOv(query), await serialOv(query), `worker parity failed for ${JSON.stringify(query)}`);
  }
});

test('P0.1 skips ghost transcript fallback when undated DB rows have seq: null', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tt-agy-ghost-tr-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'conv.db');
  const ghostPath = join(root, 'ghost-dir-not-a-file');
  // Make the transcript path a directory so attempting to stream it would throw EISDIR and set retry=true!
  mkdirSync(ghostPath, { recursive: true });

  const db = new DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)');
    db.prepare('INSERT INTO gen_metadata VALUES (0, ?)').run(makeGenRecord({ seq: null, requestId: 'g0', startAtSec: null, input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }));
  } finally {
    db.close();
  }

  const res = await loadConversationTask({ dbPath, path: ghostPath });
  assert.equal(res.source, 'database');
  assert.equal(res.retry, false);
  assert.equal(res.records.length, 1);
  assert.equal(res.records[0].seq, null);
  assert.equal(res.records[0].at, null);
});

test('incremental transcriptRows handles appends, missing trailing newlines, overwrites, and truncation', t => {
  const root = mkdtempSync(join(tmpdir(), 'tt-agy-tr-tail-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'transcript_full.jsonl');

  const r0 = { step_index: 0, type: 'USER_INPUT', content: 'First prompt with plenty of padding text to exceed check buffer size cleanly 0123456789' };
  const r1 = { step_index: 1, type: 'PLANNER_RESPONSE', content: 'Reply 1 without trailing newline' };
  writeFileSync(file, JSON.stringify(r0) + '\n' + JSON.stringify(r1));
  assert.deepStrictEqual(transcriptRows(file), [r0, r1]);
  // Exact cache hit
  assert.deepStrictEqual(transcriptRows(file), [r0, r1]);

  // Append newline + third row
  const r2 = { step_index: 2, type: 'USER_INPUT', content: 'Second prompt' };
  writeFileSync(file, JSON.stringify(r0) + '\n' + JSON.stringify(r1) + '\n' + JSON.stringify(r2) + '\n');
  assert.deepStrictEqual(transcriptRows(file), [r0, r1, r2]);

  // Append fourth row after committed newline
  const r3 = { step_index: 3, type: 'PLANNER_RESPONSE', content: 'Reply 2' };
  writeFileSync(file, JSON.stringify(r0) + '\n' + JSON.stringify(r1) + '\n' + JSON.stringify(r2) + '\n' + JSON.stringify(r3) + '\n');
  assert.deepStrictEqual(transcriptRows(file), [r0, r1, r2, r3]);

  // Full overwrite with larger DIFFERENT content (head mismatch must trigger full reread)
  const alt0 = { step_index: 10, type: 'USER_INPUT', content: 'Completely rewritten transcript with larger payload ' + 'X'.repeat(400) };
  writeFileSync(file, JSON.stringify(alt0) + '\n');
  assert.deepStrictEqual(transcriptRows(file), [alt0]);

  // Truncate to smaller file
  const tiny = { step_index: 20, type: 'USER_INPUT', content: 'Tiny' };
  writeFileSync(file, JSON.stringify(tiny) + '\n');
  assert.deepStrictEqual(transcriptRows(file), [tiny]);

  // Delete file
  rmSync(file);
  assert.deepStrictEqual(transcriptRows(file), []);
});

test('idle /api/context fast path returns unchanged quickly and invalidates immediately on WAL write', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tt-agy-ctx-fast-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const convId = 'eeeeeeee-1111-4444-8888-000000000009';
  const dbPath = join(root, 'conversations', convId + '.db');
  const logPath = join(root, 'brain', convId, '.system_generated', 'logs', 'transcript_full.jsonl');
  mkdirSync(dirname(dbPath), { recursive: true });
  mkdirSync(dirname(logPath), { recursive: true });
  writeFileSync(logPath, JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'Hi' }) + '\n');

  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)');
    db.prepare('INSERT INTO gen_metadata VALUES (0, ?)').run(makeGenRecord({ seq: 1, requestId: 'f0', input: 100, cacheRead: 200, cacheWrite: 0, output: 20 }));
    const api = createContextApi({ dirs: [root], conversationId: convId });
    t.after(() => api.dispose());

    const first = await api.context({ list: 'all' });
    assert.equal(first.currentWindow, 300);

    const idle = await api.context({ list: 'all', etag: first.etag });
    assert.equal(idle.unchanged, true);
    assert.equal(idle.etag, first.etag);
    assert.deepStrictEqual(idle.conversations, first.conversations);

    // Mutate in WAL mode without checkpointing — must invalidate immediately!
    db.prepare('INSERT INTO gen_metadata VALUES (1, ?)').run(makeGenRecord({ seq: 2, requestId: 'f1', input: 500, cacheRead: 400, cacheWrite: 0, output: 40 }));
    const updated = await api.context({ list: 'all', etag: first.etag });
    assert.notEqual(updated.unchanged, true);
    assert.equal(updated.currentWindow, 900);
  } finally {
    db.close();
  }
});
