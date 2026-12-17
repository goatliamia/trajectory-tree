import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));

function walkJs(relDir, out = []) {
  const fullDir = join(root, relDir);
  for (const entry of readdirSync(fullDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = join(fullDir, entry.name);
    if (entry.isDirectory()) walkJs(join(relDir, entry.name), out);
    else if (/\.(?:mjs|js)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const IMPORT_RE = /(?:from\s+|import\s*\(\s*|import\s+)(['"])(\.[^'"\n]+)\1/g;

function relativeImports(filePath) {
  const text = readFileSync(filePath, 'utf8');
  const results = [];
  for (const match of text.matchAll(IMPORT_RE)) {
    const target = resolve(dirname(filePath), match[2]);
    const rel = relative(root, target).replaceAll('\\', '/');
    results.push(rel);
  }
  return results;
}

test('foundational lib/ has zero upward imports into analyzers, view, report, plugin, scripts, docs or test', () => {
  const forbidden = /^(?:analyzers|view|report|plugin|scripts|docs|test)\//;
  const violations = [];
  for (const file of walkJs('lib')) {
    const srcRel = relative(root, file).replaceAll('\\', '/');
    for (const dstRel of relativeImports(file)) {
      if (forbidden.test(dstRel)) violations.push(`${srcRel} -> ${dstRel}`);
    }
  }
  assert.deepEqual(violations, []);
});

test('analyzers/ does not import from scripts/, docs/ or test/', () => {
  const forbidden = /^(?:scripts|docs|test)\//;
  const violations = [];
  for (const file of walkJs('analyzers')) {
    const srcRel = relative(root, file).replaceAll('\\', '/');
    for (const dstRel of relativeImports(file)) {
      if (forbidden.test(dstRel)) violations.push(`${srcRel} -> ${dstRel}`);
    }
  }
  assert.deepEqual(violations, []);
});

test('production directories contain no scattered *-test.mjs files', () => {
  const prodDirs = ['design', 'lib', 'analyzers', 'view', 'report', 'skill', 'scripts'];
  const stray = [];
  for (const dir of prodDirs) {
    for (const file of walkJs(dir)) {
      const rel = relative(root, file).replaceAll('\\', '/');
      if (rel.endsWith('-test.mjs') || rel.endsWith('/test.mjs')) stray.push(rel);
    }
  }
  assert.deepEqual(stray, []);
});

function extractMethodOrFunctionBody(source, name) {
  const patterns = [
    new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\([^)]*\\)\\s*\\{`),
    new RegExp(`(?:async\\s+)?${name}\\s*\\([^)]*\\)\\s*\\{`),
  ];
  for (const re of patterns) {
    const match = re.exec(source);
    if (!match) continue;
    let depth = 0;
    const start = match.index + match[0].length - 1;
    for (let i = start; i < source.length; i++) {
      if (source[i] === '{') depth++;
      else if (source[i] === '}') {
        depth--;
        if (depth === 0) return source.slice(start, i + 1);
      }
    }
  }
  throw new Error(`Could not locate function/method ${name}`);
}

function assertOrderedInBody(relFile, fnName, firstToken, secondToken) {
  const src = readFileSync(join(root, relFile), 'utf8');
  const body = fnName ? extractMethodOrFunctionBody(src, fnName) : src;
  const idxFirst = body.indexOf(firstToken);
  const idxSecond = body.indexOf(secondToken);
  assert.ok(idxFirst >= 0, `${relFile} (${fnName || 'module'}): missing ${firstToken}`);
  assert.ok(idxSecond >= 0, `${relFile} (${fnName || 'module'}): missing ${secondToken}`);
  assert.ok(
    idxFirst < idxSecond,
    `${relFile} (${fnName || 'module'}): expected ${firstToken} before ${secondToken}`
  );
}

test('critical resource, cache, and inspection ordering guarantees hold', () => {
  // 1. retain-before-budget-trim
  assertOrderedInBody('plugin/analysis-view/lib/trace-resources.js', 'retain', 'this.entries.set', 'this.trim');
  // 2. release-viewer-before-resource
  assertOrderedInBody('plugin/analysis-view/lib/trace-stages.js', 'release', 'entry.viewers.delete', 'this.resources.remove');
  // 3. validate-selection-before-preparation & load-before-inspection-build
  assertOrderedInBody('plugin/trajectory-tools/lib/inspect-service.js', 'query', 'selection', 'this.prepare');
  assertOrderedInBody('plugin/trajectory-tools/lib/inspect-service.js', 'prepare', 'this.load', 'buildInspection');
  // 4. open-before-goal-reader-close
  assertOrderedInBody('plugin/analysis-view/lib/trace/goal-events.js', 'readGoalChanges', 'persistence.open', 'handle.close');
  // 5. atomic overview cache write -> rename -> this.prune
  assertOrderedInBody('plugin/analysis-view/lib/eval/overview/persisted-cache.mjs', 'put', 'writeFile', 'rename');
  assertOrderedInBody('plugin/analysis-view/lib/eval/overview/persisted-cache.mjs', 'put', 'rename', 'this.prune');
});

test('critical lexical bindings are explicitly imported', () => {
  const stages = readFileSync(join(root, 'plugin/analysis-view/lib/trace-stages.js'), 'utf8');
  assert.match(stages, /\bimport\b[^;]*\breadGoalChanges\b/);
  assert.match(stages, /\bimport\b[^;]*\bapplyGoalEvents\b/);

  const sessionModel = readFileSync(join(root, 'plugin/trajectory-tools/lib/inspect-models/session.js'), 'utf8');
  assert.match(sessionModel, /\bimport\b[^;]*\brecordedDiagnostics\b/);
});
