import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpareUsageDependencies } from './spare-usage-service-types';

const hoisted = vi.hoisted(() => ({
  order: [] as string[],
  services: [] as { deps: SpareUsageDependencies; start: ReturnType<typeof vi.fn>; shutdown: ReturnType<typeof vi.fn> }[],
  startError: null as Error | null,
  admission: { allowed: true } as { allowed: boolean; detail?: string },
  claimStore: null as object | null,
  outboxStore: null as { listForTicket(linearId: string): unknown[] } | null,
  sender: null as { sendDue(): Promise<void> } | null,
  settings: {} as Record<string, unknown>,
  tickets: new Map<string, unknown>(),
  automations: [] as { id: string; action: Record<string, unknown> }[],
  coordinatorCalls: [] as unknown[][],
  liveReads: [] as string[],
  failureNotes: [] as number[],
}));

vi.mock('../automations', () => ({
  getAutomationStore: () => ({
    list: async () => hoisted.automations,
    listRuns: (query: unknown) => { hoisted.order.push(`runs:${JSON.stringify(query)}`); return []; },
    delete: async () => { hoisted.order.push('store.delete'); return { runningInstanceIds: ['inst-1'] }; },
  }),
  getAutomationRunner: () => ({
    untrackInstances: (ids: string[]) => { hoisted.order.push(`untrack:${ids.join(',')}`); },
    stopRun: (id: string, reason: string) => { hoisted.order.push(`stop:${id}:${reason}`); return true; },
  }),
  getAutomationScheduler: () => ({ deactivate: (id: string) => { hoisted.order.push(`deactivate:${id}`); } }),
}));
vi.mock('../automations/automation-events', () => ({
  getAutomationEvents: () => ({ emitChanged: (event: { type: string }) => { hoisted.order.push(`announce:${event.type}`); } }),
}));
vi.mock('../core/config/settings-manager', () => ({
  getSettingsManager: () => ({ get: (key: string) => hoisted.settings[key], getAll: () => hoisted.settings }),
}));
vi.mock('../core/system/provider-quota-service', () => ({ getProviderQuotaService: () => ({ getSnapshot: () => null, refresh: async () => null, on: () => undefined, off: () => undefined }) }));
vi.mock('../instance/lifecycle/initial-prompt-dispatch', () => ({ hasConfiguredInitialPrompt: (session: { first?: boolean }) => session.first }));
vi.mock('../logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }));
vi.mock('../observation/active-loop-chat', () => ({ isActiveLoopChat: () => false }));
vi.mock('../plan-queue/linear/linear-connection-singleton', () => ({
  getLinearConnectionService: () => ({ noteCallFailure: () => { hoisted.failureNotes.push(1); }, reasonToHold: () => null }),
}));
vi.mock('../plan-queue/linear/linear-team-rules-singleton', () => ({ isLinearTeamReady: () => true }));
vi.mock('../plan-queue/linear/linear-ticket-live-read', () => ({
  readLiveTicket: async (identifier: string) => { hoisted.liveReads.push(identifier); return { kind: 'gone' }; },
}));
vi.mock('../plan-queue/linear/linear-ticket-status', () => ({ readTicketStatus: async () => ({ kind: 'gone' }) }));
vi.mock('../plan-queue/plan-queue-coordinator', () => ({
  getPlanQueueCoordinator: () => ({
    startSpareTimeRun: async (...args: unknown[]) => { hoisted.coordinatorCalls.push(['start', ...args]); },
    stopSpareTimeRun: async (...args: unknown[]) => { hoisted.coordinatorCalls.push(['stop', ...args]); },
    store: { getRun: (id: string) => ({ runId: id }), getItem: (id: string) => ({ itemId: id }) },
    on: () => undefined,
    off: () => undefined,
  }),
}));
vi.mock('../plan-queue/plan-queue-linear-source', () => ({ setSpareTimeChangeHandler: vi.fn() }));
vi.mock('../plan-queue/plan-queue-linear-ticket-store-singleton', () => ({ getPlanQueueLinearTicketStore: () => ({ get: (id: string) => hoisted.tickets.get(id) }) }));
vi.mock('../providers/account-pool/provider-account-store', () => ({ getProviderAccountStore: () => ({ listProfiles: () => [] }) }));
vi.mock('../work-admission/work-admission', () => ({ getWorkAdmission: () => ({ check: () => hoisted.admission }) }));
vi.mock('./spare-time-claim-store-singleton', () => ({
  getSpareTimeClaimStore: () => hoisted.claimStore,
  getSpareTimeOutboxStore: () => hoisted.outboxStore,
}));
vi.mock('./spare-time-outbox-sender-singleton', () => ({ getSpareTimeOutboxSender: () => hoisted.sender }));
vi.mock('./spare-time-queue-singleton', () => ({ readSpareQueue: async () => ({ status: 'held', reason: 'unused' }) }));
vi.mock('./spare-usage-service', () => ({
  NO_STORE_NOTE: 'Harness cannot save its spare time claims right now, so nothing is started. Restart it to try again.',
  SpareUsageService: class {
    start = vi.fn(async () => { if (hoisted.startError) throw hoisted.startError; });
    shutdown = vi.fn();
    private listeners = new Map<string, () => void>();
    on = vi.fn((event: string, listener: () => void) => { this.listeners.set(event, listener); });
    emit(event: string) { this.listeners.get(event)?.(); }
    constructor(public deps: unknown) { hoisted.services.push(this as never); }
  },
}));

import { setSpareTimeChangeHandler } from '../plan-queue/plan-queue-linear-source';
import { _resetSpareTimeChangesForTesting, onSpareTimeChanged } from './spare-time-changes';
import {
  _resetSpareUsageServiceForTesting,
  getSpareUsageService,
  startSpareUsageService,
  stopSpareUsageService,
} from './spare-usage-service-singleton';

const instanceManager = {
  getInstance: (id: string) => (id === 'with-prompt' ? { first: true } : { first: false }),
  getAllInstances: () => [],
  terminateInstance: vi.fn(async () => undefined),
  on: vi.fn(),
  off: vi.fn(),
} as never;

beforeEach(() => {
  hoisted.order.length = 0;
  hoisted.services.length = 0;
  hoisted.coordinatorCalls.length = 0;
  hoisted.liveReads.length = 0;
  hoisted.failureNotes.length = 0;
  hoisted.startError = null;
  hoisted.admission = { allowed: true };
  hoisted.claimStore = {};
  hoisted.outboxStore = null;
  hoisted.sender = null;
  hoisted.settings = {};
  hoisted.tickets.clear();
  hoisted.automations = [];
});
afterEach(() => {
  _resetSpareUsageServiceForTesting();
});

describe('starting and stopping with the app', () => {
  it('starts one service and stops it at quit', async () => {
    expect(getSpareUsageService()).toBeNull();
    await startSpareUsageService(instanceManager);
    expect(hoisted.services).toHaveLength(1);
    expect(hoisted.services[0].start).toHaveBeenCalledOnce();
    expect(getSpareUsageService()).toBe(hoisted.services[0]);
    stopSpareUsageService();
    expect(hoisted.services[0].shutdown).toHaveBeenCalledOnce();
  });

  it('stops the earlier service when it is started again', async () => {
    await startSpareUsageService(instanceManager);
    await startSpareUsageService(instanceManager);
    expect(hoisted.services[0].shutdown).toHaveBeenCalledOnce();
    expect(getSpareUsageService()).toBe(hoisted.services[1]);
  });

  it('passes the service\'s changed announcements on to the Spare time page', async () => {
    const heard = vi.fn();
    onSpareTimeChanged(heard);
    await startSpareUsageService(instanceManager);
    (hoisted.services[0] as unknown as { emit(event: string): void }).emit('changed');
    expect(heard).toHaveBeenCalledOnce();
    _resetSpareTimeChangesForTesting();
  });

  it('handles its own errors, so a failure never stops Harness opening', async () => {
    hoisted.startError = new Error('database is locked');
    await expect(startSpareUsageService(instanceManager)).resolves.toBeUndefined();
  });

  it('stopping with nothing started does nothing', () => {
    expect(() => stopSpareUsageService()).not.toThrow();
  });

  it('is stopped at both places the Plan Queue is stopped at quit, and started right after it in the late start-up list', () => {
    const index = readFileSync(path.join(__dirname, '..', 'index.ts'), 'utf-8');
    const planQueueStops = index.match(/getPlanQueueCoordinator\(\)\.shutdown\(\); \} catch \{[^}]*\}\n\s*try \{ stopSpareUsageService\(\)/g) ?? [];
    expect(index.match(/getPlanQueueCoordinator\(\)\.shutdown\(\)/g)).toHaveLength(2);
    expect(planQueueStops).toHaveLength(2);

    const late = readFileSync(path.join(__dirname, '..', 'app', 'late-runtime-initialization-steps.ts'), 'utf-8');
    const names = [...late.matchAll(/name: '([^']+)'/g)].map((match) => match[1]);
    expect(names.indexOf('Spare usage service')).toBe(names.indexOf('Plan queue coordinator') + 1);
    expect(late).toContain("{ name: 'Spare usage service', fn: () => startSpareUsageService(instanceManager) },");
  });
});

describe('the real wiring', () => {
  async function deps(): Promise<SpareUsageDependencies> {
    await startSpareUsageService(instanceManager);
    return hoisted.services[0].deps;
  }

  it('hands the Plan Queue the change handler, so an edit it finds reaches the service', async () => {
    const wired = await deps();
    expect(wired.planQueue.setChangeHandler).toBe(setSpareTimeChangeHandler);
  });

  it('starts a run through the Plan Queue with the claim table, and refuses with a plain sentence when there is none', async () => {
    const wired = await deps();
    await wired.planQueue.startRun({ identifier: 'ORC-1' } as never);
    expect(hoisted.coordinatorCalls).toHaveLength(1);
    expect(hoisted.coordinatorCalls[0][0]).toBe('start');
    expect(hoisted.coordinatorCalls[0][2]).toMatchObject({ claims: hoisted.claimStore });
    hoisted.claimStore = null;
    await expect(wired.planQueue.startRun({ identifier: 'ORC-2' } as never)).rejects.toThrow('cannot save its spare time claims');
    expect(hoisted.coordinatorCalls).toHaveLength(1);
  });

  it('stops a run through the Plan Queue, and reads its run and job from the Plan Queue\'s own store', async () => {
    const wired = await deps();
    await wired.planQueue.stopRun('run-1', 'Because.');
    expect(hoisted.coordinatorCalls).toEqual([['stop', 'run-1', 'Because.']]);
    expect(wired.planQueue.getRun('run-1')).toEqual({ runId: 'run-1' });
    expect(wired.planQueue.getItem('item-1')).toEqual({ itemId: 'item-1' });
  });

  it('gives only the frozen fields of a ticket record, and nothing when none is held', async () => {
    const wired = await deps();
    hoisted.tickets.set('item-1', { approvedHash: 'h', approvedTitle: 't', teamId: 'tm', projectId: 'p', approvedBrief: 'SECRET', approvedAt: 5 });
    expect(wired.planQueue.ticketRecord('item-1')).toEqual({ approvedHash: 'h', approvedTitle: 't', teamId: 'tm', projectId: 'p' });
    expect(wired.planQueue.ticketRecord('item-2')).toBeUndefined();
  });

  it('reads a ticket live from Linear, and a failed read is noted so Linear is checked again at once', async () => {
    const wired = await deps();
    expect(await wired.linear.readTicket('ORC-1')).toEqual({ kind: 'gone' });
    expect(hoisted.liveReads).toEqual(['ORC-1']);
    wired.linear.noteReadFailure();
    expect(hoisted.failureNotes).toHaveLength(1);
  });

  it('sends due writes through the one sender, and does nothing when there is no outbox table', async () => {
    const wired = await deps();
    await expect(wired.outbox.sendDue()).resolves.toBeUndefined();
    const sendDue = vi.fn(async () => undefined);
    hoisted.sender = { sendDue };
    await wired.outbox.sendDue();
    expect(sendDue).toHaveBeenCalledOnce();
  });

  it('lists only a ticket\'s unsent writes', async () => {
    const wired = await deps();
    expect(wired.outbox.openWrites('lin-1')).toEqual([]);
    hoisted.outboxStore = {
      listForTicket: () => [
        { claimId: 'c1', op: 'move', state: 'pending' }, { claimId: 'c1', op: 'comment', state: 'sending' },
        { claimId: 'c0', op: 'move', state: 'sent' }, { claimId: 'c0', op: 'comment', state: 'dropped' },
      ],
    };
    expect(wired.outbox.openWrites('lin-1')).toEqual([{ claimId: 'c1', op: 'move' }, { claimId: 'c1', op: 'comment' }]);
  });

  it('lists only a ticket\'s writes that were given up on', async () => {
    const wired = await deps();
    hoisted.outboxStore = {
      listForTicket: () => [
        { claimId: 'c1', op: 'move', state: 'dropped', result: 'gave-up' }, { claimId: 'c1', op: 'comment', state: 'dropped', result: 'move-not-made' },
        { claimId: 'c0', op: 'move', state: 'sent', result: 'moved' }, { claimId: 'c0', op: 'comment', state: 'pending', result: null },
      ],
    };
    expect(wired.outbox.gaveUpWrites('lin-1')).toEqual([{ claimId: 'c1', op: 'move' }]);
  });

  it('judges a team\'s provider list, with no team meaning no', async () => {
    const wired = await deps();
    expect(wired.settings.providerAllowed(undefined, 'claude')).toBe(false);
    expect(wired.settings.providerAllowed({ providers: ['claude'] } as never, 'claude')).toBe(true);
    expect(wired.settings.providerAllowed({ providers: ['codex'] } as never, 'claude')).toBe(false);
  });

  it('reads the paid-credits switch from settings', async () => {
    const wired = await deps();
    expect(wired.settings.paidCreditsAllowed()).toBe(false);
    hoisted.settings = { sessionAllowProviderOverage: true };
    expect(wired.settings.paidCreditsAllowed()).toBe(true);
  });

  it('lists only automations tied to an account, to clear up what stage 1 left behind', async () => {
    const wired = await deps();
    hoisted.automations = [{ id: 'plain', action: {} }, { id: 'tied', action: { accountProfileId: 'acc-1' } }, { id: 'blank', action: { accountProfileId: '' } }];
    expect((await wired.automations.listTied()).map((automation) => automation.id)).toEqual(['tied']);
  });

  it('deletes an automation with the page\'s own three steps and its announcement, in order', async () => {
    const wired = await deps();
    await wired.automations.remove('auto-1');
    expect(hoisted.order).toEqual(['store.delete', 'untrack:inst-1', 'deactivate:auto-1', 'announce:deleted']);
  });

  it('stops a leftover automation run through the runner', async () => {
    const wired = await deps();
    expect(wired.automations.stopRun('arun-1', 'Retired.')).toBe(true);
    expect(hoisted.order).toEqual(['stop:arun-1:Retired.']);
  });

  it('checks the same two gates the runner applies, and gives the reason when one is closed', async () => {
    const wired = await deps();
    expect(wired.admission()).toEqual({ allowed: true });
    hoisted.admission = { allowed: false, detail: 'Waiting for running work to finish at the current workload.' };
    expect(wired.admission()).toEqual({ allowed: false, reason: 'Waiting for running work to finish at the current workload.' });
  });

  it('says a session has a first message only when it was created with one', async () => {
    const wired = await deps();
    expect(wired.instances.hasFirstMessage('with-prompt')).toBe(true);
    expect(wired.instances.hasFirstMessage('plain')).toBe(false);
  });
});
