import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserSignInTabs, CONNECTOR_SIGN_IN_REASON } from '../browser-gateway/browser-sign-in-tabs';
import type { OrchestratorMcpServer } from '../../shared/types/mcp-orchestrator.types';
import type { ConnectorSignInOptions } from './connector-auth-service';
import { ConnectorSignInOperations, type ConnectorAuditEvent } from './connector-agent-sign-in';
import { createRemoteSignInBrowser, matchesLoopbackCallback, type ConnectorSignInGateway } from './connector-browser-sign-in';
import { ConnectorSignInError } from './connector-sign-in-errors';

const record = { id: 'c1', name: 'linear', url: 'https://mcp.example.test/mcp', authType: 'oauth', transport: 'http', autoConnect: true } as OrchestratorMcpServer;

/** A sign-in service whose sign-in waits until the test ends it, as a real one waits for the callback. */
function fakeAuth() {
  let active: { resolve(): void; reject(error: unknown): void; options: ConnectorSignInOptions } | null = null;
  const auth = {
    isSigningIn: vi.fn(() => active !== null),
    signIn: vi.fn((_id: string, options: ConnectorSignInOptions = {}) => new Promise<void>((resolve, reject) => {
      const end = (fn: () => void) => { active = null; fn(); };
      active = { resolve: () => end(resolve), reject: (error) => end(() => reject(error)), options };
      options.signal?.addEventListener('abort', () => active && active.reject(new ConnectorSignInError('Connector sign-in cancelled.', 'cancelled')));
      void options.openBrowser?.('https://auth.example.test/authorize', 'http://127.0.0.1:5555/callback');
    })),
  };
  return { auth, current: () => active };
}

function setup(openBrowser?: ConstructorParameters<typeof ConnectorSignInOperations>[0]['openBrowser']) {
  const { auth, current } = fakeAuth();
  const audits: ConnectorAuditEvent[] = [];
  const changed = vi.fn();
  const operations = new ConnectorSignInOperations({
    auth,
    audit: (event) => audits.push(event),
    onChanged: changed,
    now: () => 1_000,
    timeoutMs: 60_000,
    openBrowser: openBrowser ?? (({ onOpened }) => async () => {
      onOpened({ computer: 'ct-test-mac', nodeId: 'n1', profileId: 'p1', targetId: 't1' });
    }),
  });
  return { operations, auth, current, audits, changed };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('connector sign-in operations', () => {
  it('goes from waiting for the browser to signed in, says where the page is, and audits the end', async () => {
    const { operations, current, audits, changed } = setup();
    const view = operations.start('s1', record);
    expect(view).toMatchObject({ connector: 'linear', state: 'waiting-for-browser', expiresAt: 61_000 });
    await settle();
    expect(operations.read('s1', view.handle)).toMatchObject({ computer: 'ct-test-mac', profileId: 'p1', targetId: 't1' });
    expect(current()!.options.timeoutMs).toBe(60_000);
    current()!.resolve();
    await settle();
    const done = operations.read('s1', view.handle);
    expect(done).toMatchObject({ state: 'signed-in', computer: 'ct-test-mac' });
    expect(done.profileId).toBeUndefined();
    expect(audits).toEqual([{ action: 'sign_in', instanceId: 's1', connector: 'linear', computer: 'ct-test-mac', result: 'signed-in', startedAt: 1_000 }]);
    expect(changed).toHaveBeenCalledOnce();
  });

  it.each([
    ['timed-out', new ConnectorSignInError('Connector sign-in timed out. Try again.', 'timed-out'), /not finished in time/],
    ['declined', new ConnectorSignInError('Connector sign-in was declined. Try signing in again.', 'declined'), /declined/],
    ['failed', new ConnectorSignInError('Could not sign in to linear.', 'failed'), /Could not sign in/],
    ['needs-james', new ConnectorSignInError('No browser computer can open the linear sign-in page: they are offline.', 'needs-james'),
      /^The linear connector needs James to sign in: No browser computer/],
  ] as const)('ends as %s with a plain message', async (state, error, message) => {
    const { operations, current, audits } = setup();
    const view = operations.start('s1', record);
    current()!.reject(error);
    await settle();
    expect(operations.read('s1', view.handle)).toMatchObject({ state, message: expect.stringMatching(message) });
    expect(audits[0]).toMatchObject({ result: state });
  });

  it('cancels, and records a needs-James reason when the agent gives one', async () => {
    const { operations } = setup();
    const plain = operations.start('s1', record);
    operations.cancel('s1', plain.handle);
    await settle();
    expect(operations.read('s1', plain.handle)).toMatchObject({ state: 'cancelled' });

    const blocked = operations.start('s1', record);
    operations.cancel('s1', blocked.handle, 'the consent screen\nis not approved yet');
    await settle();
    expect(operations.read('s1', blocked.handle)).toMatchObject({
      state: 'needs-james',
      message: 'The linear connector needs James to sign in: the consent screen is not approved yet',
    });
  });

  it('runs one sign-in at a time per connector and shows it only to the session that started it', async () => {
    const { operations, auth } = setup();
    const view = operations.start('s1', record);
    expect(() => operations.start('s1', record)).toThrow(`already running (handle ${view.handle})`);
    expect(() => operations.start('s2', record)).toThrow('already being signed in');
    expect(auth.signIn).toHaveBeenCalledOnce();
    expect(() => operations.read('s2', view.handle)).toThrow('No sign-in with that handle');
    expect(() => operations.cancel('s2', view.handle)).toThrow('No sign-in with that handle');
  });
});

describe('remote sign-in browser', () => {
  function gateway(overrides: Partial<ConnectorSignInGateway> = {}) {
    let address: string | null = null;
    const delivered: string[] = [];
    const g: ConnectorSignInGateway = {
      chooseComputer: () => ({ nodeId: 'n1', computer: 'windows-pc' }),
      findOrOpen: vi.fn(async () => ({ decision: 'allowed' as const, outcome: 'succeeded' as const, data: { profileId: 'p1', targetId: 't1' } })),
      readTabUrl: () => address,
      holdTab: (tab, address) => tabs.hold(tab, address),
      closeTab: vi.fn(async () => undefined),
      ...overrides,
    };
    return { g, setAddress: (value: string) => { address = value; }, delivered };
  }
  let tabs: BrowserSignInTabs;
  beforeEach(() => {
    tabs = new BrowserSignInTabs();
  });

  it('matches only the waiting callback address', () => {
    const redirect = 'http://127.0.0.1:5555/callback';
    expect(matchesLoopbackCallback('http://127.0.0.1:5555/callback?code=x&state=y', redirect)).toBe(true);
    expect(matchesLoopbackCallback('http://127.0.0.1:5556/callback?code=x', redirect)).toBe(false);
    expect(matchesLoopbackCallback('http://127.0.0.1:5555/other?code=x', redirect)).toBe(false);
    expect(matchesLoopbackCallback('http://127.0.0.1:5555/callback', redirect)).toBe(false);
    expect(matchesLoopbackCallback('https://evil.example/callback?code=x', redirect)).toBe(false);
  });

  it.each([
    ['no browser computer', { chooseComputer: () => ({ unavailable: 'they are offline.' }) }, 'needs-james', /No browser computer can open the linear sign-in page: they are offline/],
    ['the gateway wants James', { findOrOpen: async () => ({ decision: 'requires_user' as const, outcome: 'not_run' as const, data: null }) }, 'needs-james', /needs James to allow opening/],
    ['the tab did not open', { findOrOpen: async () => ({ decision: 'allowed' as const, outcome: 'failed' as const, data: null }) }, 'failed', /Could not open the linear sign-in page on windows-pc/],
  ] as const)('ends the sign-in when %s', async (_case, overrides, outcome, message) => {
    const { g } = gateway(overrides as Partial<ConnectorSignInGateway>);
    const open = createRemoteSignInBrowser({ gateway: g, instanceId: 's1', connectorName: 'linear', signal: new AbortController().signal, onOpened: vi.fn() });
    const error = await open('https://auth.example.test/authorize', 'http://127.0.0.1:5555/callback').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConnectorSignInError);
    expect(error).toMatchObject({ outcome, message: expect.stringMatching(message) });
  });

  it('opens a new tab, retries only a changed address after a refusal, and closes the tab when it is accepted', async () => {
    const { g, setAddress } = gateway();
    const statuses = [400, 200];
    const deliver = vi.fn(async () => statuses.shift()!);
    const controller = new AbortController();
    const onOpened = vi.fn();
    const open = createRemoteSignInBrowser({ gateway: g, instanceId: 's1', connectorName: 'linear', signal: controller.signal, onOpened, deliver, pollMs: 1 });
    await open('https://auth.example.test/authorize', 'http://127.0.0.1:5555/callback');
    expect(g.findOrOpen).toHaveBeenCalledWith({ instanceId: 's1', url: 'https://auth.example.test/authorize', nodeId: 'n1', computer: 'windows-pc', newTab: true });
    expect(onOpened).toHaveBeenCalledWith({ computer: 'windows-pc', nodeId: 'n1', profileId: 'p1', targetId: 't1' });
    expect(tabs.classify({ profileId: 'p1', targetId: 't1', origin: 'https://other.example.test' })).toMatchObject({ actionClass: 'credential', hardStop: true, reason: CONNECTOR_SIGN_IN_REASON });
    // The same session in another tab, on the sign-in page's website or the consent page it moves to, needs James too.
    const elsewhere = (origin: string, instanceId: string) => tabs.classify({ profileId: 'p9', targetId: 't9', origin, instanceId });
    expect(elsewhere('https://auth.example.test', 's1')).not.toBeNull();
    expect(elsewhere('https://consent.example.test', 's1')).toBeNull();
    setAddress('https://consent.example.test/allow');
    await vi.waitFor(() => expect(elsewhere('https://consent.example.test', 's1')).not.toBeNull());
    expect(elsewhere('https://auth.example.test', 's2')).toBeNull();
    setAddress('http://127.0.0.1:5555/callback?state=wrong&code=forged');
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(deliver).toHaveBeenCalledTimes(1);
    setAddress('http://127.0.0.1:5555/callback?state=right&code=real');
    await vi.waitFor(() => expect(g.closeTab).toHaveBeenCalledWith({ instanceId: 's1', profileId: 'p1', targetId: 't1' }));
    expect(deliver).toHaveBeenLastCalledWith('http://127.0.0.1:5555/callback?state=right&code=real', controller.signal);
    await vi.waitFor(() => expect(tabs.classify({ profileId: 'p1', targetId: 't1', origin: 'https://other.example.test' })).toBeNull());
  });

  it('tries the same address again when the local request failed outright', async () => {
    const { g, setAddress } = gateway();
    const statuses = [0, 200];
    const deliver = vi.fn(async () => statuses.shift()!);
    const open = createRemoteSignInBrowser({ gateway: g, instanceId: 's1', connectorName: 'linear', signal: new AbortController().signal, onOpened: vi.fn(), deliver, pollMs: 1 });
    await open('https://auth.example.test/authorize', 'http://127.0.0.1:5555/callback');
    setAddress('http://127.0.0.1:5555/callback?state=right&code=real');
    await vi.waitFor(() => expect(g.closeTab).toHaveBeenCalledOnce());
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  it('closes the tab when the sign-in ends without a callback', async () => {
    const { g } = gateway();
    const controller = new AbortController();
    const open = createRemoteSignInBrowser({ gateway: g, instanceId: 's1', connectorName: 'linear', signal: controller.signal, onOpened: vi.fn(), pollMs: 1 });
    await open('https://auth.example.test/authorize', 'http://127.0.0.1:5555/callback');
    expect(tabs.classify({ profileId: 'p1', targetId: 't1', origin: 'https://other.example.test' })).not.toBeNull();
    controller.abort();
    await vi.waitFor(() => expect(g.closeTab).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(tabs.classify({ profileId: 'p1', targetId: 't1', origin: 'https://other.example.test' })).toBeNull());
  });
});
