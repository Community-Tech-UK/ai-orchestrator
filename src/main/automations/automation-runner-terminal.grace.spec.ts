import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import type { Automation, AutomationRun } from '../../shared/types/automation.types';
import type { InstanceManager } from '../instance/instance-manager';
import type { AutomationStore } from './automation-store';
import { AutomationRunner } from './automation-runner';
import { handleTerminalRun, notifyAutomationInGrace, type AutomationTerminalRunHost } from './automation-runner-terminal';
import { resetAutomationEventsForTesting } from './automation-events';

const notify = vi.hoisted(() => vi.fn());
vi.mock('../notifications/notification-service', () => ({ getNotificationService: () => ({ notify }) }));
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/grace-notice-test' } }));
vi.mock('../plugins/hook-emitter', () => ({ emitPluginHook: vi.fn() }));
vi.mock('./automation-runner-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./automation-runner-helpers')>()),
  deliverRunSummaryToChannel: async () => undefined,
}));

const failedRun = { id: 'run-1', automationId: 'job-1', status: 'failed', error: 'boom', attempt: 1, maxAttempts: 1 } as unknown as AutomationRun;
const inGrace = (name = 'Build worker') => ({ id: 'job-1', name, trigger: { kind: 'schedule' }, failureGraceStartedAt: 5, consecutiveFailures: 5 }) as unknown as Automation;

function host(outcome: ReturnType<AutomationTerminalRunHost['store']['recordRunOutcome']>): AutomationTerminalRunHost {
  return {
    events: { emitRunChanged: vi.fn(), emitRunTerminal: vi.fn(), emitScheduleDeactivated: vi.fn(), emitChanged: vi.fn() },
    store: { markDeliveryStarted: vi.fn(() => true), recordRunOutcome: vi.fn(() => outcome), delete: vi.fn(async () => ({ runningInstanceIds: [] })) },
    retryScheduler: null, now: () => 1, isOneTimeRun: () => false, notifyAutoDisabled: vi.fn(), notifyInGrace: vi.fn(),
    emitAutomationState: vi.fn(), untrackInstances: vi.fn(), promotePendingIfAny: async () => undefined, baseRetryDelayMs: 1,
  } as unknown as AutomationTerminalRunHost;
}

describe('the notice when a repeating job starts its grace period', () => {
  beforeEach(() => { notify.mockClear(); });

  it('says what will happen, under the breaker notice\'s kind and fingerprint so the later switch-off folds into it', () => {
    notifyAutomationInGrace(inGrace());
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      kind: 'automation-breaker',
      title: 'A scheduled job keeps failing',
      body: 'Build worker has failed 5 times in a row. Harness will keep trying it, at most once a day, for up to 14 more days '
        + 'and then switch it off. It goes back to its own timing the first time a run works.',
      urgency: 'normal',
      fingerprintFields: { automationId: 'job-1' },
    });
  });

  it('does not speak of a schedule for a job that an email starts', () => {
    notifyAutomationInGrace({ ...inGrace(), trigger: { kind: 'mail', watchId: 'rule-1' } });
    const { title, body } = notify.mock.calls[0][0] as { title: string; body: string };
    expect(title).toBe('A job keeps failing');
    expect(body).toBe('Build worker has failed 5 times in a row. It still starts as usual, and Harness will switch it off if it keeps failing for 14 more days.');
  });

  it('is sent once, on the failure that enters grace, and the page is told at once', () => {
    const entering = host({ automation: inGrace(), autoDisabled: false, enteredGrace: true });
    handleTerminalRun(entering, failedRun);
    expect(entering.notifyInGrace).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'job-1', name: 'Build worker' }));
    expect(entering.notifyAutoDisabled).not.toHaveBeenCalled();
    expect(entering.emitAutomationState).toHaveBeenCalledWith('job-1');
    expect(entering.events.emitScheduleDeactivated).not.toHaveBeenCalled();

    // A later failure while already in grace re-arms the timer but sends nothing.
    const later = host({ automation: inGrace(), autoDisabled: false, enteredGrace: false });
    handleTerminalRun(later, failedRun);
    expect(later.notifyInGrace).not.toHaveBeenCalled();
    expect(later.emitAutomationState).toHaveBeenCalledWith('job-1');
  });

  it('keeps today\'s notice for the real switch-off, and none for a first or second failure', () => {
    const off = host({ automation: { id: 'job-1', name: 'x', failureGraceStartedAt: null, consecutiveFailures: 6 } as unknown as Automation, autoDisabled: true, enteredGrace: false });
    handleTerminalRun(off, failedRun);
    expect(off.notifyAutoDisabled).toHaveBeenCalledTimes(1);
    expect(off.notifyInGrace).not.toHaveBeenCalled();

    const early = host({ automation: { id: 'job-1', name: 'x', failureGraceStartedAt: null, consecutiveFailures: 2 } as unknown as Automation, autoDisabled: false, enteredGrace: false });
    handleTerminalRun(early, failedRun);
    expect(early.notifyInGrace).not.toHaveBeenCalled();
    expect(early.notifyAutoDisabled).not.toHaveBeenCalled();
  });
});

describe('a failure given up on by the concurrency rule also starts grace through the runner', () => {
  const store = {
    get: vi.fn(), recordRunOutcome: vi.fn(), listPendingRuns: vi.fn(() => []), failRunningRuns: vi.fn(() => []),
    listRunningLoopLinkedRuns: vi.fn(() => []),
  } as unknown as AutomationStore;
  beforeEach(() => { notify.mockClear(); resetAutomationEventsForTesting(); vi.clearAllMocks(); });

  it('sends the grace notice once and publishes the job so the page line and timer update', async () => {
    vi.mocked(store.get).mockResolvedValue(inGrace());
    vi.mocked(store.recordRunOutcome).mockReturnValue({ automation: inGrace(), autoDisabled: false, enteredGrace: true });
    const runner = new AutomationRunner(store, undefined, () => 2_000, vi.fn());
    runner.initialize(Object.assign(new EventEmitter(), { createInstance: vi.fn() }) as unknown as InstanceManager);

    runner.recordGiveUpOutcome(failedRun);
    await Promise.resolve();

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'A scheduled job keeps failing' }));
    expect(store.get).toHaveBeenCalledWith('job-1');
  });
});
