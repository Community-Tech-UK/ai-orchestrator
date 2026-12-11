import { describe, expect, it, vi, type Mock } from 'vitest';
import { createBwRunner } from './browser-bw-runner';

const liveTest = vi.hoisted(() => ({ standIn: vi.fn<() => string | null>(() => null) }));
vi.mock('../app/live-test-context', () => ({ resolveLiveTestBwStandIn: liveTest.standIn }));

interface Captured {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

interface FakeChild {
  stdin: { end: Mock<(input?: string) => void> };
}

type FakeExecArgs = [
  file: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number; encoding: 'utf-8' },
  callback: (
    error: (Error & { code?: number | string }) | null,
    stdout: string,
    stderr: string,
  ) => void,
];

function fakeExecFile(
  onCall: (c: Captured) => void,
  outcome: { error?: (Error & { code?: number }) | null; stdout?: string; stderr?: string },
  child: FakeChild = { stdin: { end: vi.fn() } },
) {
  return (...[file, args, options, callback]: FakeExecArgs): FakeChild => {
    onCall({ file, args, env: options.env });
    callback(outcome.error ?? null, outcome.stdout ?? '', outcome.stderr ?? '');
    return child;
  };
}

describe('createBwRunner', () => {
  it('passes the session via env only, never in argv', async () => {
    let captured: Captured | undefined;
    const runner = createBwRunner({
      binary: 'bw',
      baseEnv: { PATH: '/usr/bin' },
      execFileFn: fakeExecFile((c) => (captured = c), { stdout: '{"id":"x"}' }),
    });

    const result = await runner.run(['get', 'item', 'abc'], { session: 'SECRET-SESSION' });

    expect(result).toEqual({ stdout: '{"id":"x"}', stderr: '', code: 0 });
    expect(captured?.args).toEqual(['get', 'item', 'abc', '--nointeraction']);
    // The session must not appear in argv.
    expect(captured?.args.join(' ')).not.toContain('SECRET-SESSION');
    // It must be in the child env.
    expect(captured?.env['BW_SESSION']).toBe('SECRET-SESSION');
  });

  it('forces unlock and ordinary commands to be non-interactive without duplicating the flag', async () => {
    const captured: string[][] = [];
    const runner = createBwRunner({
      execFileFn: fakeExecFile((call) => captured.push(call.args), { stdout: 'ok' }),
    });

    await runner.run(['unlock', '--passwordenv', 'BW_PASSWORD', '--raw']);
    await runner.run(['list', 'folders', '--nointeraction'], { session: 'session' });

    expect(captured).toEqual([
      ['unlock', '--passwordenv', 'BW_PASSWORD', '--raw', '--nointeraction'],
      ['list', 'folders', '--nointeraction'],
    ]);
  });

  it('closes the child stdin so Bitwarden cannot wait on an interactive prompt', async () => {
    const end = vi.fn();
    const runner = createBwRunner({
      execFileFn: fakeExecFile(
        () => undefined,
        { stdout: 'ok' },
        { stdin: { end } },
      ),
    });

    await runner.run(['status']);

    expect(end).toHaveBeenCalledOnce();
    expect(end).toHaveBeenCalledWith();
  });

  it('does not set BW_SESSION when no session is supplied', async () => {
    let captured: Captured | undefined;
    const runner = createBwRunner({
      baseEnv: {},
      execFileFn: fakeExecFile((c) => (captured = c), { stdout: 'ok' }),
    });
    await runner.run(['sync']);
    expect(captured?.env['BW_SESSION']).toBeUndefined();
  });

  it('sends encoded login details through stdin without putting them in argv', async () => {
    let captured: Captured | undefined;
    const end = vi.fn();
    const input = 'TEST_ONLY_ENCODED_BODY';
    const runner = createBwRunner({
      execFileFn: fakeExecFile((call) => (captured = call), { stdout: 'ok' }, { stdin: { end } }),
    });
    await runner.run(['create', 'item'], { input });
    expect(end).toHaveBeenCalledWith(input);
    expect(captured?.args).toEqual(['create', 'item', '--nointeraction']);
    expect(captured?.args).not.toContain(input);
  });

  it('expands a stripped packaged-app PATH so Homebrew bw can be resolved', async () => {
    let captured: Captured | undefined;
    const runner = createBwRunner({
      baseEnv: { PATH: '/usr/bin:/bin' },
      platform: 'darwin',
      execFileFn: fakeExecFile((c) => (captured = c), { stdout: 'ok' }),
    });

    await runner.run(['status']);

    expect(captured?.env['PATH']?.split(':')).toContain('/opt/homebrew/bin');
  });

  it('resolves a non-zero result (not a rejection) with the exit code and stderr', async () => {
    const runner = createBwRunner({
      execFileFn: fakeExecFile(() => undefined, {
        error: Object.assign(new Error('boom'), { code: 1 }),
        stderr: 'not logged in',
      }),
    });
    const result = await runner.run(['get', 'item', 'x'], { session: 's' });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe('not logged in');
  });

  it('invokes the configured binary path', async () => {
    let captured: Captured | undefined;
    const runner = createBwRunner({
      binary: '/opt/bw',
      execFileFn: fakeExecFile((c) => (captured = c), { stdout: '' }),
    });
    await runner.run(['sync'], { session: 's' });
    expect(captured?.file).toBe('/opt/bw');
  });
});

describe('createBwRunner binary choice', () => {
  const run = async (options: Parameters<typeof createBwRunner>[0] = {}) => {
    const files: string[] = [];
    await createBwRunner({
      baseEnv: { PATH: '/usr/bin' },
      execFileFn: fakeExecFile((call) => files.push(call.file), { stdout: '[]' }),
      ...options,
    }).run(['sync']);
    return files[0];
  };

  it('runs the real bw from PATH when there is no live-test stand-in', async () => {
    liveTest.standIn.mockReturnValue(null);
    expect(await run()).toBe('bw');
  });

  it('runs the live-test stand-in, looked up on every command so one installed after the runner was made is used', async () => {
    liveTest.standIn.mockReturnValue(null);
    const files: string[] = [];
    const runner = createBwRunner({
      baseEnv: { PATH: '/usr/bin' },
      execFileFn: fakeExecFile((call) => files.push(call.file), { stdout: '[]' }),
    });
    await runner.run(['sync']);
    liveTest.standIn.mockReturnValue('/tmp/aio-lt-x/live-test-overrides/bw');
    await runner.run(['sync']);
    expect(files).toEqual(['bw', '/tmp/aio-lt-x/live-test-overrides/bw']);
  });

  it('lets an explicit binary win over the stand-in', async () => {
    liveTest.standIn.mockReturnValue('/tmp/aio-lt-x/live-test-overrides/bw');
    expect(await run({ binary: '/opt/bw' })).toBe('/opt/bw');
  });

  it('surfaces an unsafe stand-in as a failure instead of quietly running the real bw', async () => {
    liveTest.standIn.mockImplementation(() => { throw new Error('Live-test Bitwarden stand-in must be a plain file'); });
    await expect(run()).rejects.toThrow(/Bitwarden stand-in/);
  });
});
