#!/usr/bin/env node
// Repeatable, isolated DSH 0.4.0-rc.2 E2E acceptance test.
//
// Layer 1 (default, ~5-10s, zero browser):
//   1. Installs local plugin/trajectory-tools + plugin/analysis-view into an isolated temp DSH_HOME.
//   2. Seeds a v3 workspace (defaultEnvironmentId, no legacy workspace.path) and a schema-validated
//      DSH 0.4 v4 zstd session covering FS_NOT_OBSERVED + same-arg recovery, apply_patch, bash non-zero
//      exit, PTC (.ptc-repl-1.js), compaction/prune, image/offload, compaction/summary (<recent-messages>),
//      and subagent/catalog v3.
//   3. Boots real `dsh --profile web --host 127.0.0.1 --port 0 --no-open`, exchanges the launch token
//      for an owner cookie, and verifies auth guards + every /analysis-view/* HTTP route contract.
//
// Layer 2 (opt-in `--browser`):
//   4. Opens the live authenticated DSH Web endpoints in headless Playwright Chromium and asserts
//      real DOM/SVG/Canvas mount with zero uncaught page errors and zero >=400 HTTP responses.
//
// Usage:
//   node scripts/verify-dsh-e2e.mjs [--browser] [--json] [--keep-temp] [--timeout 45000]

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)));
const require = createRequire(import.meta.url);

function parseArgs(argv) {
  const opts = { browser: false, json: false, keepTemp: false, timeoutMs: 45000 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--browser') opts.browser = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--keep-temp') opts.keepTemp = true;
    else if (arg === '--timeout') {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value) || value < 5000) throw new Error('--timeout must be >= 5000 ms');
      opts.timeoutMs = value;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/verify-dsh-e2e.mjs [--browser] [--json] [--keep-temp] [--timeout <ms>]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

async function buildFixtureSession(sessionId, projectDir) {
  const { checkSessionLog } = await import('@deepseek-ai/dsh-session');
  const { foldSurface } = await import('@deepseek-ai/dsh-session-store');
  const { validateStoredEvents } = await import('@deepseek-ai/dsh-session-persistence');
  const { sessionFormatCatalog } = await import('@deepseek-ai/dsh-session-format-catalog');
  const { currentSessionMessageProjections } = await import('@deepseek-ai/dsh-session-format-catalog/message-projections');
  const t0 = Date.now() - 120_000;
  const header = {
    type: 'session',
    version: 4,
    id: sessionId,
    cwd: projectDir,
    createdAt: t0,
    isSeeded: false,
    delegationDepth: 0,
    agentPreset: 'standard',
  };
  const headerCheck = sessionFormatCatalog.readHeader(header);
  assert.equal(headerCheck.status, 'current', `E2E header invalid: ${JSON.stringify(headerCheck)}`);

  const events = [];
  let seq = 0;
  const push = (type, data, extra = {}) => {
    const event = { seq, time: t0 + seq * 500, type, data, ...extra };
    events.push(event);
    seq += 1;
    return event.seq;
  };

  const sampleFile = join(projectDir, 'AGENTS.md');
  const patchFile = join(projectDir, 'sample.txt');

  push('agent-preset/selected', { preset: 'standard' });

  // Turn 1: FS_NOT_OBSERVED -> read AGENTS.md -> same-arg edit recovery -> apply_patch -> bash [exit code: 1] -> PTC .ptc-repl-1.js error
  push('turn/start', { turn: 1 });
  push('step/start', { turn: 1, step: 1 });
  push('system/message', {
    turn: 1,
    step: 1,
    message: {
      id: 'sys-1',
      role: 'system',
      content: [
        { type: 'text', text: 'You are DSH 0.4 E2E test harness assistant.' },
        { type: 'text', text: '# Project Instructions (AGENTS.md)\nAlways verify edits with unit tests and keep outputs concise.' },
      ],
      source: {
        kind: 'system-prompt',
        sections: [
          { name: 'base-identity', state: 'active', order: 0, contentIndex: 0 },
          { name: 'agent-instructions', state: 'active', order: 10, contentIndex: 1 },
        ],
      },
    },
  }, { surfaceOp: 'append' });
  const user1Seq = push('user/message', {
    id: 'usr-1',
    role: 'user',
    content: [
      { type: 'text', text: 'Inspect AGENTS.md, update sample.txt via apply_patch, and run verification checks.' },
      {
        type: 'image',
        attachment: {
          attachmentId: 'att-e2e-01',
          mediaType: 'image/png',
          bytes: 4096,
          width: 320,
          height: 180,
          name: 'screenshot.png',
        },
      },
    ],
    source: { kind: 'user' },
  }, { surfaceOp: 'append' });
  push('session/title', { title: 'DSH 0.4 E2E Acceptance Session', messageSeqs: [], source: { kind: 'user' } });

  push('request/header', {
    reason: 'initial',
    header: {
      config: { provider: 'deepseek', model: 'deepseek-chat' },
      tools: [
        { name: 'read', description: 'Read a local file', parameters: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } },
        { name: 'edit', description: 'Edit a local file', parameters: { type: 'object', properties: { file_path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } }, required: ['file_path'] } },
        { name: 'apply_patch', description: 'Apply unified patch', parameters: { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] } },
        { name: 'bash', description: 'Run bash shell command', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
        { name: 'run_code', description: 'Execute PTC script', parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] } },
      ],
    },
  });
  const editArgs = JSON.stringify({ file_path: sampleFile, old_string: 'v1', new_string: 'v2' });
  const readArgs = JSON.stringify({ file_path: sampleFile });
  const patchArgs = JSON.stringify({
    input: `*** Begin Patch\n*** Update File: ${patchFile}\n@@\n-line one\n+line one updated\n+line two added\n*** End Patch`,
  });
  const bashArgs = JSON.stringify({ command: 'rg missing-needle src' });
  const ptcArgs = JSON.stringify({ code: 'const x = missingHelper();\nreturn x;' });

  const asst1Seq = push('assistant/message', {
    turn: 1,
    step: 1,
    message: {
      id: 'asst-1',
      role: 'assistant',
      content: [
        { type: 'text', text: 'Updating sample files and checking repository instructions.' },
        { type: 'tool-call', id: 'call-edit-1', name: 'edit', arguments: editArgs },
        { type: 'tool-call', id: 'call-read-1', name: 'read', arguments: readArgs },
        { type: 'tool-call', id: 'call-edit-2', name: 'edit', arguments: editArgs },
        { type: 'tool-call', id: 'call-patch-1', name: 'apply_patch', arguments: patchArgs },
        { type: 'tool-call', id: 'call-bash-1', name: 'bash', arguments: bashArgs },
        { type: 'tool-call', id: 'call-ptc-1', name: 'run_code', arguments: ptcArgs },
      ],
      source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' },
    },
    usage: { inputTokens: 1200, cacheReadTokens: 800, cacheWriteTokens: 100, outputTokens: 140, totalTokens: 2240 },
    stream: [],
  }, { surfaceOp: 'append' });

  push('tool/call', { turn: 1, step: 1, callId: 'call-edit-1', name: 'edit', arguments: editArgs });
  push('tool/result', {
    turn: 1,
    step: 1,
    callId: 'call-edit-1',
    error: { name: 'FileSystemError', code: 'FS_NOT_OBSERVED', message: 'File must be read before editing.' },
    message: {
      id: 'res-edit-1',
      role: 'tool',
      toolCallId: 'call-edit-1',
      isError: true,
      content: [{ type: 'text', text: 'FS_NOT_OBSERVED: File must be read before editing.' }],
      source: { kind: 'tool', callId: 'call-edit-1' },
    },
  }, { surfaceOp: 'append' });

  push('tool/call', { turn: 1, step: 1, callId: 'call-read-1', name: 'read', arguments: readArgs });
  const readResultSeq = push('tool/result', {
    turn: 1,
    step: 1,
    callId: 'call-read-1',
    message: {
      id: 'res-read-1',
      role: 'tool',
      toolCallId: 'call-read-1',
      content: [{ type: 'text', text: '# AGENTS.md\nAlways verify edits with unit tests.\n'.repeat(24) }],
      source: { kind: 'tool', callId: 'call-read-1' },
    },
  }, { surfaceOp: 'append' });

  push('tool/call', { turn: 1, step: 1, callId: 'call-edit-2', name: 'edit', arguments: editArgs });
  push('tool/result', {
    turn: 1,
    step: 1,
    callId: 'call-edit-2',
    message: {
      id: 'res-edit-2',
      role: 'tool',
      toolCallId: 'call-edit-2',
      content: [{ type: 'text', text: 'Edited AGENTS.md successfully.' }],
      source: { kind: 'tool', callId: 'call-edit-2' },
    },
  }, { surfaceOp: 'append' });

  push('tool/call', { turn: 1, step: 1, callId: 'call-patch-1', name: 'apply_patch', arguments: patchArgs });
  push('tool/result', {
    turn: 1,
    step: 1,
    callId: 'call-patch-1',
    meta: {
      diffs: [{
        path: patchFile,
        hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ['-line one', '+line one updated', '+line two added'] }],
      }],
    },
    message: {
      id: 'res-patch-1',
      role: 'tool',
      toolCallId: 'call-patch-1',
      content: [{ type: 'text', text: 'Applied patch to sample.txt (+2/-1).' }],
      source: { kind: 'tool', callId: 'call-patch-1' },
    },
  }, { surfaceOp: 'append' });

  push('tool/call', { turn: 1, step: 1, callId: 'call-bash-1', name: 'bash', arguments: bashArgs });
  push('tool/result', {
    turn: 1,
    step: 1,
    callId: 'call-bash-1',
    message: {
      id: 'res-bash-1',
      role: 'tool',
      toolCallId: 'call-bash-1',
      content: [{ type: 'text', text: '[exit code: 1]' }],
      source: { kind: 'tool', callId: 'call-bash-1' },
    },
  }, { surfaceOp: 'append' });

  push('tool/call', { turn: 1, step: 1, callId: 'call-ptc-1', name: 'run_code', arguments: ptcArgs });
  push('tool/ptc-dispatch-start', { rootCallId: 'call-ptc-1', parentCallId: 'call-ptc-1', subCallId: 'ptc-inner-1', name: 'read', arguments: readArgs });
  push('tool/ptc-dispatch', { rootCallId: 'call-ptc-1', parentCallId: 'call-ptc-1', subCallId: 'ptc-inner-1', name: 'read', arguments: readArgs, content: [{ type: 'text', text: 'ok' }] });
  const ptcResultSeq = push('tool/result', {
    turn: 1,
    step: 1,
    callId: 'call-ptc-1',
    error: { name: 'CodeRunError', code: 'CODE_RUN_FAILED', message: 'code run failed (exception): ReferenceError: missingHelper is not defined' },
    message: {
      id: 'res-ptc-1',
      role: 'tool',
      toolCallId: 'call-ptc-1',
      isError: true,
      content: [{
        type: 'text',
        text: 'code run failed (exception): ReferenceError: missingHelper is not defined\n.ptc-repl-1.js:1:11\nconst x = missingHelper();\n          ^\nReferenceError: missingHelper is not defined\n    at .ptc-repl-1.js:1:11',
      }],
      source: { kind: 'tool', callId: 'call-ptc-1' },
    },
  }, { surfaceOp: 'append' });

  push('step/end', { turn: 1, step: 1 });
  push('turn/end', { turn: 1, reason: { kind: 'completed' } });

  // Turn 2: compaction/prune + image/offload + compaction/summary (<recent-messages>) + subagent/catalog
  push('turn/start', { turn: 2 });
  push('user/message', {
    id: 'usr-2',
    role: 'user',
    content: [{ type: 'text', text: 'Summarize retained context after compaction.' }],
    source: { kind: 'user' },
  }, { surfaceOp: 'append' });

  push('compaction/prune', {
    shadowedRange: { start: readResultSeq, end: readResultSeq },
    shadowedSeqs: [readResultSeq],
    shadowedTokenCount: 180,
  });
  const prunedReadSeq = push('tool/result', {
    turn: 1,
    step: 1,
    callId: 'call-read-1',
    message: {
      id: 'res-read-1',
      role: 'tool',
      toolCallId: 'call-read-1',
      content: [{ type: 'text', text: '[pruned tool output]' }],
      source: { kind: 'tool', callId: 'call-read-1' },
    },
  }, {
    surfaceOp: { op: 'replace', startSeq: readResultSeq, endSeq: readResultSeq },
    sourceEventSeqs: [readResultSeq],
  });

  const shadowedForCompact = events
    .filter(e => e.seq >= asst1Seq && e.seq <= ptcResultSeq && e.surfaceOp !== undefined)
    .map(e => (e.seq === readResultSeq ? prunedReadSeq : e.seq));

  push('image/offload', { targets: [{ seq: user1Seq, imageIndexes: [0] }] });
  push('compaction/start', { compactionId: 'cmp-e2e-1', turn: 2 });
  push('compaction/summary', {
    compactionId: 'cmp-e2e-1',
    summary: [{ type: 'text', text: 'Turn 1 read AGENTS.md, recovered edit after FS_NOT_OBSERVED, and applied sample.txt patch.' }],
    shadowedRange: { start: asst1Seq, end: ptcResultSeq },
    shadowedSeqs: shadowedForCompact,
    shadowedTokenCount: 1600,
    provider: 'deepseek',
    model: 'deepseek-chat',
    omittedCount: 1,
    maxTokens: 4000,
  });
  push('user/message', {
    id: 'cmp-1',
    role: 'user',
    content: [{
      type: 'text',
      text: '<summary>Turn 1 read AGENTS.md, recovered edit after FS_NOT_OBSERVED, and applied sample.txt patch.</summary>\n<recent-messages>\nUser asked to verify AGENTS.md and patch sample.txt.\n</recent-messages>',
    }],
    source: { kind: 'compact-checkpoint', compactionId: 'cmp-e2e-1' },
  }, {
    surfaceOp: { op: 'replace', startSeq: asst1Seq, endSeq: ptcResultSeq },
    sourceEventSeqs: shadowedForCompact,
  });
  push('compaction/end', { compactionId: 'cmp-e2e-1', turn: 2 });

  push('subagent/catalog', {
    version: 3,
    childId: 'e2e-child-01',
    name: 'reviewer',
    label: 'Code reviewer subagent',
    mode: 'continuable',
    childCreatedAt: t0 + 15000,
  });

  push('step/start', { turn: 2, step: 1 });
  push('assistant/message', {
    turn: 2,
    step: 1,
    message: {
      id: 'asst-2',
      role: 'assistant',
      content: [{ type: 'text', text: 'Compaction completed; retained summary and AGENTS.md instructions are active.' }],
      source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' },
    },
    usage: { inputTokens: 520, cacheReadTokens: 180, cacheWriteTokens: 0, outputTokens: 64, totalTokens: 764 },
    stream: [],
  }, { surfaceOp: 'append' });
  push('step/end', { turn: 2, step: 1 });
  push('turn/end', { turn: 2, reason: { kind: 'completed' } });

  // Validate against the exact installed DSH 0.4 session persistence & store contracts before writing!
  validateStoredEvents(header, structuredClone(events), 'e2e-fixture');
  const { type: _type, ...sessionHeader } = header;
  checkSessionLog(sessionId, sessionHeader, events, 0, 'restore');
  foldSurface(events, currentSessionMessageProjections);
  return { header, events };
}

async function writeCompressedSession(dshHome, header, events) {
  const { Context } = await import('@deepseek-ai/cordis');
  const { JsonlSessionPersistence } = await import('@deepseek-ai/dsh-session-persistence-jsonl');
  const root = join(dshHome, 'sessions');
  const ctx = new Context();
  const persistence = new JsonlSessionPersistence(ctx, { root });
  const { type: _type, ...sessionHeader } = header;
  const handle = await persistence.create(sessionHeader);
  try {
    await handle.append(events);
  } finally {
    await handle.close();
  }
  const verify = await persistence.open(sessionHeader.id, 'read');
  try {
    const readBack = await verify.read(0);
    assert.equal(readBack.events.length, events.length, 'round-trip read-back must decode all fixture events');
  } finally {
    await verify.close();
  }
  return persistence.locate(sessionHeader).path;
}

function writeWorkspaceStorage(dshHome, workspaceId, envId, projectDir, sessionId) {
  const nowIso = new Date().toISOString();
  const dir = join(dshHome, 'storages');
  mkdirSync(dir, { recursive: true });
  const doc = {
    unit: { name: 'workspace', version: 3 },
    global: {
      initialized: true,
      workspaceIds: [workspaceId],
      archivedSessionIds: [],
      pinnedSessionIds: [],
    },
    tables: {
      workspaces: {
        [workspaceId]: {
          title: 'E2E Workspace',
          defaultEnvironmentId: envId,
          sessionIds: [sessionId],
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      },
      environments: {
        [envId]: {
          resources: [{ kind: 'dir', path: projectDir }],
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      },
    },
  };
  writeFileSync(join(dir, 'workspace.json'), JSON.stringify(doc, null, 2) + '\n', 'utf8');
}

function spawnDshWeb(cliPath, env, timeoutMs) {
  return new Promise((resolveReady, rejectReady) => {
    const child = spawn(process.execPath, [cliPath, '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
      cwd: REPO_ROOT,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let combined = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      rejectReady(new Error(`Timed out waiting for dsh web boot after ${timeoutMs}ms.\nOutput:\n${combined.slice(-2000)}`));
    }, timeoutMs);

    const check = chunk => {
      combined += chunk.toString('utf8');
      const match = combined.match(/https?:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+/);
      if (match && !settled) {
        settled = true;
        clearTimeout(timer);
        resolveReady({ child, authUrl: match[0], logs: () => combined });
      }
    };
    child.stdout.on('data', check);
    child.stderr.on('data', check);
    child.once('exit', (code, signal) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        rejectReady(new Error(`dsh web exited early (code=${code}, signal=${signal}).\nOutput:\n${combined.slice(-2000)}`));
      }
    });
  });
}

async function authenticateOwner(authUrl) {
  const res = await fetch(authUrl, { redirect: 'manual' });
  assert.ok([200, 302, 303, 307].includes(res.status), `token auth should succeed, got HTTP ${res.status}`);
  const cookies = res.headers.getSetCookie().map(entry => entry.split(';')[0]).filter(Boolean);
  assert.ok(cookies.some(c => c.startsWith('dsh-auth-')), `expected dsh-auth-* cookie, got: ${cookies.join(', ')}`);
  return cookies.join('; ');
}

async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    const browserRequire = createRequire(join(REPO_ROOT, 'test/browser/smoke-test.mjs'));
    return await import(pathToFileURL(browserRequire.resolve('playwright')).href);
  }
}

async function runBrowserChecks(authUrl, origin, sessionId) {
  const pw = await loadPlaywright();
  const chromium = pw.chromium ?? pw.default?.chromium;
  const channels = process.env.TRAJECTORY_BROWSER_CHANNEL
    ? [process.env.TRAJECTORY_BROWSER_CHANNEL]
    : [undefined, 'msedge', 'chrome'];
  let browser = null;
  let lastError = null;
  for (const channel of channels) {
    try {
      browser = await chromium.launch(channel ? { channel } : {});
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!browser) throw new Error(`Could not launch Playwright Chromium: ${lastError?.message || lastError}`);

  const results = [];
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageErrors = [];
    const failedResponses = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('response', res => {
      if (res.status() >= 400 && !res.url().endsWith('/favicon.ico')) {
        failedResponses.push(`${res.status()} ${res.url()}`);
      }
    });

    // 1. Exchange token in real browser context
    await page.goto(authUrl, { waitUntil: 'domcontentloaded' });

    // 2. Verify Eval Workspace overview page mounts and resolves workspace + presets
    await page.goto(`${origin}/analysis-view/overview`, { waitUntil: 'networkidle' });
    await page.locator('.preset-options button').first().waitFor({ timeout: 15000 });
    const presetCount = await page.locator('.preset-options button').count();
    assert.ok(presetCount >= 2, `overview should render preset tabs, got ${presetCount}`);
    results.push({ page: 'overview', presets: presetCount });

    // 3. Verify staged Trace page mounts SVG & both turns
    await page.goto(`${origin}/analysis-view/trace?staged=1&session=${encodeURIComponent(sessionId)}`, { waitUntil: 'networkidle' });
    await page.locator('#graph svg, svg#graph').first().waitFor({ timeout: 15000 });
    const turnCount = await page.locator('#turn-list button, #turn-list [data-turn]').count();
    assert.ok(turnCount >= 2, `trace page should render at least 2 turns, got ${turnCount}`);
    results.push({ page: 'trace', turns: turnCount });

    // 4. Verify Session Eval page renders metrics + code execution tab
    await page.goto(`${origin}/analysis-view/eval?format=page&session=${encodeURIComponent(sessionId)}`, { waitUntil: 'networkidle' });
    await page.locator('#eval-data').waitFor({ state: 'attached', timeout: 15000 });
    await page.locator('[data-ce-tab="code"]').click();
    await page.locator('#code-execution:not([hidden])').waitFor({ timeout: 10000 });
    results.push({ page: 'eval', codeExecutionVisible: true });

    assert.deepEqual(pageErrors, [], `Browser page errors: ${pageErrors.join(' | ')}`);
    assert.deepEqual(failedResponses, [], `Browser failed responses: ${failedResponses.join(' | ')}`);
  } finally {
    await browser.close();
  }
  return results;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const startedAt = Date.now();
  const dshPkg = require.resolve('@deepseek-ai/dsh/package.json');
  const dshCli = join(dirname(dshPkg), 'lib/bin.js');

  const scratch = mkdtempSync(join(tmpdir(), 'trajectory-dsh-e2e-'));
  const dshHome = join(scratch, 'dsh-home');
  const agentsHome = join(scratch, 'agents-home');
  const rawProjectDir = join(scratch, 'e2e-project');
  mkdirSync(join(rawProjectDir, '.git'), { recursive: true });
  writeFileSync(join(rawProjectDir, 'AGENTS.md'), '# E2E Project Instructions\nAlways verify edits with unit tests.\n', 'utf8');
  writeFileSync(join(rawProjectDir, 'sample.txt'), 'line one\n', 'utf8');
  const projectDir = realpathSync(rawProjectDir);

  const env = {
    ...process.env,
    DSH_HOME: dshHome,
    DSH_AGENTS_HOME: agentsHome,
    DSH_TELEMETRY_DISABLED: 'true',
  };

  let child = null;
  const checks = [];
  const record = (name, detail) => checks.push({ name, ok: true, ...detail });

  try {
    // 1. Install both local plugins via real `dsh plugin --profile web add`
    const install = spawnSync(process.execPath, [
      dshCli, 'plugin', '--profile', 'web', 'add',
      join(REPO_ROOT, 'plugin', 'trajectory-tools'),
      join(REPO_ROOT, 'plugin', 'analysis-view'),
    ], { cwd: scratch, env, windowsHide: true, encoding: 'utf8', timeout: 120_000 });
    if (install.error) throw install.error;
    assert.equal(install.status, 0, `dsh plugin add failed:\n${install.stdout}\n${install.stderr}`);
    record('plugin-install', { plugins: ['dsh-trajectory-tools', 'dsh-analysis-view'] });

    // 2. Write validated v4 zstd session + v3 workspace storage (defaultEnvironmentId only)
    const sessionId = 'e2e-dsh04-session-01';
    const workspaceId = 'ws-e2e-01';
    const envId = 'env-e2e-01';
    const { header, events } = await buildFixtureSession(sessionId, projectDir);
    await writeCompressedSession(dshHome, header, events);
    writeWorkspaceStorage(dshHome, workspaceId, envId, projectDir, sessionId);
    record('fixture-validate', { version: header.version, events: events.length });

    // 3. Boot real DSH Web server
    const booted = await spawnDshWeb(dshCli, env, opts.timeoutMs);
    child = booted.child;
    const origin = new URL(booted.authUrl).origin;
    record('dsh-web-boot', { origin });

    // 4. Verify unauthenticated access is rejected, then exchange token for owner cookie
    const unauth = await fetch(`${origin}/analysis-view/overview-data`);
    assert.ok([401, 403].includes(unauth.status), `unauthenticated /analysis-view/overview-data must be 401/403, got ${unauth.status}`);
    const cookie = await authenticateOwner(booted.authUrl);
    const headers = { cookie, origin, 'sec-fetch-site': 'same-origin' };
    record('owner-auth', { unauthStatus: unauth.status });

    // 5. Verify /analysis-view/overview HTML + /analysis-view/workspace/data.json
    const overviewHtmlRes = await fetch(`${origin}/analysis-view/overview`, { headers });
    assert.equal(overviewHtmlRes.status, 200);
    const overviewHtml = await overviewHtmlRes.text();
    assert.ok(overviewHtml.includes('__trajectoryWorkspace'), 'overview HTML should embed workspace bootstrap');

    const wsDataRes = await fetch(`${origin}/analysis-view/workspace/data.json?workspace=${encodeURIComponent(workspaceId)}`, { headers });
    assert.equal(wsDataRes.status, 200, `workspace/data.json failed: HTTP ${wsDataRes.status}`);
    const wsData = await wsDataRes.json();
    const matchedWs = wsData.workspaces?.find(w => w.id === workspaceId);
    assert.ok(matchedWs, 'workspace list must include v3 workspace');
    assert.equal(matchedWs.path, projectDir, 'v3 workspace directory must resolve via defaultEnvironmentId');
    const standardPreset = wsData.presets?.find(p => p.name === 'standard');
    assert.ok(standardPreset, 'standard preset must be collected');
    assert.ok(
      standardPreset.instructions?.some(item => String(item.path || item.displayPath || '').includes('AGENTS.md')),
      'standard preset should discover project AGENTS.md via resolved workspace directory',
    );
    const standardToolNames = new Set((standardPreset.tools || []).map(t => t.name));
    assert.ok(standardToolNames.has('apply_patch'), 'DSH 0.4 standard preset should include apply_patch');
    const chatPreset = wsData.presets?.find(p => p.name === 'chat');
    if (chatPreset) {
      assert.ok((chatPreset.tools || []).length <= 10, `DSH 0.4 chat preset allow-filter should keep tool list small, got ${(chatPreset.tools || []).length}`);
    }
    record('workspace-data', {
      workspaceResolved: matchedWs.path === projectDir,
      presets: (wsData.presets || []).map(p => p.name),
      standardTools: standardToolNames.size,
      applyPatchEnabled: standardToolNames.has('apply_patch'),
      chatTools: chatPreset ? (chatPreset.tools || []).length : null,
    });

    // 6. Verify /analysis-view/overview-data NDJSON stream
    const overviewStreamRes = await fetch(`${origin}/analysis-view/overview-data`, { headers });
    assert.equal(overviewStreamRes.status, 200);
    const rows = (await overviewStreamRes.text()).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    assert.ok(rows.some(r => r.type === 'start'), 'overview-data must emit start');
    if (!rows.some(r => r.type === 'session' && r.session?.id === sessionId)) {
      const diagCore = await fetch(`${origin}/analysis-view/trace-data?stage=core&view=e2e-diag&session=${encodeURIComponent(sessionId)}`, { headers });
      const diagText = await diagCore.text();
      assert.fail(`overview-data must include seeded v4 zstd session.\nrows=${JSON.stringify(rows)}\ntrace-core=${diagCore.status} ${diagText.slice(0, 800)}\nlogs=${booted.logs().slice(-1500)}`);
    }
    assert.ok(rows.some(r => r.type === 'complete'), 'overview-data must emit complete');
    record('overview-stream', { rows: rows.length });

    // 7. Verify staged /analysis-view/trace & /analysis-view/trace-data stages
    const traceHtmlRes = await fetch(`${origin}/analysis-view/trace?staged=1&session=${encodeURIComponent(sessionId)}`, { headers });
    assert.equal(traceHtmlRes.status, 200);
    const traceHtml = await traceHtmlRes.text();
    assert.ok(traceHtml.includes('window.__geistBoot') || traceHtml.includes('trace-data'), 'staged trace HTML shell valid');

    const coreRes = await fetch(`${origin}/analysis-view/trace-data?stage=core&view=e2e&session=${encodeURIComponent(sessionId)}`, { headers });
    assert.equal(coreRes.status, 200);
    const core = await coreRes.json();
    assert.ok(core.cut, 'core stage must return cut token');
    assert.equal(core.payload?.sessions?.[0]?.turns?.length, 2, 'trace core must contain 2 turns');

    for (const stage of ['context', 'details', 'actors']) {
      const stageRes = await fetch(
        `${origin}/analysis-view/trace-data?stage=${stage}&view=e2e&session=${encodeURIComponent(sessionId)}&cut=${encodeURIComponent(core.cut)}`,
        { headers },
      );
      assert.equal(stageRes.status, 200, `trace-data stage=${stage} must return 200`);
      const stageJson = await stageRes.json();
      assert.equal(stageJson.sessionId, sessionId);
    }
    record('trace-staged', { cut: core.cut, turns: core.payload.sessions[0].turns.length });

    // 8. Verify /analysis-view/eval (JSON & HTML page)
    const evalJsonRes = await fetch(`${origin}/analysis-view/eval?session=${encodeURIComponent(sessionId)}`, { headers });
    assert.equal(evalJsonRes.status, 200);
    const evalJson = await evalJsonRes.json();
    assert.ok(evalJson && typeof evalJson === 'object');

    const evalPageRes = await fetch(`${origin}/analysis-view/eval?format=page&session=${encodeURIComponent(sessionId)}`, { headers });
    assert.equal(evalPageRes.status, 200);
    const evalPageHtml = await evalPageRes.text();
    const evalDataMatch = evalPageHtml.match(/id="eval-data"[^>]*>([\s\S]*?)<\/script>/);
    assert.ok(evalDataMatch, 'eval page must embed eval-data JSON');
    const evalData = JSON.parse(evalDataMatch[1]);
    const ptcRow = evalData.codeExecution?.rows?.find(row => row.name === 'run_code');
    assert.ok(ptcRow, `eval codeExecution should capture run_code PTC error: ${JSON.stringify(evalData.codeExecution)}`);
    assert.equal(ptcRow.code, 'CODE_EXCEPTION', `PTC exception should attribute as CODE_EXCEPTION, got ${ptcRow.code}`);
    const ptcFrame = ptcRow.codeFrames?.find(frame => String(frame.file || '').includes('.ptc-repl-1.js'));
    assert.ok(ptcFrame && ptcFrame.line === 1 && ptcFrame.lines?.length >= 1, `PTC error should extract aligned .ptc-repl-1.js code frame: ${JSON.stringify(ptcRow.codeFrames)}`);
    const bashCount = evalData.codeExecution?.counts?.find(row => row.executor === 'Bash');
    assert.ok(bashCount && bashCount.calls === 1 && bashCount.errors === 0, 'bash [exit code: 1] must not inflate tool error counts');
    const fsGuardFound = JSON.stringify(evalData).includes('FS_NOT_OBSERVED');
    assert.ok(fsGuardFound, 'eval data should preserve FS_NOT_OBSERVED failure');
    record('session-eval', {
      ptcCode: ptcRow.code,
      ptcFrameFile: ptcFrame.file,
      ptcFrameLine: ptcFrame.line,
      bashCalls: bashCount.calls,
      fsGuardFound,
    });

    // 9. Verify /analysis-view/current-context & lazy /body read
    const ccRes = await fetch(`${origin}/analysis-view/current-context?session=${encodeURIComponent(sessionId)}`, { headers });
    assert.equal(ccRes.status, 200);
    const cc = await ccRes.json();
    assert.ok(cc.version, 'current-context must return snapshot version');
    const firstItem = cc.items?.[0];
    assert.ok(firstItem?.id, 'current-context must return retained items');
    const ccBodyRes = await fetch(
      `${origin}/analysis-view/current-context/body?session=${encodeURIComponent(sessionId)}&version=${encodeURIComponent(cc.version)}&item=${encodeURIComponent(firstItem.id)}`,
      { headers },
    );
    assert.equal(ccBodyRes.status, 200, 'current-context/body must return 200 for valid version');
    const ccBody = await ccBodyRes.json();
    assert.ok(typeof ccBody.text === 'string' && ccBody.text.length > 0, 'current-context/body should return item text');
    record('current-context', { items: cc.items.length, bodyChars: ccBody.text.length });

    // 10. Verify /analysis-view/search
    const searchRes = await fetch(`${origin}/analysis-view/search?session=${encodeURIComponent(sessionId)}&q=AGENTS.md`, { headers });
    assert.equal(searchRes.status, 200);
    const searchJson = await searchRes.json();
    assert.equal(searchJson.ok, true);
    assert.ok(searchJson.totalMatches >= 1 && searchJson.matchedTurns >= 1, `conversation search should find AGENTS.md: ${JSON.stringify(searchJson)}`);
    record('conversation-search', { totalMatches: searchJson.totalMatches, matchedTurns: searchJson.matchedTurns });

    // 11. Optional Layer 2: real headless browser rendering assertions
    let browserResults = null;
    if (opts.browser) {
      browserResults = await runBrowserChecks(booted.authUrl, origin, sessionId);
      record('browser-ui', { pages: browserResults });
    }

    const summary = {
      ok: true,
      mode: opts.browser ? 'http+browser' : 'http-contract',
      elapsedMs: Date.now() - startedAt,
      checks,
    };
    if (opts.json) console.log(JSON.stringify(summary, null, 2));
    else {
      console.log(`DSH 0.4 E2E acceptance PASSED (${summary.mode}, ${summary.elapsedMs}ms):`);
      for (const item of checks) console.log(`  ✔ ${item.name}`);
    }
  } finally {
    if (child && !child.killed) {
      child.kill();
      await new Promise(resolveExit => {
        const t = setTimeout(resolveExit, 3000);
        child.once('exit', () => { clearTimeout(t); resolveExit(); });
      });
    }
    if (!opts.keepTemp && dirname(scratch) === resolve(tmpdir()) && basename(scratch).startsWith('trajectory-dsh-e2e-')) {
      rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}

main().catch(error => {
  console.error('DSH 0.4 E2E acceptance FAILED:', error?.stack || error);
  process.exitCode = 1;
});
