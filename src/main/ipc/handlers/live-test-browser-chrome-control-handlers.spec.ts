import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';
import { LiveTestBrowserChromeControlPayloadSchema } from '@contracts/schemas/instance';
import { ChromeControlRefused } from '../../browser-gateway/browser-live-test-chrome-control';

type Handler = (event: unknown, payload: unknown) => Promise<{ success: boolean; data?: unknown; error?: { code: string; message: string } }>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
const liveTest = vi.hoisted(() => ({ on: false }));

vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) } }));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../app/live-test-context', () => ({ isHarnessLiveTest: () => liveTest.on }));

// The app's own gateway, tab list and worker registry, for the wiring test at the end.
const app = vi.hoisted(() => ({
  holder: { instanceId: 'session-1', uncertain: false, claimMayHaveExpired: false } as Record<string, unknown> | undefined,
  recover: vi.fn(),
}));
vi.mock('../../browser-gateway/browser-extension-tab-store', () => ({
  getBrowserExtensionTabStore: () => ({ getTab: () => ({ nodeId: 'n1', url: 'http://127.0.0.1:8123/login', extensionInstanceId: 'ext-1' }) }),
}));
vi.mock('../../browser-gateway/browser-extension-credential-compatibility', () => ({ supportsBrowserExtensionPinnedReview: () => true }));
vi.mock('../../browser-gateway/browser-gateway-service', () => ({
  getBrowserGatewayService: () => ({ sessionHolderOfTab: () => app.holder, recoverSecretObservation: app.recover }),
}));
vi.mock('../../remote-node/worker-node-registry', () => ({
  getWorkerNodeRegistry: () => ({
    getNode: () => ({ id: 'n1', status: 'connected', capabilities: { extensionRelay: { testBrowser: { state: 'running' } } } }),
  }),
}));

import { createLiveTestChromeControl, registerLiveTestBrowserChromeControlHandler } from './live-test-browser-chrome-control-handlers';
import { scheduleSuppressedAutoRespawnRetry } from '../../instance/instance-communication-recent-respawn-retry';

const instanceManager = { getInstance: () => undefined, getAdapter: () => undefined };

describe('live-test browser chrome control handler', () => {
  const closeTab = vi.fn();
  const stopServiceWorker = vi.fn();
  const standInFill = vi.fn();
  const recoveryRequest = vi.fn();
  const recoveryPoll = vi.fn();
  const sampleRead = vi.fn();
  const control = () => ({ closeTab, stopServiceWorker, standInFill, recoveryRequest, recoveryPoll, sampleRead });
  const call = (payload: unknown) => handlers.get(IPC_CHANNELS.LIVE_TEST_BROWSER_CHROME_CONTROL)!(null, payload);

  beforeEach(() => {
    handlers.clear();
    closeTab.mockReset();
    stopServiceWorker.mockReset();
    standInFill.mockReset();
    recoveryRequest.mockReset();
    recoveryPoll.mockReset();
    sampleRead.mockReset();
    liveTest.on = true;
  });

  it('registers nothing in an ordinary app', () => {
    liveTest.on = false;
    registerLiveTestBrowserChromeControlHandler({ instanceManager, control: control() });
    expect(handlers.size).toBe(0);
  });

  it('routes close-tab and stop-service-worker to the control', async () => {
    closeTab.mockResolvedValue({ action: 'close-tab', nodeId: 'n1', closed: true });
    stopServiceWorker.mockResolvedValue({ action: 'stop-service-worker', nodeId: 'n1', stopped: true, runningStatus: 'stopped' });
    registerLiveTestBrowserChromeControlHandler({ instanceManager, control: control() });

    expect(await call({ action: 'close-tab', profileId: 'p', targetId: 't' })).toEqual({ success: true, data: { action: 'close-tab', nodeId: 'n1', closed: true } });
    expect(closeTab).toHaveBeenCalledWith({ action: 'close-tab', profileId: 'p', targetId: 't' });
    expect(await call({ action: 'stop-service-worker', nodeId: 'n1' })).toMatchObject({ success: true, data: { stopped: true } });
    expect(stopServiceWorker).toHaveBeenCalledWith({ action: 'stop-service-worker', nodeId: 'n1' });
  });

  it('routes stand-in-fill to the control and returns its result', async () => {
    standInFill.mockResolvedValue({ action: 'stand-in-fill', nodeId: 'n1', filled: true });
    registerLiveTestBrowserChromeControlHandler({ instanceManager, control: control() });
    expect(await call({ action: 'stand-in-fill', profileId: 'p', targetId: 't', selector: '#password' })).toEqual({
      success: true,
      data: { action: 'stand-in-fill', nodeId: 'n1', filled: true },
    });
    expect(standInFill).toHaveBeenCalledWith({ action: 'stand-in-fill', profileId: 'p', targetId: 't', selector: '#password' });
    expect(closeTab).not.toHaveBeenCalled();
    expect(stopServiceWorker).not.toHaveBeenCalled();
    standInFill.mockRejectedValue(new ChromeControlRefused('tab_not_loopback_fixture', 'live_origin'));
    expect(await call({ action: 'stand-in-fill', profileId: 'p', targetId: 't', selector: '#password' })).toMatchObject({
      success: false,
      error: { code: 'CHROME_CONTROL_REFUSED', message: 'chrome_control_refused:tab_not_loopback_fixture:live_origin' },
    });
  });

  it('routes the recovery actions to the control and returns its fixed result', async () => {
    recoveryRequest.mockResolvedValue({ action: 'recovery-request', nodeId: 'n1', state: 'approval_pending', reasonCode: 'awaiting_user', loginVerified: null, requestId: 'req-12345678' });
    recoveryPoll.mockResolvedValue({ action: 'recovery-poll', nodeId: 'n1', state: 'stale_review', reasonCode: 'approval_expired', loginVerified: null });
    sampleRead.mockResolvedValue({ action: 'sample-read', nodeId: 'n1', readable: false, reasonCode: 'blocked_protected_origin' });
    registerLiveTestBrowserChromeControlHandler({ instanceManager, control: control() });

    expect(await call({ action: 'recovery-request', profileId: 'p', targetId: 't' })).toMatchObject({ success: true, data: { state: 'approval_pending', requestId: 'req-12345678' } });
    expect(recoveryRequest).toHaveBeenCalledWith({ action: 'recovery-request', profileId: 'p', targetId: 't' });
    expect(await call({ action: 'recovery-poll', profileId: 'p', targetId: 't', requestId: 'req-12345678' })).toMatchObject({ success: true, data: { reasonCode: 'approval_expired' } });
    expect(recoveryPoll).toHaveBeenCalledWith({ action: 'recovery-poll', profileId: 'p', targetId: 't', requestId: 'req-12345678' });
    expect(await call({ action: 'sample-read', profileId: 'p', targetId: 't' })).toMatchObject({ success: true, data: { readable: false } });
    expect(sampleRead).toHaveBeenCalledWith({ action: 'sample-read', profileId: 'p', targetId: 't' });
    expect(closeTab).not.toHaveBeenCalled();
    expect(standInFill).not.toHaveBeenCalled();
  });

  it('answers a refusal of a recovery action with its reason', async () => {
    registerLiveTestBrowserChromeControlHandler({ instanceManager, control: control() });
    recoveryPoll.mockRejectedValue(new ChromeControlRefused('request_origin_not_loopback_fixture'));
    expect(await call({ action: 'recovery-poll', profileId: 'p', targetId: 't', requestId: 'r' })).toMatchObject({
      success: false,
      error: { code: 'CHROME_CONTROL_REFUSED', message: 'chrome_control_refused:request_origin_not_loopback_fixture' },
    });
  });

  it('answers a refusal with its reason and any other failure with the generic live-test error', async () => {
    registerLiveTestBrowserChromeControlHandler({ instanceManager, control: control() });
    closeTab.mockRejectedValue(new ChromeControlRefused('browser_not_test_owned'));
    expect(await call({ action: 'close-tab', profileId: 'p', targetId: 't' })).toMatchObject({
      success: false,
      error: { code: 'CHROME_CONTROL_REFUSED', message: 'chrome_control_refused:browser_not_test_owned' },
    });
    stopServiceWorker.mockRejectedValue(new Error('boom'));
    expect(await call({ action: 'stop-service-worker', nodeId: 'n1' })).toMatchObject({ success: false, error: { code: 'LIVE_TEST_BROWSER_CHROME_CONTROL_FAILED' } });
  });

  it('rejects an unknown action or extra fields before the control is reached', async () => {
    registerLiveTestBrowserChromeControlHandler({ instanceManager, control: control() });
    for (const bad of [{ action: 'navigate' }, { action: 'close-tab', profileId: 'p' }, { action: 'stop-service-worker', nodeId: 'n', url: 'x' }, { action: 'close-tab', profileId: 'p', targetId: 't', nodeId: 'n' }, { action: 'stand-in-fill', profileId: 'p', targetId: 't' }, { action: 'stand-in-fill', profileId: 'p', targetId: 't', selector: '#a', value: 'x' }, { action: 'stand-in-fill', profileId: 'p', targetId: 't', selector: '' }, { action: 'recovery-request', profileId: 'p' }, { action: 'recovery-request', profileId: 'p', targetId: 't', instanceId: 'other-session' }, { action: 'recovery-request', profileId: 'p', targetId: 't', requestId: 'r' }, { action: 'recovery-poll', profileId: 'p', targetId: 't' }, { action: 'recovery-poll', profileId: 'p', targetId: 't', requestId: '' }, { action: 'recovery-poll', profileId: 'p', targetId: 't', requestId: 'r', decision: 'approved' }, { action: 'sample-read', profileId: 'p', targetId: 't', url: 'https://example.com' }, { action: 'sample-read', profileId: 'p' }, { action: 'approve', requestId: 'r' }]) {
      expect(await call(bad)).toMatchObject({ success: false });
    }
    expect(closeTab).not.toHaveBeenCalled();
    expect(stopServiceWorker).not.toHaveBeenCalled();
    expect(standInFill).not.toHaveBeenCalled();
    expect(recoveryRequest).not.toHaveBeenCalled();
    expect(recoveryPoll).not.toHaveBeenCalled();
    expect(sampleRead).not.toHaveBeenCalled();
  });
});

describe('createLiveTestChromeControl (the running app\'s wiring)', () => {
  beforeEach(() => {
    app.holder = { instanceId: 'session-1', uncertain: false, claimMayHaveExpired: false };
    app.recover.mockReset().mockImplementation(async (_request: unknown, options?: { assertReview?: (review: unknown) => void }) => {
      options?.assertReview?.({ state: 'protected', origins: ['http://127.0.0.1:8123'], pageOrigin: 'http://127.0.0.1:8123' });
      return { decision: 'allowed', outcome: 'not_run', data: { state: 'approval_pending', reasonCode: 'awaiting_user', loginVerified: null, requestId: 'req-12345678' } };
    });
  });

  interface Session { status: string; processId: number | null; restartCount?: number }
  const withSession = (instance: Session | undefined, hasAdapter = true) =>
    createLiveTestChromeControl({ getInstance: () => instance as never, getAdapter: () => (hasAdapter ? {} : undefined) as never });

  it.each([
    // Force-abort removes the CLI and leaves the session cancelled in the session list (interrupt-respawn-handler).
    ['force-cancelled', { status: 'cancelled', processId: null }],
    ['terminated', { status: 'terminated', processId: null }],
    ['failed', { status: 'failed', processId: null }],
    // Hibernation terminates the CLI and keeps the session record (instance-lifecycle hibernate).
    ['hibernating', { status: 'hibernating', processId: 4242 }],
    ['hibernated', { status: 'hibernated', processId: null }],
    ['waking', { status: 'waking', processId: null }],
    // An unexpected exit clears the process and restarts it with no ending status (instance-communication).
    ['respawning', { status: 'respawning', processId: null }],
    // Handling Stop or a force-cancel: the CLI and adapter are still there, but Stop has already expired the
    // session's recoveries (InstanceManager.interruptInstance emits before the status changes).
    ['interrupting', { status: 'interrupting', processId: 4242 }],
    ['interrupt-escalating', { status: 'interrupt-escalating', processId: 4242 }],
    ['cancelling', { status: 'cancelling', processId: 4242 }],
    ['respawning after Stop', { status: 'respawning', processId: 4242 }],
    // Any status a session can be in, with no process recorded for it.
    ['processless', { status: 'idle', processId: null }],
    ['removed', undefined],
  ])('refuses a recovery request for a %s session before anything is asked', async (_name, instance) => {
    await expect(withSession(instance as Session | undefined).recoveryRequest({ profileId: 'p', targetId: 't' }))
      .rejects.toMatchObject({ reason: 'session_not_live' });
    expect(app.recover).not.toHaveBeenCalled();
  });

  it('refuses a session with a process recorded but no adapter to act for it', async () => {
    await expect(withSession({ status: 'idle', processId: 4242 }, false).recoveryRequest({ profileId: 'p', targetId: 't' }))
      .rejects.toMatchObject({ reason: 'session_not_live' });
    expect(app.recover).not.toHaveBeenCalled();
  });

  it('refuses a session waiting out the crash backoff to restart its CLI', async () => {
    vi.useFakeTimers();
    try {
      const session: Session = { status: 'busy', processId: 4242, restartCount: 0 };
      // The real path a CLI crash takes inside the recent-restart window; its retry timer never fires here.
      scheduleSuppressedAutoRespawnRetry({
        getInstance: () => session as never,
        queueUpdate: vi.fn(),
        onUnexpectedExit: vi.fn(async () => undefined),
        transitionInstanceStatus: (instance, status) => { instance.status = status; },
        buildCrashError: vi.fn(),
      }, 'session-1', session as never, 60_000);
      expect(session).toMatchObject({ status: 'respawning', processId: null });
      await expect(withSession(session).recoveryRequest({ profileId: 'p', targetId: 't' }))
        .rejects.toMatchObject({ reason: 'session_not_live' });
      expect(app.recover).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('refuses when the session\'s CLI exits and starts restarting while the review runs', async () => {
    const session: Session = { status: 'busy', processId: 4242 };
    app.recover.mockImplementation(async (_request: unknown, options?: { assertReview?: (review: unknown) => void }) => {
      Object.assign(session, { status: 'respawning', processId: null });
      options?.assertReview?.({ state: 'protected', origins: ['http://127.0.0.1:8123'], pageOrigin: 'http://127.0.0.1:8123' });
      return { decision: 'allowed', outcome: 'not_run', data: { state: 'approval_pending', reasonCode: 'awaiting_user', loginVerified: null, requestId: 'req-12345678' } };
    });
    await expect(withSession(session).recoveryRequest({ profileId: 'p', targetId: 't' }))
      .rejects.toMatchObject({ reason: 'session_not_live' });
  });

  it('refuses when Stop is pressed on the session while the review runs', async () => {
    const session: Session = { status: 'busy', processId: 4242 };
    app.recover.mockImplementation(async (_request: unknown, options?: { assertReview?: (review: unknown) => void }) => {
      session.status = 'interrupting';
      options?.assertReview?.({ state: 'protected', origins: ['http://127.0.0.1:8123'], pageOrigin: 'http://127.0.0.1:8123' });
      return { decision: 'allowed', outcome: 'not_run', data: { state: 'approval_pending', reasonCode: 'awaiting_user', loginVerified: null, requestId: 'req-12345678' } };
    });
    await expect(withSession(session).recoveryRequest({ profileId: 'p', targetId: 't' }))
      .rejects.toMatchObject({ reason: 'session_not_live' });
  });

  it('refuses when the session hibernates while the review runs', async () => {
    const session: Session = { status: 'idle', processId: 4242 };
    app.recover.mockImplementation(async (_request: unknown, options?: { assertReview?: (review: unknown) => void }) => {
      session.status = 'hibernated';
      options?.assertReview?.({ state: 'protected', origins: ['http://127.0.0.1:8123'], pageOrigin: 'http://127.0.0.1:8123' });
      return { decision: 'allowed', outcome: 'not_run', data: { state: 'approval_pending', reasonCode: 'awaiting_user', loginVerified: null, requestId: 'req-12345678' } };
    });
    await expect(withSession(session).recoveryRequest({ profileId: 'p', targetId: 't' }))
      .rejects.toMatchObject({ reason: 'session_not_live' });
  });

  it.each([
    ['local', 4242],
    // A remote session records -1: its CLI runs on the worker (remote-cli-adapter spawn).
    ['remote', -1],
  ])('asks for a running %s session, with the review pinned to the fixture\'s origin', async (_where, processId) => {
    await expect(withSession({ status: 'idle', processId }).recoveryRequest({ profileId: 'p', targetId: 't' }))
      .resolves.toMatchObject({ state: 'approval_pending', requestId: 'req-12345678' });
    expect(app.recover).toHaveBeenCalledWith(
      expect.objectContaining({ instanceId: 'session-1', profileId: 'p', targetId: 't' }),
      expect.objectContaining({ reviewPinnedTo: 'http://127.0.0.1:8123', reportOnly: true }),
    );
  });
});

describe('LiveTestBrowserChromeControlPayloadSchema', () => {
  it('accepts every action with the preload\'s auth token', () => {
    expect(LiveTestBrowserChromeControlPayloadSchema.safeParse({ action: 'recovery-request', profileId: 'p', targetId: 't', ipcAuthToken: 'x' }).success).toBe(true);
    expect(LiveTestBrowserChromeControlPayloadSchema.safeParse({ action: 'recovery-poll', profileId: 'p', targetId: 't', requestId: 'r', ipcAuthToken: 'x' }).success).toBe(true);
    expect(LiveTestBrowserChromeControlPayloadSchema.safeParse({ action: 'sample-read', profileId: 'p', targetId: 't', ipcAuthToken: 'x' }).success).toBe(true);
    expect(LiveTestBrowserChromeControlPayloadSchema.safeParse({ action: 'close-tab', profileId: 'p', targetId: 't', ipcAuthToken: 'x' }).success).toBe(true);
    expect(LiveTestBrowserChromeControlPayloadSchema.safeParse({ action: 'stop-service-worker', nodeId: 'n', ipcAuthToken: 'x' }).success).toBe(true);
    expect(LiveTestBrowserChromeControlPayloadSchema.safeParse({ action: 'stand-in-fill', profileId: 'p', targetId: 't', selector: '#password', ipcAuthToken: 'x' }).success).toBe(true);
  });
});
