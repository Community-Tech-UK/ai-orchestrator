import { describe, expect, it, vi } from 'vitest';
import type { WorkerNodeInfo } from '../../shared/types/worker-node.types';
import type { BrowserApprovalRequest, BrowserSecretRecoveryOutcome } from '@contracts/types/browser';
import { BrowserLiveTestChromeControl, ChromeControlRefused, LIVE_TEST_STAND_IN_VALUE } from './browser-live-test-chrome-control';
import { readExistingTabConsoleMessages } from './browser-existing-tab-capture';

const TAB = { nodeId: 'n1', url: 'http://127.0.0.1:8123/fixture' };

function node(overrides: Partial<WorkerNodeInfo> & { testBrowser?: 'running' | 'stopped' | 'none' } = {}): WorkerNodeInfo {
  const { testBrowser = 'running', ...rest } = overrides;
  return {
    id: 'n1',
    name: 'ct-test-mac',
    status: 'connected',
    activeInstances: 0,
    capabilities: {
      extensionRelay: { enabled: true, running: true, ...(testBrowser === 'none' ? {} : { testBrowser: { state: testBrowser } }) },
    },
    ...rest,
  } as WorkerNodeInfo;
}

type FillStandIn = (profileId: string, targetId: string, selector: string, value: string, assertOrigin: (origin: string) => void) => Promise<void>;

interface MakeOptions {
  tab?: { nodeId?: string; url: string } | undefined;
  node?: WorkerNodeInfo | undefined;
  rpc?: (...args: unknown[]) => Promise<unknown>;
  fill?: FillStandIn;
  holder?: { instanceId: string; live: boolean; uncertain: boolean; claimMayHaveExpired: boolean } | undefined;
  approval?: BrowserApprovalRequest | null;
  recover?: (instanceId: unknown, request: unknown, options?: { assertReview?: (review: Review) => void; reportOnly?: true }) => Promise<unknown>;
  read?: (instanceId: string, profileId: string, targetId: string, assertOrigin: (origin: string) => void) => Promise<{ outcome: string; reason?: string }>;
  /** Whether the tab's extension honours a pinned review for the holder only (0.2.77 and newer); yes unless a test says otherwise. */
  honoursPin?: boolean;
}

function make(options: MakeOptions = {}) {
  const sendRpc = vi.fn(options.rpc ?? (async () => ({ action: 'close_tab', closed: true })));
  const hasTab = 'tab' in options;
  const hasNode = 'node' in options;
  const fillStandIn = vi.fn(options.fill ?? (async (_p: string, _t: string, _s: string, _v: string, assertOrigin: (origin: string) => void) => { assertOrigin('http://127.0.0.1:8123'); }));
  const recover = vi.fn(options.recover ?? afterReview(recoveryResult(outcome('approval_pending', 'awaiting_user', { requestId: 'req-12345678' }))));
  const sampleRead = vi.fn(options.read ?? (async () => ({ outcome: 'failed', reason: 'browser_secret_observation_blocked_for_tainted_origin: command not run. Secret protection is active because of http://127.0.0.1:8123' })));
  const getRecoveryRequest = vi.fn(() => ('approval' in options ? options.approval ?? null : approval()));
  const sessionHolder = vi.fn(() => ('holder' in options ? options.holder : { instanceId: 'session-1', live: true, uncertain: false, claimMayHaveExpired: false }));
  const control = new BrowserLiveTestChromeControl({
    getTab: () => (hasTab ? options.tab : TAB),
    getNode: () => (hasNode ? options.node : node()),
    sendRpc: sendRpc as never,
    fillStandIn,
    recovery: {
      sessionHolder, getRecoveryRequest, recover: recover as never, sampleRead,
      reviewHonoursPin: () => options.honoursPin ?? true,
    },
  });
  return { control, sendRpc, fillStandIn, recover, sampleRead, getRecoveryRequest, sessionHolder };
}

function outcome(state: BrowserSecretRecoveryOutcome['state'], reasonCode: string, extra: Partial<BrowserSecretRecoveryOutcome> = {}): BrowserSecretRecoveryOutcome {
  return { state, reasonCode, loginVerified: null, nextAction: 'Wait. https://secret.example/next', origins: ['http://127.0.0.1:8123'], affectedTabCount: 1, ...extra };
}

function recoveryResult(data: BrowserSecretRecoveryOutcome | null, reason?: string) {
  return data ? { decision: 'allowed', outcome: 'not_run', data, auditId: 'a1' } : { decision: 'denied', outcome: 'not_run', data: null, reason, auditId: 'a1' };
}

interface Review { state: string; origins: string[]; pageOrigin?: string }
const LOOPBACK_REVIEW: Review = { state: 'protected', origins: ['http://127.0.0.1:8123'], pageOrigin: 'http://127.0.0.1:8123' };

/** A gateway recovery call that, like the real one, hands the extension's review to the caller's guard before answering. */
function afterReview(result: unknown, review: Review = LOOPBACK_REVIEW) {
  return async (_instanceId: unknown, _request: unknown, options?: { assertReview?: (review: Review) => void }) => {
    options?.assertReview?.(review);
    return result;
  };
}

function approval(overrides: Record<string, unknown> = {}): BrowserApprovalRequest {
  return {
    id: 'req-12345678', requestId: 'req-12345678', instanceId: 'session-1', provider: 'orchestrator', profileId: 'p', targetId: 't',
    toolName: 'browser.recover_secret_observation', action: 'recover_secret_observation', actionClass: 'credential', status: 'pending',
    secretRecovery: { operationId: 'op', ownerSessionId: 'session-1', nodeId: 'n1', computerName: 'ct-test-mac', targetId: 't', origins: ['http://127.0.0.1:8123'], affectedTabCount: 1, writeGeneration: 'gen-12345678', expiresAt: 1 },
    ...overrides,
  } as unknown as BrowserApprovalRequest;
}

const closeRequest = { profileId: 'p', targetId: 't' };

describe('BrowserLiveTestChromeControl.closeTab', () => {
  it('sends the tab\'s own address to the worker that owns the test browser, and reports no address back', async () => {
    const { control, sendRpc } = make();
    const outcome = await control.closeTab(closeRequest);
    expect(outcome).toEqual({ action: 'close-tab', nodeId: 'n1', closed: true });
    expect(sendRpc).toHaveBeenCalledWith('n1', 'browser.testBrowser.control', { action: 'close_tab', url: TAB.url }, expect.any(Number));
    expect(JSON.stringify(outcome)).not.toContain('127.0.0.1');
  });

  it.each([
    ['an unknown tab', { tab: undefined }, 'target_not_found'],
    ['a tab with no remote node (this Mac\'s own browser)', { tab: { url: TAB.url } }, 'target_not_on_remote_node'],
    ['a node the registry no longer has', { node: undefined }, 'node_not_found'],
    ['a node that is not connected', { node: node({ status: 'disconnected' }) }, 'node_not_connected'],
    ['a node with no test browser (a person\'s own Chrome)', { node: node({ testBrowser: 'none' }) }, 'browser_not_test_owned'],
    ['a node whose test browser stopped (stale ownership)', { node: node({ testBrowser: 'stopped' }) }, 'browser_not_test_owned'],
    ['a real site', { tab: { nodeId: 'n1', url: 'https://portal.example.com/login' } }, 'tab_not_loopback_fixture'],
    ['a loopback lookalike host', { tab: { nodeId: 'n1', url: 'http://127.0.0.1.evil.example/' } }, 'tab_not_loopback_fixture'],
    ['a non-web address', { tab: { nodeId: 'n1', url: 'file:///etc/passwd' } }, 'tab_not_loopback_fixture'],
    ['an unparseable address', { tab: { nodeId: 'n1', url: 'nonsense' } }, 'tab_not_loopback_fixture'],
  ])('refuses %s and sends nothing', async (_name, options, reason) => {
    const { control, sendRpc } = make(options as never);
    await expect(control.closeTab(closeRequest)).rejects.toMatchObject({ reason });
    expect(sendRpc).not.toHaveBeenCalled();
  });

  it('accepts localhost and IPv6 loopback fixtures', async () => {
    for (const url of ['http://localhost:3000/a', 'https://[::1]:9/b']) {
      const { control } = make({ tab: { nodeId: 'n1', url } });
      await expect(control.closeTab(closeRequest)).resolves.toMatchObject({ closed: true });
    }
  });

  it('passes the worker\'s own refusal through by code', async () => {
    const { control } = make({ rpc: async () => { throw new Error('browser.testBrowser.control failed: test_browser_control_refused:test_browser_page_ambiguous'); } });
    await expect(control.closeTab(closeRequest)).rejects.toMatchObject({ reason: 'worker_refused', detail: 'test_browser_page_ambiguous' });
  });

  it('reports any other failure without its text', async () => {
    const { control } = make({ rpc: async () => { throw new Error('RPC timeout after 20000ms: secret-looking text'); } });
    const error = await control.closeTab(closeRequest).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ChromeControlRefused);
    expect(error).toMatchObject({ reason: 'worker_rpc_failed' });
    expect((error as Error).message).not.toContain('secret-looking');
  });

  it('refuses a worker result that does not match the contract', async () => {
    const { control } = make({ rpc: async () => ({ action: 'close_tab', closed: false }) });
    await expect(control.closeTab(closeRequest)).rejects.toMatchObject({ reason: 'worker_rpc_failed' });
  });
});

describe('BrowserLiveTestChromeControl.stopServiceWorker', () => {
  const stopped = { action: 'stop_service_worker', stopped: true, runningStatus: 'stopped' };

  it('stops the worker of a node that owns a running test browser', async () => {
    const { control, sendRpc } = make({ rpc: async () => stopped });
    await expect(control.stopServiceWorker({ nodeId: 'n1' })).resolves.toEqual({ action: 'stop-service-worker', nodeId: 'n1', stopped: true, runningStatus: 'stopped' });
    expect(sendRpc).toHaveBeenCalledWith('n1', 'browser.testBrowser.control', { action: 'stop_service_worker' }, expect.any(Number));
  });

  it.each([
    ['an unknown node', { node: undefined }, 'node_not_found'],
    ['a disconnected node', { node: node({ status: 'degraded' }) }, 'node_not_connected'],
    ['a node with no test browser', { node: node({ testBrowser: 'none' }) }, 'browser_not_test_owned'],
    ['a node whose test browser is not running', { node: node({ testBrowser: 'stopped' }) }, 'browser_not_test_owned'],
  ])('refuses %s and sends nothing', async (_name, options, reason) => {
    const { control, sendRpc } = make(options as never);
    await expect(control.stopServiceWorker({ nodeId: 'n1' })).rejects.toMatchObject({ reason });
    expect(sendRpc).not.toHaveBeenCalled();
  });

  it('refuses a close result returned for a stop', async () => {
    const { control } = make();
    await expect(control.stopServiceWorker({ nodeId: 'n1' })).rejects.toMatchObject({ reason: 'worker_rpc_failed' });
  });
});

describe('BrowserLiveTestChromeControl.standInFill', () => {
  const request = { profileId: 'p', targetId: 't', selector: '#password' };

  it('writes the fixed stand-in into the named field of a fixture tab and reports no value or address', async () => {
    const { control, fillStandIn, sendRpc } = make();
    const outcome = await control.standInFill(request);
    expect(outcome).toEqual({ action: 'stand-in-fill', nodeId: 'n1', filled: true });
    expect(fillStandIn).toHaveBeenCalledWith('p', 't', '#password', LIVE_TEST_STAND_IN_VALUE, expect.any(Function));
    expect(sendRpc).not.toHaveBeenCalled();
    expect(JSON.stringify(outcome)).not.toContain(LIVE_TEST_STAND_IN_VALUE);
    expect(JSON.stringify(outcome)).not.toContain('127.0.0.1');
  });

  it('always writes the constant: the request has no value to choose', async () => {
    const { control, fillStandIn } = make();
    await control.standInFill({ ...request, value: 'hunter2' } as never);
    expect(fillStandIn.mock.calls[0]?.[3]).toBe(LIVE_TEST_STAND_IN_VALUE);
  });

  it.each([
    ['an unknown tab', { tab: undefined }, 'target_not_found'],
    ['a tab with no remote node', { tab: { url: TAB.url } }, 'target_not_on_remote_node'],
    ['a node the registry no longer has', { node: undefined }, 'node_not_found'],
    ['a node that is not connected', { node: node({ status: 'disconnected' }) }, 'node_not_connected'],
    ['a node with no test browser (a person\'s own Chrome)', { node: node({ testBrowser: 'none' }) }, 'browser_not_test_owned'],
    ['a node whose test browser stopped', { node: node({ testBrowser: 'stopped' }) }, 'browser_not_test_owned'],
    ['a real site', { tab: { nodeId: 'n1', url: 'https://portal.example.com/login' } }, 'tab_not_loopback_fixture'],
    ['a loopback lookalike host', { tab: { nodeId: 'n1', url: 'http://127.0.0.1.evil.example/' } }, 'tab_not_loopback_fixture'],
  ])('refuses %s and types nothing', async (_name, options, reason) => {
    const { control, fillStandIn } = make(options as never);
    await expect(control.standInFill(request)).rejects.toMatchObject({ reason });
    expect(fillStandIn).not.toHaveBeenCalled();
  });

  it('refuses when the live page origin is no longer loopback (the tab navigated after it was listed)', async () => {
    const { control } = make({ fill: async (_p, _t, _s, _v, assertOrigin) => { assertOrigin('https://portal.example.com'); } });
    await expect(control.standInFill(request)).rejects.toMatchObject({ reason: 'tab_not_loopback_fixture', detail: 'live_origin' });
  });

  it('refuses a field whose frame is on another site, even when the page itself is a loopback fixture', async () => {
    const { control } = make({ fill: async (_p, _t, _s, _v, assertOrigin) => { assertOrigin('http://127.0.0.1:8123'); assertOrigin('https://login.example.com'); } });
    await expect(control.standInFill(request)).rejects.toMatchObject({ reason: 'tab_not_loopback_fixture', detail: 'live_origin' });
  });

  it('accepts a field in a frame served from a second loopback origin', async () => {
    const { control } = make({ fill: async (_p, _t, _s, _v, assertOrigin) => { assertOrigin('http://localhost:8123'); assertOrigin('http://127.0.0.1:8124'); } });
    await expect(control.standInFill(request)).resolves.toEqual({ action: 'stand-in-fill', nodeId: 'n1', filled: true });
  });

  it('maps an extension that cannot do the secure write to fill_unavailable', async () => {
    const { control } = make({ fill: async () => { throw new Error('shared_tab_secure_credential_fill_unavailable'); } });
    await expect(control.standInFill(request)).rejects.toMatchObject({ reason: 'fill_unavailable' });
    // The gateway would not guess which session holds the tab.
    const unknown = make({ fill: async () => { throw new Error('session_holder_unknown'); } });
    await expect(unknown.control.standInFill(request)).rejects.toMatchObject({ reason: 'session_holder_unknown' });
    // Nor write as a session whose claim may have run out (that would claim the tab for it afresh).
    const lapsed = make({ fill: async () => { throw new Error('session_claim_expired'); } });
    await expect(lapsed.control.standInFill(request)).rejects.toMatchObject({ reason: 'session_claim_expired' });
  });

  it('passes only a fixed snake_case failure code through and drops any other text', async () => {
    const coded = make({ fill: async () => { throw new Error('credential_origin_mismatch'); } });
    await expect(coded.control.standInFill(request)).rejects.toMatchObject({ reason: 'fill_failed', detail: 'credential_origin_mismatch' });
    const noisy = make({ fill: async () => { throw new Error('Could not type into "#password": page text leaked'); } });
    const error = await noisy.control.standInFill(request).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ reason: 'fill_failed' });
    expect((error as Error).message).toBe('chrome_control_refused:fill_failed');
  });
});

describe('BrowserLiveTestChromeControl recovery actions', () => {
  const request = { profileId: 'p', targetId: 't' };

  describe('recoveryRequest', () => {
    it('asks for a recovery as the session that holds the tab and reports only fixed fields', async () => {
      const { control, recover, sendRpc, fillStandIn } = make();
      const result = await control.recoveryRequest(request);
      expect(result).toEqual({
        action: 'recovery-request', nodeId: 'n1', state: 'approval_pending', reasonCode: 'awaiting_user', loginVerified: null, requestId: 'req-12345678',
      });
      // The review is pinned to the fixture's origin (the extension probes no other page); a reused request that was
      // approved is reported, never released from here.
      expect(recover).toHaveBeenCalledWith('session-1', { profileId: 'p', targetId: 't', reason: expect.stringContaining('Live test') },
        { reviewPinnedTo: 'http://127.0.0.1:8123', assertReview: expect.any(Function), reportOnly: true });
      expect(recover.mock.calls[0]?.[1]).not.toHaveProperty('requestId');
      expect(JSON.stringify(result)).not.toContain('127.0.0.1');
      expect(JSON.stringify(result)).not.toContain('secret.example');
      expect(sendRpc).not.toHaveBeenCalled();
      expect(fillStandIn).not.toHaveBeenCalled();
    });

    it.each([
      ['an unknown tab', { tab: undefined }, 'target_not_found'],
      ['a tab with no remote node', { tab: { url: TAB.url } }, 'target_not_on_remote_node'],
      ['a node the registry no longer has', { node: undefined }, 'node_not_found'],
      ['a node that is not connected', { node: node({ status: 'disconnected' }) }, 'node_not_connected'],
      ['a node with no test browser', { node: node({ testBrowser: 'none' }) }, 'browser_not_test_owned'],
      ['a node whose test browser stopped', { node: node({ testBrowser: 'stopped' }) }, 'browser_not_test_owned'],
      ['a real site', { tab: { nodeId: 'n1', url: 'https://portal.example.com/login' } }, 'tab_not_loopback_fixture'],
      ['a tab no agent session used', { holder: undefined }, 'no_session_holder'],
      ['a tab whose session has ended', { holder: { instanceId: 'session-1', live: false, uncertain: false, claimMayHaveExpired: false } }, 'session_not_live'],
      // Another session's command may have claimed the tab (it timed out): asking as the old holder could be the wrong session.
      ['a tab whose holder is unknown', { holder: { instanceId: 'session-1', live: true, uncertain: true, claimMayHaveExpired: false } }, 'session_holder_unknown'],
      // Asking as the session after its claim ran out would make the extension claim the tab for it afresh.
      ['a tab whose holder\'s claim may have run out', { holder: { instanceId: 'session-1', live: true, uncertain: false, claimMayHaveExpired: true } }, 'session_claim_expired'],
      // An extension older than 0.2.76 ignores the pin and probes the frames of whatever page the tab is on; 0.2.76
      // claims the tab for the session afresh when its claims were cleared (a reload).
      ['a tab whose extension does not honour a pinned review', { honoursPin: false }, 'recovery_unavailable'],
    ])('refuses %s and asks for nothing', async (_name, options, reason) => {
      const { control, recover } = make(options as MakeOptions);
      await expect(control.recoveryRequest(request)).rejects.toMatchObject({ reason });
      expect(recover).not.toHaveBeenCalled();
    });

    it.each([
      // Force-abort settles a Stop that did not finish in time: the session is cancelled while the review runs.
      ['the session was force-cancelled during the review', { instanceId: 'session-1', live: false, uncertain: false, claimMayHaveExpired: false }, 'session_not_live'],
      ['another session claimed the tab during the review', { instanceId: 'session-2', live: true, uncertain: false, claimMayHaveExpired: false }, 'session_not_holder'],
      ['another command may have claimed the tab during the review', { instanceId: 'session-1', live: true, uncertain: true, claimMayHaveExpired: false }, 'session_holder_unknown'],
    ])('refuses, before any request depends on the review, when %s', async (_name, holderAfterReview, reason) => {
      const { control, sessionHolder } = make();
      sessionHolder
        .mockReturnValueOnce({ instanceId: 'session-1', live: true, uncertain: false, claimMayHaveExpired: false })
        .mockReturnValue(holderAfterReview);
      await expect(control.recoveryRequest(request)).rejects.toMatchObject({ reason });
    });

    type ReviewGuard = (review: Review) => void;
    const reviewGuard = async () => {
      const { control, recover } = make();
      await control.recoveryRequest(request);
      expect(recover).toHaveBeenCalled();
      return (recover.mock.calls[0][2] as { assertReview: ReviewGuard }).assertReview;
    };

    it('hands the gateway a guard that accepts only loopback reviewed origins, so no request exists for another site', async () => {
      const guard = await reviewGuard();
      const pageOrigin = 'http://127.0.0.1:8123';
      expect(() => guard({ state: 'protected', origins: ['http://127.0.0.1:8123', 'http://localhost:9000'], pageOrigin })).not.toThrow();
      for (const origins of [[], ['https://portal.example.com'], ['http://127.0.0.1:8123', 'https://portal.example.com']]) {
        expect(() => guard({ state: 'protected', origins, pageOrigin })).toThrow(expect.objectContaining({ reason: 'request_origin_not_loopback_fixture' }));
      }
    });

    it('refuses a review of a tab that has left the fixture, even when only the fixture origin is protected', async () => {
      // The protected origin list can still name the old loopback site after the tab moved on (persisted protection).
      const guard = await reviewGuard();
      for (const pageOrigin of ['https://portal.example.com', 'null', '', undefined]) {
        expect(() => guard({ state: 'protected', origins: ['http://127.0.0.1:8123'], ...(pageOrigin === undefined ? {} : { pageOrigin }) }))
          .toThrow(expect.objectContaining({ reason: 'tab_not_loopback_fixture', detail: 'live_origin' }));
      }
    });

    it('checks the live page of every review, so a tab that left the fixture is refused even when it is not protected', async () => {
      const guard = await reviewGuard();
      for (const state of ['not_protected', 'protection_off', 'inspection_unavailable']) {
        expect(() => guard({ state, origins: [], pageOrigin: 'http://127.0.0.1:8123' })).not.toThrow();
        for (const pageOrigin of ['https://portal.example.com', undefined]) {
          expect(() => guard({ state, origins: [], ...(pageOrigin ? { pageOrigin } : {}) }))
            .toThrow(expect.objectContaining({ reason: 'tab_not_loopback_fixture', detail: 'live_origin' }));
        }
      }
      // End to end: a cached fixture address, an unprotected live page elsewhere, and no answer comes back.
      const { control } = make({
        recover: afterReview(recoveryResult(outcome('not_protected', 'not_protected')), { state: 'not_protected', origins: [], pageOrigin: 'https://portal.example.com' }),
      });
      await expect(control.recoveryRequest(request)).rejects.toMatchObject({ reason: 'tab_not_loopback_fixture', detail: 'live_origin' });
    });

    it('reports "not protected" for a loopback page the review confirmed', async () => {
      const { control } = make({
        recover: afterReview(recoveryResult(outcome('not_protected', 'not_protected')), { state: 'not_protected', origins: [], pageOrigin: 'http://127.0.0.1:8123' }),
      });
      await expect(control.recoveryRequest(request)).resolves.toMatchObject({ state: 'not_protected', reasonCode: 'not_protected' });
    });

    it.each([
      ['an extension too old to review', 'unsupported_extension', 'extension_older_than_0_2_55'],
      ['a review that failed', 'failed', 'secret_protection_review_failed'],
    ] as const)('refuses an answer no review confirmed (%s): the page the tab is on is unknown', async (_name, state, code) => {
      const { control } = make({ recover: async () => recoveryResult(outcome(state, code)) });
      await expect(control.recoveryRequest(request)).rejects.toMatchObject({ reason: 'recovery_unavailable', detail: code });
    });

    it('says the session no longer holds the tab when the extension has no claim for it (its claims were cleared, by a reload say)', async () => {
      // The extension refused the review before probing anything, rather than claim the tab for the session afresh.
      const { control } = make({ recover: async () => recoveryResult(outcome('failed', 'browser_session_claim_not_held')) });
      await expect(control.recoveryRequest(request)).rejects.toMatchObject({ reason: 'session_claim_not_held' });
    });

    it('reports a refusal by the tool itself by its fixed code only', async () => {
      const coded = make({ recover: async () => recoveryResult(null, 'secret_recovery_requires_shared_extension_tab') });
      await expect(coded.control.recoveryRequest(request)).rejects.toMatchObject({ reason: 'recovery_unavailable', detail: 'secret_recovery_requires_shared_extension_tab' });
      const noisy = make({ recover: async () => recoveryResult(null, 'Could not reach http://127.0.0.1:8123 page text') });
      const error = await noisy.control.recoveryRequest(request).catch((caught: unknown) => caught);
      expect((error as Error).message).toBe('chrome_control_refused:recovery_unavailable');
    });

    it('drops a reason code that is not a fixed code', async () => {
      const { control } = make({ recover: afterReview(recoveryResult(outcome('failed', 'Page said: hello'))) });
      await expect(control.recoveryRequest(request)).resolves.toMatchObject({ state: 'failed', reasonCode: 'unrecognised' });
    });
  });

  describe('recoveryPoll', () => {
    const poll = { ...request, requestId: 'req-12345678' };

    it('polls as the session named on the request, with the request id, even after the tab is gone', async () => {
      const { control, recover } = make({
        tab: undefined,
        approval: approval({ instanceId: 'session-9' }),
        recover: async () => recoveryResult(outcome('stale_review', 'approval_expired', { requestId: 'req-12345678' })),
      });
      await expect(control.recoveryPoll(poll)).resolves.toEqual({
        action: 'recovery-poll', nodeId: 'n1', state: 'stale_review', reasonCode: 'approval_expired', loginVerified: null, requestId: 'req-12345678',
      });
      expect(recover).toHaveBeenCalledWith('session-9', { profileId: 'p', targetId: 't', requestId: 'req-12345678' }, { reportOnly: true });
    });

    it('only reports an approved request, so no release is started or retried for a tab that may have left the fixture', async () => {
      const { control, recover, sendRpc, sampleRead } = make({
        approval: approval({ status: 'approved' }),
        recover: async () => recoveryResult(outcome('approved', 'approved_not_started', { requestId: 'req-12345678' })),
      });
      await expect(control.recoveryPoll(poll)).resolves.toMatchObject({ state: 'approved', reasonCode: 'approved_not_started' });
      expect(recover.mock.calls[0]?.[2]).toEqual({ reportOnly: true });
      expect(sendRpc).not.toHaveBeenCalled();
      expect(sampleRead).not.toHaveBeenCalled();
    });

    it('reports a receipt when the protection was released', async () => {
      const { control } = make({ recover: async () => recoveryResult(outcome('recovered', 'protection_released_and_verified', { receiptId: 'op', loginVerified: true })) });
      await expect(control.recoveryPoll(poll)).resolves.toMatchObject({ state: 'recovered', receiptId: 'op', loginVerified: true });
    });

    it.each([
      ['an unknown request', { approval: null }, 'request_not_found'],
      ['a request that is not a recovery', { approval: approval({ secretRecovery: undefined }) }, 'request_not_recovery_for_tab'],
      ['a request for another profile', { approval: approval({ profileId: 'other' }) }, 'request_not_recovery_for_tab'],
      ['a request for another tab', { approval: approval({ targetId: 'other' }) }, 'request_not_recovery_for_tab'],
      ['a request reviewed on this Mac, not a remote node', { approval: approval({ secretRecovery: { ...approval().secretRecovery, nodeId: 'local' } }), node: undefined }, 'node_not_found'],
      ['a request whose computer is not connected', { node: node({ status: 'disconnected' }) }, 'node_not_connected'],
      ['a request whose test browser stopped', { node: node({ testBrowser: 'stopped' }) }, 'browser_not_test_owned'],
      ['a request reviewed on a real site', { approval: approval({ secretRecovery: { ...approval().secretRecovery, origins: ['http://127.0.0.1:8123', 'https://portal.example.com'] } }) }, 'request_origin_not_loopback_fixture'],
      ['a request with no reviewed origin', { approval: approval({ secretRecovery: { ...approval().secretRecovery, origins: [] } }) }, 'request_origin_not_loopback_fixture'],
    ])('refuses %s and polls nothing', async (_name, options, reason) => {
      const { control, recover } = make(options as MakeOptions);
      await expect(control.recoveryPoll(poll)).rejects.toMatchObject({ reason });
      expect(recover).not.toHaveBeenCalled();
    });
  });

  describe('sampleRead', () => {
    it('says the deep read is refused for the protection and returns nothing the page held', async () => {
      const { control, sampleRead } = make();
      const result = await control.sampleRead(request);
      expect(result).toEqual({ action: 'sample-read', nodeId: 'n1', readable: false, reasonCode: 'blocked_protected_origin' });
      expect(sampleRead).toHaveBeenCalledWith('session-1', 'p', 't', expect.any(Function));
      expect(JSON.stringify(result)).not.toContain('127.0.0.1');
    });

    it('says the read worked, without its text', async () => {
      const { control } = make({ read: async () => ({ outcome: 'succeeded' }) });
      await expect(control.sampleRead(request)).resolves.toEqual({ action: 'sample-read', nodeId: 'n1', readable: true, reasonCode: 'read_allowed' });
    });

    it('says the read is refused when the extension ran it but withheld the answer (the real capture reader)', async () => {
      const attachment = {
        profileId: 'p', targetId: 't', tabId: 42, windowId: 7, url: 'http://127.0.0.1:8123/login', origin: 'http://127.0.0.1:8123',
        allowedOrigins: [{ scheme: 'http' as const, hostPattern: '127.0.0.1', port: 8123, includeSubdomains: false }],
        attachedAt: 0, updatedAt: 0,
      };
      const withheld = { completed: true, observationBlocked: 'browser_secret_observation_blocked_for_tainted_origin' };
      const { control } = make({
        read: async () => readExistingTabConsoleMessages(
          { result: (input) => input as never, sendCommand: async () => withheld },
          { instanceId: 'session-1', profileId: 'p', targetId: 't' }, attachment, { expectedOrigin: 'http://127.0.0.1:8123', claimMustBeHeld: true },
        ),
      });
      await expect(control.sampleRead(request)).resolves.toEqual({ action: 'sample-read', nodeId: 'n1', readable: false, reasonCode: 'blocked_protected_origin' });
    });

    it('does not mistake another failure for the protection', async () => {
      const { control } = make({ read: async () => ({ outcome: 'failed', reason: 'tab_held_by_another_session: page text' }) });
      await expect(control.sampleRead(request)).resolves.toEqual({ action: 'sample-read', nodeId: 'n1', readable: false, reasonCode: 'read_failed' });
    });

    it.each(['browser_read_origin_changed_before_dispatch', 'browser_read_document_changed'])(
      'says the tab left the fixture when the extension refused the pinned read (%s)', async (reason) => {
        const { control } = make({ read: async () => ({ outcome: 'failed', reason }) });
        await expect(control.sampleRead(request)).rejects.toMatchObject({ reason: 'tab_not_loopback_fixture', detail: 'live_origin' });
      });

    it('says so when the extension turned the session away for another session\'s hold, instead of calling it a protection result', async () => {
      const { control } = make({ read: async () => ({ outcome: 'failed', reason: 'browser_tab_held_by_another_session' }) });
      await expect(control.sampleRead(request)).rejects.toMatchObject({ reason: 'session_not_holder' });
    });

    it('says the session no longer holds the tab when the extension has no claim for it, instead of calling it a protection result', async () => {
      const { control } = make({ read: async () => ({ outcome: 'failed', reason: 'browser_session_claim_not_held' }) });
      await expect(control.sampleRead(request)).rejects.toMatchObject({ reason: 'session_claim_not_held' });
    });

    it('reads as the holder even when that session has ended', async () => {
      const { control, sampleRead } = make({ holder: { instanceId: 'stopped-session', live: false, uncertain: false, claimMayHaveExpired: false } });
      await control.sampleRead(request);
      expect(sampleRead).toHaveBeenCalledWith('stopped-session', 'p', 't', expect.any(Function));
    });

    it('refuses before any read when the origin it would be pinned to is not a loopback fixture', async () => {
      const { control, sampleRead } = make({
        read: async (_i, _p, _t, assertOrigin) => { (assertOrigin)('https://portal.example.com'); return { outcome: 'succeeded' }; },
      });
      await expect(control.sampleRead(request)).rejects.toMatchObject({ reason: 'tab_not_loopback_fixture', detail: 'live_origin' });
      expect(sampleRead).toHaveBeenCalledTimes(1);
    });

    it('accepts a loopback origin and reports a fixed code when the read cannot be sent', async () => {
      const ok = make({ read: async (_i, _p, _t, assertOrigin) => { (assertOrigin)('http://127.0.0.1:8123'); return { outcome: 'succeeded' }; } });
      await expect(ok.control.sampleRead(request)).resolves.toMatchObject({ readable: true });
      const old = make({ read: async () => { throw new Error('pinned_read_unavailable'); } });
      await expect(old.control.sampleRead(request)).rejects.toMatchObject({ reason: 'read_unavailable', detail: 'pinned_read_unavailable' });
      const odd = make({ read: async () => { throw new Error('Page said https://x.example/secret'); } });
      await expect(odd.control.sampleRead(request)).rejects.toMatchObject({ reason: 'read_unavailable', detail: undefined });
    });

    it.each([
      ['an unknown tab', { tab: undefined }, 'target_not_found'],
      ['a node with no running test browser', { node: node({ testBrowser: 'stopped' }) }, 'browser_not_test_owned'],
      ['a real site', { tab: { nodeId: 'n1', url: 'https://portal.example.com/' } }, 'tab_not_loopback_fixture'],
      ['a tab no agent session used', { holder: undefined }, 'no_session_holder'],
      ['a tab whose holder is unknown', { holder: { instanceId: 'session-1', live: true, uncertain: true, claimMayHaveExpired: false } }, 'session_holder_unknown'],
      ['a tab whose holder\'s claim may have run out', { holder: { instanceId: 'stopped-session', live: false, uncertain: false, claimMayHaveExpired: true } }, 'session_claim_expired'],
    ])('refuses %s and reads nothing', async (_name, options, reason) => {
      const { control, sampleRead } = make(options as MakeOptions);
      await expect(control.sampleRead(request)).rejects.toMatchObject({ reason });
      expect(sampleRead).not.toHaveBeenCalled();
    });
  });
});
