/**
 * The Sign in route of a live-test copy started with a Codex pin: Doctor's "Sign in" and an account's sign-in both open a
 * terminal running the copy's pinned launcher, never plain `codex`. The real launcher module runs in a VM with its imports
 * intercepted, as in the OpenCode spec beside this one, so no failure to apply a mock can open a real terminal.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { describe, expect, it } from 'vitest';

const compiled = transpileModule(fs.readFileSync(path.join(process.cwd(), 'src/main/providers/provider-login-launcher.ts'), 'utf8'), {
  compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
}).outputText;

const PIN = '/tmp/aio-lt-spec/profile/.livetest-overrides/codex-pin/codex';
const WIN_PIN = 'C:\\aio-lt-spec\\profile\\.livetest-overrides\\codex-pin\\codex.cmd';
const HOME = '/tmp/aio state/codex-cli-profiles/pro-b';

interface Opened { file: string; args: string[] }

/**
 * Runs the real `launchProviderLogin` with the copy's pin answering as `pin` (a path, null for no pin, or an Error the
 * pin check throws), and returns what it resolved or threw, what it would have opened and which account homes it seeded
 * (only recorded: a derived Codex account's home is `HOME`, made nowhere).
 */
async function signIn(platform: NodeJS.Platform, pin: string | null | Error, ...request: unknown[]) {
  const opened: Opened[] = [];
  const seeded: string[] = [];
  const exported: Record<string, unknown> = {};
  runInNewContext(compiled, {
    exports: exported,
    process: { platform },
    require: (id: string): unknown => {
      if (id === 'node:child_process') return {
        execFile: (file: string, args: string[], callback: (error: null, stdout: string, stderr: string) => void) => {
          opened.push({ file, args });
          callback(null, '', '');
        },
        spawn: (file: string, args: string[]) => {
          opened.push({ file, args });
          const child = Object.assign(new EventEmitter(), { unref: () => undefined });
          queueMicrotask(() => child.emit('spawn'));
          return child;
        },
      };
      if (id === 'node:fs') return fs;
      if (id === 'node:os') return os;
      if (id === 'node:path') return path;
      if (id === '../logging/logger') return { getLogger: () => ({ info: () => undefined, warn: () => undefined }) };
      if (id === '../app/live-test-context') return {
        resolveLiveTestCodexPin: () => {
          if (pin instanceof Error) throw pin;
          return pin;
        },
      };
      if (id === '../cli/adapters/account-pool/provider-account-home-resolver') return {
        assertSafeAccountProfileId: () => undefined,
        resolveAccountProfileHome: ({ profileId }: { profileId: string }) => (profileId === 'legacy' ? { kind: 'legacy' } : { kind: 'derived', home: HOME }),
      };
      if (id === './account-pool/codex-profile-seed') return {
        codexProfileHasAuth: () => false,
        seedCodexProfileHome: (home: string) => { seeded.push(home); },
      };
      if (id === './account-pool/provider-account-events') return { emitProviderAccountEvent: () => undefined };
      if (id === './account-pool/live-test-stand-in-accounts') return { isLiveTestStandInAccountId: () => false, STAND_IN_NO_SIGN_IN_REASON: '' };
      // The Copilot, Claude and OpenCode helpers are unused by a Codex sign-in.
      return {};
    },
  });
  const launch = exported['launchProviderLogin'];
  if (typeof launch !== 'function') throw new Error('Actual provider launcher export is unavailable.');
  try {
    const result = await (launch as (...args: unknown[]) => Promise<{ command: string; terminal: string }>)(...request);
    return { result, error: null, opened, seeded };
  } catch (error) {
    return { result: null, error: error as Error, opened, seeded };
  }
}

describe('Codex sign-in in a pinned live-test copy', () => {
  it('opens Terminal running the pinned launcher from Doctor\'s Sign in, by either provider id', async () => {
    for (const provider of ['codex', 'codex-cli']) {
      const { result, opened } = await signIn('darwin', PIN, provider);
      expect(result).toMatchObject({ command: `'${PIN}' login`, terminal: 'Terminal' });
      expect(opened).toEqual([{ file: '/usr/bin/osascript', args: expect.arrayContaining([`tell application "Terminal" to do script "'${PIN}' login"`]) }]);
    }
  });

  it('runs the pinned launcher on Windows and Linux terminals too, quoted for each', async () => {
    const windows = await signIn('win32', WIN_PIN, 'codex');
    expect(windows.result?.command).toBe(`"${WIN_PIN}" login`);
    expect(windows.opened).toEqual([{ file: 'cmd.exe', args: ['/c', 'start', '""', 'cmd.exe', '/k', `"${WIN_PIN}" login`] }]);

    const linux = await signIn('linux', PIN, 'codex');
    expect(linux.result?.command).toBe(`'${PIN}' login`);
    expect(linux.opened[0]).toEqual({ file: 'x-terminal-emulator', args: ['-e', `'${PIN}' login`] });
  });

  it('signs in the default account and a separate Codex account with the pinned launcher', async () => {
    const legacy = await signIn('darwin', PIN, 'codex', undefined, { provider: 'codex', profileId: 'legacy' });
    expect(legacy.result?.command).toBe(`'${PIN}' login`);

    const derived = await signIn('darwin', PIN, 'codex', undefined, { provider: 'codex', profileId: 'pro-b' });
    expect(derived.result?.command).toBe(`CODEX_HOME='${HOME}' '${PIN}' login --device-auth`);
    expect(derived.seeded).toEqual([HOME]);

    const windows = await signIn('win32', WIN_PIN, 'codex', undefined, { provider: 'codex', profileId: 'pro-b' });
    expect(windows.result?.command).toBe(`set "CODEX_HOME=${HOME}" && "${WIN_PIN}" login --device-auth`);
  });

  it('refuses before any terminal opens or account folder is made when the pin is lost or cannot be quoted', async () => {
    const lost = new Error('This live-test copy is pinned to Codex 0.177.4, but its pinned launcher is gone');
    for (const request of [['codex'], ['codex', undefined, { provider: 'codex', profileId: 'pro-b' }]]) {
      for (const [pin, reason] of [[lost, /pinned launcher is gone/], ["/tmp/it's/codex", /cannot be safely quoted/]] as const) {
        const run = await signIn('darwin', pin, ...request);
        expect(run.error?.message).toMatch(reason);
        expect(run.opened).toEqual([]);
        expect(run.seeded).toEqual([]);
      }
    }
  });

  it('runs plain `codex` when the copy has no pin', async () => {
    const doctor = await signIn('darwin', null, 'codex-cli');
    expect(doctor.result?.command).toBe('codex login');
    const derived = await signIn('linux', null, 'codex', undefined, { provider: 'codex', profileId: 'pro-b' });
    expect(derived.result?.command).toBe(`CODEX_HOME='${HOME}' codex login --device-auth`);
  });
});
