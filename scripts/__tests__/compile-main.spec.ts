import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const scriptsDir = resolve(__dirname, '..');

const BUNDLER = `
  import fs from 'node:fs';
  import path from 'node:path';
  fs.mkdirSync(path.dirname(process.argv[3]), { recursive: true });
  fs.writeFileSync(process.argv[3], 'bundled');
`;

/**
 * A project with the real build scripts, `compiler` standing in for TypeScript with `out` as its output folder, and
 * `bundler` standing in for the preload bundler.
 */
function makeProject(compiler: string, bundler = BUNDLER): string {
  const root = mkdtempSync(join(tmpdir(), 'compile-main-'));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'node_modules/typescript/bin'), { recursive: true });
  for (const script of ['compile-main.js', 'sync-dist.js']) cpSync(join(scriptsDir, script), join(root, 'scripts', script));
  writeFileSync(join(root, 'node_modules/typescript/bin/tsc'), `
    const fs = require('node:fs');
    const { spawnSync } = require('node:child_process');
    const out = process.argv[process.argv.indexOf('--outDir') + 1];
    fs.mkdirSync(out + '/src/main', { recursive: true });
    ${compiler}
  `);
  mkdirSync(join(root, 'node_modules/tsx/dist'), { recursive: true });
  writeFileSync(join(root, 'node_modules/tsx/dist/cli.mjs'), bundler);
  return root;
}

const compile = (root: string) => spawnSync(process.execPath, ['scripts/compile-main.js'], { cwd: root, encoding: 'utf8' });
const compileFolders = (root: string) => readdirSync(root).filter(name => /^dist-compiling\.\d/.test(name));
const leftBehind = (root: string) => [
  ...compileFolders(root),
  ...readdirSync(join(root, 'dist')).filter(name => name.startsWith('sync-unfinished')),
];

describe('compile-main script', () => {
  it('lays out the finished compile under both dist/src and dist', () => {
    const root = makeProject(`
      fs.writeFileSync(out + '/src/main/entry.js', 'finished');
      fs.mkdirSync(out + '/packages/sdk', { recursive: true });
      fs.writeFileSync(out + '/packages/sdk/index.js', 'sdk');
    `);
    expect(compile(root).status).toBe(0);
    expect(readFileSync(join(root, 'dist/main/entry.js'), 'utf8')).toBe('finished');
    expect(readFileSync(join(root, 'dist/src/main/entry.js'), 'utf8')).toBe('finished');
    expect(readFileSync(join(root, 'dist/packages/sdk/index.js'), 'utf8')).toBe('sdk');
    expect(leftBehind(root)).toEqual([]);
  });

  it('never ships a file that another build had opened but not written when it was stopped', () => {
    // The first build finishes compiling, then a second one empties the same file and is stopped before the first copies it.
    const root = makeProject(`
      const file = fs.openSync(out + '/src/main/entry.js', 'w');
      if (process.env.SECOND_BUILD) process.exit(86);
      fs.writeSync(file, 'finished');
      const second = spawnSync(process.execPath, ['scripts/compile-main.js'], { env: { ...process.env, SECOND_BUILD: '1' } });
      console.log('second build exited ' + second.status);
    `);
    const first = compile(root);
    expect(first.stdout).toContain('second build exited 86');
    expect(first.status).toBe(0);
    expect(readFileSync(join(root, 'dist/main/entry.js'), 'utf8')).toBe('finished');
    expect(readFileSync(join(root, 'dist/src/main/entry.js'), 'utf8')).toBe('finished');
    expect(leftBehind(root)).toEqual([]);
  });

  it('keeps the bundled preload in dist all through a second build', () => {
    // The second build notes what the window would load after each of its copies into dist.
    const root = makeProject(`
      fs.mkdirSync(out + '/src/preload');
      fs.writeFileSync(out + '/src/preload/preload.js', 'not bundled');
    `);
    writeFileSync(join(root, 'watch-copies.cjs'), `
      const fs = require('node:fs');
      const copy = fs.cpSync;
      fs.cpSync = (...args) => { copy(...args); console.log('window loads: ' + fs.readFileSync('dist/preload/preload.js', 'utf8')); };
    `);
    expect(compile(root).status).toBe(0);
    const second = spawnSync(process.execPath, ['--require', './watch-copies.cjs', 'scripts/compile-main.js'], { cwd: root, encoding: 'utf8' });
    expect(second.status).toBe(0);
    expect(new Set(second.stdout.trim().split('\n'))).toEqual(new Set(['window loads: bundled']));
    expect(readFileSync(join(root, 'dist/preload/preload.js'), 'utf8')).toBe('bundled');
  });

  it('leaves dist alone when the preload cannot be bundled', () => {
    const root = makeProject('', "console.error('Preload build failed'); process.exit(3);");
    const result = compile(root);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain('Preload build failed');
    expect(existsSync(join(root, 'dist'))).toBe(false);
    expect(compileFolders(root)).toEqual([]);
  });

  it('passes on a failed compile and leaves dist alone', () => {
    const root = makeProject(`
      fs.writeFileSync(out + '/src/main/entry.js', 'broken');
      console.log('src/a.ts(1,1): error TS1005');
      process.exit(2);
    `);
    const result = compile(root);
    expect(result.status).toBe(2);
    expect(result.stdout).toContain('error TS1005');
    expect(existsSync(join(root, 'dist'))).toBe(false);
    expect(compileFolders(root)).toEqual([]);
  });

  it('fails when a signal stops the compiler', () => {
    const root = makeProject("process.kill(process.pid, 'SIGKILL');");
    expect(compile(root).status).toBe(1);
    expect(existsSync(join(root, 'dist'))).toBe(false);
  });

  it('removes the compile folder of a run that died, and keeps the folder of one still running', () => {
    const root = makeProject('');
    const dead = spawnSync(process.execPath, ['-e', '']).pid;
    for (const pid of [dead, process.pid]) mkdirSync(join(root, `dist-compiling.${pid}.abc123`, 'src'), { recursive: true });
    expect(compile(root).status).toBe(0);
    expect(compileFolders(root)).toEqual([`dist-compiling.${process.pid}.abc123`]);
  });
});
