#!/usr/bin/env node
// Cross-platform native test runner: automatically discovers all *-test.mjs under test/
// (excluding test/browser/, which runs under Playwright) plus portable-tools package tests.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));

function collectTests(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'browser' || entry.name === 'fixtures') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectTests(full, out);
    else if (entry.name.endsWith('-test.mjs')) out.push(relative(root, full).replaceAll('\\', '/'));
  }
  return out.sort();
}

const files = collectTests(join(root, 'test'));
console.log(`Discovered ${files.length} native test suites under test/`);

const mainRun = spawnSync(process.execPath, ['--test', ...files], {
  cwd: root,
  stdio: 'inherit',
  windowsHide: true,
});
if (mainRun.status !== 0) process.exit(mainRun.status ?? 1);

const portableRun = spawnSync(
  process.execPath,
  ['test.mjs'],
  { cwd: join(root, 'plugin/portable-tools'), stdio: 'inherit', windowsHide: true }
);
if (portableRun.status !== 0) process.exit(portableRun.status ?? 1);

const transportsRun = spawnSync(
  process.execPath,
  ['transports-test.mjs'],
  { cwd: join(root, 'plugin/portable-tools'), stdio: 'inherit', windowsHide: true }
);
if (transportsRun.status !== 0) process.exit(transportsRun.status ?? 1);
