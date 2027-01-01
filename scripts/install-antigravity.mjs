#!/usr/bin/env node
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { EVAL_PAGE_ASSETS } from '../plugin/analysis-view/lib/eval/render.mjs';
import { syncAntigravity } from './sync-antigravity.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = join(root, 'plugin/antigravity/');

function walkRelative(dir, prefix) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walkRelative(join(dir, entry.name), rel));
    else out.push(rel);
  }
  return out;
}

function collectSidecarFiles() {
  return [
    'plugin.json', 'assets/logo.svg',
    ...['sidecar.json', 'package.json', 'index.html', 'main.mjs', 'usage-data.mjs', 'usage-cache.mjs', 'usage-worker.mjs',
      'app.js', 'styles.css', 'fonts/Geist-Variable.woff2', 'fonts/GeistMono-Variable.woff2', 'fonts/LICENSE.txt']
      .map(name => 'sidecars/context_board/' + name),
    ...walkRelative(join(source, 'sidecars/context_board/native'), 'sidecars/context_board/native'),
  ];
}

function collectBundledRuntimeFiles() {
  const copied = new Set();
  const external = new Set();
  function trace(relPath) {
    const absolute = resolve(root, relPath);
    const rel = relative(root, absolute).replaceAll('\\', '/');
    if (rel.startsWith('..') || isAbsolute(rel) || /(^|\/)(?:\.dsh|node_modules|logs|experiments|fixtures)(\/|$)/.test(rel)) {
      throw new Error('Non-package runtime source: ' + relPath);
    }
    if (copied.has(rel)) return;
    copied.add(rel);
    if (!/\.(?:mjs|js)$/.test(absolute)) return;
    const text = readFileSync(absolute, 'utf8');
    for (const match of text.matchAll(/^\s*(?:import|export)\b[^\r\n]*?\bfrom\s*['"]([^'"\n]+)['"]|\bimport\(\s*['"]([^'"\n]+)['"]/gm)) {
      const spec = match[1] || match[2];
      if (spec.startsWith('.')) trace(relative(root, resolve(dirname(absolute), spec)));
      else if (!spec.startsWith('node:')) external.add(spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/'));
    }
  }
  for (const entry of [
    'bin/trajectory-tree.mjs',
    'scripts/cli.mjs',
    'scripts/trajectory-query.mjs',
    'scripts/trajectory-report.mjs',
    'scripts/trajectory-view.mjs',
  ]) trace(entry);
  for (const file of [
    'package.json', 'LICENSE',
    'view/commands.html', 'view/commands.js',
    'report/base.css', 'report/style.css', 'report/layout.css', 'report/assembly.css',
    'report/runtime.js', 'report/AUTHORING.md', 'report/WRITING.md',
    'design/primitives.css', 'design/DESIGN.md', 'design/icons.svg',
  ]) trace(file);
  for (const name of [
    'page.html', 'page.js', 'shared/visual-tokens.css', 'shared/context-observation.css',
    'shared/context-observation.js', 'shared/context-trend-geometry.js',
    'fonts/Geist-Variable.woff2', 'fonts/GeistMono-Variable.woff2', 'fonts/LICENSE.txt',
  ]) trace('plugin/analysis-view/lib/trace/' + name);
  for (const name of ['pi-host.js', 'codex-host.js', 'claude-host.js', 'antigravity-host.js']) {
    trace('view/assets/' + name);
  }
  for (const name of [...EVAL_PAGE_ASSETS, 'views.css', 'diagnosis-gesture.js', 'diagnosis-trace.js']) {
    trace('plugin/analysis-view/lib/eval/' + name);
  }
  for (const name of ['page.html', 'style.css', 'occupancy.js', 'app.js']) {
    trace('plugin/analysis-view/lib/eval/overview/' + name);
  }
  return { runtimeFiles: [...copied].sort(), externalDeps: [...external].sort() };
}

export const INSTALL_FILES = [
  ...collectSidecarFiles(),
  ...walkRelative(join(source, 'skills'), 'skills'),
];

export function installAntigravity(destination) {
  const target = resolve(destination);
  if (target === resolve(source)) throw new Error('Install destination must differ from the plugin source.');

  // 1. Copy sidecar UI & plugin manifest
  for (const file of collectSidecarFiles()) {
    const outPath = join(target, file);
    mkdirSync(dirname(outPath), { recursive: true });
    copyFileSync(join(source, file), outPath);
  }

  // 2. Copy bundled skills with relative paths rewritten from ../../../../ to ../../
  for (const relSkillFile of walkRelative(join(source, 'skills'), 'skills')) {
    const srcPath = join(source, relSkillFile);
    const outPath = join(target, relSkillFile);
    mkdirSync(dirname(outPath), { recursive: true });
    const content = readFileSync(srcPath, 'utf8').replaceAll('../../../../', '../../');
    writeFileSync(outPath, content, 'utf8');
  }

  // 3. Bundle self-contained CLI, forensic query, context-profile, and report runtime
  const { runtimeFiles, externalDeps } = collectBundledRuntimeFiles();
  for (const relFile of runtimeFiles) {
    if (relFile === 'package.json') continue; // keep plugin root clean; write minimal module package.json below
    const outPath = join(target, relFile);
    mkdirSync(dirname(outPath), { recursive: true });
    copyFileSync(join(root, relFile), outPath);
  }
  const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  writeFileSync(join(target, 'package.json'), JSON.stringify({
    name: 'trajectory-tree-antigravity',
    version: rootPkg.version,
    private: true,
    type: 'module',
    license: 'MIT',
  }, null, 2) + '\n', 'utf8');

  for (const dep of externalDeps) {
    if (dep !== 'typebox') throw new Error('Unexpected external dependency in Antigravity bundle: ' + dep);
    const req = createRequire(new URL('../plugin/portable-tools/package.json', import.meta.url));
    let depDir = dirname(realpathSync(req.resolve(dep)));
    while (!existsSync(join(depDir, 'package.json')) || JSON.parse(readFileSync(join(depDir, 'package.json'), 'utf8')).name !== dep) {
      const parent = dirname(depDir);
      if (parent === depDir) throw new Error('Cannot resolve dependency root: ' + dep);
      depDir = parent;
    }
    const dstDep = join(target, 'node_modules', dep);
    rmSync(dstDep, { recursive: true, force: true });
    cpSync(depDir, dstDep, { recursive: true });
  }

  const legacyWidget = join(target, 'sidecars/context_board/widget-cli.mjs');
  if (existsSync(legacyWidget) && readFileSync(legacyWidget, 'utf8').includes('agy-context-live.html')) unlinkSync(legacyWidget);
  return target;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2), destAt = args.indexOf('--dest');
  if (args.some((arg, i) => !['--stage-only', '--build-only', '--dest'].includes(arg) && !(destAt >= 0 && i === destAt + 1))) {
    throw new Error('Usage: node scripts/install-antigravity.mjs [--build-only] [--dest <plugin-directory>]');
  }
  if (destAt >= 0 && (!args[destAt + 1] || args[destAt + 1].startsWith('--'))) throw new Error('--dest requires a plugin directory');
  syncAntigravity();
  if (args.includes('--stage-only') || args.includes('--build-only')) {
    console.log(JSON.stringify({ ok: true, built: source }));
  } else {
    const defaultGlobalDest = join(homedir(), '.gemini/config/plugins/trajectory-tree');
    const dest = destAt >= 0 ? args[destAt + 1] : defaultGlobalDest;
    const pluginDir = installAntigravity(dest);
    // Clean up our own legacy standalone global ~/.gemini/config/skills/ctx prototype if installing globally
    if (resolve(dest) === resolve(defaultGlobalDest)) {
      const legacyGlobalCtx = join(homedir(), '.gemini/config/skills/ctx/SKILL.md');
      if (existsSync(legacyGlobalCtx) && readFileSync(legacyGlobalCtx, 'utf8').includes('sidecar://trajectory-tree/context_board/')) {
        rmSync(dirname(legacyGlobalCtx), { recursive: true, force: true });
      }
    }
    console.log(JSON.stringify({ ok: true, pluginDir }));
  }
}
