import { describe, expect, it, vi, type Mock } from 'vitest';
import type { CodexDeviceLoginView } from '../../remote-node/codex-device-login-rpc';
import type { SignInRepairTarget } from './provider-sign-in-repair';
import { createRouteBSignInExecutor, type RouteBController, type RouteBSignInDeps } from './route-b-sign-in-executor';

const handle = '11111111-1111-4111-8111-111111111111';
const owner = { sessionId: 'repair-test', generation: 'gen' };
const target: SignInRepairTarget = { tool: 'codex', profileId: 'work', nodeId: 'pc', computerName: 'PC', route: 'B', attemptId: 'repair-1' };
const tab = (n: number) => ({ profileId: `profile-${n}`, targetId: `target-${n}` });

function view(state: CodexDeviceLoginView['state']): CodexDeviceLoginView {
  return { handle, profileId: 'work', provider: 'codex', nodeId: 'pc', expectedIdentity: 'a@example.test', expiresAt: 9_999_999, state };
}

type Mocked = { [K in keyof RouteBController]: Mock<RouteBController[K]> };

function setup(overrides: Partial<RouteBSignInDeps> = {}, controller: Partial<Mocked> = {}) {
  let clock = 0;
  const release = vi.fn();
  const listeners = new Set<() => void>();
  const ctl: Mocked = {
    start: vi.fn(async () => view('awaiting_handoff')),
    read: vi.fn(async () => view('authenticated')),
    fill: vi.fn(async () => ({ status: 'submitted' as const, operation: view('verifying') })),
    ...controller,
  };
  const deps: RouteBSignInDeps = {
    controller: () => ctl,
    acquireOwner: vi.fn(() => ({ owner, release })),
    nodeCanSignIn: () => true,
    sharedTabSignInAllowed: () => true,
    hasStandingApproval: () => true,
    onPermissionChange: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    listDeviceTabs: () => [tab(1)],
    openDevicePage: vi.fn(async () => 'opened' as const),
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    pollMs: 1000, handoffWaitMs: 5000, tabWaitMs: 3000, loginWaitMs: 5000,
    ...overrides,
  };
  return { ctl, deps, release, listeners, executor: createRouteBSignInExecutor(deps),
    permissionsChanged: () => { for (const listener of [...listeners]) listener(); } };
}

describe('Route B sign-in executor', () => {
  it('signs in with the tab, polls to authenticated, and releases its owner', async () => {
    const s = setup();
    await expect(s.executor.run(target)).resolves.toEqual({ outcome: 'succeeded' });
    expect(s.deps.acquireOwner).toHaveBeenCalledWith('repair-1');
    expect(s.ctl.start).toHaveBeenCalledWith({ provider: 'codex', nodeId: 'pc', profileId: 'work' }, owner);
    expect(s.ctl.fill).toHaveBeenCalledWith({ loginHandle: handle, profileId: 'profile-1', targetId: 'target-1' }, owner);
    expect(s.release).toHaveBeenCalledTimes(1);
  });

  it('waits for the worker\'s code before filling', async () => {
    const reads = [view('awaiting_handoff')];
    const s = setup({}, { start: vi.fn(async () => view('starting')), read: vi.fn(async () => reads.shift() ?? view('authenticated')) });
    await expect(s.executor.run(target)).resolves.toEqual({ outcome: 'succeeded' });
    expect(s.ctl.read.mock.invocationCallOrder[0]).toBeLessThan(s.ctl.fill.mock.invocationCallOrder[0]!);
  });

  it('refuses a tool with no device login without touching the controller or an owner', async () => {
    const s = setup();
    await expect(s.executor.run({ ...target, tool: 'antigravity' })).resolves.toEqual({ outcome: 'failed', reason: 'route_b_unsupported_tool' });
    expect(s.ctl.start).not.toHaveBeenCalled();
    expect(s.deps.acquireOwner).not.toHaveBeenCalled();
  });

  describe('GitHub Copilot', () => {
    const copilot: SignInRepairTarget = { ...target, tool: 'copilot' };

    it('starts a Copilot login, asks for GitHub tabs and the worker\'s Copilot capability, and signs in', async () => {
      const listDeviceTabs = vi.fn(() => [tab(1)]);
      const nodeCanSignIn = vi.fn(() => true);
      const s = setup({ listDeviceTabs, nodeCanSignIn });
      await expect(s.executor.run(copilot)).resolves.toEqual({ outcome: 'succeeded' });
      expect(nodeCanSignIn).toHaveBeenCalledWith('pc', 'copilot');
      expect(listDeviceTabs).toHaveBeenCalledWith('copilot');
      expect(s.ctl.start).toHaveBeenCalledWith({ provider: 'copilot', nodeId: 'pc', profileId: 'work' }, owner);
      expect(s.release).toHaveBeenCalledTimes(1);
    });

    it('opens GitHub\'s page, and names GitHub in what it asks of James', async () => {
      const openDevicePage = vi.fn(async () => 'needs-you' as const);
      const s = setup({ listDeviceTabs: () => [], openDevicePage });
      const result = await s.executor.run(copilot);
      expect(result).toMatchObject({ outcome: 'needs-you', cause: 'route-b-browser-approval' });
      expect(openDevicePage).toHaveBeenCalledWith('pc', 'copilot');
      expect((result as { message: string }).message).toContain('GitHub sign-in page');
    });

    it('points at the Copilot accounts screen when the fill needs the standing approval', async () => {
      const s = setup({}, { fill: vi.fn(async () => ({ status: 'requires_approval' as const } as never)) });
      const result = await s.executor.run(copilot);
      expect(result).toMatchObject({ outcome: 'needs-you', cause: 'route-b-approval' });
      expect((result as { message: string }).message).toContain('In Settings, Copilot accounts, turn on "Sign this account in automatically"');
    });

    it('fails with a plain code when the controller refuses the start', async () => {
      const s = setup({}, { start: vi.fn(async () => { throw new Error('refused'); }) });
      await expect(s.executor.run(copilot)).resolves.toEqual({ outcome: 'failed', reason: 'device_login_start_refused' });
    });

    it('asks for a GitHub tab when none is accepted', async () => {
      const s = setup({}, { fill: vi.fn(async () => { throw new Error('refused'); }) });
      const result = await s.executor.run(copilot) as { message: string };
      expect(result.message).toContain('https://github.com/login/device');
    });
  });

  it.each([
    ['controller', { controller: () => undefined }, 'device_login_unavailable'],
    ['owner', { acquireOwner: () => null }, 'device_login_unavailable'],
    ['worker', { nodeCanSignIn: () => false }, 'worker_cannot_sign_in'],
  ] as const)('fails with a plain code when the %s is not available', async (_name, override, reason) => {
    const s = setup(override);
    await expect(s.executor.run(target)).resolves.toEqual({ outcome: 'failed', reason });
    expect(s.ctl.start).not.toHaveBeenCalled();
  });

  it('opens the device page when no tab is open, then uses the tab that appears', async () => {
    const tabs: ReturnType<typeof tab>[] = [];
    const s = setup({ listDeviceTabs: () => tabs, openDevicePage: vi.fn(async () => { tabs.push(tab(2)); return 'opened' as const; }) });
    await expect(s.executor.run(target)).resolves.toEqual({ outcome: 'succeeded' });
    expect(s.deps.openDevicePage).toHaveBeenCalledWith('pc', 'codex');
    expect(s.ctl.fill).toHaveBeenCalledWith(expect.objectContaining({ targetId: 'target-2' }), owner);
  });

  it('asks James when Browser Gateway will not open the page, and starts nothing', async () => {
    const s = setup({ listDeviceTabs: () => [], openDevicePage: async () => 'needs-you' });
    await expect(s.executor.run(target)).resolves.toMatchObject({ outcome: 'needs-you', cause: 'route-b-browser-approval' });
    expect(s.ctl.start).not.toHaveBeenCalled();
    expect(s.release).toHaveBeenCalled();
  });

  it('fails, not asks, when the page cannot be opened at all', async () => {
    const s = setup({ listDeviceTabs: () => [], openDevicePage: async () => 'failed' });
    await expect(s.executor.run(target)).resolves.toEqual({ outcome: 'failed', reason: 'browser_unavailable' });
  });

  it('asks James when the page opened but no tab ever arrives', async () => {
    const s = setup({ listDeviceTabs: () => [] });
    await expect(s.executor.run(target)).resolves.toMatchObject({ outcome: 'needs-you', cause: 'route-b-browser-tab' });
    expect(s.ctl.start).not.toHaveBeenCalled();
  });

  it.each(['codex', 'copilot'] as const)('asks James once shared-tab sign-in is off, opening no page and starting no %s login', async (tool) => {
    const s = setup({ sharedTabSignInAllowed: () => false, listDeviceTabs: vi.fn(() => []) });
    const result = await s.executor.run({ ...target, tool });
    expect(result).toMatchObject({ outcome: 'needs-you', cause: 'route-b-shared-tab' });
    expect((result as { message: string }).message).toContain('on PC, because "Allow autonomous sign-in on your shared browser tabs" is off');
    expect(s.deps.openDevicePage).not.toHaveBeenCalled();
    expect(s.deps.acquireOwner).not.toHaveBeenCalled();
    expect(s.ctl.start).not.toHaveBeenCalled();
  });

  it('asks James once the standing approval is gone before the attempt, opening no page and starting no login', async () => {
    const hasStandingApproval = vi.fn(() => false);
    const s = setup({ hasStandingApproval, listDeviceTabs: () => [] });
    await expect(s.executor.run(target)).resolves.toMatchObject({ outcome: 'needs-you', cause: 'route-b-approval' });
    expect(hasStandingApproval).toHaveBeenCalledWith('codex', 'work');
    expect(s.deps.openDevicePage).not.toHaveBeenCalled();
    expect(s.ctl.start).not.toHaveBeenCalled();
  });

  describe.each([
    ['standing approval', 'route-b-approval'],
    ['shared-tab sign-in', 'route-b-shared-tab'],
  ] as const)('with the %s withdrawn during the attempt', (permission, cause) => {
    function withdrawable() {
      let granted = true;
      const check = () => granted;
      return {
        withdraw: () => { granted = false; },
        override: (permission === 'standing approval' ? { hasStandingApproval: check } : { sharedTabSignInAllowed: check }) as Partial<RouteBSignInDeps>,
      };
    }

    /** One step of the attempt that gives no answer until the test supplies it. */
    function heldStep<T>() {
      let answer!: (value: T) => void;
      const step = vi.fn(() => new Promise<T>((resolve) => { answer = resolve; }));
      return { step, answer: (value: T) => answer(value) };
    }

    it.each(['page', 'start', 'read', 'fill'] as const)('stops at once, without waiting for the %s to be answered', async (waiting) => {
      const p = withdrawable();
      const page = heldStep<'opened'>();
      const login = heldStep<CodexDeviceLoginView>();
      const filled = heldStep<{ status: 'submitted'; operation: CodexDeviceLoginView }>();
      const s = setup({ ...p.override, ...(waiting === 'page' ? { listDeviceTabs: () => [], openDevicePage: page.step } : {}) }, {
        ...(waiting === 'start' ? { start: login.step } : {}),
        ...(waiting === 'read' ? { start: vi.fn(async () => view('starting')), read: login.step } : {}),
        ...(waiting === 'fill' ? { fill: filled.step } : {}),
      });
      const running = s.executor.run(target);
      const step = { page: page.step, start: login.step, read: login.step, fill: filled.step }[waiting];
      await vi.waitFor(() => expect(step).toHaveBeenCalledTimes(1));

      s.permissionsChanged();
      await Promise.resolve();
      expect(s.release).not.toHaveBeenCalled();

      p.withdraw(); s.permissionsChanged();
      await expect(running).resolves.toMatchObject({ outcome: 'needs-you', cause });
      expect(s.release).toHaveBeenCalledTimes(1);
      expect(s.listeners.size).toBe(0);
    });

    it.each(['opened', 'failed', 'needs-you'] as const)('starts no login when it goes while the page is being opened (%s)', async (opened) => {
      const p = withdrawable();
      const tabs: ReturnType<typeof tab>[] = [];
      const s = setup({ ...p.override, listDeviceTabs: () => tabs,
        openDevicePage: async () => { p.withdraw(); tabs.push(tab(2)); return opened; } });
      await expect(s.executor.run(target)).resolves.toMatchObject({ outcome: 'needs-you', cause });
      expect(s.ctl.start).not.toHaveBeenCalled();
      expect(s.release).toHaveBeenCalledTimes(1);
    });

    it('stops waiting for a tab, and starts no login', async () => {
      const p = withdrawable();
      let looks = 0;
      const listDeviceTabs = vi.fn(() => { if (++looks > 1) p.withdraw(); return []; });
      const s = setup({ ...p.override, listDeviceTabs });
      await expect(s.executor.run(target)).resolves.toMatchObject({ outcome: 'needs-you', cause });
      expect(listDeviceTabs).toHaveBeenCalledTimes(2);
      expect(s.ctl.start).not.toHaveBeenCalled();
    });

    it('stops waiting for the worker\'s code at once, and releases so the login is cancelled', async () => {
      const p = withdrawable();
      const read = vi.fn(async () => { p.withdraw(); return view('starting'); });
      const s = setup(p.override, { start: vi.fn(async () => view('starting')), read });
      await expect(s.executor.run(target)).resolves.toMatchObject({ outcome: 'needs-you', cause });
      expect(read).toHaveBeenCalledTimes(1);
      expect(s.ctl.fill).not.toHaveBeenCalled();
      expect(s.release).toHaveBeenCalledTimes(1);
    });

    it.each(['the start is refused', 'the read is refused', 'the login ends'] as const)('still asks for it when %s', async (ending) => {
      const p = withdrawable();
      const s = setup(p.override, {
        start: vi.fn(async () => {
          if (ending !== 'the start is refused') return view('starting');
          p.withdraw(); throw new Error('refused');
        }),
        read: vi.fn(async () => {
          p.withdraw();
          if (ending === 'the read is refused') throw new Error('refused');
          return view('failed');
        }),
      });
      await expect(s.executor.run(target)).resolves.toMatchObject({ outcome: 'needs-you', cause });
      expect(s.ctl.fill).not.toHaveBeenCalled();
    });

    it('lets the login finish when it goes after the code was reported delivered', async () => {
      const p = withdrawable();
      const s = setup(p.override, { fill: vi.fn(async () => { p.withdraw(); return { status: 'submitted' as const, operation: view('verifying') }; }) });
      await expect(s.executor.run(target)).resolves.toEqual({ outcome: 'succeeded' });
    });

    it('lets the login finish when it goes while Harness waits for the login to end', async () => {
      const p = withdrawable();
      const login = heldStep<CodexDeviceLoginView>();
      const s = setup(p.override, { read: login.step });
      const running = s.executor.run(target);
      await vi.waitFor(() => expect(login.step).toHaveBeenCalledTimes(1));
      p.withdraw(); s.permissionsChanged();
      login.answer(view('authenticated'));
      await expect(running).resolves.toEqual({ outcome: 'succeeded' });
      expect(s.listeners.size).toBe(0);
    });
  });

  it('starts afresh for the next tab after a refused one, and succeeds', async () => {
    const fill = vi.fn()
      .mockRejectedValueOnce(new Error('device_login_request_refused'))
      .mockResolvedValueOnce({ status: 'submitted', operation: view('verifying') });
    const s = setup({ listDeviceTabs: () => [tab(1), tab(2)] }, { fill });
    await expect(s.executor.run(target)).resolves.toEqual({ outcome: 'succeeded' });
    expect(s.ctl.start).toHaveBeenCalledTimes(2);
    expect(fill.mock.calls.map(([input]) => input.targetId)).toEqual(['target-1', 'target-2']);
  });

  it('tries at most three tabs, then asks James', async () => {
    const fill = vi.fn().mockRejectedValue(new Error('device_login_request_refused'));
    const s = setup({ listDeviceTabs: () => [1, 2, 3, 4, 5].map(tab) }, { fill });
    await expect(s.executor.run(target)).resolves.toMatchObject({ outcome: 'needs-you', cause: 'route-b-browser-tab' });
    expect(s.ctl.start).toHaveBeenCalledTimes(3);
    expect(s.release).toHaveBeenCalledTimes(1);
  });

  it('does not try other tabs when the worker refuses the start', async () => {
    const start = vi.fn().mockRejectedValue(new Error('device_login_request_refused'));
    const s = setup({ listDeviceTabs: () => [tab(1), tab(2)] }, { start });
    await expect(s.executor.run(target)).resolves.toEqual({ outcome: 'failed', reason: 'device_login_start_refused' });
    expect(start).toHaveBeenCalledTimes(1);
    expect(s.ctl.fill).not.toHaveBeenCalled();
  });

  it('asks James, and releases, when the standing approval is not in force', async () => {
    const fill = vi.fn(async () => ({ status: 'requires_approval' as const, requestId: 'r', operation: view('awaiting_handoff') }));
    const s = setup({}, { fill });
    await expect(s.executor.run(target)).resolves.toMatchObject({ outcome: 'needs-you', cause: 'route-b-approval' });
    expect(s.release).toHaveBeenCalledTimes(1);
  });

  it('fails when the code never arrives, and releases the owner so the native login is cancelled', async () => {
    const s = setup({}, { start: vi.fn(async () => view('starting')), read: vi.fn(async () => view('starting')) });
    await expect(s.executor.run(target)).resolves.toEqual({ outcome: 'failed', reason: 'handoff_timeout' });
    expect(s.ctl.fill).not.toHaveBeenCalled();
    expect(s.release).toHaveBeenCalledTimes(1);
  });

  it('fails when the login does not finish in time', async () => {
    const s = setup({}, { read: vi.fn(async () => view('verifying')) });
    await expect(s.executor.run(target)).resolves.toEqual({ outcome: 'failed', reason: 'login_timeout' });
    expect(s.release).toHaveBeenCalledTimes(1);
  });

  it.each(['failed', 'expired', 'cancelled'] as const)('reports a login that ended %s as a short code', async (state) => {
    const s = setup({}, { read: vi.fn(async () => view(state)) });
    await expect(s.executor.run(target)).resolves.toEqual({ outcome: 'failed', reason: `login_${state}` });
  });

  it('fails when a read is refused (owner or node lost mid-login), and still releases', async () => {
    const s = setup({}, { read: vi.fn().mockRejectedValue(new Error('device_login_request_refused')) });
    await expect(s.executor.run(target)).resolves.toEqual({ outcome: 'failed', reason: 'device_login_read_refused' });
    expect(s.release).toHaveBeenCalledTimes(1);
  });

  it('releases its owner when the work throws unexpectedly', async () => {
    const s = setup({ listDeviceTabs: () => { throw new Error('boom'); } });
    await expect(s.executor.run(target)).rejects.toThrow('boom');
    expect(s.release).toHaveBeenCalledTimes(1);
  });

  it('never puts a code, handle or identity into a result the loop will log or show', async () => {
    const results = [
      await setup().executor.run(target),
      await setup({}, { fill: vi.fn(async () => ({ status: 'requires_approval' as const, requestId: 'r', operation: view('awaiting_handoff') })) }).executor.run(target),
      await setup({ listDeviceTabs: () => [] }).executor.run(target),
    ];
    const text = JSON.stringify(results);
    expect(text).not.toContain(handle);
    expect(text).not.toContain('a@example.test');
  });
});
