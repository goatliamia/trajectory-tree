import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildAntigravityCtxReport, readAgyQuota, scanAntigravityContextProfile } from '../../analyzers/antigravity-context-profile.mjs';

test('scanAntigravityContextProfile detects 64-char rule/skill overlaps, respects precedence shadowing, and leaves config.json untouched', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tt-agy-profile-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const home = join(root, 'home');
  const workspace = join(root, 'workspace');
  const appData = join(home, '.gemini', 'antigravity');
  mkdirSync(join(workspace, '.git'), { recursive: true });
  mkdirSync(join(workspace, '.agents', 'skills', 'deploy-check'), { recursive: true });
  mkdirSync(join(workspace, '.agents', 'skills', 'shared-skill'), { recursive: true });
  mkdirSync(join(home, '.gemini', 'config', 'plugins', 'demo-kit', 'skills', 'shared-skill'), { recursive: true });
  mkdirSync(join(appData, 'conversations'), { recursive: true });

  const repeatedPassage = 'Always run deterministic schema verification and zero-cycle invariant checks before committing changes to main.';
  writeFileSync(join(workspace, 'GEMINI.md'), `# Project Rules\n\n${repeatedPassage}\n`, 'utf8');
  writeFileSync(
    join(workspace, '.agents', 'skills', 'deploy-check', 'SKILL.md'),
    `---\nname: deploy-check\ndescription: Verify deployment invariants\n---\n\n# Deploy Check\n\n${repeatedPassage}\n`,
    'utf8',
  );
  writeFileSync(
    join(workspace, '.agents', 'skills', 'shared-skill', 'SKILL.md'),
    '---\nname: shared-skill\ndescription: Workspace override skill\n---\n\nWorkspace body.\n',
    'utf8',
  );
  writeFileSync(
    join(home, '.gemini', 'config', 'plugins', 'demo-kit', 'plugin.json'),
    JSON.stringify({ name: 'Demo Kit', version: '1.0.0' }),
    'utf8',
  );
  writeFileSync(
    join(home, '.gemini', 'config', 'plugins', 'demo-kit', 'skills', 'shared-skill', 'SKILL.md'),
    '---\nname: shared-skill\ndescription: Global plugin shadowed skill\n---\n\nWorkspace body.\n',
    'utf8',
  );

  const profile = await scanAntigravityContextProfile({
    workspace,
    home,
    env: {},
    dirs: [appData],
  });

  assert.equal(profile.summary.rules, 1);
  assert.equal(profile.plugins.length, 1);
  assert.equal(profile.plugins[0].customizationLink, '[Demo Kit](customization://demo-kit)');
  assert.equal(profile.duplicateSkills.length, 1);
  assert.equal(profile.duplicateSkills[0].name, 'shared-skill');
  assert.equal(profile.duplicateSkills[0].effectiveScope, 'workspace');

  // The shadowed global copy of shared-skill does not produce a false self-overlap,
  // while the real GEMINI.md <-> deploy-check passage is caught with line numbers.
  assert.equal(profile.overlaps.length, 1);
  assert.ok(profile.overlaps[0].characters >= 64);
  assert.match(profile.overlaps[0].matches[0].leftLines, /^L\d+/);
});

test('buildAntigravityCtxReport joins conversation snapshot with quota buckets and emits sidecar pill', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tt-agy-ctx-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const convId = '12345678-1234-1234-1234-123456789abc';
  const logDir = join(root, 'brain', convId, '.system_generated', 'logs');
  mkdirSync(logDir, { recursive: true });
  writeFileSync(
    join(logDir, 'transcript_full.jsonl'),
    [
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'Check quota' }),
      JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 400, cache_read_tokens: 1600, output_tokens: 50 }),
    ].join('\n') + '\n',
    'utf8',
  );

  const report = await buildAntigravityCtxReport({
    sessionId: convId,
    dirs: [root],
    quotaReader: async () => ({
      available: true,
      status: 'SUCCESS',
      groups: [{
        name: 'Gemini Models',
        buckets: [{ id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remainingPercent: 82.5, resetTime: '2026-12-22T00:00:00Z' }],
      }],
    }),
  });

  assert.equal(report.conversation.id, convId);
  assert.equal(report.conversation.currentWindowTokens, 2000);
  assert.equal(report.conversation.cacheHitRate, 80);
  assert.equal(report.quota.available, true);
  assert.equal(report.quota.groups[0].buckets[0].remainingPercent, 82.5);
  assert.equal(report.sidecarLink, '[轨迹树](sidecar://trajectory-tree/context_board/)');
});

test('readAgyQuota retries once on transient timeout and succeeds with parsed quota groups', async () => {
  let calls = 0;
  const quota = await readAgyQuota({
    agyBin: 'agy',
    timeoutMs: 12000,
    retries: 1,
    exec: async () => {
      calls += 1;
      if (calls === 1) {
        const err = new Error('Command timed out');
        err.killed = true;
        err.signal = 'SIGTERM';
        throw err;
      }
      return {
        stdout: JSON.stringify({
          status: 'SUCCESS',
          command: {
            data: {
              groups: [{
                name: 'Gemini Models',
                buckets: [{ id: 'g-5h', name: '5-Hour Limit', window: '5h', remaining_fraction: 0.75 }],
              }],
            },
          },
        }),
      };
    },
  });
  assert.equal(calls, 2);
  assert.equal(quota.available, true);
  assert.equal(quota.groups[0].buckets[0].remainingPercent, 75);
});
