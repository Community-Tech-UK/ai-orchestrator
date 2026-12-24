import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { check } = require('./queue-live.js') as { check(copy: object, deps: object): Promise<unknown> };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'queue-test-copy-'));
  roots.push(root);
  mkdirSync(join(root, 'dev-apps'));
  const state = join(root, 'dev-apps', '9510.json');
  const copy = { computer: 'pc', tree: 'a'.repeat(40), port: 9510, queueRun: 'b'.repeat(64) };
  const owner = 'a'.repeat(36);
  const save = (patch = {}) => writeFileSync(state, JSON.stringify({ ...copy, owner, data: '/tmp/aio-lt-queue-' + owner + '-9510', ...patch }));
  const launch = vi.fn(async ([action]: string[]) => {
    if (action === 'start') save(); else rmSync(state);
    return 0;
  });
  const inspect = vi.fn(async () => 0);
  const confirm = vi.fn(async () => 'planQueueLiveTestFixtureList');
  const cancel = new AbortController();
  const run = () => check(copy, { commonDir: root, env: { AIO_REMOTE_CHECKS_DIR: root }, launch, inspect, confirm, signal: cancel.signal });
  return { root, run, launch, inspect, confirm, save, copy, cancel };
}
describe('coordinator-owned test copy', () => {
  it('can load the launcher exclusively from the packaged scripts', () => {
    const root = mkdtempSync(join(tmpdir(), 'queue-bundle-'));
    roots.push(root);
    const files = require('../../electron-builder.json').extraResources.find((entry: { from: string }) => entry.from === 'scripts').filter;
    for (const name of files) {
      const dest = join(root, name);
      mkdirSync(join(dest, '..'), { recursive: true });
      writeFileSync(dest, readFileSync(join(__dirname, '..', name)));
    }
    expect(require(join(root, 'remote-checks', 'queue-live.js')).check).toBeTypeOf('function');
  });
  it('runs the fixed observation next to the app and checks its runtime owner', async () => {
    const f = fixture();
    const repo = join(f.root, 'repo');
    const scripts = join(repo, 'scripts/remote-checks');
    mkdirSync(scripts, { recursive: true });
    const ssh = join(f.root, 'ssh');
    const machine = { nodeName: 'pc', host: 'test', ssh, platform: 'linux' };
    writeFileSync(join(f.root, 'config.json'), JSON.stringify(machine));
    writeFileSync(ssh, `#!/bin/bash
cd "$(dirname "$0")/repo" || exit 1
case "${'$'}{!#}" in
  *" devapp-shell 9510") export AIO_DEV_USER_DATA_PATH="$PWD"; exec bash -s ;;
  *) cat >/dev/null ;;
esac
`, { mode: 0o755 });
    writeFileSync(join(scripts, 'live-test-copy.js'), `exports.readRuntime = () => ({
      application: 'Harness', mode: 'dev', port: 9510, tree: 'a'.repeat(40), dataPath: process.cwd(), pid: process.pid
    });`);
    writeFileSync(join(scripts, 'dev-app.js'), `exports.cdpEvaluate = async (port, expression) => {
      if (port !== 9510 || !expression.includes('planQueueLiveTestFixtureList()')) throw Error();
      return 0;
    };`);
    const launch = async (args: string[]) => {
      if (args[0] === 'start') { f.save(machine); return 0; }
      return f.launch(args);
    };
    const checkCopy = () => check(f.copy, { launch, confirm: f.confirm, env: { AIO_REMOTE_CHECKS_DIR: f.root }, commonDir: f.root });
    writeFileSync(join(f.root, 'queue-owner'), 'a'.repeat(36));
    expect(await checkCopy()).toEqual({ ...f.copy, count: 0 });
    writeFileSync(join(f.root, 'queue-owner'), 'replacement');
    await expect(checkCopy()).rejects.toThrow('observation');
  });
  it('keeps the owned copy open for one repeat requested by the worker', async () => {
    const f = fixture();
    await f.run();
    expect(f.inspect).toHaveBeenCalledTimes(2);
    expect(f.confirm).toHaveBeenCalledExactlyOnceWith({ ...f.copy, count: 0 });
    expect(f.inspect.mock.invocationCallOrder[0]).toBeLessThan(f.confirm.mock.invocationCallOrder[0]);
    expect(f.confirm.mock.invocationCallOrder[0]).toBeLessThan(f.inspect.mock.invocationCallOrder[1]);
    expect(f.inspect.mock.invocationCallOrder[1]).toBeLessThan(f.launch.mock.invocationCallOrder[1]);
  });
  it('refuses other operations, cancelled requests and changed results before cleanup', async () => {
    const f = fixture();
    f.confirm.mockResolvedValueOnce('other');
    await expect(f.run()).rejects.toThrow('confirmation');
    expect(f.inspect).toHaveBeenCalledOnce();
    const g = fixture();
    g.confirm.mockImplementationOnce(async () => { g.cancel.abort(); return 'planQueueLiveTestFixtureList'; });
    await expect(g.run()).rejects.toThrow('confirmation');
    expect(g.inspect).toHaveBeenCalledOnce();
    const h = fixture();
    h.inspect.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    await expect(h.run()).rejects.toThrow('changed');
    for (const job of [f, g, h]) expect(job.launch.mock.calls[1][0][0]).toBe('stop');
  });
  it('cleans a prior receipt for this job after restart and uses only this paired computer', async () => {
    const f = fixture();
    f.save();
    expect(await f.run()).toEqual({ ...f.copy, count: 0 });
    expect(f.launch.mock.calls.map(([args]) => args[0])).toEqual(['stop', 'start', 'stop']);
    expect(f.launch.mock.calls[1][0]).toEqual(expect.arrayContaining(['--remote-only', '--checked-tree', f.copy.tree, '--queue-computer', 'pc']));
  });
  it('does not touch another copy or accept a wrong tree', async () => {
    const f = fixture();
    f.save({ queueRun: 'other' });
    await expect(f.run()).rejects.toThrow('occupied');
    expect(f.launch).not.toHaveBeenCalled();
    const g = fixture();
    g.launch.mockImplementationOnce(async () => { g.save({ tree: 'other' }); return 0; });
    await expect(g.run()).rejects.toThrow('copy');
    expect(g.inspect).not.toHaveBeenCalled();
    expect(g.launch.mock.calls[1][0][0]).toBe('stop');
  });
  it('cleans up on cancellation and refuses a result without confirmed cleanup', async () => {
    const f = fixture();
    f.launch.mockImplementationOnce(async () => { f.save(); f.cancel.abort(); return 0; });
    await expect(f.run()).rejects.toThrow('cancelled');
    expect(f.launch.mock.calls[1][0][0]).toBe('stop');
    const g = fixture();
    g.inspect.mockImplementationOnce(async () => { g.launch.mockResolvedValueOnce(1); return 0; });
    await expect(g.run()).rejects.toThrow('cleanup');
  });
});
