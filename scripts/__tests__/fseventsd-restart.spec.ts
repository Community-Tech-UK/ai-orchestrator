import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SOURCE = join(process.cwd(), 'scripts/fseventsd-restart/fseventsd-restart.sh');
const MINUTE = 60;
const START = 1_798_000_000;

/** Runs a copy of the root job whose folder and system commands are replaced by stand-ins kept in a temporary folder. */
describe.skipIf(process.platform === 'win32')('fseventsd restart job', () => {
  let root: string;
  let folder: string;

  const set = (name: string, value: string | number): void => writeFileSync(join(root, name), String(value));
  const get = (name: string): string => readFileSync(join(root, name), 'utf8').trim();
  const log = (): string => existsSync(join(folder, 'log.txt')) ? readFileSync(join(folder, 'log.txt'), 'utf8') : '';
  const kills = (): string[] => existsSync(join(root, 'kills')) ? get('kills').split('\n') : [];

  function run(...args: string[]) {
    return spawnSync('/bin/sh', [join(root, 'job.sh'), ...args], { encoding: 'utf8' });
  }

  /** One run by launchd. Each reading takes the next size, as `top` prints it; `none` means `top` gives no answer. */
  function check(...sizes: string[]): void {
    set('sizes', sizes.map((size) => `${size}\n`).join(''));
    run();
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'fseventsd-restart-'));
    folder = join(root, 'folder');
    mkdirSync(folder);
    set('now', START);
    set('pid', 372);
    set('folder/limit-gb', '8\n');
    set('uid', 0);
    const commands: Record<string, string> = {
      '/bin/launchctl': `[ "$1" != bootstrap ] || [ ! -f "${root}/refused" ] || exit 5; [ "$1" != print ] || printf '\\tstate = running\\n\\tpid = %s\\n' "$(cat "${root}/pid")"`,
      '/usr/bin/top': `echo "PID    MEM"; read -r size < "${root}/sizes"; sed 1d "${root}/sizes" > "${root}/rest"; mv "${root}/rest" "${root}/sizes"; [ "$size" = none ] || echo "$4  $size "`,
      '/bin/kill': `echo "$*" >> "${root}/kills"; [ -f "${root}/stuck" ] || echo $(($1 + 1)) > "${root}/pid"`,
      '/bin/date': `[ "$1" = +%s ] && cat "${root}/now" || echo now`,
      '/bin/sleep': `echo $(($(cat "${root}/now") + $1)) > "${root}/now"; [ ! -f "${root}/on-sleep" ] || . "${root}/on-sleep"`,
      '/usr/bin/install': `echo "$*" >> "${root}/installs"; [ ! -f "${root}/disk-full" ] || exit 1; for last; do :; done; [ "$1" = -d ] || cp "$7" "$last"`,
      '/usr/bin/id': `cat "${root}/uid"`,
    };
    let script = readFileSync(SOURCE, 'utf8').replace(/^FOLDER=.*$/m, `FOLDER="${folder}"`)
      .replace(/^PLIST=.*$/m, `PLIST="${root}/job.plist"`);
    for (const [path, body] of Object.entries(commands)) {
      const standIn = join(root, path.replaceAll('/', '_'));
      writeFileSync(standIn, `#!/bin/sh\n${body}\n`);
      chmodSync(standIn, 0o755);
      expect(script).toContain(path);
      script = script.replaceAll(path, standIn);
    }
    writeFileSync(join(root, 'job.sh'), script);
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('restarts the service at the third reading in a row over the limit, and records it', () => {
    check('8192M', '8300M+', '8400M');
    expect(kills()).toEqual(['372']);
    expect(get('folder/last-restart')).toBe(`${START + 10 * MINUTE} 8.20`);
    expect(log()).toContain('Restarted at 8.20 GB (process 372, now 373)');
  });

  it.each(['64M', '8100M', '900K', '7G'])('leaves the service alone at %s', (size) => {
    check(size);
    expect(kills()).toEqual([]);
    expect(log()).toBe('');
  });

  it('leaves the service alone when a later reading is under the limit', () => {
    check('9G', '9G', '7G', '9G');
    expect(kills()).toEqual([]);
    expect(get('sizes')).toBe('9G');
  });

  it('leaves a service that restarted by itself between readings alone', () => {
    set('on-sleep', `echo 500 > "${root}/pid"`);
    check('9G', '9G', '9G');
    expect(kills()).toEqual([]);
  });

  it('logs a failed reading and does not count it', () => {
    check('none');
    expect(log()).toContain('could not read the size');
    check('9G', '9G', 'none', '9G');
    expect(kills()).toEqual(['372']);
    expect(get('folder/last-restart')).toBe(`${START + 15 * MINUTE} 9.00`);
  });

  it('does nothing when the service is not running or the limit is damaged', () => {
    set('pid', '');
    check('9G', '9G', '9G');
    expect(log()).toContain('the service is not running');
    set('pid', 372);
    set('folder/limit-gb', '');
    check('9G', '9G', '9G');
    expect(log()).toContain('the limit is not a number');
    expect(kills()).toEqual([]);
  });

  it('restarts at most once every three hours', () => {
    set('folder/last-attempt', START - 169 * MINUTE);
    check('9G', '9G', '9G');
    expect(kills()).toEqual([]);
    expect(log()).toContain('Not restarted: the last try was 179 minutes ago');
    set('now', START + 1 * MINUTE);
    check('9G', '9G', '9G');
    expect(kills()).toEqual(['372']);
    expect(get('folder/last-attempt')).toBe(String(START + 11 * MINUTE));
  });

  it('is not blocked by an empty record of the last try', () => {
    set('folder/last-attempt', '');
    check('9G', '9G', '9G');
    expect(kills()).toEqual(['372']);
  });

  it('says so when the service does not come back, and waits before trying again', () => {
    set('stuck', '');
    check('9G', '9G', '9G');
    check('9G', '9G', '9G');
    expect(kills()).toEqual(['372']);
    expect(log()).toContain('Restart failed');
    expect(existsSync(join(folder, 'last-restart'))).toBe(false);
  });

  it('installs itself with a limit of 8 GB, and keeps a changed limit when installed again', () => {
    rmSync(join(folder, 'limit-gb'));
    expect(run('--install').stdout).toContain('Installed');
    expect(get('folder/limit-gb')).toBe('8');
    expect(get('folder/fseventsd-restart.sh')).toBe(get('job.sh'));
    expect(get('job.plist')).toContain(`<string>${folder}/fseventsd-restart.sh</string>`);
    run('--limit', '6');
    run('--install');
    expect(get('folder/limit-gb')).toBe('6');
  });

  it('gives everything it installs to root, writable by nobody else', () => {
    run('--install', '7');
    expect(get('installs').split('\n')).toEqual([
      `-d -o root -g wheel -m 755 ${folder}`,
      `-o root -g wheel -m 755 ${root}/job.sh ${folder}/fseventsd-restart.sh`,
    ]);
    check('9G', '9G', '9G');
    const files = ['job.plist', ...['limit-gb', 'log.txt', 'last-attempt', 'last-restart'].map((name) => `folder/${name}`)];
    expect(files.map((name) => (statSync(join(root, name)).mode & 0o777).toString(8))).toEqual(files.map(() => '644'));
  });

  it.each(['', '8 GB'])('puts the standard limit back when the saved one is damaged ("%s")', (damaged) => {
    set('folder/limit-gb', damaged);
    run('--install');
    expect(get('folder/limit-gb')).toBe('8');
  });

  it('says so when launchd refuses the job', () => {
    set('refused', '');
    const install = run('--install');
    expect(install.status).toBe(1);
    expect(install.stdout).not.toContain('Installed');
  });

  it('does not claim success when a step fails', () => {
    set('disk-full', '');
    const install = run('--install');
    expect(install.status).not.toBe(0);
    expect(install.stdout).not.toContain('Installed');
    rmSync(folder, { recursive: true });
    const limit = run('--limit', '6');
    expect(limit.status).not.toBe(0);
    expect(limit.stdout).toBe('');
  });

  it('uses a changed limit at the next check', () => {
    expect(run('--limit', '4').stdout).toContain('4 GB');
    check('5G', '5G', '5G');
    expect(kills()).toEqual(['372']);
  });

  it.each(['0', '33', 'lots', '', '-5'])('refuses a limit of "%s" and keeps the old one', (limit) => {
    expect(run('--limit', limit).status).toBe(1);
    expect(get('folder/limit-gb')).toBe('8');
  });

  it('refuses to change anything without administrator rights', () => {
    set('uid', 502);
    for (const args of [['--limit', '4'], ['--install'], ['--uninstall']]) expect(run(...args).status).toBe(1);
    expect(get('folder/limit-gb')).toBe('8');
  });

  it('takes nothing from the environment', () => {
    const code = readFileSync(SOURCE, 'utf8').replace(/^\s*#.*$/gm, '');
    const assigned = new Set([...code.matchAll(/(?:^|\s)([A-Za-z_]+)=/gm)].map((match) => match[1]));
    const used = [...code.matchAll(/\$\{?([A-Za-z_]+)/g)].map((match) => match[1]);
    expect(used.filter((name) => !assigned.has(name))).toEqual([]);
  });
});
