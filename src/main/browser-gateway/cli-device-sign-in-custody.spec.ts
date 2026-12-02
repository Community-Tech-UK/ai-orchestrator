import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCustodyFixture, EXPECTED_ACCOUNT, GITHUB_PAGE, OWNER, PLACEHOLDER_CODE, startWithCode } from './cli-device-sign-in.test-helpers';

const logged = vi.hoisted(() => [] as unknown[][]);
vi.mock('../logging/logger', () => {
  const record = (...args: unknown[]) => { logged.push(args); };
  return { getLogger: () => ({ debug: record, error: record, info: record, warn: record }) };
});

const REFUSED = 'device_login_request_refused';

describe('CliDeviceSignInCustody', () => {
  beforeEach(() => { logged.length = 0; });
  afterEach(() => vi.useRealTimers());

  it('captures the code privately and returns only an opaque view', async () => {
    const fixture = createCustodyFixture();
    const view = await startWithCode(fixture);
    expect(view).toMatchObject({ provider: 'github', state: 'awaiting_handoff' });
    expect(JSON.stringify(view)).not.toContain('AAAA');
    // The tool is started with the code kept off the clipboard.
    expect(fixture.runner.start.mock.calls[0]![0].args).toContain('--clipboard=false');
  });

  it('releases an agent-started code once, to the matching page and account only', async () => {
    const fixture = createCustodyFixture();
    const { handle } = await startWithCode(fixture);
    expect(fixture.custody.release(handle, OWNER, { ...GITHUB_PAGE, account: EXPECTED_ACCOUNT.toUpperCase() })).toBe(PLACEHOLDER_CODE);
    expect(fixture.custody.release(handle, OWNER, GITHUB_PAGE)).toBeNull();
    expect((await fixture.custody.read(handle, OWNER)).state).toBe('awaiting_login');
  });

  it.each([
    ['another origin', { origin: 'https://github.com.example.test' }],
    ['a look-alike origin', { origin: 'http://github.com' }],
    ['another page on the provider', { path: '/login' }],
    ['a longer path', { path: '/login/device/extra' }],
    ['a different account', { account: 'someone-else' }],
    ['a signed-out page', { account: '' }],
  ])('refuses %s and keeps the code for the right page', async (_name, change) => {
    const fixture = createCustodyFixture();
    const { handle } = await startWithCode(fixture);
    expect(fixture.custody.release(handle, OWNER, { ...GITHUB_PAGE, ...change })).toBeNull();
    expect(fixture.audit.at(-1)).toMatchObject({ decision: 'denied', toolName: 'browser.fill_device_login' });
    expect(fixture.custody.release(handle, OWNER, GITHUB_PAGE)).toBe(PLACEHOLDER_CODE);
  });

  it('refuses a code it did not start: unknown handles, other sessions, stale proof', async () => {
    const fixture = createCustodyFixture();
    const { handle } = await startWithCode(fixture);
    expect(() => fixture.custody.release('00000000-0000-4000-8000-000000000000', OWNER, GITHUB_PAGE)).toThrow(REFUSED);
    expect(() => fixture.custody.release(handle, { ...OWNER, sessionId: 'session-2' }, GITHUB_PAGE)).toThrow(REFUSED);
    expect(() => fixture.custody.release(handle, { ...OWNER, generation: 'old' }, GITHUB_PAGE)).toThrow(REFUSED);
    fixture.ownerCurrent.value = false;
    expect(() => fixture.custody.release(handle, OWNER, GITHUB_PAGE)).toThrow(REFUSED);
    await expect(fixture.custody.read(handle, OWNER)).rejects.toThrow(REFUSED);
  });

  it('refuses a code that has expired', async () => {
    const fixture = createCustodyFixture();
    const { handle, expiresAt } = await startWithCode(fixture);
    fixture.clock.now = expiresAt;
    expect(fixture.custody.release(handle, OWNER, GITHUB_PAGE)).toBeNull();
    expect(await fixture.custody.read(handle, OWNER)).toMatchObject({ state: 'expired', error: 'operation_expired' });
    expect(fixture.process.killed).toBe(true);
  });

  it('expires on its own timer and forgets the handle', async () => {
    vi.useFakeTimers();
    const fixture = createCustodyFixture();
    const { handle } = await startWithCode(fixture);
    await vi.advanceTimersByTimeAsync(300_001);
    expect(fixture.process.killed).toBe(true);
    await expect(fixture.custody.read(handle, OWNER)).rejects.toThrow(REFUSED);
  });

  it('stops releasing once James turns the power off', async () => {
    const fixture = createCustodyFixture();
    const { handle } = await startWithCode(fixture);
    fixture.setting.account = '';
    expect(fixture.custody.release(handle, OWNER, GITHUB_PAGE)).toBeNull();
  });

  it('does not start when the power is off, the proof is stale, or one is already waiting', async () => {
    const off = createCustodyFixture();
    off.setting.account = '';
    await expect(off.custody.start('github', OWNER)).rejects.toThrow(REFUSED);
    expect(off.runner.start).not.toHaveBeenCalled();

    const stale = createCustodyFixture();
    stale.ownerCurrent.value = false;
    await expect(stale.custody.start('github', OWNER)).rejects.toThrow(REFUSED);

    const busy = createCustodyFixture();
    await startWithCode(busy);
    await expect(busy.custody.start('github', { ...OWNER, sessionId: 'session-2' })).rejects.toThrow(REFUSED);

    const unknown = createCustodyFixture();
    await expect(unknown.custody.start('gitlab', OWNER)).rejects.toThrow(REFUSED);
  });

  it('fails a start whose tool exits, cannot run, or prints no code', async () => {
    const exits = createCustodyFixture();
    const exited = exits.custody.start('github', OWNER);
    exits.process.exit(1);
    await expect(exited).rejects.toThrow(REFUSED);
    expect(exits.process.killed).toBe(true);

    const missing = createCustodyFixture();
    missing.runner.start.mockImplementation(() => { throw new Error('cli_not_installed'); });
    await expect(missing.custody.start('github', OWNER)).rejects.toThrow(REFUSED);

    vi.useFakeTimers();
    const silent = createCustodyFixture();
    const silentStart = silent.custody.start('github', OWNER);
    silent.process.print('Open this URL to continue in your web browser\n');
    const settled = expect(silentStart).rejects.toThrow(REFUSED);
    await vi.advanceTimersByTimeAsync(15_001);
    await settled;
    expect(silent.process.killed).toBe(true);
  });

  it('accepts the sign-in only when the tool reports the expected account', async () => {
    const fixture = createCustodyFixture();
    const { handle } = await startWithCode(fixture);
    fixture.custody.release(handle, OWNER, GITHUB_PAGE);
    expect(await fixture.custody.read(handle, OWNER)).toMatchObject({ state: 'awaiting_login' });
    fixture.process.exit(0);
    expect(await fixture.custody.read(handle, OWNER)).toMatchObject({ state: 'authenticated' });
    expect(fixture.runner.run).toHaveBeenCalledWith('gh', ['api', 'user', '--jq', '.login']);
    expect(fixture.process.killed).toBe(false);
  });

  it('signs a wrong account back out and reports only that it was the wrong account', async () => {
    const fixture = createCustodyFixture(async () => 'someone-else\n');
    const { handle } = await startWithCode(fixture);
    fixture.custody.release(handle, OWNER, GITHUB_PAGE);
    fixture.process.exit(0);
    const view = await fixture.custody.read(handle, OWNER);
    expect(view).toMatchObject({ state: 'failed', error: 'wrong_account' });
    expect(fixture.runner.run).toHaveBeenCalledWith('gh', ['auth', 'logout', '--hostname', 'github.com', '--user', 'someone-else']);
    expect(JSON.stringify(view)).not.toContain('someone-else');
  });

  const failures: [string, () => Promise<string>, number, string][] = [
    ['the tool failed', async () => `${EXPECTED_ACCOUNT}\n`, 1, 'login_process_failed'],
    ['the check failed', () => Promise.reject(new Error('cli_check_failed')), 0, 'account_check_failed'],
    ['the check printed something unexpected', async () => 'not a login name; rm -rf /', 0, 'account_check_failed'],
  ];
  it.each(failures)('fails when %s', async (_name, check, exitCode, error) => {
    const fixture = createCustodyFixture(check);
    const { handle } = await startWithCode(fixture);
    fixture.custody.release(handle, OWNER, GITHUB_PAGE);
    fixture.process.exit(exitCode);
    expect(await fixture.custody.read(handle, OWNER)).toMatchObject({ state: 'failed', error });
    // An odd account name is never passed back to a command.
    expect(fixture.runner.run).not.toHaveBeenCalledWith('gh', expect.arrayContaining(['logout']));
  });

  it('cancel stops the tool and drops the code', async () => {
    const fixture = createCustodyFixture();
    const { handle } = await startWithCode(fixture);
    expect((await fixture.custody.cancel(handle, OWNER)).state).toBe('cancelled');
    expect(fixture.process.killed).toBe(true);
    expect(fixture.custody.release(handle, OWNER, GITHUB_PAGE)).toBeNull();
  });

  it('ending the session cancels its sign-in', async () => {
    const fixture = createCustodyFixture();
    const { handle } = await startWithCode(fixture);
    fixture.custody.invalidateOwner('another-session');
    expect(fixture.process.killed).toBe(false);
    fixture.custody.invalidateOwner(OWNER.sessionId);
    expect(fixture.process.killed).toBe(true);
    expect((await fixture.custody.read(handle, OWNER)).state).toBe('cancelled');
  });

  it('keeps the code out of logs, views, errors and the audit record through a whole sign-in', async () => {
    const fixture = createCustodyFixture();
    const seen: unknown[] = [];
    const errors: unknown[] = [];
    const attempt = async (action: () => unknown) => { try { seen.push(await action()); } catch (error) { errors.push(error); } };
    const started = await startWithCode(fixture);
    seen.push(started);
    await attempt(() => fixture.custody.release(started.handle, OWNER, { ...GITHUB_PAGE, account: 'someone-else' }));
    await attempt(() => fixture.custody.release(started.handle, { ...OWNER, sessionId: 'other' }, GITHUB_PAGE));
    await attempt(() => fixture.custody.read(started.handle, OWNER));
    // The one place the code is meant to appear is this return value.
    expect(fixture.custody.release(started.handle, OWNER, GITHUB_PAGE)).toBe(PLACEHOLDER_CODE);
    fixture.process.print(`${PLACEHOLDER_CODE} printed again after capture\n`);
    fixture.process.exit(0);
    await attempt(() => fixture.custody.read(started.handle, OWNER));
    await attempt(() => fixture.custody.cancel(started.handle, OWNER));
    const second = createCustodyFixture();
    const failing = second.custody.start('github', OWNER);
    second.process.print(`${PLACEHOLDER_CODE}\n`);
    seen.push(await failing);
    await attempt(() => second.custody.release('00000000-0000-4000-8000-000000000000', OWNER, GITHUB_PAGE));
    for (const text of [JSON.stringify(seen), JSON.stringify(logged), JSON.stringify(fixture.audit), JSON.stringify(second.audit),
      ...errors.map(error => `${String(error)} ${(error as Error).stack ?? ''}`)]) {
      expect(text).not.toContain('AAAA');
    }
    expect(logged.length).toBeGreaterThan(0);
    expect(fixture.audit.length).toBeGreaterThan(2);
  });

  it('does not release when the hand-over cannot be put on record', async () => {
    const fixture = createCustodyFixture();
    const { handle } = await startWithCode(fixture);
    const record = vi.spyOn(fixture.audit, 'push');
    record.mockImplementation(() => { throw new Error('audit unavailable'); });
    expect(fixture.custody.release(handle, OWNER, GITHUB_PAGE)).toBeNull();
    record.mockRestore();
    expect(fixture.custody.release(handle, OWNER, GITHUB_PAGE)).toBe(PLACEHOLDER_CODE);
  });
});
