#!/usr/bin/env node
// Clean-room end-to-end distribution verifier for every user-facing install channel:
//   1. Unified DSH plugin tarball (`npm pack` on plugin/dsh -> dsh-trajectory-tree)
//   2. Antigravity plugin install (`scripts/install-antigravity.mjs`)
//   3. Portable host bundles (`codex`, `claude`, `pi` via `scripts/package-trajectory.mjs`)
// Every artifact is extracted/copied into an isolated temp directory OUTSIDE the repository
// so any missing package.json `files` entry, broken relative import, missing worker file,
// or leaked monorepo dependency fails immediately.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as zlib from 'node:zlib';
import { installAntigravity } from './install-antigravity.mjs';

const REPO = resolve(fileURLToPath(new URL('../', import.meta.url)));
const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|new\s+URL\(\s*)(['"])(\.[^'"\n]+)\1/g;

function runChecked(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    encoding: 'utf8',
    windowsHide: true,
    ...options,
  });
  if (res.error) throw res.error;
  assert.equal(res.status, 0, `${cmd} ${args.join(' ')} failed:\n${res.stdout}\n${res.stderr}`);
  return res;
}

function runNpm(args, options = {}) {
  const npmCli = process.env.npm_execpath;
  if (npmCli && existsSync(npmCli)) {
    return runChecked(process.execPath, [npmCli, ...args], options);
  }
  if (process.platform === 'win32') {
    return runChecked('cmd.exe', ['/d', '/s', '/c', 'npm', ...args], options);
  }
  return runChecked('npm', args, options);
}

function auditRelativeImports(pkgRoot, { skipDirs = new Set(['node_modules']) } = {}) {
  const files = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (skipDirs.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(?:mjs|js|cjs)$/.test(entry.name)) files.push(full);
    }
  }
  walk(pkgRoot);
  const escapes = [];
  const missing = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(IMPORT_RE)) {
      const spec = match[2];
      if (spec.endsWith('/')) continue;
      const target = resolve(dirname(file), spec);
      const rel = relative(pkgRoot, target).replaceAll('\\', '/');
      if (rel.startsWith('..')) escapes.push(`${relative(pkgRoot, file)} -> ${spec}`);
      else if (!existsSync(target)) missing.push(`${relative(pkgRoot, file)} -> ${spec}`);
    }
  }
  assert.deepEqual(escapes, [], `Relative imports escaped isolated package root ${pkgRoot}: ${escapes.join(', ')}`);
  assert.deepEqual(missing, [], `Relative imports point to missing files in ${pkgRoot}: ${missing.join(', ')}`);
  return files.length;
}

function linkHostNodeModules(isolatedRoot) {
  const repoNodeModules = join(REPO, 'node_modules');
  const scopeDir = join(repoNodeModules, '@deepseek-ai');
  if (!existsSync(scopeDir)) return false;
  const targetModules = join(isolatedRoot, 'node_modules');
  mkdirSync(targetModules, { recursive: true });
  symlinkSync(scopeDir, join(targetModules, '@deepseek-ai'), process.platform === 'win32' ? 'junction' : 'dir');
  if (existsSync(join(repoNodeModules, 'acorn'))) {
    symlinkSync(join(repoNodeModules, 'acorn'), join(targetModules, 'acorn'), process.platform === 'win32' ? 'junction' : 'dir');
  }
  return true;
}

function packAndExtract(pkgDir, outDir) {
  const packDir = join(outDir, '_packs');
  mkdirSync(packDir, { recursive: true });
  const packRes = runNpm(['pack', '--pack-destination', packDir, '--ignore-scripts'], { cwd: pkgDir });
  const tgzName = packRes.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1);
  assert.ok(tgzName && tgzName.endsWith('.tgz'), `npm pack did not produce a .tgz in ${pkgDir}: ${packRes.stdout}`);
  const tgzPath = join(packDir, tgzName);
  assert.ok(existsSync(tgzPath), `Packed archive missing: ${tgzPath}`);

  const extractDir = join(outDir, tgzName.replace(/\.tgz$/, ''));
  mkdirSync(extractDir, { recursive: true });
  runChecked('tar', ['-xzf', tgzPath, '-C', extractDir]);
  const pkgRoot = join(extractDir, 'package');
  assert.ok(existsSync(join(pkgRoot, 'package.json')), `Extracted package.json missing in ${extractDir}`);
  return { pkgRoot, tgzName };
}

function assertManifestTargets(pkgRoot) {
  const pkg = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'));
  if (pkg.main) assert.ok(existsSync(join(pkgRoot, pkg.main)), `${pkg.name}: missing main ${pkg.main}`);
  if (pkg.dsh?.bundle?.patch) {
    const patchPath = join(pkgRoot, pkg.dsh.bundle.patch);
    assert.ok(existsSync(patchPath), `${pkg.name}: missing bundle patch ${pkg.dsh.bundle.patch}`);
    assert.ok(readFileSync(patchPath, 'utf8').trim().length > 0, `${pkg.name}: empty bundle patch`);
  }
  for (const [key, target] of Object.entries(pkg.exports ?? {})) {
    const resolvedTarget = typeof target === 'string' ? target : target?.import ?? target?.default;
    if (!resolvedTarget || resolvedTarget.includes('*')) continue;
    assert.ok(existsSync(join(pkgRoot, resolvedTarget)), `${pkg.name}: missing export ${key} -> ${resolvedTarget}`);
  }
  return pkg;
}

async function verifyDshUnified(scratch) {
  const { pkgRoot, tgzName } = packAndExtract(join(REPO, 'plugin/dsh'), scratch);
  const pkg = assertManifestTargets(pkgRoot);
  assert.equal(pkg.name, 'dsh-trajectory-tree');
  const jsCount = auditRelativeImports(pkgRoot);
  for (const required of [
    'lib/dsh-entry.js',
    'lib/settings.js',
    'lib/client.js',
    'lib/skill-policy.js',
    'lib/tools/index.js',
    'lib/tools/search-index.mjs',
    'lib/tools/diagnostic-prompts.js',
    'lib/eval/overview/sqlite-index.mjs',
    'lib/eval/overview/fast-projector.mjs',
    'lib/eval/overview/projector-worker.mjs',
    'lib/eval/workspace/ui/app.js',
    'lib/current-context/panel.js',
    'lib/trace/fonts/Geist-Variable.woff2',
    'report/WRITING.md',
    'skills/trace-analysis/SKILL.md',
    'skills/trajectory-query/SKILL.md',
    'skills/context-profile/SKILL.md',
  ]) {
    assert.ok(existsSync(join(pkgRoot, required)), `${pkg.name}: packed tarball missing ${required}`);
  }

  const hasDshDeps = linkHostNodeModules(dirname(pkgRoot));
  const { OverviewSqliteIndex } = await import(pathToFileURL(join(pkgRoot, 'lib/eval/overview/sqlite-index.mjs')).href);
  const { renderEvalPage } = await import(pathToFileURL(join(pkgRoot, 'lib/eval/render.mjs')).href);
  const { ProjectorPool } = await import(pathToFileURL(join(pkgRoot, 'lib/eval/overview/fast-projector.mjs')).href);
  const prompts = await import(pathToFileURL(join(pkgRoot, 'lib/tools/diagnostic-prompts.js')).href);
  assert.ok(prompts && Object.keys(prompts).length > 0);

  // Verify SQLite WAL index + Turn BM25F/Facet search operates cleanly from the isolated tarball
  const dbPath = join(scratch, 'isolated-eval.sqlite');
  const idx = new OverviewSqliteIndex(dbPath, 'dist-check-v1');
  try {
    await idx.put('s1', '/demo', 'rev-1', { id: 's1', turns: [] }, [{ provider: '', name: 'x' }]);
    const hit = await idx.get('s1', '/demo', 'rev-1');
    assert.equal(hit?.data?.id, 's1');
    assert.ok(idx.getKnownIdSet().has('s1'));
  } finally {
    idx.close();
  }

  // Verify Eval renderer works from isolated tarball
  const html = renderEvalPage({}, { mode: 'portable', diagnosis: { session: 'dist-check' } });
  assert.match(html, /id="eval-data"/);

  // Verify Worker thread (projector-worker.mjs) spawns and projects both overview AND searchDoc from the isolated tarball
  if (typeof zlib.zstdCompressSync === 'function') {
    const zstdFile = join(scratch, 'session.v4.jsonl.zstd');
    const t0 = 1_766_000_000_000;
    const rows = [
      { type: 'session', version: 4, id: 'dist-sess-1', createdAt: t0, cwd: '/demo', agentPreset: 'standard', isSeeded: false, delegationDepth: 0 },
      { seq: 0, type: 'turn/start', time: t0, data: { turn: 1 } },
      { seq: 1, type: 'user/message', time: t0 + 5, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Fix sqlite-index.mjs lock error' }] } },
      { seq: 2, type: 'step/start', time: t0 + 10, data: { turn: 1, step: 1 } },
      { seq: 3, type: 'assistant/message', time: t0 + 20, data: { turn: 1, step: 1, message: { role: 'assistant', source: { kind: 'model', provider: 'p', model: 'm' }, content: [{ type: 'text', text: 'Resolved sqlite lock' }] }, usage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 } } },
      { seq: 4, type: 'step/end', time: t0 + 30, data: { turn: 1, step: 1 } },
      { seq: 5, type: 'turn/end', time: t0 + 40, data: { turn: 1, reason: { kind: 'completed' } } },
    ];
    writeFileSync(zstdFile, zlib.zstdCompressSync(Buffer.from(rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8')));
    const pool = new ProjectorPool({ workers: 1, includePresetContext: false, cr: null });
    const searchIdx = new OverviewSqliteIndex(join(scratch, 'isolated-search.sqlite'), 'dist-search-v1');
    try {
      const res = await pool.run({ filePath: zstdFile, id: 'dist-sess-1', cwd: '/demo', sizeBytes: 1024 });
      assert.equal(res.overview?.cut, 5);
      assert.equal(res.overview?.turns?.length, 1);
      assert.equal(res.searchDoc?.turns?.length, 1);
      await searchIdx.putEntry({ id: 'dist-sess-1', cwd: '/demo', revision: 'rev-1', data: res.overview, models: res.models, searchDoc: res.searchDoc });
      const found = searchIdx.searchTurns({ query: 'sqlite-index.mjs lock', cwd: '/demo' });
      assert.equal(found.items.length, 1);
      assert.equal(found.items[0].session, 'dist-sess-1');
      assert.equal(found.items[0].turnOutcome, 'completed');
    } finally {
      searchIdx.close();
      await pool.dispose();
    }
  }

  // Verify unified Host entry mounts BOTH Web routes AND Forensics tools when host @deepseek-ai/* deps are present
  if (hasDshDeps) {
    const entry = await import(pathToFileURL(join(pkgRoot, 'lib/dsh-entry.js')).href);
    assert.equal(entry.name, 'dsh-trajectory-tree');
    assert.equal(typeof entry.apply, 'function');
    assert.ok(entry.Config);
    const toolsEntry = await import(pathToFileURL(join(pkgRoot, 'lib/tools/index.js')).href);
    assert.equal(typeof toolsEntry.apply, 'function');
    const ws = await import(pathToFileURL(join(pkgRoot, 'lib/eval/workspace-service.mjs')).href);
    assert.equal(typeof ws.EvalWorkspaceService, 'function');
  }
  console.log(`PASS dist[dsh-trajectory-tree]: ${tgzName} (${jsCount} JS modules, isolated Web + Tools + SQLite BM25F + Worker OK)`);
}

async function verifyAntigravityInstall(scratch) {
  const dest = join(scratch, 'antigravity-plugin');
  installAntigravity(dest);
  const jsCount = auditRelativeImports(dest);
  for (const required of [
    'plugin.json',
    'bin/trajectory-tree.mjs',
    'sidecars/context_board/main.mjs',
    'sidecars/context_board/usage-data.mjs',
    'sidecars/context_board/usage-cache.mjs',
    'sidecars/context_board/usage-worker.mjs',
    'sidecars/context_board/app.js',
    'sidecars/context_board/styles.css',
    'skills/ctx/SKILL.md',
    'skills/trace-analysis/SKILL.md',
    'skills/context-profile/SKILL.md',
  ]) {
    assert.ok(existsSync(join(dest, required)), `Antigravity install missing ${required}`);
  }
  // Verify rewritten skill CLI relative paths actually resolve to bin/trajectory-tree.mjs
  for (const skill of ['ctx', 'trace-analysis', 'context-profile']) {
    const skillPath = join(dest, 'skills', skill, 'SKILL.md');
    const text = readFileSync(skillPath, 'utf8');
    for (const match of text.matchAll(/((?:\.\.\/)+bin\/trajectory-tree\.mjs)/g)) {
      const target = resolve(dirname(skillPath), match[1]);
      assert.ok(existsSync(target), `Antigravity skill ${skill} broken CLI relative path: ${match[1]}`);
    }
  }
  // Import sidecar modules & run usage + context API on synthetic isolated data dir
  const { createContextApi } = await import(pathToFileURL(join(dest, 'sidecars/context_board/main.mjs')).href);
  const dataDir = join(scratch, 'agy-appdata');
  const convId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const logFile = join(dataDir, 'brain', convId, '.system_generated/logs/transcript.jsonl');
  mkdirSync(dirname(logFile), { recursive: true });
  writeFileSync(logFile, [
    { step_index: 0, type: 'USER_INPUT', content: 'Smoke test', created_at: '2026-12-20T00:00:00Z' },
    { step_index: 1, type: 'PLANNER_RESPONSE', content: 'Done', input_tokens: 100, output_tokens: 20, created_at: '2026-12-20T00:00:02Z' },
  ].map(r => JSON.stringify(r)).join('\n') + '\n');
  const api = createContextApi({ dirs: [dataDir], conversationId: convId });
  try {
    const ctxSnap = await api.context({});
    assert.equal(ctxSnap.conversationId, convId);
    const usage = await api.usage({ group: 'mode', days: 'all' });
    assert.equal(usage.totals.totalTokens, 120);
    assert.match(await api.traceHtml({}), /id="trace-data"/);
    assert.match(await api.evalHtml({}), /id="eval-data"/);
  } finally {
    api.dispose?.();
  }
  // Run bundled standalone CLI doctor & context-profile from the isolated install directory
  const cli = join(dest, 'bin/trajectory-tree.mjs');
  const docRes = runChecked(process.execPath, [cli, 'doctor', '--json'], { cwd: dest, env: { ...process.env, ANTIGRAVITY_APP_DATA_DIR: dataDir } });
  assert.ok(JSON.parse(docRes.stdout).node?.portableReady);
  const profRes = runChecked(process.execPath, [cli, 'context-profile', '--workspace', dest, '--json'], { cwd: dest, env: { ...process.env, ANTIGRAVITY_APP_DATA_DIR: dataDir } });
  assert.equal(JSON.parse(profRes.stdout).ok, true);
  console.log(`PASS dist[antigravity]: isolated plugin (${jsCount} JS modules, sidecar + skills + CLI OK)`);
}

async function verifyPortableBundles(scratch) {
  for (const host of ['codex', 'claude', 'pi']) {
    runChecked(process.execPath, [join(REPO, 'scripts/package-trajectory.mjs'), '--host', host], { cwd: REPO });
    const builtDir = join(REPO, 'dist', `trajectory-tree-${host}`);
    const isolatedDir = join(scratch, `portable-${host}`);
    cpSync(builtDir, isolatedDir, { recursive: true });
    const jsCount = auditRelativeImports(isolatedDir);
    runChecked(process.execPath, [join(isolatedDir, 'scripts/trajectory-view.mjs'), '--help'], { cwd: isolatedDir });
    const { renderEvalPage } = await import(pathToFileURL(join(isolatedDir, 'plugin/dsh/lib/eval/render.mjs')).href);
    const html = renderEvalPage({}, { mode: 'portable', diagnosis: { session: `dist-${host}` } });
    assert.match(html, /id="eval-data"/);
    console.log(`PASS dist[portable:${host}]: isolated bundle (${jsCount} JS modules, CLI + Eval OK)`);
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'tt-dist-verify-'));
try {
  runChecked(process.execPath, [join(REPO, 'scripts/verify-dsh-git-install.mjs'), '--check'], { cwd: REPO });
  await verifyDshUnified(scratch);
  await verifyAntigravityInstall(scratch);
  await verifyPortableBundles(scratch);
  console.log('ALL DISTRIBUTION CHANNELS VERIFIED IN CLEAN-ROOM ISOLATION.');
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
}
