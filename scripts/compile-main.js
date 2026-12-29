#!/usr/bin/env node
/**
 * Compiles the main process, bundles the preload and lays both out in dist/ (`npm run build:main`, and what a full local
 * test run does when dist/main is missing).
 *
 * Builds can overlap in one folder, and one can be stopped at any moment. TypeScript empties each file before writing
 * it, so a compile straight into dist/src lets another build copy a file that is still empty. Each run therefore
 * compiles into a folder of its own, and lays that out once it is finished. The preload bundle is part of that: the
 * window cannot load the preload TypeScript emits, so that one must never reach dist/preload.
 */

'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { layOut } = require('./sync-dist.js');

const root = path.resolve(__dirname, '..');
const remove = folder => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 });

removeFoldersOfDeadRuns();
// Beside dist, not inside it: the source maps hold paths relative to a folder at this depth.
const compiled = fs.mkdtempSync(path.join(root, `dist-compiling.${process.pid}.`));
try {
  process.exitCode = run('node_modules/typescript/bin/tsc', '-p', 'tsconfig.electron.json', '--outDir', compiled)
    || run('node_modules/tsx/dist/cli.mjs', 'build-preload.ts', path.join(compiled, 'src', 'preload', 'preload.js'));
  if (process.exitCode === 0) layOut(compiled);
} finally {
  remove(compiled);
}

function run(...args) {
  const { error, status } = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (error) throw error;
  // No status means a signal stopped it.
  return status ?? 1;
}

/** A run that was killed could not remove its own compile folder. */
function removeFoldersOfDeadRuns() {
  for (const name of fs.readdirSync(root)) {
    const pid = /^dist-compiling\.(\d+)\./.exec(name)?.[1];
    if (!pid || isRunning(Number(pid))) continue;
    try {
      remove(path.join(root, name));
    } catch (err) {
      // Its compiler can outlive it and still be writing there. A later run removes the folder.
      console.warn(`compile-main: could not remove ${name} yet: ${err.message}`);
    }
  }
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // Any other refusal means the process is there but not ours to signal.
    return err.code !== 'ESRCH';
  }
}
