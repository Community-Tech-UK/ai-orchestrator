import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { freePort } from './free-port.testing';

const require = createRequire(import.meta.url);
const { main } = require('./dev-app.js') as { main(args: string[], options: Record<string, unknown>): Promise<number> };
const roots: string[] = [];
/** The browser id the stand-in far end names for the copy, and the stand-in port here answers for. */
const BROWSER = '0f2a9c1e-1d2b-4c3d-8e4f-5a6b7c8d9e0f';
afterEach(() => {
  for (const root of roots.splice(0)) {
    // Each stand-in tunnel lasts as a real one does, until it is ended here.
    const pids = join(root, 'hold-pids');
    for (const pid of existsSync(pids) ? readFileSync(pids, 'utf8').split('\n').filter(Boolean) : []) {
      try { process.kill(Number(pid)); } catch { /* already gone */ }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

// The far stop, script transfer and git pack are real, in a scratch directory. No app or browser is launched.
const SSH = `#!/bin/bash
cd "$(dirname "$0")" || exit 1
cmd="${'$'}{!#}"
host="${'$'}{@: -2:1}"
echo "$host: $cmd" >> calls
case "$cmd" in
  *" devapp-providers") cat >/dev/null; echo 'AIO_REMOTE_RESULT {"installed":[]}' ;;
  *" devapp-load "*)
    bash -c "${'$'}{cmd% && bash *}" || exit 1
    if [ -f pause ]; then mv pause config.json; fi
    echo "AIO_REMOTE_RESULT $(cat load)" ;;
  *" devapp-start "*)
    set -- ${'$'}{cmd#* devapp-start }
    dir="remote-checks/devapps/apps/$1"
    mkdir -p "$dir"
    cat > "$dir/data"
    echo "$6" > "$dir/queue-owner"
    [ ! -f lost ] || exit 1
    echo 'AIO_REMOTE_RESULT {"status":"ready"}' ;;
  *" devapp-hold "*) echo $$ >> hold-pids; echo 'held ${BROWSER}'; exec sleep 30 ;;
  *) exec bash -c "$cmd" ;;
esac
`;

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'queue-copy-'));
  roots.push(dir);
  const cwd = join(dir, 'checkout');
  for (const file of ['scripts/remote-checks/live-test-copy.js', 'src/main/app/live-test-context.ts']) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), '// fixture');
  }
  execFileSync('git', ['init', '-q'], { cwd });
  const port = String(await freePort());
  const ssh = join(dir, 'fake-ssh');
  writeFileSync(ssh, SSH, { mode: 0o755 });
  const machine = { nodeName: 'pc', host: 'pc-host', ssh };
  const mac = { nodeName: 'mac', host: 'mac-host', platform: 'darwin', ssh };
  const config = (changes = {}) => writeFileSync(join(dir, 'config.json'), JSON.stringify({ ...machine, moreMachines: [mac], ...changes }));
  // Every field the far script's devapp-load always writes: an answer without them says nothing about the copy and is not read.
  const load = (changes = {}) => writeFileSync(join(dir, 'load'), JSON.stringify({ load: 0, cores: 4, copies: 0, limit: 2, copy: null, kept: false, ...changes }));
  config();
  load();
  const args = ['--queue-computer', 'pc', '--queue-run', 'example-run'];
  const run = async (action: string, flags = args) => {
    let output = '';
    const code = await main([action, '--port', port, ...flags], {
      cwd, commonDir: join(cwd, '.git'), env: { AIO_REMOTE_CHECKS_DIR: dir },
      write: (line: string) => { output += line; }, browserOn: async () => BROWSER,
      localLoad: () => { throw new Error('tried to use this Mac'); },
    });
    return { output, code };
  };
  const calls = () => existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8') : '';
  const state = join(dir, 'dev-apps', port + '.json');
  const app = join(dir, 'remote-checks/devapps/apps', port);
  return { app, args, calls, config, dir, load, mac, port, run, state };
}

describe('queue-owned disposable copies', () => {
  it('requires one exact paired name and both arguments before contacting any machine', async () => {
    const f = await fixture();
    expect((await f.run('start', f.args.slice(0, 2))).code).toBe(2);
    expect((await f.run('stop', f.args.slice(2))).code).toBe(2);
    expect((await f.run('start', [...f.args, '--data', '/tmp/aio-lt-other'])).code).toBe(2);
    for (const change of [{ nodeName: null, host: 'pc' }, { paused: true }, { host: '127.0.0.1' }, { moreMachines: [{ ...f.mac, nodeName: 'pc' }] }]) {
      f.config(change);
      expect((await f.run('start')).code).toBe(1);
    }
    expect(f.calls()).toBe('');
  });

  it('does not try another computer or transfer a checkout for missing tools, load or a taken port', async () => {
    const f = await fixture();
    expect((await f.run('start', [...f.args, '--needs', 'codex'])).code).toBe(3);
    f.load({ copies: 2 });
    expect((await f.run('start')).code).toBe(1);
    f.load({ copy: { tree: 'other', data: '/tmp/aio-lt-other', mode: 'dev', fakeKeys: 'none' }, kept: true });
    const taken = await f.run('start');
    expect(taken.code).toBe(1);
    expect(taken.output).toContain('the debugging port is already taken');
    f.load();
    writeFileSync(join(f.dir, 'pause'), JSON.stringify({ host: 'pc-host', nodeName: 'pc', ssh: join(f.dir, 'fake-ssh'), paused: true }));
    expect((await f.run('start')).code).toBe(1);
    expect(f.calls()).toContain('pc-host:');
    expect(f.calls()).not.toMatch(/mac-host| receive | devapp-start | devapp-stop /);
  });

  it.each(['pc', 'mac'])('cleans up only the matching %s copy, using saved ownership after restart', async name => {
    const f = await fixture();
    const args = ['--queue-computer', name, '--queue-run', 'example-run'];
    const started = await f.run('start', args);
    expect(started.code, started.output).toBe(0);
    expect(started.output).toContain('AIO_DEV_APP_RECEIPT');
    expect(started.output).toContain('"queueRun":"example-run"');
    expect(f.calls()).not.toContain(name === 'pc' ? 'mac-host:' : 'pc-host:');
    expect(existsSync(f.app)).toBe(true);
    expect((await f.run('start', args)).code).toBe(1);
    const before = f.calls();
    expect((await f.run('stop', [])).code).toBe(1);
    expect((await f.run('stop', [...args.slice(0, 3), 'other'])).code).toBe(1);
    expect((await f.run('stop', ['--queue-computer', name === 'mac' ? 'pc' : 'mac', ...args.slice(2)])).code).toBe(1);
    f.config({ host: 'moved', moreMachines: [{ ...f.mac, host: 'other-mac' }] });
    expect((await f.run('stop', args)).code).toBe(1);
    expect(f.calls()).toBe(before);
    f.config({ paused: true, moreMachines: [{ ...f.mac, paused: true }] });
    const script = require.resolve('./dev-app.js');
    const stop = spawnSync(process.execPath, [script, 'stop', '--port', f.port, ...args], {
      encoding: 'utf8', env: { ...process.env, AIO_REMOTE_CHECKS_DIR: f.dir },
    });
    expect(stop.status, stop.stdout + stop.stderr).toBe(0);
    expect(existsSync(f.app)).toBe(false);
    expect(existsSync(f.state)).toBe(false);
  });

  it('leaves a replacement on the same port untouched, retaining the unconfirmed record', async () => {
    const f = await fixture();
    expect((await f.run('start')).code).toBe(0);
    writeFileSync(join(f.app, 'queue-owner'), 'replacement');
    expect((await f.run('stop')).code).toBe(1);
    expect(existsSync(f.state)).toBe(true);
    expect(readFileSync(join(f.app, 'queue-owner'), 'utf8')).toBe('replacement');
  });

  it('uses the saved identity to clean up a launch when the connection drops before the receipt', async () => {
    const f = await fixture();
    writeFileSync(join(f.dir, 'lost'), '');
    expect((await f.run('start')).code).toBe(1);
    expect(f.calls()).toContain(' devapp-stop ');
    expect(existsSync(f.state)).toBe(false);
    expect(existsSync(f.app)).toBe(false);
  });
});
