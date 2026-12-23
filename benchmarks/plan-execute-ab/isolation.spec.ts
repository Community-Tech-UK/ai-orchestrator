import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as exec from './exec';
import { isolatedEnvironment, isolationFlags, parseIsolationSettings, proofCovers, proveIsolation } from './isolation';
import { scoreRun } from './scorer';
import { assertNoAncestorDependencies, prepareScoringDependencies, scoringEnvironment, verifyScoringDependencies } from './scoring-setup';
import type { IsolationSettings, TaskDefinition } from './types';

// Fixtures live under the checkout's _scratch on purpose: that is the place an
// in-worktree workRoot puts them, so every ancestor has an installed node_modules.
const SCRATCH = join(process.cwd(), '_scratch');
const settings: IsolationSettings = { mode: 'node-permission', readPaths: [], writePaths: [] };
const roots: string[] = [];
const task: TaskDefinition = {
  id: 'ISO', repoId: 'fixture', commitSha: 'fixed', parentSha: 'parent', commitMessage: '',
  size: 'small', prompt: 'Fixture', hiddenTests: [], hiddenTestCommand: [], damageCommands: [], sourceFiles: [],
  verification: { failOnParent: true, passOnCommit: true, checkedAt: '', evidenceDir: '' },
};

function fixture(): string {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(SCRATCH, 'isolation-spec-'));
  roots.push(dir);
  const pkg = { name: 'fixture', version: '1.0.0' };
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({ name: pkg.name, version: pkg.version, lockfileVersion: 3, packages: { '': pkg } }));
  return dir;
}
/** A real proof, whose temp folder is removed with the fixtures. */
async function prove(dir: string, proofSettings: IsolationSettings = settings): ReturnType<typeof proveIsolation> {
  const proof = await proveIsolation(dir, proofSettings);
  roots.push(proof.tempDir);
  return proof;
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('parseIsolationSettings', () => {
  it('is off unless configured', () => expect(parseIsolationSettings(undefined)).toBeUndefined());
  it('defaults the extra path lists', () => expect(parseIsolationSettings({ mode: 'node-permission' })).toEqual(settings));
  it.each([
    ['unknown mode', { mode: 'docker' }],
    ['relative path', { mode: 'node-permission', readPaths: ['relative/dir'] }],
    ['comma in path', { mode: 'node-permission', writePaths: ['/tmp/a,b'] }],
    ['non-list', { mode: 'node-permission', readPaths: '/tmp' }],
  ])('rejects %s', (_name, raw) => expect(() => parseIsolationSettings(raw)).toThrow(/isolation/));
});

describe('dependency isolation inside a checkout', () => {
  it('leaves the default guard rejecting an ancestor node_modules', () => {
    expect(() => assertNoAncestorDependencies(fixture())).toThrow(/ancestor node_modules/);
  });

  it('proves every ancestor node_modules unreadable and records the probe', async () => {
    const dir = fixture();
    const proof = await prove(dir);
    expect(proof.failures).toEqual([]);
    expect(proof.passed).toBe(true);
    expect(proof.ancestorsDenied).toBe(proof.ancestorsChecked);
    expect(proof.resolutionProbe?.code).toBe('ERR_ACCESS_DENIED');
    expect(proof.flags).toContain('--permission');
    expect(proof.limits).toMatch(/not a sandbox/);
    expect(proofCovers(proof, dir)).toBe(true);
    expect(() => assertNoAncestorDependencies(dir, proof)).not.toThrow();
  });

  it('probes a scoped package when the ancestor installs only scoped packages', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'isolation-scoped-')));
    roots.push(root);
    const scoped = join(root, 'node_modules/@scope/only-package');
    mkdirSync(scoped, { recursive: true });
    writeFileSync(join(scoped, 'package.json'), JSON.stringify({ name: '@scope/only-package', main: 'index.js' }));
    writeFileSync(join(scoped, 'index.js'), 'module.exports = 1;');
    const workspace = join(root, 'workspace');
    mkdirSync(workspace);
    const proof = await prove(workspace);
    expect(proof.failures).toEqual([]);
    expect(proof.resolutionProbe).toEqual({ package: '@scope/only-package', code: 'ERR_ACCESS_DENIED' });
    // The same ancestor exposed by a configured path must now fail on resolution too.
    const exposed = await prove(workspace, { ...settings, readPaths: [root] });
    expect(exposed.failures).not.toEqual([]);
    expect(exposed.passed).toBe(false);
    expect(exposed.failures.join('\n')).toMatch(/@scope\/only-package/);
  });

  it('fails the proof, naming the ancestor, when a configured path exposes dependencies', async () => {
    const dir = fixture();
    const proof = await prove(dir, { ...settings, readPaths: [process.cwd()] });
    expect(proof.passed).toBe(false);
    expect(proof.failures.join('\n')).toMatch(/node_modules was (readable|ENOENT), not ERR_ACCESS_DENIED/);
    expect(() => assertNoAncestorDependencies(dir, proof)).toThrow(/does not cover/);
    expect(() => scoringEnvironment(dir, process.env, proof)).toThrow(/does not cover/);
  });

  it('refuses a proof made for another workspace or another Node', async () => {
    const dir = fixture();
    const other = fixture();
    const proof = await prove(dir);
    expect(proofCovers(proof, other)).toBe(false);
    expect(proofCovers({ ...proof, nodeVersion: 'v0.0.0' }, dir)).toBe(false);
    expect(proofCovers({ ...proof, passed: false }, dir)).toBe(false);
    expect(proofCovers(undefined, dir)).toBe(false);
    expect(() => assertNoAncestorDependencies(other, proof)).toThrow(/does not cover/);
  });

  it('prepares and scores an in-checkout workspace, with hidden tests denied the ancestors', async () => {
    const dir = fixture();
    const proof = await prove(dir);
    const dependencies = await prepareScoringDependencies(dir, undefined, proof);
    expect(dependencies.isolation).toEqual(proof);
    expect(verifyScoringDependencies(dir, dependencies).fingerprint).toBe(dependencies.fingerprint);
    mkdirSync(join(dir, 'node_modules/local-fixture'), { recursive: true });
    writeFileSync(join(dir, 'node_modules/local-fixture/index.js'), 'module.exports = 42;');
    const run = (script: string) => scoreRun({ ...task, hiddenTestCommand: [process.execPath, '-e', script] }, { workspaceDir: dir, dependencies });
    // Workspace-owned modules still load; a host package under an ancestor does not.
    expect((await run('if (require("local-fixture") !== 42) process.exit(1)')).hiddenTests.passed).toBe(true);
    expect((await run('require("vitest/package.json")')).hiddenTests.passed).toBe(false);
    expect((await run(`process.exit(require("fs").readdirSync(${JSON.stringify(join(dir, '..'))}).length ? 0 : 1)`)).hiddenTests.passed).toBe(false);
  });

  it('denies a sibling cell workspace and an unlisted write, and redirects HOME for hidden tests only', async () => {
    const dir = fixture();
    const sibling = fixture();
    writeFileSync(join(sibling, 'secret.txt'), 'other cell');
    const proof = await prove(dir);
    const read = `try { require("fs").readFileSync(${JSON.stringify(join(sibling, 'secret.txt'))}); process.exit(1); } catch (e) { process.exit(e.code === "ERR_ACCESS_DENIED" ? 0 : 2); }`;
    const dependencies = await prepareScoringDependencies(dir, undefined, proof);
    const score = await scoreRun({ ...task, hiddenTestCommand: [process.execPath, '-e', read] }, { workspaceDir: dir, dependencies });
    expect(score.hiddenTests.passed).toBe(true);
    const write = `try { require("fs").writeFileSync(${JSON.stringify(join(sibling, 'planted.txt'))}, "x"); process.exit(1); } catch (e) { process.exit(e.code === "ERR_ACCESS_DENIED" ? 0 : 2); }`;
    expect((await scoreRun({ ...task, hiddenTestCommand: [process.execPath, '-e', write] }, { workspaceDir: dir, dependencies })).hiddenTests.passed).toBe(true);
    expect(() => readFileSync(join(sibling, 'planted.txt'))).toThrow();
    const scored = scoringEnvironment(dir, { HOME: '/Users/someone' }, proof);
    const agent = scoringEnvironment(dir, { HOME: '/Users/someone' }, proof, false);
    expect(scored['HOME']).toBe(join(proof.workspace, '_scratch/home'));
    expect(agent['HOME']).toBe('/Users/someone');
    expect(agent['NODE_OPTIONS']).toContain('--permission');
  });

  it('does not trust a proof planted in the workspace receipt file', async () => {
    const dir = fixture();
    const proof = await prove(dir);
    await prepareScoringDependencies(dir, undefined, proof);
    // The file receipt now carries the proof, but only the in-memory receipt may authorize it.
    expect(() => verifyScoringDependencies(dir)).toThrow(/ancestor node_modules/);
  });

  it('grants a configured folder with spaces and quotes in its path, readable and writable, without losing later flags', async () => {
    const dir = fixture();
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'isolation spaced ')));
    roots.push(root);
    const shared = join(root, 'Application "Support"');
    mkdirSync(shared);
    const env = isolatedEnvironment(await prove(dir, { ...settings, writePaths: [shared] }), process.env, false);
    const script = `const fs = require('fs'); const file = require('path').join(process.argv[1], 'token');
      fs.writeFileSync(file, 'x');
      process.stdout.write(JSON.stringify({ read: fs.readFileSync(file, 'utf8'), child: process.permission.has('child'), addon: process.permission.has('addon'), worker: process.permission.has('worker') }));`;
    const run = spawnSync(process.execPath, ['-e', script, shared], { cwd: dir, env, encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(JSON.parse(run.stdout)).toEqual({ read: 'x', child: true, addon: true, worker: true });
  });

  it('leaves the network as open as a Node without a network permission does', async () => {
    const dir = fixture();
    const env = isolatedEnvironment(await prove(dir), process.env, false);
    const script = `const net = require('net');
      const server = net.createServer(socket => socket.end('reached')).listen(0, '127.0.0.1', () => {
        net.connect(server.address().port, '127.0.0.1').on('data', data => { process.stdout.write(data); server.close(); });
      });`;
    const run = spawnSync(process.execPath, ['-e', script], { cwd: dir, env, encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.stdout).toBe('reached');
  });

  it('lets tools resolve a workspace path with callback fs.realpath while ancestor files stay denied', async () => {
    const dir = fixture();
    const env = isolatedEnvironment(await prove(dir), process.env, false);
    // Vite (so Vitest 3) loads its config through this form.
    const script = `import { realpath } from 'node:fs';
      const code = (path) => new Promise((done) => realpath(path, (error) => done(error ? error.code : 'resolved')));
      process.stdout.write(JSON.stringify([await code(process.argv[1]), await code(process.argv[2])]));`;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script, join(dir, 'package.json'), join(process.cwd(), 'package.json')], { cwd: dir, env, encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(JSON.parse(run.stdout)).toEqual(['resolved', 'ERR_ACCESS_DENIED']);
  });

  it('gives hidden tests and agents their own temp folder, short enough for a socket', async () => {
    const dir = fixture();
    const proof = await prove(dir);
    for (const redirectHome of [true, false]) {
      const env = isolatedEnvironment(proof, process.env, redirectHome);
      // Vitest 3 writes its transform cache under os.tmpdir(), and test suites open
      // sockets there with names this long.
      const script = `const fs = require('fs'); const path = require('path'); const tmp = require('os').tmpdir();
        fs.mkdtempSync(path.join(tmp, 'cell-'));
        const server = require('net').createServer().listen(path.join(tmp, 'aio-broker-spec-9140-j3aw3lksobo-session-recovery.sock'), () => { process.stdout.write(tmp); server.close(); });`;
      const run = spawnSync(process.execPath, ['-e', script], { cwd: dir, env, encoding: 'utf8' });
      expect(run.stderr).toBe('');
      expect(run.stdout).toBe(proof.tempDir);
    }
    // Each proof makes its own, so removing one cell's folder cannot reach another's.
    expect((await prove(dir)).tempDir).not.toBe(proof.tempDir);
  });

  it('removes the temp folder when the probe cannot run at all', async () => {
    const dir = fixture();
    const spy = vi.spyOn(exec, 'runCommand').mockRejectedValueOnce(new Error('fixture stop'));
    await expect(proveIsolation(dir, settings)).rejects.toThrow('fixture stop');
    const env = spy.mock.calls[0]?.[1]?.env;
    spy.mockRestore();
    expect(env?.['TMPDIR']).toContain('pxab-');
    expect(existsSync(env?.['TMPDIR'] ?? '')).toBe(false);
  });

  it('keeps an existing NODE_OPTIONS and names the exact flags it grants', async () => {
    const dir = fixture();
    const configured = await prove(dir, { ...settings, readPaths: ['/opt/agent'], writePaths: ['/opt/agent/cache'] });
    const env = isolatedEnvironment(configured, { NODE_OPTIONS: '--max-old-space-size=512' }, false);
    expect(env['NODE_OPTIONS']).toMatch(/^--max-old-space-size=512 --permission /);
    expect(env['NODE_OPTIONS']).toContain('--allow-fs-read=/opt/agent ');
    expect(env['NODE_OPTIONS']).toContain('--allow-fs-write=/opt/agent/cache ');
    const plain = await prove(dir);
    expect(isolationFlags(plain).filter(flag => flag.startsWith('--allow-fs-write='))).toEqual([
      `--allow-fs-write=${realpathSync(dir)}`, `--allow-fs-write=${plain.tempDir}`,
    ]);
  });
});
