import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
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
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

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
    const proof = await proveIsolation(dir, settings);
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
    const proof = await proveIsolation(workspace, settings);
    expect(proof.failures).toEqual([]);
    expect(proof.resolutionProbe).toEqual({ package: '@scope/only-package', code: 'ERR_ACCESS_DENIED' });
    // The same ancestor exposed by a configured path must now fail on resolution too.
    const exposed = await proveIsolation(workspace, { ...settings, readPaths: [root] });
    expect(exposed.failures).not.toEqual([]);
    expect(exposed.passed).toBe(false);
    expect(exposed.failures.join('\n')).toMatch(/@scope\/only-package/);
  });

  it('fails the proof, naming the ancestor, when a configured path exposes dependencies', async () => {
    const dir = fixture();
    const proof = await proveIsolation(dir, { ...settings, readPaths: [process.cwd()] });
    expect(proof.passed).toBe(false);
    expect(proof.failures.join('\n')).toMatch(/node_modules was (readable|ENOENT), not ERR_ACCESS_DENIED/);
    expect(() => assertNoAncestorDependencies(dir, proof)).toThrow(/does not cover/);
    expect(() => scoringEnvironment(dir, process.env, proof)).toThrow(/does not cover/);
  });

  it('refuses a proof made for another workspace or another Node', async () => {
    const dir = fixture();
    const other = fixture();
    const proof = await proveIsolation(dir, settings);
    expect(proofCovers(proof, other)).toBe(false);
    expect(proofCovers({ ...proof, nodeVersion: 'v0.0.0' }, dir)).toBe(false);
    expect(proofCovers({ ...proof, passed: false }, dir)).toBe(false);
    expect(proofCovers(undefined, dir)).toBe(false);
    expect(() => assertNoAncestorDependencies(other, proof)).toThrow(/does not cover/);
  });

  it('prepares and scores an in-checkout workspace, with hidden tests denied the ancestors', async () => {
    const dir = fixture();
    const proof = await proveIsolation(dir, settings);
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
    const proof = await proveIsolation(dir, settings);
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
    const proof = await proveIsolation(dir, settings);
    await prepareScoringDependencies(dir, undefined, proof);
    // The file receipt now carries the proof, but only the in-memory receipt may authorize it.
    expect(() => verifyScoringDependencies(dir)).toThrow(/ancestor node_modules/);
  });

  it('keeps an existing NODE_OPTIONS and names the exact flags it grants', () => {
    const dir = fixture();
    const env = isolatedEnvironment(dir, { NODE_OPTIONS: '--max-old-space-size=512' }, { ...settings, readPaths: ['/opt/agent'], writePaths: ['/opt/agent/cache'] }, false);
    expect(env['NODE_OPTIONS']).toMatch(/^--max-old-space-size=512 --permission /);
    expect(env['NODE_OPTIONS']).toContain('--allow-fs-read=/opt/agent ');
    expect(env['NODE_OPTIONS']).toContain('--allow-fs-write=/opt/agent/cache ');
    expect(isolationFlags(dir, settings).filter(flag => flag.startsWith('--allow-fs-write='))).toHaveLength(1);
  });
});
