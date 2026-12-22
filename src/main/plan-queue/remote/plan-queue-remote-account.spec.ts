import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG, type PlanQueueRouteChoice } from '@contracts/schemas/plan-queue';
import { newPlanQueueItem } from '../plan-queue-state';
import type { PlanQueueItem, PlanQueueRun } from '../plan-queue.types';
import { queueJobAccounts, type QueueJobAccountDeps } from './plan-queue-remote-account';

const item = (change: Partial<PlanQueueItem> = {}): PlanQueueItem => newPlanQueueItem('item', 'run', '/repo/p_plan.md', 1, change);
function runWith(workers: PlanQueueRouteChoice[] | null, change: Partial<PlanQueueRun> = {}): PlanQueueRun {
  return { id: 'run', parentInstanceId: 'owner', parentHistoryThreadId: null, kind: 'plans', status: 'running', workspaceCwd: '/repo',
    config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, baseBranch: 'main', ...(workers ? { routing: { workers, verifiers: [], stepUp: { provider: 'claude', model: 'opus' } } } : {}) },
    relaxation: null, workerProvider: 'claude', workerModel: 'sonnet', startedAt: 1, endedAt: null, ...change } as PlanQueueRun;
}
function deps(accounts: Record<string, string | null>, change: Partial<QueueJobAccountDeps> = {}) {
  const peekAccount = vi.fn((request: { provider: string; model?: string | null }) => accounts[`${request.provider}:${request.model ?? ''}`] ?? accounts[request.provider] ?? null);
  return { accountRules: () => ({ never: [], last: [] }), isPoolActive: () => false, isProviderExcluded: () => false, ...change, peekAccount } satisfies QueueJobAccountDeps;
}

describe('the account a job elsewhere would run on', () => {
  it('asks the account pool as the spawn does, with the lists and the accounts the choice allows', () => {
    const with_ = deps({ claude: 'work-1' }, { accountRules: () => ({ never: [{ provider: 'claude', accountId: 'legacy' }], last: [{ provider: 'claude', accountId: 'work-3' }] }) });
    expect(queueJobAccounts(item(), runWith([{ provider: 'claude', model: 'sonnet', accountProfileIds: ['work-1', 'work-2'] }]), with_)).toEqual([{ provider: 'claude', profileId: 'work-1' }]);
    expect(with_.peekAccount).toHaveBeenCalledWith({ provider: 'claude', model: 'sonnet', origin: 'automation', restrictTo: ['work-1', 'work-2'], avoid: ['legacy'], useLast: ['work-3'] });
  });

  it('gives one account for every ranked choice, null for one no account can run now', () => {
    const run = runWith([{ provider: 'claude', model: 'sonnet' }, { provider: 'codex' }]);
    expect(queueJobAccounts(item(), run, deps({ codex: 'legacy' }))).toEqual([{ provider: 'claude', profileId: null }, { provider: 'codex', profileId: 'legacy' }]);
  });

  it('uses the step-up choice for a stepped-up job, and the choice a usage move saved', () => {
    const run = runWith([{ provider: 'claude', model: 'sonnet' }]);
    expect(queueJobAccounts(item({ steppedUpAt: 5 }), run, deps({ 'claude:opus': 'work-2', claude: 'work-1' }))).toEqual([{ provider: 'claude', profileId: 'work-2' }]);
    const moved = item({ usageMove: { worker: { provider: 'codex' } } as PlanQueueItem['usageMove'] });
    expect(queueJobAccounts(moved, run, deps({ codex: 'legacy', claude: 'work-1' }))).toEqual([{ provider: 'codex', profileId: 'legacy' }]);
  });

  it('names a tool other computers cannot run, without looking for an account', () => {
    const asked = deps({ claude: 'work-1' });
    expect(queueJobAccounts(item(), runWith([{ provider: 'cursor' }]), asked)).toEqual([{ provider: 'cursor', profileId: null }]);
    expect(asked.peekAccount).not.toHaveBeenCalled();
  });

  it('uses the run\'s own tool and model when it has no saved routing, and leaves an open choice open', () => {
    expect(queueJobAccounts(item(), runWith(null), deps({ 'claude:sonnet': 'work-1' }))).toEqual([{ provider: 'claude', profileId: 'work-1' }]);
    expect(queueJobAccounts(item(), runWith(null, { workerProvider: null, workerModel: null }), deps({ claude: 'work-1' }))).toEqual([]);
  });

  it('keeps the account of a conversation the start would reopen in this job folder, and of no other', () => {
    const run = runWith([{ provider: 'claude', accountProfileIds: ['work-1', 'work-2'] }]);
    const ran = item({ workerSession: { provider: 'claude', model: null, accountProfileId: 'work-2', providerSessionId: 's', workingDirectory: '/there/job', recordedAt: 1 } });
    const pool = deps({ claude: 'work-1' });
    expect(queueJobAccounts(ran, run, pool, '/there/job')).toEqual([{ provider: 'claude', profileId: 'work-2' }]);
    // The session ran in this Mac's folder (or another computer's): the start is a fresh session, so the pool picks.
    expect(queueJobAccounts(ran, run, pool, '/elsewhere/job')).toEqual([{ provider: 'claude', profileId: 'work-1' }]);
    expect(queueJobAccounts(ran, run, pool)).toEqual([{ provider: 'claude', profileId: 'work-1' }]);
  });

  it('keeps a conversation saved without an account on the default sign-in after another account is added', () => {
    const ran = item({ workerSession: { provider: 'claude', model: null, accountProfileId: null, providerSessionId: 's', workingDirectory: '/there/job', recordedAt: 1 } });
    const pool = deps({ claude: 'work-1' }, { isPoolActive: () => true });
    const run = runWith([{ provider: 'claude' }]);
    expect(queueJobAccounts(ran, run, pool, '/there/job')).toEqual([{ provider: 'claude', profileId: 'legacy', pooled: true }]);
    expect(queueJobAccounts(ran, run, pool, '/elsewhere/job')).toEqual([{ provider: 'claude', profileId: 'work-1', pooled: true }]);
  });

  it('says when the tool has several accounts, so the start holds the one checked', () => {
    const pool = deps({ claude: 'work-1', codex: 'legacy' }, { isPoolActive: provider => provider === 'claude' });
    expect(queueJobAccounts(item(), runWith([{ provider: 'claude' }, { provider: 'codex' }]), pool))
      .toEqual([{ provider: 'claude', profileId: 'work-1', pooled: true }, { provider: 'codex', profileId: 'legacy' }]);
  });

  it('asks about the model the session would really start on', () => {
    const pool = deps({ claude: 'work-1' });
    queueJobAccounts(item(), runWith([{ provider: 'claude', model: 'balanced' }]), pool);
    expect(pool.peekAccount.mock.calls[0]![0].model).toBe('sonnet');
  });
});
