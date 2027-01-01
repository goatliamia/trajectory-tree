import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as zlib from 'node:zlib';
import { DiscoveryCache } from '../../lib/discovery-cache.mjs';
import {
  SUPPORTED_HOSTS,
  detectEnvironment,
  detectHostFromFile,
  discoverAllSessions,
  discoverAntigravitySessions,
  discoverClaudeSessions,
  discoverCodexSessions,
  discoverDshSessions,
  discoverPiSessions,
  normalizeProjectPath,
} from '../../analyzers/host-discovery.mjs';

function makeTempWorkspace() {
  return mkdtempSync(join(tmpdir(), 'tt-discovery-'));
}

function writeJsonl(file, rows) {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

function buildMultiHostFixtures(root) {
  const claudeDir = join(root, 'claude-projects');
  const piDir = join(root, 'pi-sessions');
  const codexDir = join(root, 'codex-sessions');
  const dshSessionsDir = join(root, 'dsh-sessions');
  const agDir = join(root, 'antigravity-app');

  const claudeFile = join(claudeDir, 'repo-alpha', 'claude-sess-01.jsonl');
  writeJsonl(claudeFile, [
    {
      type: 'user',
      sessionId: 'claude-sess-01',
      cwd: '/workspace/repo-alpha',
      timestamp: '2026-12-01T10:00:00.000Z',
      message: {
        role: 'user',
        content: [{ type: 'text', text: '<system-reminder>ignore me</system-reminder>\nFix retry timeout in worker pool' }],
      },
    },
    { type: 'assistant', sessionId: 'claude-sess-01', message: { role: 'assistant', content: [{ type: 'text', text: 'Checking...' }] } },
  ]);
  writeJsonl(join(claudeDir, 'repo-alpha', 'not-claude.jsonl'), [{ foo: 'bar' }]);

  const piFile = join(piDir, 'repo-alpha', 'pi-sess-01.jsonl');
  writeJsonl(piFile, [
    { type: 'session', version: 3, id: 'pi-sess-01', cwd: '/workspace/repo-alpha', timestamp: '2026-12-02T12:00:00.000Z' },
    { type: 'message', id: 'm1', parentId: null, timestamp: '2026-12-02T12:00:01.000Z', message: { role: 'user', content: '<skill name="t" location="/s">\nbody\n</skill>\n\nRefactor cache invalidation' } },
  ]);
  writeJsonl(join(piDir, 'repo-alpha', 'pi-v2.jsonl'), [{ type: 'session', version: 2, id: 'old-pi' }]);

  const codexId = '11111111-2222-3333-4444-555555555555';
  const codexFile = join(codexDir, '2026', '12', '03', `rollout-${codexId}.jsonl`);
  writeJsonl(codexFile, [
    { type: 'session_meta', timestamp: '2026-12-03T08:00:00.000Z', payload: { id: codexId, cwd: '/workspace/repo-beta', model_provider: 'openai' } },
    { type: 'event_msg', timestamp: '2026-12-03T08:00:05.000Z', payload: { type: 'user_message', message: 'Add streaming progress bar to Eval overview' } },
  ]);

  const dshSessionDir = join(dshSessionsDir, 'repo-alpha-slug', 'dsh-sess-01');
  mkdirSync(dshSessionDir, { recursive: true });
  writeJsonl(join(dshSessionDir, 'session.v2.jsonl'), [
    { type: 'session', id: 'dsh-sess-01-old', cwd: '/workspace/repo-alpha', title: 'Old v2 title' },
  ]);
  const dshV4Rows = [
    { type: 'session', id: 'dsh-sess-01', cwd: '/workspace/repo-alpha', agentPreset: 'standard', createdAt: '2026-12-04T01:00:00.000Z' },
    { type: 'user/message', seq: 0, data: { content: 'Inspect KV cache drop after compaction' } },
  ];
  const dshV4Text = Buffer.from(dshV4Rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  let dshV4File;
  if (typeof zlib.zstdCompressSync === 'function') {
    dshV4File = join(dshSessionDir, 'session.v4.jsonl.zstd');
    const frame1 = zlib.zstdCompressSync(dshV4Text);
    const frame2 = zlib.zstdCompressSync(Buffer.from(JSON.stringify({ type: 'turn/end', seq: 1 }) + '\n', 'utf8'));
    writeFileSync(dshV4File, Buffer.concat([frame1, frame2]));
  } else {
    dshV4File = join(dshSessionDir, 'session.v4.jsonl');
    writeFileSync(dshV4File, dshV4Text);
  }

  const agFlatId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const agNestedId = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
  writeJsonl(join(agDir, 'brain', agFlatId, '.system_generated', 'logs', 'transcript.jsonl'), [
    { step_index: 0, type: 'USER_INPUT', created_at: '2026-12-03T15:00:00.000Z' },
  ]);
  writeJsonl(join(agDir, 'brain', 'v1', 'default', 'remote_box', agNestedId, '.system_generated', 'logs', 'transcript_full.jsonl'), [
    { step_index: 0, type: 'USER_INPUT', created_at: '2026-12-04T02:00:00.000Z' },
  ]);

  return {
    claudeDir, piDir, codexDir, dshSessionsDir, antigravityDirs: [agDir],
    files: { claudeFile, piFile, codexFile, dshV4File },
    ids: { codexId, agFlatId, agNestedId },
  };
}

test('normalizeProjectPath normalizes Windows, POSIX, and file:// workspace paths deterministically', () => {
  const win = normalizeProjectPath('D:\\Workspace\\DemoRepo\\');
  assert.equal(win.projectKey, 'd:\\workspace\\demorepo');
  assert.equal(win.projectName, 'DemoRepo');

  const fileUrl = normalizeProjectPath('file:///D:/Workspace/DemoRepo');
  assert.equal(fileUrl.projectKey, 'd:\\workspace\\demorepo');

  const unix = normalizeProjectPath('/workspace/repo-alpha/');
  assert.equal(unix.projectKey, '/workspace/repo-alpha');
  assert.equal(unix.projectName, 'repo-alpha');
});

test('discoverAllSessions discovers all 5 hosts read-only, strips injected boilerplate, and filters cleanly', async () => {
  const root = makeTempWorkspace();
  try {
    const fx = buildMultiHostFixtures(root);
    const all = await discoverAllSessions({
      claudeDir: fx.claudeDir,
      piDir: fx.piDir,
      codexDir: fx.codexDir,
      dshSessionsDir: fx.dshSessionsDir,
      antigravityDirs: fx.antigravityDirs,
    });
    assert.equal(all.totalDiscovered, 6);
    assert.equal(all.byHost.claude.total, 1);
    assert.equal(all.byHost.pi.total, 1);
    assert.equal(all.byHost.codex.total, 1);
    assert.equal(all.byHost.dsh.total, 1);
    assert.equal(all.byHost.antigravity.total, 2);

    assert.equal(all.sessions.find(s => s.host === 'claude').title, 'Fix retry timeout in worker pool');
    assert.equal(all.sessions.find(s => s.host === 'pi').title, 'Refactor cache invalidation');
    assert.equal(all.sessions.find(s => s.host === 'dsh').title, 'Inspect KV cache drop after compaction');

    const byProject = await discoverAllSessions({
      claudeDir: fx.claudeDir,
      piDir: fx.piDir,
      codexDir: fx.codexDir,
      dshSessionsDir: fx.dshSessionsDir,
      antigravityDirs: fx.antigravityDirs,
      project: '/workspace/repo-alpha',
    });
    assert.equal(byProject.totalMatched, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('DiscoveryCache reuses unchanged file revisions and invalidates only mutated artifacts', async () => {
  const root = makeTempWorkspace();
  try {
    const fx = buildMultiHostFixtures(root);
    const cache = new DiscoveryCache(join(root, 'cache'));
    const opts = {
      claudeDir: fx.claudeDir,
      piDir: fx.piDir,
      codexDir: fx.codexDir,
      dshSessionsDir: fx.dshSessionsDir,
      antigravityDirs: fx.antigravityDirs,
      cache,
    };

    const first = await discoverAllSessions(opts);
    assert.equal(first.cache.hits, 0);
    assert.equal(first.cache.misses, 6);

    const second = await discoverAllSessions(opts);
    assert.equal(second.cache.hits, 6);
    assert.equal(second.cache.misses, 0);

    writeJsonl(fx.files.piFile, [
      { type: 'session', version: 3, id: 'pi-sess-01', cwd: '/workspace/repo-alpha', timestamp: '2026-12-02T12:00:00.000Z' },
      { type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: 'Updated Pi prompt title' } },
    ]);
    const future = new Date(Date.now() + 5000);
    utimesSync(fx.files.piFile, future, future);

    const third = await discoverAllSessions(opts);
    assert.equal(third.cache.hits, 5);
    assert.equal(third.cache.misses, 1);
    assert.equal(third.sessions.find(s => s.host === 'pi').title, 'Updated Pi prompt title');

    const disk = await cache.inspectDisk();
    assert.equal(disk.exists, true);
    assert.ok(disk.entries >= 4);
    assert.ok(disk.bytes > 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('discoverCodexSessions merges app-server threads and degrades gracefully on RPC failure', async () => {
  const root = makeTempWorkspace();
  try {
    const fx = buildMultiHostFixtures(root);
    const merged = await discoverCodexSessions({
      codexDir: fx.codexDir,
      useCodexAppServer: true,
      codexLister: async () => ({
        sessions: [
          { session: fx.ids.codexId, title: 'RPC Title Override', cwd: '/workspace/repo-beta', updatedAt: '2026-12-04T05:00:00.000Z' },
          { session: '22222222-3333-4444-5555-666666666666', title: 'RPC Only Thread', cwd: '/workspace/repo-gamma', updatedAt: '2026-12-04T06:00:00.000Z' },
        ],
      }),
    });
    assert.equal(merged.sessions.length, 2);
    const updated = merged.sessions.find(s => s.id === fx.ids.codexId);
    assert.equal(updated.source, 'codex-app-server');
    assert.equal(updated.title, 'RPC Title Override');
    assert.equal(updated.locator.rolloutFile, fx.files.codexFile);

    const fallback = await discoverCodexSessions({
      codexDir: fx.codexDir,
      useCodexAppServer: true,
      codexLister: async () => { throw new Error('codex binary unavailable'); },
    });
    assert.equal(fallback.sessions.length, 1);
    assert.match(fallback.warning, /codex binary unavailable/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('detectHostFromFile identifies Claude, Pi, Codex rollout, Codex snapshot, Antigravity transcript, and DSH files', async () => {
  const root = makeTempWorkspace();
  try {
    const fx = buildMultiHostFixtures(root);
    assert.equal(await detectHostFromFile(fx.files.claudeFile), 'claude');
    assert.equal(await detectHostFromFile(fx.files.piFile), 'pi');
    assert.equal(await detectHostFromFile(fx.files.codexFile), 'codex');
    assert.equal(await detectHostFromFile(fx.files.dshV4File), 'dsh');

    const snapshotFile = join(root, 'codex-snap.json');
    writeFileSync(snapshotFile, JSON.stringify({ thread: { id: 'thr-1', turns: [] } }), 'utf8');
    assert.equal(await detectHostFromFile(snapshotFile), 'codex');

    const agTranscript = join(fx.antigravityDirs[0], 'brain', fx.ids.agFlatId, '.system_generated', 'logs', 'transcript.jsonl');
    assert.equal(await detectHostFromFile(agTranscript), 'antigravity');

    const unknownFile = join(root, 'plain.txt');
    writeFileSync(unknownFile, 'hello world\n', 'utf8');
    assert.equal(await detectHostFromFile(unknownFile), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('detectEnvironment reports runtime, host discovery summary, binaries, and cache state', async () => {
  const root = makeTempWorkspace();
  try {
    const fx = buildMultiHostFixtures(root);
    const cache = new DiscoveryCache(join(root, 'cache'));
    const envReport = await detectEnvironment({
      claudeDir: fx.claudeDir,
      piDir: fx.piDir,
      codexDir: fx.codexDir,
      dshSessionsDir: fx.dshSessionsDir,
      antigravityDirs: fx.antigravityDirs,
      cache,
      home: root,
    });
    assert.equal(envReport.node.portableReady, true);
    assert.equal(envReport.totalSessions, 6);
    for (const host of SUPPORTED_HOSTS) assert.ok(envReport.hosts[host]);
    assert.equal(envReport.cache.exists, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('individual host discoverers handle missing directories without throwing', async () => {
  const missing = join(tmpdir(), 'tt-nonexistent-' + Date.now());
  for (const fn of [
    () => discoverClaudeSessions({ claudeDir: missing }),
    () => discoverPiSessions({ piDir: missing }),
    () => discoverCodexSessions({ codexDir: missing }),
    () => discoverDshSessions({ dshSessionsDir: missing }),
    () => discoverAntigravitySessions({ antigravityDirs: [missing] }),
  ]) {
    const res = await fn();
    assert.equal(res.exists, false);
    assert.deepEqual(res.sessions, []);
  }
});

test('discoverDshSessions parses numeric createdAt ms and discoverCodexSessions scans past >32KB headers for title', async () => {
  const root = makeTempWorkspace();
  try {
    const dshDir = join(root, 'dsh-num', 'proj', 'session-num-1');
    mkdirSync(dshDir, { recursive: true });
    writeFileSync(
      join(dshDir, 'session.v4.jsonl'),
      [
        JSON.stringify({ type: 'session', version: 4, id: 'session-num-1', createdAt: 1798787203468, cwd: '/workspace/dsh-num', agentPreset: 'standard' }),
        JSON.stringify({ type: 'request/header', seq: 0, data: { header: { system: 'x'.repeat(40_000) } } }),
        JSON.stringify({ type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: 'Inspect DSH 0.4 session' }] } }),
      ].join('\n') + '\n',
      'utf8',
    );
    const dshRes = await discoverDshSessions({ dshSessionsDir: join(root, 'dsh-num') });
    assert.equal(dshRes.sessions.length, 1);
    assert.equal(dshRes.sessions[0].startedAt, 1798787203468);
    assert.equal(dshRes.sessions[0].title, 'Inspect DSH 0.4 session');

    const codexDir = join(root, 'codex-big', '2027', '01', '01');
    mkdirSync(codexDir, { recursive: true });
    writeFileSync(
      join(codexDir, 'rollout-2027-01-01-big.jsonl'),
      [
        JSON.stringify({ type: 'session_meta', payload: { id: '33333333-4444-5555-6666-777777777777', cwd: '/workspace/codex-big', timestamp: '2027-01-01T00:00:00Z' } }),
        JSON.stringify({ type: 'response_item', payload: { type: 'additional_tools', tools: 't'.repeat(50_000) } }),
        JSON.stringify({ type: 'response_item', payload: { role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions for /workspace/codex-big' }] } }),
        JSON.stringify({ type: 'response_item', payload: { role: 'user', content: [{ type: 'input_text', text: '<environment_context><cwd>/workspace/codex-big</cwd></environment_context>' }] } }),
        JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'Audit Codex 0.154 rollout title' } }),
      ].join('\n') + '\n',
      'utf8',
    );
    const codexRes = await discoverCodexSessions({ codexDir: join(root, 'codex-big') });
    assert.equal(codexRes.sessions.length, 1);
    assert.equal(codexRes.sessions[0].title, 'Audit Codex 0.154 rollout title');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
