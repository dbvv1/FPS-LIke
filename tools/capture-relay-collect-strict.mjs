#!/usr/bin/env node
// Explicit diagnostic only. Run from a separate clean candidate checkout; never alter 7b's tracked files.
// Usage (after fresh authorization): node tools/capture-relay-collect-strict.mjs
//   --collect-on-repeat-mismatch --source-dir <full clean 7b checkout> --out <new external dir>
// Requires the frozen checkout's installed locked dependencies and Chromium, just like the original.
// Default runner is unchanged. A distinct repeat hash still means report.passed=false and exit 1.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const SHA = '7b7065bb935f9261a41e3b0d45f7988eb50d362d';
const TREE = '98eca6cea44c0e99891c8dcce4cfbb8785bab774';
const ORIGINAL_HASH = '9654412f8d5f92e985d4fdd98cb5ff0ca5aa19c29bd26dd208ff688b965270ab';
const RUNNER_PATH = 'tools/capture-quality-pair.mjs';
const digest = data => createHash('sha256').update(data).digest('hex');

// No visual tolerance. Record even large RGB differences outside the fixed ROI;
// alpha/ROI/metadata differences are hard stops. This is not an equivalence test.
export function repeatCheck(first, current, report) {
  assert.deepEqual(current.comparable, first.comparable, 'Repeated simulation/camera/renderer differs');
  assert.deepEqual(current.metadata, first.metadata, 'Repeated full resource/runtime metadata differs');
  const width = 1280, height = 720;
  const roi = { minX: 500, maxX: 655, minY: 395, maxY: 465 }; // inclusive, fixed courtyard-gap
  assert.equal(first.rgba.length, width * height * 4);
  assert.equal(current.rgba.length, first.rgba.length);
  const delta = { changedPixels: 0, sumAbsRGBA: 0, maxAbsChannel: 0, alphaChanged: 0, roiChanged: 0, bbox: null };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = 4 * (y * width + x);
    let changed = false;
    for (let c = 0; c < 4; c++) {
      const d = Math.abs(first.rgba[i+c] - current.rgba[i+c]);
      if (!d) continue;
      changed = true;
      delta.sumAbsRGBA += d;
      delta.maxAbsChannel = Math.max(delta.maxAbsChannel, d);
      if (c === 3) delta.alphaChanged++;
    }
    if (!changed) continue;
    delta.changedPixels++;
    if (x >= roi.minX && x <= roi.maxX && y >= roi.minY && y <= roi.maxY) delta.roiChanged++;
    const b = delta.bbox ??= { minX: x, maxX: x, minY: y, maxY: y };
    b.minX = Math.min(b.minX, x); b.maxX = Math.max(b.maxX, x);
    b.minY = Math.min(b.minY, y); b.maxY = Math.max(b.maxY, y);
  }
  const exact = first.rgbaSha256 === current.rgbaSha256;
  assert.equal(exact, delta.changedPixels === 0, 'RGBA hash and pixel comparison disagree');
  report.repeatChecks.push({ first: first.file, current: current.file, firstRgbaSha256: first.rgbaSha256,
    currentRgbaSha256: current.rgbaSha256, exact, roi, ...delta });
  assert.equal(delta.alphaChanged, 0, 'Repeated alpha differs');
  assert.equal(delta.roiChanged, 0, 'Repeated protected ROI differs');
  // Caller continues collecting only for RGB repeat mismatch, without passing.
}

export function patchFrozenRunner(original, identity) {
  assert.equal(digest(original), ORIGINAL_HASH, 'Frozen runner bytes do not match pinned blob');
  let code = original;
  function replaceOnce(from, to) {
    assert.equal(code.split(from).length, 2, 'Frozen runner anchor missing/ambiguous');
    code = code.replace(from, () => to);
  }
  replaceOnce("parseArgs({ options:", "parseArgs({ args: process.argv.slice(1), options:");
  replaceOnce("let browser, server;", `report.diagnosticRunner = ${JSON.stringify(identity)};\nreport.repeatChecks = [];\nreport.collectionComplete = false;\n${repeatCheck.toString()}\nlet browser, server;`);
  replaceOnce("if (first) assert.deepEqual({ comparable, rgbaSha256 }, first, 'Repeated capture differs');\n        else first = { comparable, rgbaSha256 };",
    "const current = { comparable, rgbaSha256, metadata, rgba: png.data, file };\n        if (first) repeatCheck(first, current, report);\n        else first = current;");
  replaceOnce("await context.close(); report.passed = true;",
    "assert.equal(report.shots.length, 4, 'Expected four captures');\n  assert.equal(report.repeatChecks.length, 2, 'Expected two repeat checks');\n  report.collectionComplete = true;\n  await context.close();\n  assert.deepEqual(source(), before, 'Capture changed source');\n  assert.ok(report.repeatChecks.every(r => r.exact), 'Strict repeat failed: RGB mismatch; evidence collected, not an acceptance');\n  report.passed = true;");
  return code;
}

// Preserve the original receiver's TS loader, including Node 22 on Windows.
export function frozenLaunchArgs(code, out) {
  return ['--import', 'tsx', '--input-type=module', '--eval', code, '--',
    '--sha', SHA, '--pair', 'relay-panels', '--renderer', 'gpu', '--out', out];
}

function main() {
  const { values } = parseArgs({ options: { 'collect-on-repeat-mismatch': { type: 'boolean' }, 'source-dir': { type: 'string' }, out: { type: 'string' } } });
  assert.ok(values['collect-on-repeat-mismatch'] && values['source-dir'] && values.out,
    'Require --collect-on-repeat-mismatch --source-dir <fresh full pinned worktree> --out <new external directory>');
  const self = fileURLToPath(import.meta.url);
  const wrapperRoot = realpathSync(resolve(dirname(self), '..'));
  const game = realpathSync(values['source-dir']);
  const out = resolve(values.out);
  const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trimEnd();
  const clean = root => assert.equal(git(root, 'status', '--porcelain', '--untracked-files=all'), '', 'Use a clean worktree');
  const isInside = (root, file) => { const rel = relative(root, file); return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\'); };
  assert.notEqual(wrapperRoot, game, 'Separate runner and game worktrees required');
  assert.ok(!isInside(game, out) && !isInside(wrapperRoot, out), 'Output must be external to both worktrees');
  assert.equal(realpathSync(git(game, 'rev-parse', '--show-toplevel')), game);
  assert.equal(git(game, 'rev-parse', 'HEAD'), SHA);
  assert.equal(git(game, 'rev-parse', 'HEAD^{tree}'), TREE);
  clean(game);
  assert.doesNotMatch(git(game, 'ls-files', '-v'), /^[Ss] /m, 'Sparse checkout not allowed');
  clean(wrapperRoot);
  const runnerCommit = git(wrapperRoot, 'rev-parse', 'HEAD');
  const original = execFileSync('git', ['show', SHA + ':' + RUNNER_PATH], { cwd: game, encoding: 'utf8', windowsHide: true });
  const identity = { mode: 'collect-all-strict', runnerCommit, wrapperSha256: digest(readFileSync(self)),
    frozenRunnerSha256: ORIGINAL_HASH, gameCommit: SHA, gameTree: TREE };
  const code = patchFrozenRunner(original, identity);
  // Node resolves imports and import.meta.url relative to the frozen tools directory.
  const run = spawnSync(process.execPath, frozenLaunchArgs(code, out),
    { cwd: resolve(game, 'tools'), stdio: 'inherit', windowsHide: true });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
