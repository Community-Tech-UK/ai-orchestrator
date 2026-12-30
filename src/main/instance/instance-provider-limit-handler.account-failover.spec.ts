import { describe, expect, it, vi } from 'vitest';

const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('../logging/logger', () => ({
  getLogger: () => log,
}));

import Database from 'better-sqlite3';
import type { SqliteDriver } from '../db/sqlite-driver';
import { ProviderLimitLedger, createProviderLimitLedgerSchema } from '../core/system/provider-limit-ledger';
import { InstanceProviderLimitHandler, ASSUMED_ACCOUNT_LIMIT_MS } from './instance-provider-limit-handler';
import { snapshotShowsLimitLifted } from './provider-limit-lift';
import { ClaudeUsageEndpointProbe } from '../core/system/provider-quota/claude-usage-endpoint-probe';
import type { ProviderQuotaSnapshot } from '../../shared/types/provider-quota.types';
import type { AccountFailoverCoordinator, AccountFailoverOutcome, AccountFailoverParams, AccountFailoverPlan } from '../providers/account-pool/account-failover-coordinator';

function setup(
  plan: AccountFailoverPlan,
  /** An Error makes the move throw. */
  outcome: AccountFailoverOutcome | Error,
  parkEnabled = true,
  explainNoCandidate?: AccountFailoverCoordinator['explainNoCandidate'],
) {
  const db = new Database(':memory:') as unknown as SqliteDriver;
  createProviderLimitLedgerSchema(db);
  const ledger = new ProviderLimitLedger(db);
  const handler = new InstanceProviderLimitHandler();
  const performed: AccountFailoverParams[] = [];
  const offered: string[] = [];
  const released: string[] = [];
  const messages: string[] = [];
  const waitReasons = new Map<string, unknown>();
  let resolvePerform!: () => void;
  const performDone = new Promise<void>((resolve) => { resolvePerform = resolve; });
  handler.configure({
    isEnabled: () => parkEnabled,
    setWaitReason: (id, reason) => waitReasons.set(id, reason),
    resendInput: vi.fn(),
    getQuotaSnapshot: () => null,
    getWorkspaceCwd: () => '/tmp/w',
    scheduleResume: () => () => undefined,
    providerLimitLedger: ledger,
    accountFailover: {
      plan: () => plan,
      perform: async (params) => {
        performed.push(params);
        resolvePerform();
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
      offer: (_params, to) => offered.push(to),
      shouldSwitchPreemptively: () => false,
      release: (id) => released.push(id),
      ...(explainNoCandidate ? { explainNoCandidate } : {}),
    },
    emitSystemMessage: (_id, content) => messages.push(content),
  });
  return { handler, ledger, performed, offered, released, messages, waitReasons, performDone, db };
}

const base = {
  instanceId: 'i1',
  provider: 'claude' as const,
  model: null,
  reason: 'limit',
  resumePrompt: 'continue',
  accountProfileId: 'max-a',
};

describe('InstanceProviderLimitHandler account failover', () => {
  it('records the limit against the exhausted profile and switches instead of parking', async () => {
    const h = setup({ kind: 'switch' }, { outcome: 'switched', toProfileId: 'max-b', continuity: 'replay' });
    const resetAt = Date.now() + 60_000;
    expect(h.handler.maybePark({ ...base, resetAtHint: resetAt })).toBe('switching-account');
    await h.performDone;
    expect(h.performed[0]).toMatchObject({ exhaustedProfileId: 'max-a', resumePrompt: 'continue', resumeAt: resetAt });
    expect(h.ledger.getActive({ provider: 'claude', model: null, accountProfileId: 'max-a' })).not.toBeNull();
    expect(h.ledger.getActive({ provider: 'claude', model: null, accountProfileId: 'max-b' })).toBeNull();
    expect(h.handler.isParked('i1')).toBe(false);
    h.db.close();
  });

  it('tells a waiting scheduled job that the session moved, and forgets the move once it has', async () => {
    const h = setup({ kind: 'switch' }, { outcome: 'switched', toProfileId: 'max-b', continuity: 'replay' });
    expect(h.handler.accountMoveSettled('i1')).toBeNull();
    h.handler.maybePark({ ...base, resetAtHint: Date.now() + 60_000 });
    const move = h.handler.accountMoveSettled('i1');
    expect(move).not.toBeNull();
    await expect(move).resolves.toBe(true);
    expect(h.handler.accountMoveSettled('i1')).toBeNull();
    h.db.close();
  });

  it('parks the session before telling a waiting scheduled job that no move happened', async () => {
    const h = setup({ kind: 'switch' }, { outcome: 'not-switched', reason: 'no-candidate', considered: [] });
    h.handler.maybePark({ ...base, resetAtHint: Date.now() + 60_000 });
    await expect(h.handler.accountMoveSettled('i1')).resolves.toBe(false);
    expect(h.handler.isParked('i1')).toBe(true);
    h.db.close();
  });

  it('counts a session an earlier move already took over as moved only when that move sent the turn', async () => {
    const sent = setup({ kind: 'switch' }, { outcome: 'already-moved', toProfileId: 'max-b', turnNotSent: false });
    sent.handler.maybePark({ ...base, resetAtHint: Date.now() + 60_000 });
    await expect(sent.handler.accountMoveSettled('i1')).resolves.toBe(true);
    sent.db.close();
    const notSent = setup({ kind: 'switch' }, { outcome: 'already-moved', toProfileId: 'max-b', turnNotSent: true });
    notSent.handler.maybePark({ ...base, resetAtHint: Date.now() + 60_000 });
    await expect(notSent.handler.accountMoveSettled('i1')).resolves.toBe(false);
    notSent.db.close();
  });

  it.each([
    { outcome: 'switched', toProfileId: 'max-b', continuity: 'replay' },
    { outcome: 'already-moved', toProfileId: 'max-b', turnNotSent: false },
  ] as AccountFailoverOutcome[])('does not count a move with no turn to send on as moved ($outcome)', async (outcome) => {
    const h = setup({ kind: 'switch' }, outcome);
    h.handler.maybePark({ ...base, resumePrompt: null, resetAtHint: Date.now() + 60_000 });
    await expect(h.handler.accountMoveSettled('i1')).resolves.toBe(false);
    h.db.close();
  });

  it('still answers a waiting scheduled job when the move throws', async () => {
    const h = setup({ kind: 'switch' }, new Error('reconciler failed'));
    h.handler.maybePark({ ...base, resetAtHint: Date.now() + 60_000 });
    await expect(h.handler.accountMoveSettled('i1')).resolves.toBe(false);
    expect(h.handler.isParked('i1')).toBe(true);
    h.db.close();
  });

  it('benches the profile for an hour when no reset time is known', () => {
    const h = setup({ kind: 'switch' }, { outcome: 'switched', toProfileId: 'max-b', continuity: 'replay' });
    const before = Date.now();
    expect(h.handler.maybePark({ ...base, resetAtHint: null })).toBe('switching-account');
    const row = h.ledger.getActive({ provider: 'claude', model: null, accountProfileId: 'max-a' });
    expect(row?.resumeAt).toBeGreaterThanOrEqual(before + ASSUMED_ACCOUNT_LIMIT_MS);
    expect(row?.source).toBe('provider-limit-assumed');
    h.db.close();
  });

  it('drives a MiMo limit through the same chain: ledger row for the account, then the switch', async () => {
    const h = setup({ kind: 'switch' }, { outcome: 'switched', toProfileId: 'max-b', continuity: 'native-resume' });
    const resetAt = Date.now() + 60_000;
    expect(h.handler.maybePark({ ...base, provider: 'opencode', model: 'xiaomi-token-plan-ams/mimo-v2.6-pro', resetAtHint: resetAt })).toBe('switching-account');
    await h.performDone;
    expect(h.performed[0]).toMatchObject({ exhaustedProfileId: 'max-a', resumePrompt: 'continue', resumeAt: resetAt });
    // The limit is recorded against the MiMo account, not the provider at large.
    expect(h.ledger.getActive({ provider: 'opencode', model: null, accountProfileId: 'max-a' })).not.toBeNull();
    expect(h.ledger.getActive({ provider: 'opencode', model: null, accountProfileId: 'max-b' })).toBeNull();
    expect(h.handler.isParked('i1')).toBe(false);
    h.db.close();
  });

  it('falls back to parking when no account can take over', async () => {
    const h = setup({ kind: 'switch' }, { outcome: 'not-switched', reason: 'no-candidate', considered: [] });
    h.handler.maybePark({ ...base, resetAtHint: Date.now() + 60_000 });
    await h.performDone;
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.handler.isParked('i1')).toBe(true);
    expect(h.messages.join(' ')).toMatch(/parked/);
    h.db.close();
  });

  it('still parks, until the hour the account is benched for, when a failed switch had no reset time', async () => {
    const h = setup({ kind: 'switch' }, { outcome: 'not-switched', reason: 'busy', considered: [] });
    const before = Date.now();
    expect(h.handler.maybePark({ ...base, resetAtHint: null })).toBe('switching-account');
    await h.performDone;
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.handler.isParked('i1')).toBe(true);
    expect(h.waitReasons.get('i1')).toMatchObject({ kind: 'quota-park' });
    const resumeAt = (h.waitReasons.get('i1') as { resumeAt: number }).resumeAt;
    expect(resumeAt).toBeGreaterThanOrEqual(before + ASSUMED_ACCOUNT_LIMIT_MS);
    // The switch itself was told no reset time: the assumed hour is a park ceiling, not a provider fact.
    expect(h.performed[0]?.resumeAt).toBeNull();
    h.db.close();
  });

  it('parks on an offered switch even with no reset time', () => {
    const h = setup({ kind: 'offer', toProfileId: 'max-b' }, { outcome: 'offered', toProfileId: 'max-b' });
    expect(h.handler.maybePark({ ...base, resetAtHint: null })).toBe('parked');
    expect(h.offered).toEqual(['max-b']);
    h.db.close();
  });

  it('parks and explains when the pool switched to asking while the switch waited', async () => {
    const h = setup({ kind: 'switch' }, { outcome: 'offered', toProfileId: 'max-b' });
    h.handler.maybePark({ ...base, resetAtHint: Date.now() + 60_000 });
    await h.performDone;
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.handler.isParked('i1')).toBe(true);
    expect(h.messages.join(' ')).toMatch(/Another account is available/);
    h.db.close();
  });

  it('asks the user to resend when the pool switched to asking and parking is off', async () => {
    const h = setup({ kind: 'switch' }, { outcome: 'offered', toProfileId: 'max-b' }, false);
    h.handler.maybePark({ ...base, resetAtHint: Date.now() + 60_000 });
    await h.performDone;
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.handler.isParked('i1')).toBe(false);
    expect(h.messages.join(' ')).toMatch(/send your message again/);
    h.db.close();
  });

  it('neither parks nor re-sends a turn caught by a concurrent switch, and asks the user to send it again', async () => {
    const h = setup({ kind: 'switch' }, { outcome: 'already-moved', toProfileId: 'max-b', turnNotSent: true });
    h.handler.maybePark({ ...base, resetAtHint: Date.now() + 60_000 });
    await h.performDone;
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.handler.isParked('i1')).toBe(false);
    expect(h.messages).toEqual(['This message was not sent because the session was moving to another account at the same time. Send it again.']);
    h.db.close();
  });

  it('tells the user when the switch failed and parking is off', async () => {
    const h = setup({ kind: 'switch' }, { outcome: 'not-switched', reason: 'apply-failed', considered: [] }, false);
    h.handler.maybePark({ ...base, resetAtHint: Date.now() + 60_000 });
    await h.performDone;
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.handler.isParked('i1')).toBe(false);
    expect(h.messages.join(' ')).toMatch(/could not be moved/);
    h.db.close();
  });

  it('parks and offers in ask mode', () => {
    const h = setup({ kind: 'offer', toProfileId: 'max-b' }, { outcome: 'offered', toProfileId: 'max-b' });
    expect(h.handler.maybePark({ ...base, resetAtHint: Date.now() + 60_000 })).toBe('parked');
    expect(h.offered).toEqual(['max-b']);
    h.db.close();
  });

  it('switches before sending when the session account is already known-limited', async () => {
    const h = setup({ kind: 'switch' }, { outcome: 'switched', toProfileId: 'max-b', continuity: 'replay' });
    h.ledger.record({ provider: 'claude', model: null, accountProfileId: 'max-a', detectedAt: Date.now(), resumeAt: Date.now() + 60_000, source: 't', instanceId: null });
    expect(h.handler.maybeParkKnown(base)).toBe('switching-account');
    await h.performDone;
    expect(h.performed).toHaveLength(1);
    // Another account's known limit does not gate this session at all.
    const other = setup({ kind: 'switch' }, { outcome: 'switched', toProfileId: 'max-b', continuity: 'replay' });
    other.ledger.record({ provider: 'claude', model: null, accountProfileId: 'max-z', detectedAt: Date.now(), resumeAt: Date.now() + 60_000, source: 't', instanceId: null });
    expect(other.handler.maybeParkKnown(base)).toBe('skipped');
    h.db.close();
    other.db.close();
  });

  it('logs why it is not switching, and names the manual-only account in the hold note, before sending', () => {
    const explain = vi.fn(() => ({
      considered: [{ profileId: 'mine', vetoReason: 'automation-disallowed' as const }, { profileId: 'max-b', vetoReason: 'parked' as const }],
      byHand: [{ id: 'mine', label: 'Mine' }] as never,
    }));
    const h = setup({ kind: 'none', reason: 'no-candidate' }, { outcome: 'not-switched', reason: 'no-candidate', considered: [] }, true, explain);
    h.ledger.record({ provider: 'claude', model: null, accountProfileId: 'max-a', detectedAt: Date.now(), resumeAt: Date.now() + 60_000, source: 'usage-overage', instanceId: 'other' });
    log.info.mockClear();

    expect(h.handler.maybeParkKnown(base)).toBe('parked');
    expect(explain).toHaveBeenCalledWith(expect.objectContaining({ instanceId: 'i1', exhaustedProfileId: 'max-a' }));
    expect(log.info).toHaveBeenCalledWith('Not switching account; holding the session on its own account', {
      instanceId: 'i1', provider: 'claude', fromProfileId: 'max-a', reason: 'no-candidate',
      considered: ['mine:automation-disallowed', 'max-b:parked'], byHand: ['mine'],
    });
    expect(h.messages).toHaveLength(1);
    expect(h.messages[0]).toContain('switch this session to Mine with the account button next to the model');
    h.db.close();
  });

  it('logs a refusal that is not about candidates without naming accounts', () => {
    const h = setup({ kind: 'none', reason: 'cooldown' }, { outcome: 'not-switched', reason: 'cooldown', considered: [] });
    log.info.mockClear();
    expect(h.handler.maybePark({ ...base, resetAtHint: Date.now() + 60_000 })).toBe('parked');
    expect(log.info).toHaveBeenCalledWith('Not switching account; holding the session on its own account', {
      instanceId: 'i1', provider: 'claude', fromProfileId: 'max-a', reason: 'cooldown',
    });
    h.db.close();
  });

  it('neither explains nor logs a refusal when the failed turn is not held (automatic resume off)', () => {
    const explain = vi.fn(() => ({ considered: [], byHand: [] }));
    const h = setup({ kind: 'none', reason: 'no-candidate' }, { outcome: 'not-switched', reason: 'no-candidate', considered: [] }, false, explain);
    log.info.mockClear();
    expect(h.handler.maybePark({ ...base, resetAtHint: Date.now() + 60_000 })).toBe('skipped');
    expect(explain).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalledWith('Not switching account; holding the session on its own account', expect.anything());
    h.db.close();
  });

  it('drops the coordinator switch state when the instance is released', () => {
    const h = setup({ kind: 'switch' }, { outcome: 'switched', toProfileId: 'max-b', continuity: 'replay' });
    h.handler.release('i1');
    expect(h.released).toEqual(['i1']);
    h.db.close();
  });
});

describe('InstanceProviderLimitHandler stale known-limit gate', () => {
  function gated(snapshot: ProviderQuotaSnapshot | null) {
    const db = new Database(':memory:') as unknown as SqliteDriver;
    createProviderLimitLedgerSchema(db);
    const ledger = new ProviderLimitLedger(db);
    const handler = new InstanceProviderLimitHandler();
    const perform = vi.fn();
    handler.configure({
      isEnabled: () => true,
      setWaitReason: vi.fn(),
      resendInput: vi.fn(),
      getQuotaSnapshot: () => snapshot,
      getWorkspaceCwd: () => '/w',
      scheduleResume: () => () => undefined,
      providerLimitLedger: ledger,
      accountFailover: {
        plan: () => ({ kind: 'none', reason: 'no-candidate' }),
        perform,
        offer: vi.fn(),
        release: vi.fn(),
        shouldSwitchPreemptively: () => false,
      },
    });
    return { handler, ledger, db };
  }

  const codex = { ...base, provider: 'codex' as const, accountProfileId: 'legacy' };
  const toppedUp = (takenAt: number): ProviderQuotaSnapshot => ({
    provider: 'codex', takenAt, source: 'admin-api', ok: true,
    windows: [{ kind: 'rolling-window', id: 'codex.weekly', label: 'Weekly', unit: 'percent', used: 100, limit: 100, remaining: 0, resetsAt: null }],
    usageAccess: { ordinaryUsageAllowed: false, creditsAvailable: true },
  });

  it('sends instead of parking when credits were seen after the limit was recorded, and clears the gate', () => {
    const recordedAt = Date.now() - 10_000;
    const h = gated(toppedUp(recordedAt + 5_000));
    h.ledger.record({ provider: 'codex', model: null, accountProfileId: 'legacy', detectedAt: recordedAt, resumeAt: Date.now() + 86_400_000, source: 't', instanceId: null });
    expect(h.handler.maybeParkKnown(codex)).toBe('skipped');
    expect(h.handler.isParked('i1')).toBe(false);
    expect(h.ledger.getActive({ provider: 'codex', model: null, accountProfileId: 'legacy' })).toBeNull();
    h.db.close();
  });

  it('does not clear a newer model limit that the credits evidence predates', () => {
    const now = Date.now();
    const h = gated(toppedUp(now - 5_000));
    h.ledger.record({ provider: 'codex', model: null, accountProfileId: 'legacy', detectedAt: now - 10_000, resumeAt: now + 86_400_000, source: 't', instanceId: null });
    h.ledger.record({ provider: 'codex', model: 'gpt-6-astra', accountProfileId: 'legacy', detectedAt: now - 1_000, resumeAt: now + 86_400_000, source: 't', instanceId: null });
    expect(h.handler.maybeParkKnown(codex)).toBe('parked');
    expect(h.ledger.getActive({ provider: 'codex', model: 'gpt-6-astra', accountProfileId: 'legacy' })).not.toBeNull();
    h.db.close();
  });

  it('keeps parking when the credits evidence predates the recorded limit', () => {
    const recordedAt = Date.now() - 10_000;
    const h = gated(toppedUp(recordedAt - 1));
    h.ledger.record({ provider: 'codex', model: null, accountProfileId: 'legacy', detectedAt: recordedAt, resumeAt: Date.now() + 86_400_000, source: 't', instanceId: null });
    expect(h.handler.maybeParkKnown(codex)).toBe('parked');
    expect(h.ledger.getActive({ provider: 'codex', model: null, accountProfileId: 'legacy' })).not.toBeNull();
    h.db.close();
  });
});

describe('InstanceProviderLimitHandler stale Claude weekly limit', () => {
  // The incident: a weekly rejection recorded against the legacy account, then
  // Anthropic reset the account early, so the usage probe reads 0% while the
  // recorded reset is days away. Every send used to move to another account.
  async function probedClaudeSnapshot(weeklyUsed: number): Promise<ProviderQuotaSnapshot> {
    const probe = new ClaudeUsageEndpointProbe({
      credentialsReader: { read: async () => ({ credential: { accessToken: 'placeholder', expiresAt: Date.now() + 60_000 } }) },
      fetchUsage: async () => ({
        status: 200,
        body: { five_hour: { utilization: 2, resets_at: null }, seven_day: { utilization: weeklyUsed, resets_at: null } },
      }),
    });
    return (await probe.probe({ signal: new AbortController().signal }))!;
  }

  function withSnapshot(snapshot: ProviderQuotaSnapshot) {
    const db = new Database(':memory:') as unknown as SqliteDriver;
    createProviderLimitLedgerSchema(db);
    const ledger = new ProviderLimitLedger(db);
    const handler = new InstanceProviderLimitHandler();
    const perform = vi.fn(async () => ({ outcome: 'switched', toProfileId: 'max-b', continuity: 'replay' }) as const);
    handler.configure({
      isEnabled: () => true,
      setWaitReason: vi.fn(),
      resendInput: vi.fn(),
      getQuotaSnapshot: () => snapshot,
      getWorkspaceCwd: () => '/w',
      scheduleResume: () => () => undefined,
      providerLimitLedger: ledger,
      accountFailover: {
        plan: () => ({ kind: 'switch' }),
        perform,
        offer: vi.fn(),
        release: vi.fn(),
        shouldSwitchPreemptively: () => false,
      },
    });
    return { handler, ledger, perform, db };
  }

  const claude = { ...base, model: 'opus', accountProfileId: 'legacy' };
  const recordWeeklyLimit = (ledger: ProviderLimitLedger, detectedAt: number): void => {
    ledger.record({ provider: 'claude', model: 'opus', accountProfileId: 'legacy', detectedAt, resumeAt: Date.now() + 2 * 86_400_000, source: 'provider-limit-signal', instanceId: null });
  };

  it('sends on the account and clears the limit once the usage probe shows room', async () => {
    const recordedAt = Date.now() - 60_000;
    const h = withSnapshot(await probedClaudeSnapshot(0));
    recordWeeklyLimit(h.ledger, recordedAt);
    expect(h.handler.maybeParkKnown(claude)).toBe('skipped');
    expect(h.perform).not.toHaveBeenCalled();
    expect(h.ledger.getActive({ provider: 'claude', model: 'opus', accountProfileId: 'legacy' })).toBeNull();
    h.db.close();
  });

  it('still switches when the probe shows the weekly window full', async () => {
    const h = withSnapshot(await probedClaudeSnapshot(100));
    recordWeeklyLimit(h.ledger, Date.now() - 60_000);
    expect(h.handler.maybeParkKnown(claude)).toBe('switching-account');
    expect(h.ledger.getActive({ provider: 'claude', model: 'opus', accountProfileId: 'legacy' })).not.toBeNull();
    h.db.close();
  });

  it('still switches when the probe reading predates the recorded limit', async () => {
    const snapshot = await probedClaudeSnapshot(0);
    const h = withSnapshot(snapshot);
    recordWeeklyLimit(h.ledger, snapshot.takenAt + 1);
    expect(h.handler.maybeParkKnown(claude)).toBe('switching-account');
    h.db.close();
  });
});

describe('snapshotShowsLimitLifted', () => {
  const snap = (used: number, usageAccess?: ProviderQuotaSnapshot['usageAccess']): ProviderQuotaSnapshot => ({
    provider: 'codex', takenAt: 1, source: 'admin-api', ok: true,
    windows: [{ kind: 'rolling-window', id: 'codex.weekly', label: 'Weekly', unit: 'percent', used, limit: 100, remaining: 100 - used, resetsAt: null }],
    ...(usageAccess ? { usageAccess } : {}),
  });

  it('lifts on purchased credits only when the caller accepts credits', () => {
    const toppedUp = snap(100, { ordinaryUsageAllowed: false, creditsAvailable: true });
    expect(snapshotShowsLimitLifted(toppedUp)).toBe(false);
    expect(snapshotShowsLimitLifted(toppedUp, { acceptCredits: true })).toBe(true);
  });

  it('follows the provider\'s included-usage verdict over the window numbers', () => {
    expect(snapshotShowsLimitLifted(snap(20, { ordinaryUsageAllowed: false, creditsAvailable: false }))).toBe(false);
    expect(snapshotShowsLimitLifted(snap(100, { ordinaryUsageAllowed: true, creditsAvailable: null }))).toBe(true);
    expect(snapshotShowsLimitLifted(snap(20))).toBe(true);
    expect(snapshotShowsLimitLifted(snap(100))).toBe(false);
  });
});

describe('InstanceProviderLimitHandler pre-emptive live-session switch', () => {
  it('switches before sending when the coordinator says the account is near its limit, and sends once if it cannot', async () => {
    const db = new Database(':memory:') as unknown as SqliteDriver;
    createProviderLimitLedgerSchema(db);
    const handler = new InstanceProviderLimitHandler();
    const resend = vi.fn();
    let resolvePerform!: () => void;
    const performed = new Promise<void>((resolve) => { resolvePerform = resolve; });
    handler.configure({
      isEnabled: () => true,
      setWaitReason: vi.fn(),
      resendInput: resend,
      getQuotaSnapshot: () => null,
      getWorkspaceCwd: () => '/w',
      providerLimitLedger: new ProviderLimitLedger(db),
      accountFailover: {
        plan: () => ({ kind: 'none', reason: 'no-candidate' }),
        perform: async () => {
          resolvePerform();
          return { outcome: 'not-switched', reason: 'busy', considered: [] };
        },
        offer: vi.fn(),
        release: vi.fn(),
        shouldSwitchPreemptively: () => true,
      },
    });
    expect(handler.maybeParkKnown(base)).toBe('switching-account');
    await performed;
    await new Promise((resolve) => setImmediate(resolve));
    expect(resend).toHaveBeenCalledWith('i1', 'continue');
    // The re-sent turn is not held for another pre-emptive attempt.
    expect(handler.maybeParkKnown(base)).toBe('skipped');
    db.close();
  });
});

describe('InstanceProviderLimitHandler.holdAutomatedTurn', () => {
  function holdSetup(plan: AccountFailoverPlan, outcome: AccountFailoverOutcome, autoResume = true) {
    const h = setup(plan, outcome);
    const shouldSwitchPreemptively = vi.fn(() => true);
    const perform = vi.fn(async (params: AccountFailoverParams) => {
      h.performed.push(params);
      return outcome;
    });
    h.handler.configure({
      isEnabled: () => autoResume,
      setWaitReason: (id, reason) => h.waitReasons.set(id, reason),
      resendInput: vi.fn(),
      getQuotaSnapshot: () => null,
      getWorkspaceCwd: () => '/tmp/w',
      scheduleResume: () => () => undefined,
      providerLimitLedger: h.ledger,
      getProviderModel: () => ({ provider: 'codex', model: null, accountProfileId: 'max-a' }),
      accountFailover: {
        plan: () => plan,
        perform,
        offer: (_params, to) => h.offered.push(to),
        shouldSwitchPreemptively,
        release: (id) => h.released.push(id),
      },
      emitSystemMessage: (_id, content) => h.messages.push(content),
    });
    return { ...h, shouldSwitchPreemptively, perform };
  }

  function recordLimit(ledger: ProviderLimitLedger): void {
    ledger.record({
      provider: 'codex', model: null, accountProfileId: 'max-a', detectedAt: Date.now(),
      resumeAt: Date.now() + 60 * 60_000, source: 'provider-limit-signal', instanceId: 'i1',
    });
  }

  it('lets automated turns through when the account has no known limit, without a pre-emptive switch', () => {
    const h = holdSetup({ kind: 'switch' }, { outcome: 'switched', toProfileId: 'max-b', continuity: 'native-resume' });
    expect(h.handler.holdAutomatedTurn('i1')).toBe(false);
    expect(h.shouldSwitchPreemptively).not.toHaveBeenCalled();
    expect(h.perform).not.toHaveBeenCalled();
    h.db.close();
  });

  it('holds on a known limit and starts the account switch with nothing to re-send', async () => {
    const h = holdSetup({ kind: 'switch' }, { outcome: 'switched', toProfileId: 'max-b', continuity: 'native-resume' });
    recordLimit(h.ledger);
    expect(h.handler.holdAutomatedTurn('i1')).toBe(true);
    await vi.waitFor(() => expect(h.perform).toHaveBeenCalledOnce());
    expect(h.performed[0]).toMatchObject({ exhaustedProfileId: 'max-a', resumePrompt: null });
    // A second held response while the switch runs neither restarts it nor adds a "not sent" note.
    expect(h.handler.holdAutomatedTurn('i1')).toBe(true);
    expect(h.perform).toHaveBeenCalledOnce();
    expect(h.messages).toEqual([]);
    h.db.close();
  });

  it('holds on a known limit with no switch available by parking the session', () => {
    const h = holdSetup({ kind: 'none', reason: 'no-candidate' }, { outcome: 'not-switched', reason: 'no-candidate', considered: [] });
    recordLimit(h.ledger);
    expect(h.handler.holdAutomatedTurn('i1')).toBe(true);
    expect(h.handler.isParked('i1')).toBe(true);
    expect(h.perform).not.toHaveBeenCalled();
    expect(h.handler.holdAutomatedTurn('i1')).toBe(true);
    h.db.close();
  });

  it('holds an arrived email on a known limit without parking the session or keeping its prompt', () => {
    const h = holdSetup({ kind: 'none', reason: 'no-candidate' }, { outcome: 'not-switched', reason: 'no-candidate', considered: [] });
    expect(h.handler.holdAutomatedTurn('i1', 'send')).toBe(false);
    recordLimit(h.ledger);
    expect(h.handler.holdAutomatedTurn('i1', 'look')).toBe(true);
    expect(h.handler.holdAutomatedTurn('i1', 'send')).toBe(true);
    expect(h.handler.isParked('i1')).toBe(false);
    expect(h.waitReasons.size).toBe(0);
    expect(h.messages).toEqual([]);
    h.db.close();
  });

  it('moves the session to another account when an email is sent, not when only looking', async () => {
    const h = holdSetup({ kind: 'switch' }, { outcome: 'switched', toProfileId: 'max-b', continuity: 'native-resume' });
    recordLimit(h.ledger);
    expect(h.handler.holdAutomatedTurn('i1', 'look')).toBe(false);
    await Promise.resolve();
    expect(h.perform).not.toHaveBeenCalled();
    expect(h.handler.holdAutomatedTurn('i1', 'send')).toBe(true);
    await vi.waitFor(() => expect(h.perform).toHaveBeenCalledOnce());
    expect(h.performed[0]).toMatchObject({ resumePrompt: null });
    h.db.close();
  });

  it('with automatic resume off, a refused automated turn is still held on the limit it recorded', () => {
    const h = holdSetup({ kind: 'none', reason: 'no-pool' }, { outcome: 'not-switched', reason: 'no-pool', considered: [] }, false);
    // The refusal's own park attempt is declined: automatic resume is off and nothing forces a hold.
    expect(h.handler.maybePark({ ...base, provider: 'codex', resumePrompt: null, resetAtHint: Date.now() + 60 * 60_000 })).toBe('skipped');
    expect(h.handler.isParked('i1')).toBe(false);
    // The ledger row it recorded makes the hold check park hold-only, so the response can wait.
    expect(h.handler.holdAutomatedTurn('i1')).toBe(true);
    expect(h.handler.isParked('i1')).toBe(true);
    h.db.close();
  });
});
