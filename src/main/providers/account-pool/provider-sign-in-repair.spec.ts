import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderAccountProfile } from '../../../shared/types/provider-account.types';
import type { CopilotAccountProfile } from '../../../shared/types/copilot-account.types';
import type { SignInUse } from '../../../shared/types/provider-sign-in.types';
import type { WorkerNodeSignIn } from '../../../shared/types/worker-node.types';

vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
const accountEvents = vi.hoisted(() => ({ pooled: new Set<() => void>(), settings: new Map<string, () => void>() }));
vi.mock('./provider-account-store', () => ({ getProviderAccountStore: vi.fn(), onProviderAccountsChanged: (listener: () => void) => {
  accountEvents.pooled.add(listener); return () => accountEvents.pooled.delete(listener);
} }));
vi.mock('../../core/config/settings-manager', () => ({ getSettingsManager: () => ({
  on: (event: string, listener: () => void) => accountEvents.settings.set(event, listener),
  off: (event: string) => accountEvents.settings.delete(event),
}) }));
vi.mock('../../remote-node/worker-node-registry', () => ({ getWorkerNodeRegistry: vi.fn() }));
vi.mock('../../notifications/notification-service', () => ({ getNotificationService: vi.fn() }));
vi.mock('../../storage/low-disk-space-watcher', () => ({ wasNotificationShown: vi.fn() }));
vi.mock('./provider-sign-in-audit', () => ({ getProviderSignInAudit: vi.fn() }));

import {
  _resetProviderSignInRepairForTesting,
  ProviderSignInRepair,
  SIGN_IN_REPAIR_BACKOFF_MS,
  SIGN_IN_REPAIR_SETTLE_MS,
  startProviderSignInRepair,
  type SignInRepairNode,
  type SignInRepairResult,
  type SignInRepairTarget,
} from './provider-sign-in-repair';

const MINUTE = 60_000;

function profile(over: Partial<ProviderAccountProfile> = {}): ProviderAccountProfile {
  return { id: 'pro-b', provider: 'codex', label: 'Pro B', expectedIdentity: 'someone@example.invalid', expectedAccountKey: null,
    planLabel: null, priority: 1, enabled: true, automationPolicy: 'allow-routed', isLegacy: false, signInApprovedAt: 1,
    createdAt: 1, updatedAt: 1, ...over };
}

function node(id: string, signIn: WorkerNodeSignIn['state'] | null, name = id): SignInRepairNode {
  return { id, name, capabilities: { supportedClis: ['claude', 'codex'],
    signIns: signIn === null ? undefined : [{ provider: 'codex', profileId: 'pro-b', state: signIn }] } };
}

function setup(accounts: ProviderAccountProfile[] = [profile()], computers: SignInRepairNode[] = [node('mac', 'signed-out', 'Test Mac')], copilotAccounts: CopilotAccountProfile[] = []) {
  let now = 1_000_000;
  const uses: SignInUse[] = [];
  const notices: { key?: string; body: string }[] = [];
  const resolved: string[] = [];
  const pending: ((result: SignInRepairResult) => void)[] = [];
  const targets: SignInRepairTarget[] = [];
  const executor = { run: vi.fn((target: SignInRepairTarget) => { targets.push(target); return new Promise<SignInRepairResult>((resolve) => pending.push(resolve)); }) };
  const audit = { record: vi.fn((use: SignInUse) => { uses.push(use); }) };
  const repair = new ProviderSignInRepair({
    getProfile: (provider, profileId) => accounts.find((entry) => entry.provider === provider && entry.id === profileId) ?? null,
    listProfiles: () => accounts,
    listCopilotProfiles: () => copilotAccounts,
    listComputers: () => computers,
    audit,
    notify: (input) => { notices.push({ key: input.resolveKey, body: input.body }); return true; },
    resolveNotice: (key) => { resolved.push(key); },
    now: () => now,
    newAttemptId: () => `attempt-${targets.length + 1}`,
  });
  const settle = async (result: SignInRepairResult, index = 0) => { pending[index]!(result); await vi.waitFor(() => expect(pending.length).toBeGreaterThan(index)); await Promise.resolve(); await Promise.resolve(); };
  return { repair, executor, audit, uses, notices, resolved, targets, accounts, computers, settle, advance: (ms: number) => { now += ms; } };
}
const ask = (s: ReturnType<typeof setup>, over: Partial<{ nodeIndex: number; startedBy: { kind: 'session' | 'repair'; id: string } }> = {}) =>
  s.repair.request({ tool: 'codex', profileId: 'pro-b', node: s.computers[over.nodeIndex ?? 0]!, startedBy: over.startedBy ?? { kind: 'session', id: 'session-1' } });

afterEach(() => vi.useRealTimers());

describe('provider sign-in repair loop', () => {
  it('does nothing, quietly, for a tool that has no registered route yet', () => {
    const s = setup();
    expect(ask(s)).toBe('no-route');
    expect(s.uses).toEqual([]); expect(s.notices).toEqual([]);
  });

  it('reads an account\'s standing approval as it is now, so a withdrawal is seen at once', () => {
    const s = setup();
    expect(s.repair.hasStandingApproval('codex', 'pro-b')).toBe(true);
    delete s.accounts[0]!.signInApprovedAt;
    expect(s.repair.hasStandingApproval('codex', 'pro-b')).toBe(false);
    expect(s.repair.hasStandingApproval('codex', 'unknown')).toBe(false);
  });

  it('picks Route B for Codex from the table and records the attempt before it starts', async () => {
    const s = setup(); s.repair.registerExecutor('B', ['codex'], s.executor);
    expect(ask(s)).toBe('started');
    expect(s.uses).toEqual([{ tool: 'codex', profileId: 'pro-b', computer: 'Test Mac', route: 'B', startedBy: { kind: 'session', id: 'session-1' }, outcome: 'approved' }]);
    expect(s.executor.run).toHaveBeenCalledWith(expect.objectContaining({ tool: 'codex', profileId: 'pro-b', nodeId: 'mac', route: 'B' }));
    await s.settle({ outcome: 'succeeded' });
    expect(s.uses.map((use) => use.outcome)).toEqual(['approved', 'succeeded']);
  });

  it('uses only a route the table gives the tool: Codex has no Route A, so an executor for A alone is not used', () => {
    const s = setup();
    s.repair.registerExecutor('A', ['codex'], s.executor);
    expect(ask(s)).toBe('no-route');
    expect(s.executor.run).not.toHaveBeenCalled();
  });

  it('runs at most one repair per tool, account and computer, but one per computer', async () => {
    const s = setup(undefined, [node('mac', 'signed-out', 'Test Mac'), node('pc', 'expired', 'Windows PC')]);
    s.repair.registerExecutor('B', ['codex'], s.executor);
    expect(ask(s)).toBe('started');
    expect(ask(s)).toBe('already-running');
    expect(ask(s, { nodeIndex: 1 })).toBe('started');
    expect(s.executor.run).toHaveBeenCalledTimes(2);
  });

  it('backs off after a failure with a growing wait', async () => {
    const s = setup(); s.repair.registerExecutor('B', ['codex'], s.executor);
    ask(s); await s.settle({ outcome: 'failed', reason: 'login_failed' });
    expect(ask(s)).toBe('backing-off');
    s.advance(SIGN_IN_REPAIR_BACKOFF_MS[0]! - 1); expect(ask(s)).toBe('backing-off');
    s.advance(1); expect(ask(s)).toBe('started');
    await s.settle({ outcome: 'failed', reason: 'login_failed' }, 1);
    s.advance(SIGN_IN_REPAIR_BACKOFF_MS[0]!); expect(ask(s)).toBe('backing-off');
    s.advance(SIGN_IN_REPAIR_BACKOFF_MS[1]! - SIGN_IN_REPAIR_BACKOFF_MS[0]!); expect(ask(s)).toBe('started');
    await s.settle({ outcome: 'succeeded' }, 2);
    expect(s.uses.filter((use) => use.outcome === 'failed').map((use) => use.reason)).toEqual(['login_failed', 'login_failed']);
  });

  it('waits for the worker\'s own sign-in check to notice a success before it looks again, so a login is never repeated', async () => {
    const s = setup(); s.repair.registerExecutor('B', ['codex'], s.executor);
    ask(s); await s.settle({ outcome: 'succeeded' });
    // The computer still reports the old state until its next check, so the loop must not log in a second time.
    expect(ask(s)).toBe('backing-off'); s.repair.evaluate(); expect(s.executor.run).toHaveBeenCalledTimes(1);
    s.advance(SIGN_IN_REPAIR_SETTLE_MS - 1); expect(ask(s)).toBe('backing-off');
    s.advance(1); expect(ask(s)).toBe('started');
  });

  it('treats an executor that throws as a failed attempt with a fixed code, never the error text', async () => {
    const s = setup(); s.repair.registerExecutor('B', ['codex'], { run: vi.fn(async () => { throw new Error('secret-code-1234'); }) });
    ask(s); await vi.waitFor(() => expect(s.uses.length).toBe(2));
    expect(s.uses[1]).toMatchObject({ outcome: 'failed', reason: 'repair_error' });
    expect(JSON.stringify(s.uses)).not.toContain('secret-code-1234');
    expect(ask(s)).toBe('backing-off');
  });

  it('refuses to start when the attempt cannot be recorded', () => {
    const s = setup(); s.repair.registerExecutor('B', ['codex'], s.executor);
    s.audit.record.mockImplementationOnce(() => { throw new Error('disk full'); });
    expect(ask(s)).toBe('ineligible');
    expect(s.executor.run).not.toHaveBeenCalled();
  });

  it.each([
    ['without a standing approval', { signInApprovedAt: undefined }],
    ['that is switched off', { enabled: false }],
    ['marked never-use', { automationPolicy: 'disabled' as const }],
    ['that is manual-only', { automationPolicy: 'manual-only' as const }],
    ['that is the tool\'s own default sign-in', { id: 'legacy', isLegacy: true }],
    ['that borrows a sign-in of this computer in a live-test copy', { id: 'ltshared--work-1a2b' }],
  ])('does not sign in an account %s', (_label, change) => {
    const account = profile(change);
    const s = setup([account]); s.repair.registerExecutor('B', ['codex'], s.executor);
    expect(s.repair.request({ tool: 'codex', profileId: account.id, node: s.computers[0]!, startedBy: { kind: 'session', id: 'session-1' } }))
      .toMatch(/needs-approval|ineligible/);
    expect(s.executor.run).not.toHaveBeenCalled();
    expect(s.uses).toEqual([]);
  });

  it('does not repair an account that is signed in, unreported or unreadable', () => {
    for (const state of ['signed-in', 'unknown', null] as const) {
      const s = setup(undefined, [node('mac', state)]); s.repair.registerExecutor('B', ['codex'], s.executor);
      expect(ask(s)).toBe('not-needed'); expect(s.executor.run).not.toHaveBeenCalled();
    }
  });

  it('repairs an expiring sign-in as well as a missing or expired one', () => {
    for (const state of ['signed-out', 'expired', 'expiring'] as const) {
      const s = setup(undefined, [node('mac', state)]); s.repair.registerExecutor('B', ['codex'], s.executor);
      expect(ask(s)).toBe('started');
    }
  });

  describe('telling James', () => {
    it('asks for the approval once for a session that needs the account, never for a background pass', () => {
      const s = setup([profile({ signInApprovedAt: undefined })], [node('mac', 'signed-out', 'Test Mac'), node('pc', 'signed-out', 'Windows PC')]);
      s.repair.registerExecutor('B', ['codex'], s.executor);
      s.repair.evaluate();
      expect(s.notices).toEqual([]);
      expect(ask(s)).toBe('needs-approval'); expect(ask(s, { nodeIndex: 1 })).toBe('needs-approval'); expect(ask(s)).toBe('needs-approval');
      expect(s.notices).toHaveLength(1);
      expect(s.notices[0]!.body).toContain('Sign this account in automatically');
    });

    it('sends one message per cause however many computers need the same thing', async () => {
      const s = setup(undefined, [node('mac', 'signed-out', 'Test Mac'), node('pc', 'signed-out', 'Windows PC')]);
      s.repair.registerExecutor('B', ['codex'], s.executor);
      s.repair.evaluate();
      const needsYou: SignInRepairResult = { outcome: 'needs-you', cause: 'browser-signed-out', message: 'Sign in to ChatGPT in the browser on the Windows PC.' };
      await s.settle(needsYou, 0); await s.settle(needsYou, 1);
      expect(s.notices).toHaveLength(1);
      s.repair.evaluate(); s.advance(48 * 60 * MINUTE); s.repair.evaluate();
      await s.settle(needsYou, 2); await s.settle(needsYou, 3);
      expect(s.notices).toHaveLength(1);
      expect(s.uses.filter((use) => use.reason === 'needs_you_browser-signed-out').length).toBeGreaterThanOrEqual(2);
    });

    it('resolves the message once the account is signed in everywhere', async () => {
      const s = setup(); s.repair.registerExecutor('B', ['codex'], s.executor);
      s.repair.evaluate();
      await s.settle({ outcome: 'needs-you', cause: 'captcha', message: 'A captcha needs you.' });
      expect(s.notices).toHaveLength(1);
      s.computers[0] = node('mac', 'signed-in', 'Test Mac');
      s.repair.evaluate();
      expect(s.resolved).toEqual([s.notices[0]!.key]);
    });

    it('waits for James after a needs-you result until an account change may have fixed it', async () => {
      const s = setup(); s.repair.registerExecutor('B', ['codex'], s.executor);
      ask(s); await s.settle({ outcome: 'needs-you', cause: 'captcha', message: 'A captcha needs you.' });
      s.advance(SIGN_IN_REPAIR_BACKOFF_MS[1]!); expect(ask(s)).toBe('backing-off');
      s.repair.releaseHeldRepairs(); expect(ask(s)).toBe('started');
    });

    it('releases only the repairs held for the cause that was fixed', async () => {
      const s = setup(undefined, [node('mac', 'signed-out', 'Test Mac'), node('pc', 'signed-out', 'Windows PC'), node('spare', 'signed-out', 'Spare')]);
      s.repair.registerExecutor('B', ['codex'], s.executor);
      ask(s); await s.settle({ outcome: 'needs-you', cause: 'route-b-shared-tab', message: 'Turn the setting on.' });
      ask(s, { nodeIndex: 1 }); await s.settle({ outcome: 'needs-you', cause: 'captcha', message: 'A captcha needs you.' }, 1);
      ask(s, { nodeIndex: 2 }); await s.settle({ outcome: 'failed', reason: 'login_failed' }, 2);
      s.repair.releaseHeldRepairs('route-b-shared-tab');
      expect(ask(s)).toBe('started');
      expect(ask(s, { nodeIndex: 1 })).toBe('backing-off');
      expect(ask(s, { nodeIndex: 2 })).toBe('backing-off');
    });

    it.each([
      ['pooled', () => { for (const listener of accountEvents.pooled) listener(); }],
      ['Copilot', () => accountEvents.settings.get('setting:copilotAccountProfiles')!()],
    ] as const)('tries again after a %s account change, and stops listening once reset', async (_kind, change) => {
      const s = setup(); s.repair.registerExecutor('B', ['codex'], s.executor);
      _resetProviderSignInRepairForTesting(s.repair);
      startProviderSignInRepair();
      try {
        ask(s); await s.settle({ outcome: 'needs-you', cause: 'route-b-approval', message: 'Turn the approval on.' });
        expect(ask(s)).toBe('backing-off');
        change();
        expect(ask(s)).toBe('started');
      } finally { _resetProviderSignInRepairForTesting(); }
      expect(accountEvents.pooled.size + accountEvents.settings.size).toBe(0);
    });

    it('keeps free text out of the audit log: an unsafe cause or reason becomes a fixed code', async () => {
      const s = setup(); s.repair.registerExecutor('B', ['codex'], s.executor);
      ask(s); await s.settle({ outcome: 'failed', reason: 'Code: ABCD-1234' });
      expect(s.uses.at(-1)).toMatchObject({ outcome: 'failed', reason: 'repair_failed' });
    });
  });

  it('finds accounts that need repair from the register on its own pass, for approved accounts only', () => {
    const s = setup([profile(), profile({ id: 'pro-c', signInApprovedAt: undefined, priority: 2 })],
      [{ id: 'mac', name: 'Test Mac', capabilities: { supportedClis: ['codex'], signIns: [
        { provider: 'codex', profileId: 'pro-b', state: 'signed-out' }, { provider: 'codex', profileId: 'pro-c', state: 'signed-out' }] } }]);
    s.repair.registerExecutor('B', ['codex'], s.executor);
    s.repair.evaluate();
    expect(s.executor.run).toHaveBeenCalledTimes(1);
    expect(s.targets[0]).toMatchObject({ profileId: 'pro-b' });
    expect(s.uses[0]!.startedBy).toEqual({ kind: 'repair', id: 'attempt-1' });
  });

  it('skips a computer that does not have the tool', () => {
    const s = setup(undefined, [{ id: 'mac', name: 'Test Mac', capabilities: { supportedClis: ['claude'], signIns: [] } }]);
    s.repair.registerExecutor('B', ['codex'], s.executor);
    s.repair.evaluate();
    expect(s.executor.run).not.toHaveBeenCalled();
  });

  it('leaves a tool with no automatic route alone', () => {
    const s = setup();
    expect(s.repair.request({ tool: 'grok', profileId: 'pro-b', node: s.computers[0]!, startedBy: { kind: 'session', id: 's' } })).toBe('no-route');
  });

  // Cursor has no pool account, no standing approval and no per-computer sign-in report: its one key is handed to each
  // session at start (Route A), so there is nothing here for the loop to repair or to notice going missing.
  it('leaves Cursor to the key hand-in at session start', () => {
    const s = setup();
    s.repair.registerExecutor('A', ['cursor'], s.executor);
    expect(s.repair.request({ tool: 'cursor', profileId: 'default', node: s.computers[0]!, startedBy: { kind: 'session', id: 's' } })).toBe('no-route');
    s.repair.evaluate();
    expect(s.executor.run).not.toHaveBeenCalled();
    expect(s.notices).toEqual([]);
  });

  describe('GitHub Copilot accounts', () => {
    const copilotProfile = (over: Partial<CopilotAccountProfile> = {}): CopilotAccountProfile => ({
      id: 'work', label: 'Work GitHub', expectedLogin: 'someone', host: 'github.com', accountKind: 'personal', scopePolicy: 'default-eligible',
      automationPolicy: 'allow-routed', isDefault: false, createdAt: 1, updatedAt: 1, ...over });
    const copilotNode = (state: 'signed-in' | 'signed-out' | 'unknown' | null): SignInRepairNode => ({ id: 'mac', name: 'Test Mac',
      capabilities: { supportedClis: ['claude', 'codex', 'copilot'], copilotSignIns: state === null ? undefined : [{ profileId: 'work', state }] } });
    const askCopilot = (s: ReturnType<typeof setup>, startedBy: { kind: 'session' | 'repair'; id: string } = { kind: 'session', id: 's' }) =>
      s.repair.request({ tool: 'copilot', profileId: 'work', node: s.computers[0]!, startedBy });

    it('sees a missing Copilot sign-in a computer reports, and says once that the account has no standing approval yet', () => {
      const s = setup([], [copilotNode('signed-out')], [copilotProfile()]);
      s.repair.registerExecutor('B', ['codex', 'copilot'], s.executor);
      expect(askCopilot(s)).toBe('needs-approval');
      expect(askCopilot(s)).toBe('needs-approval');
      expect(s.notices).toHaveLength(1);
      expect(s.notices[0]!.body).toContain('turn on "Sign this account in automatically"');
      expect(s.notices[0]!.body).toContain('Settings, Copilot accounts');
      expect(s.executor.run).not.toHaveBeenCalled();
    });

    it('signs an approved Copilot account in on request and in the periodic pass, and records the use', () => {
      const s = setup([], [copilotNode('signed-out')], [copilotProfile({ signInApprovedAt: 5 })]);
      s.repair.registerExecutor('B', ['codex', 'copilot'], s.executor);
      expect(askCopilot(s)).toBe('started');
      expect(s.uses[0]).toMatchObject({ tool: 'copilot', profileId: 'work', route: 'B', outcome: 'approved' });
      expect(s.targets[0]).toMatchObject({ tool: 'copilot', profileId: 'work', route: 'B' });
      expect(s.notices).toEqual([]);
      expect(askCopilot(s)).toBe('already-running');
      const pass = setup([], [copilotNode('signed-out')], [copilotProfile({ signInApprovedAt: 5 })]);
      pass.repair.registerExecutor('B', ['codex', 'copilot'], pass.executor);
      pass.repair.evaluate();
      expect(pass.executor.run).toHaveBeenCalledTimes(1);
    });

    it('the periodic pass counts a signed-out Copilot account as needing repair (so its notice stays), but starts nothing without an approval', () => {
      const s = setup([], [copilotNode('signed-out')], [copilotProfile()]);
      s.repair.registerExecutor('B', ['codex', 'copilot'], s.executor);
      askCopilot(s);
      s.repair.evaluate();
      expect(s.executor.run).not.toHaveBeenCalled();
      expect(s.resolved).toEqual([]);
      // Once the computer reports it signed in, the pass resolves the notice.
      s.computers[0] = copilotNode('signed-in');
      s.repair.evaluate();
      expect(s.resolved).toEqual(['sign-in-needs-you:copilot:work:needs-approval']);
    });

    it.each([['signed-in'], ['unknown'], [null]] as const)('does nothing for a Copilot account the computer reports as %s', (state) => {
      const s = setup([], [copilotNode(state)], [copilotProfile()]);
      s.repair.registerExecutor('B', ['codex', 'copilot'], s.executor);
      expect(askCopilot(s)).toBe('not-needed');
      expect(s.notices).toEqual([]);
    });

    it('reads a Copilot account missing from a computer\'s reported list as signed out', () => {
      const s = setup([], [{ ...copilotNode('signed-in'), capabilities: { supportedClis: ['copilot'], copilotSignIns: [{ profileId: 'legacy', state: 'signed-in' }] } }], [copilotProfile()]);
      s.repair.registerExecutor('B', ['copilot'], s.executor);
      expect(askCopilot(s)).toBe('needs-approval');
    });

    it.each([
      ['switched off for automatic use', { automationPolicy: 'manual-only' as const }],
      ['the default sign-in', { isLegacy: true }],
      ['on another GitHub host', { host: 'ghe.example.test' }],
    ])('leaves a Copilot account alone when it is %s', (_name, over) => {
      const s = setup([], [copilotNode('signed-out')], [copilotProfile(over)]);
      s.repair.registerExecutor('B', ['copilot'], s.executor);
      expect(askCopilot(s)).toBe('ineligible');
    });

    it('uses a route only for the tools it was registered for: a Claude-only Route A is not Copilot\'s', () => {
      const s = setup([], [copilotNode('signed-out')], [copilotProfile()]);
      s.repair.registerExecutor('A', ['claude'], s.executor);
      expect(askCopilot(s)).toBe('no-route');
    });
  });
});
