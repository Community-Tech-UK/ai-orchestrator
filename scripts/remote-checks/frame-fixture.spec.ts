import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const SCRIPT = join(__dirname, 'frame-fixture.js');
const fixture = require('./frame-fixture.js') as {
  framePage(): string;
  outerPage(frameUrl: string): string;
  startServers(wanted?: () => boolean): Promise<{ outerPort: number; framePort: number; close(): void }>;
  ownedDataFolder(data?: string): string;
};

const folders: string[] = [];
const ownedOnly = process.platform === 'win32' ? it.skip : it;

function freshData(withMarker = true): string {
  const data = `/tmp/aio-lt-ff-${randomBytes(5).toString('hex')}`;
  folders.push(data);
  mkdirSync(data, { mode: 0o700 });
  if (withMarker) {
    writeFileSync(join(data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: realpathSync(data) }), { mode: 0o600 });
  }
  return data;
}

function run(action: string, data: string | undefined, ...args: string[]) {
  const env = { ...process.env };
  delete env['AIO_DEV_USER_DATA_PATH'];
  if (data) env['AIO_DEV_USER_DATA_PATH'] = data;
  return spawnSync(process.execPath, [SCRIPT, action, ...args], { env, encoding: 'utf8', timeout: 30_000 });
}

/** A run left by a start that died before its background process put anything on record. */
function abandonedRun(data: string, number: number) {
  const dir = join(data, 'frame-fixture');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const token = randomUUID();
  const claim = join(dir, `run-${number}.claim`);
  const takenBy = (pid: number) => writeFileSync(claim, `${pid} ${token}`, { mode: 0o600 });
  takenBy(spawnSync(process.execPath, ['-e', '']).pid);
  return { dir, token, takenBy, record: join(dir, `run-${number}.${token}.server.json`) };
}

/** The background processes' records now in the copy's fixture folder. */
const records = (data: string) => readdirSync(join(data, 'frame-fixture')).filter((name) => name.endsWith('.server.json'));

afterEach(() => {
  for (const data of folders.splice(0)) {
    run('stop', data);
    rmSync(data, { recursive: true, force: true });
  }
});

const answers = (url: string) => fetch(url).then((response) => response.status === 200, () => false);
const isRunning = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Runs before the script and holds it at one file operation on a run file, until `go` appears or the folder goes. */
const HOLD = {
  // A start or stop that has judged the latest run and not yet claimed the next.
  'before claiming': `const real = fs.linkSync;
fs.linkSync = (from, to) => { if (to.endsWith('.claim')) hold(); return real(from, to); };`,
  // A start on its way to claiming, about to create the file it will claim with.
  'before preparing its claim': `const real = fs.openSync;
fs.openSync = (file, ...rest) => { if (String(file).endsWith('.pending')) hold(); return real(file, ...rest); };`,
  // A start that has just read a run's record (finding none) and not yet acted on it.
  'after reading a record': `const real = fs.lstatSync;
fs.lstatSync = (file, ...rest) => {
  if (!String(file).endsWith('.server.json')) return real(file, ...rest);
  try { return real(file, ...rest); } finally { hold(); }
};`,
  // The background process of a start, before it has done anything.
  'as its background process begins': `if (process.argv[2] === 'serve') hold();`,
};

function holdingHook(data: string, at: keyof typeof HOLD): { hook: string; held: string; go: string } {
  const [hook, held, go] = ['hook.cjs', 'held', 'go'].map((name) => join(data, name)) as [string, string, string];
  writeFileSync(hook, `
const fs = require('node:fs');
function hold() {
  fs.writeFileSync(${JSON.stringify(held)}, String(process.pid));
  while (!fs.existsSync(${JSON.stringify(go)}) && fs.existsSync(${JSON.stringify(data)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
}
${HOLD[at]}
`);
  return { hook, held, go };
}

/** A `start` or `stop` held part way. `release` lets it go on and resolves with how it ended. */
async function heldAction(action: 'start' | 'stop', data: string, at: Exclude<keyof typeof HOLD, 'as its background process begins'>) {
  const { hook, held, go } = holdingHook(data, at);
  const ended = runAsync(action, data, ['--require', hook]);
  await expect.poll(() => existsSync(held), { timeout: 10_000 }).toBe(true);
  return () => { writeFileSync(go, ''); return ended; };
}

/** Another live program, standing in for a start still at work or a process that was given an old pid. */
function bystander(): { pid: number; end(): Promise<void> } {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)']);
  const gone = new Promise<void>((resolve) => child.on('close', () => resolve()));
  return { pid: child.pid!, end: () => { child.kill(); return gone; } };
}

describe('frame-fixture pages', () => {
  it('embeds the sign-in form from the other origin, with a masked password box in each origin', () => {
    expect(fixture.outerPage('http://127.0.0.1:9')).toContain('src="http://127.0.0.1:9/login"');
    expect(fixture.outerPage('http://127.0.0.1:9')).toContain('id="outer-password" name="outer-password" type="password"');
    expect(fixture.framePage()).toContain('id="password" name="password" type="password"');
  });

  it('listens on the loopback address only', async () => {
    const listen = vi.spyOn(Server.prototype, 'listen');
    const servers = await fixture.startServers();
    try {
      expect(listen.mock.contexts.map((server) => (server as Server).address())).toEqual([
        expect.objectContaining({ address: '127.0.0.1', port: servers.framePort }),
        expect.objectContaining({ address: '127.0.0.1', port: servers.outerPort }),
      ]);
    } finally {
      listen.mockRestore();
      servers.close();
    }
  });

  it('answers nothing from the moment it is no longer wanted, before the servers are closed', async () => {
    let wanted = true;
    const servers = await fixture.startServers(() => wanted);
    try {
      const urls = [`http://127.0.0.1:${servers.outerPort}/`, `http://127.0.0.1:${servers.framePort}/login`];
      for (const url of urls) expect(await answers(url)).toBe(true);
      wanted = false;
      for (const url of urls) expect(await answers(url)).toBe(false);
    } finally {
      servers.close();
    }
  });

  it('serves the outer page and the form on two different loopback origins, and nothing else', async () => {
    const servers = await fixture.startServers();
    try {
      expect(servers.outerPort).not.toBe(servers.framePort);
      const outer = await fetch(`http://127.0.0.1:${servers.outerPort}/`);
      expect(await outer.text()).toContain(`src="http://127.0.0.1:${servers.framePort}/login"`);
      expect(outer.headers.get('x-frame-options')).toBeNull();
      const form = await fetch(`http://127.0.0.1:${servers.framePort}/login`);
      expect(await form.text()).toContain('type="password"');
      expect(form.headers.get('x-frame-options')).toBeNull();
      expect((await fetch(`http://127.0.0.1:${servers.framePort}/other`)).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${servers.outerPort}/`, { method: 'POST' })).status).toBe(404);
    } finally {
      servers.close();
    }
  });
});

function runAsync(action: string, data: string, nodeArgs: string[] = [], extraEnv: NodeJS.ProcessEnv = {}): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const env = { ...process.env, ...extraEnv, AIO_DEV_USER_DATA_PATH: data };
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...nodeArgs, SCRIPT, action], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

describe('frame-fixture ownership', () => {
  ownedOnly('refuses a missing, unowned or unmarked data folder', () => {
    expect(() => fixture.ownedDataFolder('')).toThrow(/live-test copy/);
    expect(() => fixture.ownedDataFolder(join(tmpdir(), 'not-owned'))).toThrow(/live-test copy/);
    expect(() => fixture.ownedDataFolder(freshData(false))).toThrow(/marker/);
    const copied = freshData(false);
    writeFileSync(join(copied, '.aio-livetest-profile.json'), readFileSync(join(freshData(), '.aio-livetest-profile.json')), { mode: 0o600 });
    expect(() => fixture.ownedDataFolder(copied)).toThrow(/does not belong/);
    for (const action of ['start', 'status', 'stop']) {
      const result = run(action, join(tmpdir(), 'not-owned'));
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
    }
  });

  ownedOnly('starts once, reports the same fixture, refuses a second start, and stops and cleans up', async () => {
    const data = freshData();
    const started = run('start', data);
    expect(started.status, started.stderr).toBe(0);
    const receipt = JSON.parse(started.stdout) as { outerUrl: string; frameUrl: string; outerPort: number; framePort: number; pid: number };
    expect(new URL(receipt.outerUrl).origin).not.toBe(new URL(receipt.frameUrl).origin);
    expect(receipt.outerUrl.startsWith('http://127.0.0.1:')).toBe(true);

    expect(JSON.parse(run('status', data).stdout)).toEqual(receipt);
    const second = run('start', data);
    expect(second.status).toBe(1);
    expect(second.stderr).toContain('already running');

    const stopped = run('stop', data);
    expect(stopped.status, stopped.stderr).toBe(0);
    expect(JSON.parse(stopped.stdout)).toEqual({ stopped: true });
    await expect.poll(() => isRunning(receipt.pid)).toBe(false);
    expect(run('status', data).status).toBe(1);
    expect(JSON.parse(run('stop', data).stdout)).toEqual({ stopped: false });
  });

  ownedOnly('starts again after the background process was killed', async () => {
    const data = freshData();
    const first = JSON.parse(run('start', data).stdout) as { pid: number };
    process.kill(first.pid, 'SIGKILL');
    await expect.poll(() => run('status', data).status).toBe(1);

    const again = run('start', data);

    expect(again.status, again.stderr).toBe(0);
    expect((await fetch((JSON.parse(again.stdout) as { outerUrl: string }).outerUrl)).status).toBe(200);
  });

  ownedOnly('a running fixture stops answering and leaves once a later run is taken', async () => {
    const data = freshData();
    const receipt = JSON.parse(run('start', data).stdout) as { outerUrl: string; frameUrl: string; pid: number };

    abandonedRun(data, 2);

    expect(await answers(receipt.outerUrl)).toBe(false);
    expect(await answers(receipt.frameUrl)).toBe(false);
    await expect.poll(() => isRunning(receipt.pid)).toBe(false);
  });

  ownedOnly('a paused fixture whose files were removed and replaced answers nothing when it resumes', async () => {
    const data = freshData();
    const old = JSON.parse(run('start', data).stdout) as { outerUrl: string; frameUrl: string; pid: number };
    process.kill(old.pid, 'SIGSTOP');
    let replacement: { outerUrl: string; pid: number };
    try {
      rmSync(join(data, 'frame-fixture'), { recursive: true });
      const started = run('start', data);
      expect(started.status, started.stderr).toBe(0);
      replacement = JSON.parse(started.stdout) as typeof replacement;
    } finally {
      process.kill(old.pid, 'SIGCONT');
    }

    expect(await answers(old.outerUrl)).toBe(false);
    expect(await answers(old.frameUrl)).toBe(false);
    await expect.poll(() => isRunning(old.pid)).toBe(false);
    expect(await answers(replacement.outerUrl)).toBe(true);
    expect(JSON.parse(run('status', data).stdout)).toEqual(replacement);
  });

  ownedOnly('a start whose files were replaced while it waited fails without touching the replacement', async () => {
    const data = freshData();
    const { hook, held, go } = holdingHook(data, 'as its background process begins');
    const first = runAsync('start', data, [], { NODE_OPTIONS: `--require ${hook}` });
    await expect.poll(() => existsSync(held), { timeout: 10_000 }).toBe(true);
    rmSync(join(data, 'frame-fixture'), { recursive: true });
    const second = run('start', data);
    expect(second.status, second.stderr).toBe(0);
    const replacement = JSON.parse(second.stdout) as { outerUrl: string };
    writeFileSync(go, '');

    expect((await first).stderr).toContain('did not start');
    await expect.poll(() => isRunning(Number(readFileSync(held, 'utf8')))).toBe(false);
    expect(await answers(replacement.outerUrl)).toBe(true);
    expect(JSON.parse(run('status', data).stdout)).toEqual(replacement);
  }, 40_000);

  ownedOnly('refuses a fixture folder that is a link to another copy\'s, and leaves that fixture alone', async () => {
    const other = freshData();
    const receipt = JSON.parse(run('start', other).stdout) as { outerUrl: string };
    const files = readdirSync(join(other, 'frame-fixture')).sort();
    const data = freshData();
    symlinkSync(join(other, 'frame-fixture'), join(data, 'frame-fixture'));
    try {
      for (const args of [['status'], ['start'], ['stop'], ['serve', '1', randomUUID()]]) {
        const result = run(args[0]!, data, ...args.slice(1));
        expect(result.status, args[0]).toBe(1);
        expect(result.stdout, args[0]).toBe('');
        expect(result.stderr, args[0]).toContain('not a plain folder');
      }
      expect(readdirSync(join(other, 'frame-fixture')).sort()).toEqual(files);
      expect(await answers(receipt.outerUrl)).toBe(true);
    } finally {
      rmSync(join(data, 'frame-fixture'));
    }
  });

  ownedOnly('does not read another copy\'s run through linked files', () => {
    const other = freshData();
    expect(run('start', other).status).toBe(0);
    const data = freshData();
    mkdirSync(join(data, 'frame-fixture'), { mode: 0o700 });
    for (const name of readdirSync(join(other, 'frame-fixture'))) {
      symlinkSync(join(other, 'frame-fixture', name), join(data, 'frame-fixture', name));
    }

    const result = run('status', data);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
  });

  ownedOnly('never writes through a link planted where its log goes', () => {
    const data = freshData();
    const outside = join(data, 'outside.txt');
    writeFileSync(outside, 'untouched');
    mkdirSync(join(data, 'frame-fixture'), { mode: 0o700 });
    symlinkSync(outside, join(data, 'frame-fixture', 'run-1.log'));
    symlinkSync(outside, join(data, 'frame-fixture', 'server.log'));

    const result = run('start', data);

    expect(result.status).toBe(1);
    expect(readFileSync(outside, 'utf8')).toBe('untouched');
  });

  ownedOnly('refuses a serve whose run or token could name a file outside its folder, before it opens any file', () => {
    const data = freshData();
    const { token } = abandonedRun(data, 1);
    // Every file the serve process goes on to open or rename, written outside the folders under watch.
    const opened = join(tmpdir(), `aio-ff-opened-${randomBytes(5).toString('hex')}.log`);
    const hook = join(data, 'watch.cjs');
    writeFileSync(hook, `const fs = require('node:fs');
const note = (file) => fs.appendFileSync(${JSON.stringify(opened)}, String(file) + '\\n');
for (const name of ['openSync', 'renameSync']) {
  const real = fs[name];
  fs[name] = (file, ...rest) => { note(file); return real(file, ...rest); };
}`);
    const before = readdirSync(data).sort();
    try {
      for (const [number, given] of [['1', '../../../escaped'], ['1', `${token}/../../../escaped`], ['1', ''], ['0', token], ['-1', token], ['1.5', token], ['x', token]]) {
        const result = spawnSync(process.execPath, ['--require', hook, SCRIPT, 'serve', number!, given!], {
          env: { ...process.env, AIO_DEV_USER_DATA_PATH: data }, encoding: 'utf8', timeout: 30_000,
        });
        expect(result.status, `${number} ${given}`).toBe(1);
        expect(result.stderr, `${number} ${given}`).toContain('serve needs a run number and its token');
      }
      expect(existsSync(opened) ? readFileSync(opened, 'utf8') : '').toBe('');
      expect(readdirSync(data).sort()).toEqual(before);
    } finally {
      rmSync(opened, { force: true });
    }
  });

  ownedOnly('never writes through a link planted where its record is first written', () => {
    const data = freshData();
    const outside = join(data, 'outside.txt');
    writeFileSync(outside, 'untouched');
    const { token } = abandonedRun(data, 1);
    const hook = join(data, 'plant.cjs');
    writeFileSync(hook, `const fs = require('node:fs');
const real = fs.openSync;
fs.openSync = (file, ...rest) => {
  if (String(file).endsWith('.starting')) fs.symlinkSync(${JSON.stringify(outside)}, file);
  return real(file, ...rest);
};`);

    const result = spawnSync(process.execPath, ['--require', hook, SCRIPT, 'serve', '1', token], {
      env: { ...process.env, AIO_DEV_USER_DATA_PATH: data }, encoding: 'utf8', timeout: 30_000,
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('EEXIST');
    expect(readFileSync(outside, 'utf8')).toBe('untouched');
  });

  ownedOnly.each([
    'before claiming',
    'before preparing its claim',
  ] as const)('a start held %s while the folder is replaced does not take over from the replacement', async (at) => {
    const data = freshData();
    run('start', data);
    run('stop', data);
    const release = await heldAction('start', data, at);
    rmSync(join(data, 'frame-fixture'), { recursive: true });
    const started = run('start', data);
    expect(started.status, started.stderr).toBe(0);
    const replacement = JSON.parse(started.stdout) as { outerUrl: string };

    const late = await release();

    expect(late.status, late.stdout).toBe(1);
    expect(late.stderr).toContain('already running or starting');
    expect(await answers(replacement.outerUrl)).toBe(true);
    expect(JSON.parse(run('status', data).stdout)).toEqual(replacement);
  });

  ownedOnly('stop finishes when the folder is removed while it waits', async () => {
    const data = freshData();
    const lingering = bystander();
    const { dir, record } = abandonedRun(data, 1);
    writeFileSync(record, JSON.stringify({ pid: lingering.pid, outerPort: 1, framePort: 2 }));
    const stopping = runAsync('stop', data);
    await expect.poll(() => existsSync(join(dir, 'run-2.claim')), { timeout: 10_000 }).toBe(true);

    rmSync(dir, { recursive: true });
    await lingering.end();

    const stopped = await stopping;
    expect(stopped.status, stopped.stderr).toBe(0);
    expect(JSON.parse(stopped.stdout)).toEqual({ stopped: true });
  });

  ownedOnly('refuses a data folder that is a link to another copy, and leaves that fixture alone', async () => {
    const other = freshData();
    const receipt = JSON.parse(run('start', other).stdout) as { outerUrl: string };
    const linked = `${other}-link`;
    symlinkSync(other, linked);
    try {
      for (const action of ['status', 'start', 'stop']) {
        const result = run(action, linked);
        expect(result.status, action).toBe(1);
        expect(result.stdout, action).toBe('');
        expect(result.stderr, action).toContain('not a plain folder');
      }
      expect(await answers(receipt.outerUrl)).toBe(true);
    } finally {
      rmSync(linked);
    }
  });

  ownedOnly('refuses a data folder reached through a linked parent folder, and leaves that fixture alone', async () => {
    // Another copy whose data folder sits one level down, so a link can stand in for its parent rather than for itself.
    const parent = `/tmp/aio-lt-ff-${randomBytes(5).toString('hex')}`;
    folders.push(parent);
    const other = join(parent, 'inner');
    mkdirSync(other, { recursive: true, mode: 0o700 });
    writeFileSync(join(other, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: realpathSync(other) }), { mode: 0o600 });
    const receipt = JSON.parse(run('start', other).stdout) as { outerUrl: string };
    const linkedParent = `${parent}-link`;
    symlinkSync(parent, linkedParent);
    try {
      expect(() => fixture.ownedDataFolder(join(linkedParent, 'inner'))).toThrow(/not a plain folder/);
      for (const action of ['status', 'start', 'stop']) {
        const result = run(action, join(linkedParent, 'inner'));
        expect(result.status, action).toBe(1);
        expect(result.stdout, action).toBe('');
        expect(result.stderr, action).toContain('not a plain folder');
      }
      expect(await answers(receipt.outerUrl)).toBe(true);
    } finally {
      rmSync(linkedParent);
      run('stop', other);
    }
  });

  ownedOnly('accepts its own folder by its /tmp name and by its real name', () => {
    const data = freshData();
    expect(fixture.ownedDataFolder(data)).toBe(realpathSync(data));
    expect(fixture.ownedDataFolder(realpathSync(data))).toBe(realpathSync(data));
  });

  ownedOnly('ends by itself after an hour', async () => {
    const data = freshData();
    const hook = join(data, 'clock.cjs');
    const later = join(data, 'an-hour-later');
    writeFileSync(hook, `const fs = require('node:fs'); const now = Date.now;
Date.now = () => now() + (process.argv[2] === 'serve' && fs.existsSync(${JSON.stringify(later)}) ? 60 * 60 * 1000 + 1000 : 0);`);
    const started = await runAsync('start', data, [], { NODE_OPTIONS: `--require ${hook}` });
    expect(started.status, started.stderr).toBe(0);
    const receipt = JSON.parse(started.stdout) as { outerUrl: string; pid: number };
    expect(await answers(receipt.outerUrl)).toBe(true);

    writeFileSync(later, '');

    await expect.poll(() => isRunning(receipt.pid)).toBe(false);
    expect(await answers(receipt.outerUrl)).toBe(false);
  });

  ownedOnly('keeps its record fresh while it lives, so it goes on being recognised', async () => {
    const data = freshData();
    run('start', data);
    const longAgo = new Date(Date.now() - 60_000);
    utimesSync(join(data, 'frame-fixture', records(data)[0]!), longAgo, longAgo);

    await expect.poll(() => run('status', data).status).toBe(0);
  });

  ownedOnly.each(['symlinkSync', 'linkSync'] as const)('never touches a file outside its folder that its record becomes a link to (%s), and leaves', async (link) => {
    const data = freshData();
    const outside = join(data, 'outside.txt');
    writeFileSync(outside, 'untouched');
    const longAgo = new Date('2020-01-01T00:00:00Z');
    utimesSync(outside, longAgo, longAgo);
    const hook = join(data, 'swap.cjs');
    const go = join(data, 'swap-now');
    const swapped = join(data, 'swapped');
    // In the background process, the record's name is swapped right after it is read: the latest a swap can come.
    writeFileSync(hook, `const fs = require('node:fs');
const real = fs.readFileSync;
fs.readFileSync = (file, ...rest) => {
  const text = real(file, ...rest);
  if (process.argv[2] === 'serve' && String(file).endsWith('.server.json') && fs.existsSync(${JSON.stringify(go)}) && !fs.existsSync(${JSON.stringify(swapped)})) {
    fs.${link}(${JSON.stringify(outside)}, file + '.planted');
    fs.renameSync(file + '.planted', file);
    fs.writeFileSync(${JSON.stringify(swapped)}, '');
  }
  return text;
};`);
    const started = await runAsync('start', data, [], { NODE_OPTIONS: `--require ${hook}` });
    expect(started.status, started.stderr).toBe(0);
    const receipt = JSON.parse(started.stdout) as { outerUrl: string; pid: number };

    writeFileSync(go, '');

    await expect.poll(() => isRunning(receipt.pid), { timeout: 10_000 }).toBe(false);
    expect(existsSync(swapped)).toBe(true);
    expect(statSync(outside).mtime).toEqual(longAgo);
    expect(readFileSync(outside, 'utf8')).toBe('untouched');
    expect(await answers(receipt.outerUrl)).toBe(false);
  });

  ownedOnly('is refused while the start that took the latest run is still at work', async () => {
    const data = freshData();
    const other = bystander();
    try {
      abandonedRun(data, 1).takenBy(other.pid);

      expect(run('start', data).stderr).toContain('already running or starting');
    } finally {
      await other.end();
    }
  });

  ownedOnly('is refused when the other start finishes while it is looking', async () => {
    const data = freshData();
    const other = bystander();
    abandonedRun(data, 1).takenBy(other.pid);
    const release = await heldAction('start', data, 'after reading a record');
    await other.end();

    const late = await release();

    expect(late.status).toBe(1);
    expect(late.stderr).toContain('already running or starting');
  });

  ownedOnly.each([
    ['of the latest run', false],
    ['of a run before the latest', true],
  ])('stop does not return while the fixture process %s is still on record', async (_name, laterRun) => {
    const data = freshData();
    const other = bystander();
    writeFileSync(abandonedRun(data, 1).record, JSON.stringify({ pid: other.pid, outerPort: 1, framePort: 2 }));
    if (laterRun) abandonedRun(data, 2);
    let returned = false;
    const stopping = runAsync('stop', data).then((result) => { returned = true; return result; });

    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(returned).toBe(false);
    await other.end();

    expect(JSON.parse((await stopping).stdout)).toEqual({ stopped: true });
  });

  ownedOnly('stop also ends a fixture that started, after another stop had gone, while it was still waiting', async () => {
    const data = freshData();
    const lingering = bystander();
    const { dir, record } = abandonedRun(data, 1);
    writeFileSync(record, JSON.stringify({ pid: lingering.pid, outerPort: 1, framePort: 2 }));
    const stopping = runAsync('stop', data);
    await expect.poll(() => existsSync(join(dir, 'run-2.claim')), { timeout: 10_000 }).toBe(true);
    // A second stop that took the next number and has since finished.
    abandonedRun(data, 3);
    const started = run('start', data);
    expect(started.status, started.stderr).toBe(0);
    const receipt = JSON.parse(started.stdout) as { outerUrl: string };

    await lingering.end();

    expect(JSON.parse((await stopping).stdout)).toEqual({ stopped: true });
    expect(await answers(receipt.outerUrl)).toBe(false);
  });

  ownedOnly('never serves once a start has given up waiting for its background process', async () => {
    const data = freshData();
    const { hook, held, go } = holdingHook(data, 'as its background process begins');
    const gaveUp = await runAsync('start', data, [], { NODE_OPTIONS: `--require ${hook}` });
    expect(gaveUp.status).toBe(1);
    expect(gaveUp.stderr).toContain('did not start');

    const child = Number(readFileSync(held, 'utf8'));
    writeFileSync(go, '');

    await expect.poll(() => isRunning(child), { timeout: 10_000 }).toBe(false);
    expect(run('status', data).status).toBe(1);
    expect(existsSync(join(data, 'frame-fixture', 'run-2.claim'))).toBe(true);
  }, 40_000);

  ownedOnly('recovers when the pid of a killed fixture now belongs to another program', () => {
    const data = freshData();
    const { record } = abandonedRun(data, 1);
    // This test process stands in for the program that was given the pid; the record has not been refreshed since.
    writeFileSync(record, JSON.stringify({ pid: process.pid, outerPort: 1, framePort: 2 }));
    const longAgo = new Date(Date.now() - 60_000);
    utimesSync(record, longAgo, longAgo);

    expect(run('status', data).status).toBe(1);
    expect(JSON.parse(run('stop', data).stdout)).toEqual({ stopped: false });
    const again = run('start', data);
    expect(again.status, again.stderr).toBe(0);
  });

  ownedOnly('recovers when the pid of a start that died before its fixture was on record now belongs to another program', () => {
    const data = freshData();
    const { dir, takenBy } = abandonedRun(data, 1);
    // This test process stands in for the program that was given the pid; the claim has not been refreshed since.
    takenBy(process.pid);
    const longAgo = new Date(Date.now() - 60_000);
    utimesSync(join(dir, 'run-1.claim'), longAgo, longAgo);

    expect(run('status', data).status).toBe(1);
    const again = run('start', data);
    expect(again.status, again.stderr).toBe(0);
    expect(JSON.parse(run('stop', data).stdout)).toEqual({ stopped: true });
    utimesSync(join(dir, 'run-1.claim'), longAgo, longAgo);
    expect(JSON.parse(run('stop', data).stdout)).toEqual({ stopped: false });
  });

  ownedOnly('keeps the claim of a stop that is still waiting fresh, so a start is refused meanwhile', async () => {
    const data = freshData();
    const other = bystander();
    const { dir, record } = abandonedRun(data, 1);
    writeFileSync(record, JSON.stringify({ pid: other.pid, outerPort: 1, framePort: 2 }));
    const stopping = runAsync('stop', data);
    const claim = join(dir, 'run-2.claim');
    await expect.poll(() => existsSync(claim), { timeout: 10_000 }).toBe(true);
    const longAgo = new Date(Date.now() - 60_000);
    utimesSync(claim, longAgo, longAgo);

    await expect.poll(() => Date.now() - statSync(claim).mtimeMs < 5_000, { timeout: 5_000 }).toBe(true);
    expect(run('start', data).stderr).toContain('already running or starting');
    await other.end();
    expect(JSON.parse((await stopping).stdout)).toEqual({ stopped: true });
  });

  ownedOnly('refuses a start that was about to claim when stop ran', async () => {
    const data = freshData();
    const release = await heldAction('start', data, 'before claiming');

    expect(JSON.parse(run('stop', data).stdout)).toEqual({ stopped: false });
    const late = await release();

    expect(late.status).toBe(1);
    expect(late.stdout).toBe('');
    expect(run('status', data).status).toBe(1);
  });

  ownedOnly('refuses a start that was overtaken between judging the last run and claiming the next', async () => {
    const data = freshData();
    const release = await heldAction('start', data, 'before claiming');
    const winner = run('start', data);
    expect(winner.status, winner.stderr).toBe(0);

    const overtaken = await release();

    expect(overtaken.status).toBe(1);
    expect(overtaken.stderr).toContain('already running');
    expect(await answers((JSON.parse(winner.stdout) as { outerUrl: string }).outerUrl)).toBe(true);
  });

  ownedOnly('stops a fixture that started between stop looking and stop claiming', async () => {
    const data = freshData();
    const release = await heldAction('stop', data, 'before claiming');
    const started = run('start', data);
    expect(started.status, started.stderr).toBe(0);
    const receipt = JSON.parse(started.stdout) as { outerUrl: string; pid: number };

    const stopped = await release();

    expect(stopped.status, stopped.stderr).toBe(0);
    expect(JSON.parse(stopped.stdout)).toEqual({ stopped: true });
    expect(await answers(receipt.outerUrl)).toBe(false);
    await expect.poll(() => isRunning(receipt.pid)).toBe(false);
  });

  ownedOnly('never serves for a start whose background process arrives after stop said nothing runs', () => {
    const data = freshData();
    const { token } = abandonedRun(data, 1);

    expect(JSON.parse(run('stop', data).stdout)).toEqual({ stopped: false });
    // `spawnSync` returns only once the process exits, so it left by itself; while there it answered nothing.
    const late = run('serve', data, '1', token);

    expect(late.status, late.stderr).toBe(0);
    expect(records(data)).toEqual([]);
    expect(run('status', data).status).toBe(1);
  });

  ownedOnly('never serves for a run that a newer start has taken over from', () => {
    const data = freshData();
    const { token } = abandonedRun(data, 1);
    abandonedRun(data, 2);

    const late = run('serve', data, '1', token);

    expect(late.status, late.stderr).toBe(0);
    expect(records(data)).toEqual([]);
  });

  ownedOnly.each([
    ['in a fresh folder', false],
    ['after a start that died part way', true],
  ])('lets only one of several simultaneous starts win %s, and stop then leaves nothing serving', async (_name, leftover) => {
    const data = freshData();
    if (leftover) abandonedRun(data, 1);
    const results = await Promise.all([runAsync('start', data), runAsync('start', data), runAsync('start', data)]);
    const winners = results.filter((result) => result.status === 0);
    expect(winners, JSON.stringify(results)).toHaveLength(1);
    for (const loser of results.filter((result) => result.status !== 0)) expect(loser.stderr).toContain('already running');
    const receipt = JSON.parse(winners[0]!.stdout) as { outerUrl: string; frameUrl: string; pid: number };
    expect((await fetch(receipt.outerUrl)).status).toBe(200);

    const stopped = await runAsync('stop', data);
    expect(stopped.status, stopped.stderr).toBe(0);
    expect(JSON.parse(stopped.stdout)).toEqual({ stopped: true });
    await expect.poll(() => isRunning(receipt.pid)).toBe(false);
    await expect(fetch(receipt.outerUrl)).rejects.toThrow();
    await expect(fetch(receipt.frameUrl)).rejects.toThrow();
    expect(run('status', data).status).toBe(1);
  });
});
