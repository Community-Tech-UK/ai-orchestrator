import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanQueueCapabilityService } from './plan-queue-capability-service';
import { DEFAULT_PLAN_QUEUE_CONFIG, PlanQueueControlArgsSchema } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { CHECKER_PUT_BACK, noteCheckerStartFailed } from './plan-queue-checker-health';
import { newPlanQueueItem } from './plan-queue-state';
import { PlanQueueStore } from './plan-queue-store';
import { createPlanQueueToolDefinitions } from '../mcp/plan-queue-tools';
import { PlanQueueCoordinator } from './plan-queue-coordinator';
import { PLAN_QUEUE_EVIDENCE_EVENT_LIMIT } from './plan-queue-run-evidence';
import { createPlanQueueToolOperations } from './plan-queue-tool-operations';
import { LIVETEST_CHILD_OWNER_KEY, _resetLivetestChildServiceForTesting, initializeLivetestChildService } from './plan-queue-livetest-child';
import { readLinkedPlanQueueFolders } from './plan-queue-saved-folders';

const saved = vi.hoisted(() => ({ folders: [] as string[], links: [] as { folder: string }[] }));
const questionsDestination = vi.hoisted(() => ({ value: 'queue-page' }));
// The caller's running scheduled run, when it is one; `start` reads its job's time zone.
const scheduledRunFor = vi.hoisted(() => vi.fn((_instanceId: string): unknown => null));
vi.mock('../automations', () => ({ getAutomationStore: () => ({ getRunByInstance: scheduledRunFor }) }));
vi.mock('../core/config/settings-manager', () => ({
  // The run summary's account-rules line reads these; none are set here. `planQueueFolders` is James's saved folder list.
  getSettingsManager: () => ({
    get: () => questionsDestination.value,
    getAll: () => ({ planQueueAccountRules: { never: [], last: [] }, providerAccountProfiles: [], copilotAccountProfiles: [], planQueueFolders: saved.folders, planQueueLinearFolderLinks: saved.links }),
  }),
}));

const emptyRun = (workspaceCwd: string) => ({ run: { id: 'run', parentInstanceId: 'caller', kind: 'plans' as const,
  workspaceCwd, status: 'running' as const, config: DEFAULT_PLAN_QUEUE_CONFIG.plans,
  workerProvider: 'claude', relaxedSettings: [], startedAt: 1, endedAt: null, items: [] },
excluded: [], routingSetAside: [], accountNotes: [], checklistSetAside: false });
beforeEach(() => { vi.spyOn(PlanQueueCoordinator.prototype, 'capabilities', 'get').mockReturnValue({ summaries: () => [] } as unknown as PlanQueueCapabilityService);
  // The callers here are ordinary sessions, which a press of Go with your recommendations doesn't limit.
  vi.spyOn(PlanQueueCoordinator.prototype, 'setAside', 'get').mockReturnValue({ agents: { clearTicketFreeMark: () => undefined, folderOf: () => undefined },
    scope: { prepareStart: () => null, assertRun: () => undefined } } as unknown as PlanQueueCoordinator['setAside']); });

describe('Plan Queue tool operation adoption routing', () => {
  it.each([
    ['queue-page', 'wait on the Plan Queue page', 'arrive as a message'],
    ['parent-chat', 'arrive as a message', 'wait on the Plan Queue page'],
  ])('tells the starting agent where questions go when the destination is %s', async (destination, said, notSaid) => {
    questionsDestination.value = destination;
    const coordinator = new PlanQueueCoordinator();
    vi.spyOn(coordinator, 'startRun').mockResolvedValue({ run: { id: 'dest-run', parentInstanceId: 'caller', kind: 'plans',
      workspaceCwd: '/repo', status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans,
      workerProvider: 'claude', relaxedSettings: [], startedAt: 1, endedAt: null,
      items: [{ id: 'item', runId: 'dest-run', sourceRef: '/repo/a_plan.md', state: 'queued', round: 0, erroredRounds: 0, branchName: null, worktreePath: null,
        baseCommit: null, checkpointCommit: null, landedCommit: null, workerInstanceId: null, verifierInstanceId: null, question: null, answer: null,
        parkReason: null, detail: null, verdict: null, createdAt: 1, updatedAt: 1 }] },
    excluded: [], routingSetAside: [], accountNotes: [], checklistSetAside: false });
    const result = await createPlanQueueToolOperations(() => coordinator).start('caller', { kind: 'plans' }) as { message: string };
    expect(result.message).toContain(said);
    expect(result.message).not.toContain(notSaid);
    questionsDestination.value = 'queue-page';
  });

  it('maps the requested batch size into the new run configuration', async () => {
    const coordinator = new PlanQueueCoordinator();
    const startRun = vi.spyOn(coordinator, 'startRun').mockResolvedValue({ run: { id: 'batch-run', parentInstanceId: 'caller', kind: 'plans',
      workspaceCwd: '/repo', status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans,
      workerProvider: 'claude', relaxedSettings: [], startedAt: 1, endedAt: null, items: [] },
    excluded: [], routingSetAside: [], accountNotes: [], checklistSetAside: false });
    await createPlanQueueToolOperations(() => coordinator).start('caller', { kind: 'plans', check_batch_size: 3 });
    expect(startRun).toHaveBeenCalledWith(expect.objectContaining({
      parentInstanceId: 'caller', config: expect.objectContaining({ checkBatchSize: 3 }),
    }));
  });

  it('maps keep_on_this_mac into the new run configuration, and leaves it out when not asked', async () => {
    const coordinator = new PlanQueueCoordinator();
    const startRun = vi.spyOn(coordinator, 'startRun').mockResolvedValue({ run: { id: 'mac-run', parentInstanceId: 'caller', kind: 'plans',
      workspaceCwd: '/repo', status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans,
      workerProvider: 'claude', relaxedSettings: [], startedAt: 1, endedAt: null, items: [] },
    excluded: [], routingSetAside: [], accountNotes: [], checklistSetAside: false });
    const operations = createPlanQueueToolOperations(() => coordinator);
    await operations.start('caller', { kind: 'plans', keep_on_this_mac: true });
    await operations.start('caller', { kind: 'plans' });
    expect(startRun.mock.calls[0]![0].config).toEqual({ keepOnThisMac: true });
    expect(startRun.mock.calls[1]![0].config).toEqual({});
  });

  describe('window_ends_at', () => {
    const livetestRun = { run: { id: 'night', parentInstanceId: 'caller', kind: 'livetests', workspaceCwd: '/repo', status: 'running',
      config: DEFAULT_PLAN_QUEUE_CONFIG.livetests, workerProvider: 'claude', relaxedSettings: [], startedAt: 1, endedAt: null, items: [] },
    excluded: [], routingSetAside: [], accountNotes: [], checklistSetAside: false };

    afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); scheduledRunFor.mockReset(); });

    /** A `livetests` start at 09:00 UTC on 8 December 2026 with the app's clock in London; gives the end time stored. */
    const storedEndsAt = async (windowEndsAt: string): Promise<number | undefined> => {
      vi.stubEnv('TZ', 'Europe/London');
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.UTC(2026, 11, 8, 9, 0));
      const coordinator = new PlanQueueCoordinator();
      const startRun = vi.spyOn(coordinator, 'startRun').mockResolvedValue(livetestRun as never);
      await createPlanQueueToolOperations(() => coordinator).start('caller', { kind: 'livetests', window_ends_at: windowEndsAt });
      return startRun.mock.calls[0]![0].config?.scheduledWindow?.endsAt;
    };

    it.each([
      // 05:30 on 9 December in Auckland (UTC+13) is 16:30 UTC on the 8th.
      ['ahead of', 'Pacific/Auckland', Date.UTC(2026, 11, 8, 16, 30)],
      // 05:30 on 8 December in New York (UTC-5) is 10:30 UTC that day.
      ['behind', 'America/New_York', Date.UTC(2026, 11, 8, 10, 30)],
    ])('reads the time in the calling scheduled job\'s zone when it is %s the app\'s', async (_side, timezone, expected) => {
      scheduledRunFor.mockReturnValue({ configSnapshot: { schedule: { type: 'cron', expression: '0 22 * * *', timezone } } });
      expect(await storedEndsAt('05:30')).toBe(expected);
      expect(scheduledRunFor).toHaveBeenCalledWith('caller');
    });

    it.each([
      ['is not a scheduled job', null],
      ['is a scheduled job with no zone', { configSnapshot: { schedule: { type: 'oneTime', runAt: 1 } } }],
      ['is a scheduled run with no saved settings', { configSnapshot: null }],
    ])('reads the time on the app\'s own clock when the caller %s', async (_name, run) => {
      scheduledRunFor.mockReturnValue(run);
      expect(await storedEndsAt('05:30')).toBe(Date.UTC(2026, 11, 9, 5, 30));
    });

    it('turns the local time into the next such moment and passes it as the run window, for a livetests run', async () => {
      const coordinator = new PlanQueueCoordinator();
      const startRun = vi.spyOn(coordinator, 'startRun').mockResolvedValue(livetestRun as never);
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 11, 8, 21, 0, 0));
      await createPlanQueueToolOperations(() => coordinator).start('caller', { kind: 'livetests', window_ends_at: '01:30' });
      expect(startRun.mock.calls[0]![0].config).toEqual({ scheduledWindow: { endsAt: new Date(2026, 11, 9, 1, 30, 0).getTime() } });
    });

    it('is refused for a plans run, before anything starts', async () => {
      const coordinator = new PlanQueueCoordinator();
      const startRun = vi.spyOn(coordinator, 'startRun');
      await expect(createPlanQueueToolOperations(() => coordinator).start('caller', { kind: 'plans', window_ends_at: '01:30' }))
        .rejects.toThrow('window_ends_at is only for livetests runs.');
      expect(startRun).not.toHaveBeenCalled();
    });

    it('names the files a nightly run left out, by count and the first five names', async () => {
      const coordinator = new PlanQueueCoordinator();
      vi.spyOn(coordinator, 'startRun').mockResolvedValue({ ...livetestRun,
        leftOut: Array.from({ length: 6 }, (_, index) => ({ path: `/repo/docs/plans/f${index}_livetest.md`, reason: 'x' })) } as never);
      const result = await createPlanQueueToolOperations(() => coordinator).start('caller', { kind: 'livetests', window_ends_at: '01:30' }) as { message: string };
      expect(result.message).toContain('6 live-check files were left out');
      expect(result.message).toContain('f4_livetest.md and 1 more');
      expect(result.message).toContain('No file was left to run.');
      expect(result.message).not.toContain('No matching documents were found.');
    });
  });

  it('adds a compact Queue health summary to the overview status, in the same words as the page, but not to one run\'s status', async () => {
    const coordinator = new PlanQueueCoordinator();
    const NOTHING = { count: 0, of: 0, share: null };
    vi.spyOn(coordinator, 'listRunDtos').mockReturnValue([]);
    vi.spyOn(coordinator, 'getAlerts').mockReturnValue([]);
    vi.spyOn(coordinator, 'getQueueHealth').mockReturnValue({
      windowDays: 14, since: 0, attemptsLanded: { count: 7, of: 10, share: 0.7 }, documentsLanded: NOTHING, passesNotLanded: NOTHING, firstCheckPassed: NOTHING,
      freeSlotToStart: { count: 0, medianMs: null }, checkTime: { count: 0, medianMs: null },
      landingTime: { count: 0, medianMs: null, syncMs: null, mergeCheckMs: null, commitCheckMs: null, publishMs: null },
      waiting: { waitingMs: 0, workingMs: 0, share: null }, setAsideRounds: { items: 0, rounds: 0 }, timedOutChecks: { count: 0, of: 0, share: null }, setAsideNow: 0, repeatFailingTests: [], lateFindings: { critical: 0, high: 0, medium: 0, low: 0 },
    });
    const overview = createPlanQueueToolOperations(() => coordinator).status('caller') as { queueHealth: Record<string, string> };
    expect(overview.queueHealth).toMatchObject({ heading: 'Queue health, last 14 days', 'Attempts that land': '70% (7 of 10 finished attempts)', 'Time to land': 'Nothing measured yet' });
    expect(JSON.stringify(overview.queueHealth).length).toBeLessThan(1500);
    vi.spyOn(coordinator, 'getRunDto').mockReturnValue({ id: 'run', parentInstanceId: 'caller', kind: 'plans', workspaceCwd: '/repo', status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans,
      workerProvider: 'claude', relaxedSettings: [], startedAt: 1, endedAt: null, items: [] });
    expect(createPlanQueueToolOperations(() => coordinator).status('caller', 'run')).not.toHaveProperty('queueHealth');
    expect(overview.queueHealth).not.toHaveProperty('notice');
    const quiet = coordinator.getQueueHealth();
    vi.mocked(coordinator.getQueueHealth).mockReturnValue({ ...quiet, testMachine: { label: 'the PC', ranThere: NOTHING, movedToMac: NOTHING, iphone: NOTHING, unreachable: true } });
    const moved = createPlanQueueToolOperations(() => coordinator).status('caller') as { queueHealth: Record<string, string> };
    expect(moved.queueHealth['notice']).toContain("the PC can't be reached");
  });

  it('stops a Set aside agent being ticket-free before status returns a run of Linear tickets, and for no other run or caller', () => {
    const coordinator = new PlanQueueCoordinator();
    const clearTicketFreeMark = vi.fn();
    vi.spyOn(PlanQueueCoordinator.prototype, 'setAside', 'get').mockReturnValue({ agents: { clearTicketFreeMark } } as never);
    const run = (kind: 'plans' | 'tickets', config = DEFAULT_PLAN_QUEUE_CONFIG.plans) => ({ id: kind, parentInstanceId: 'caller', kind, workspaceCwd: '/repo', status: 'running' as const, config,
      workerProvider: 'claude', relaxedSettings: [], startedAt: 1, endedAt: null, items: [] });
    const getRunDto = vi.spyOn(coordinator, 'getRunDto');
    vi.spyOn(coordinator, 'listRunDtos').mockReturnValue([run('plans')]);
    vi.spyOn(coordinator, 'getAlerts').mockReturnValue([]);
    const NOTHING = { count: 0, of: 0, share: null };
    vi.spyOn(coordinator, 'getQueueHealth').mockReturnValue({
      windowDays: 14, since: 0, attemptsLanded: NOTHING, documentsLanded: NOTHING, passesNotLanded: NOTHING, firstCheckPassed: NOTHING,
      freeSlotToStart: { count: 0, medianMs: null }, checkTime: { count: 0, medianMs: null },
      landingTime: { count: 0, medianMs: null, syncMs: null, mergeCheckMs: null, commitCheckMs: null, publishMs: null },
      waiting: { waitingMs: 0, workingMs: 0, share: null }, setAsideRounds: { items: 0, rounds: 0 }, timedOutChecks: { count: 0, of: 0, share: null }, setAsideNow: 0, repeatFailingTests: [], lateFindings: { critical: 0, high: 0, medium: 0, low: 0 },
    });
    const operations = createPlanQueueToolOperations(() => coordinator);

    getRunDto.mockReturnValue(run('plans'));
    operations.status('agent', 'plans');
    expect(clearTicketFreeMark).not.toHaveBeenCalled();

    getRunDto.mockReturnValue(run('tickets'));
    operations.status('agent', 'tickets');
    expect(clearTicketFreeMark).toHaveBeenCalledWith('agent');

    // A repair run made from a run of tickets is a run of plans that keeps the ticket run's Linear setting.
    clearTicketFreeMark.mockClear();
    getRunDto.mockReturnValue(run('plans', { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, linear: { projects: [], previewLoadedAt: 1, tickets: [] } }));
    operations.status('agent', 'plans');
    expect(clearTicketFreeMark).toHaveBeenCalledWith('agent');

    clearTicketFreeMark.mockClear();
    vi.mocked(coordinator.listRunDtos).mockReturnValue([run('plans'), run('tickets')]);
    operations.status('agent');
    expect(clearTicketFreeMark).toHaveBeenCalledWith('agent');
  });

  it('leaves the session-list stage out of plan_queue_status, which is already very large', () => {
    const coordinator = new PlanQueueCoordinator();
    const item = { id: 'item', runId: 'run', sourceRef: '/repo/a_plan.md', state: 'verifying' as const, round: 0, erroredRounds: 0,
      branchName: null, worktreePath: null, baseCommit: null, checkpointCommit: null, landedCommit: null, workerInstanceId: null,
      verifierInstanceId: null, question: null, answer: null, parkReason: null, detail: 'Running checks', verdict: null,
      stage: { name: 'checks' as const, startedAt: 1 }, createdAt: 1, updatedAt: 1 };
    vi.spyOn(coordinator, 'getRunDto').mockReturnValue({ id: 'run', parentInstanceId: 'caller', kind: 'plans', workspaceCwd: '/repo', status: 'running',
      config: DEFAULT_PLAN_QUEUE_CONFIG.plans, workerProvider: 'claude', relaxedSettings: [], startedAt: 1, endedAt: null, items: [item] });
    const status = createPlanQueueToolOperations(() => coordinator).status('caller', 'run') as { items: object[] };
    expect(status.items[0]).toMatchObject({ itemId: 'item', state: 'verifying' });
    expect(JSON.stringify(status)).not.toContain('"stage"');
  });

  it('adds evidence to one run\'s status only when asked, and refuses it for the overview', () => {
    const coordinator = new PlanQueueCoordinator();
    vi.spyOn(coordinator, 'getRunDto').mockReturnValue({ id: 'run', parentInstanceId: 'caller', kind: 'plans', workspaceCwd: '/repo', status: 'completed',
      config: DEFAULT_PLAN_QUEUE_CONFIG.plans, workerProvider: 'claude', relaxedSettings: [], startedAt: 1, endedAt: 2, items: [], checks: { runs: 1, jobs: 3 } });
    const listRunEvents = vi.spyOn(coordinator, 'listRunEvents').mockReturnValue([]);
    const listVerdictEvidence = vi.spyOn(coordinator, 'listVerdictEvidence').mockReturnValue(new Map());
    const ops = createPlanQueueToolOperations(() => coordinator);
    expect(ops.status('caller', 'run')).not.toHaveProperty('evidence');
    expect(listRunEvents).not.toHaveBeenCalled();
    expect(listVerdictEvidence).not.toHaveBeenCalled();
    expect(ops.status('caller', 'run', true)).toMatchObject({ runId: 'run', evidence: { onPage: { checks: '1 test run covered 3 jobs' }, timeline: [] } });
    expect(listRunEvents).toHaveBeenCalledWith('run', PLAN_QUEUE_EVIDENCE_EVENT_LIMIT + 1);
    expect(listVerdictEvidence).toHaveBeenCalledWith('run');
    expect(() => ops.status('caller', undefined, true)).toThrow('evidence needs run_id');
  });

  it('carries the evidence flag from the tool call through validation to the reply', async () => {
    const coordinator = new PlanQueueCoordinator();
    vi.spyOn(coordinator, 'getRunDto').mockReturnValue({ id: 'run', parentInstanceId: 'caller', kind: 'plans', workspaceCwd: '/repo', status: 'completed',
      config: DEFAULT_PLAN_QUEUE_CONFIG.plans, workerProvider: 'claude', relaxedSettings: [], startedAt: 1, endedAt: 2, items: [] });
    vi.spyOn(coordinator, 'listRunEvents').mockReturnValue([]);
    vi.spyOn(coordinator, 'listVerdictEvidence').mockReturnValue(new Map());
    const tools = createPlanQueueToolDefinitions({ instanceId: 'caller', planQueueTools: createPlanQueueToolOperations(() => coordinator) });
    const status = tools.find(tool => tool.name === 'plan_queue_status')!;
    await expect(status.handler({ run_id: 'run', evidence: true })).resolves.toHaveProperty('evidence');
    await expect(status.handler({ run_id: 'run' })).resolves.not.toHaveProperty('evidence');
    await expect(status.handler({ evidence: true })).rejects.toThrow('evidence needs run_id');
  });

  it('maps adopt to a run action and keeps authenticated caller identity', async () => {
    const coordinator = new PlanQueueCoordinator();
    const control = vi.spyOn(coordinator, 'control').mockResolvedValue();
    const ops = createPlanQueueToolOperations(() => coordinator);
    await ops.control('authenticated-session', { action: 'adopt', run_id: 'stranded-run' });
    expect(control).toHaveBeenCalledWith({ action: 'adopt', runId: 'stranded-run' }, 'authenticated-session');
    await expect(ops.control('authenticated-session', { action: 'adopt', item_id: 'item' })).rejects.toThrow('adopt needs run_id');
    expect(control).toHaveBeenCalledTimes(1);
  });
  it('explains how to resume without adopting when documents are already owned', async () => {
    const coordinator = new PlanQueueCoordinator();
    vi.spyOn(coordinator, 'startRun').mockResolvedValue({ run: { id: 'new-run', parentInstanceId: 'caller', kind: 'plans',
      workspaceCwd: '/repo', status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans,
      workerProvider: 'claude', relaxedSettings: [], startedAt: 1, endedAt: null, items: [] }, excluded: ['/repo/owned_plan.md'], routingSetAside: [], accountNotes: [], checklistSetAside: false });
    const result = await createPlanQueueToolOperations(() => coordinator).start('caller', { kind: 'plans' }) as { message: string };
    expect(result).toMatchObject({ excluded: ['/repo/owned_plan.md'], message: expect.stringContaining('Use resume for a paused run or resume-item for a parked job') });
    expect(result.message).not.toContain('saved Plan Queue choice');
  });
  it('says when James\'s saved checklist for the folder was used instead of the gates the caller passed', async () => {
    const coordinator = new PlanQueueCoordinator();
    const startRun = vi.spyOn(coordinator, 'startRun').mockResolvedValue({ run: { id: 'new-run', parentInstanceId: 'caller', kind: 'plans',
      workspaceCwd: '/repo', status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans,
      workerProvider: 'claude', relaxedSettings: [], startedAt: 1, endedAt: null, items: [] }, excluded: [], routingSetAside: [], accountNotes: [], checklistSetAside: true });
    const result = await createPlanQueueToolOperations(() => coordinator).start('caller', {
      kind: 'plans', verifier_gates: ['echo hi'], post_merge_gate: ['echo bye'],
    }) as { message: string };
    expect(startRun).toHaveBeenCalledWith(expect.objectContaining({ config: expect.objectContaining({ verifierGates: ['echo hi'], postMergeGate: ['echo bye'] }) }));
    expect(result.message).toContain('James\'s saved checklist for this folder was used instead of the verifier_gates and post_merge_gate you passed.');
  });
  it('passes ranked worker choices through and says when James\'s saved lists were used instead', async () => {
    const coordinator = new PlanQueueCoordinator();
    const startRun = vi.spyOn(coordinator, 'startRun').mockResolvedValue({ run: { id: 'new-run', parentInstanceId: 'caller', kind: 'plans',
      workspaceCwd: '/repo', status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans,
      workerProvider: 'claude', relaxedSettings: [], startedAt: 1, endedAt: null, items: [] }, excluded: [], routingSetAside: ['workers', 'checkers'], accountNotes: [], checklistSetAside: false });
    const result = await createPlanQueueToolOperations(() => coordinator).start('caller', {
      kind: 'plans', workers: [{ provider: 'codex', model: 'gpt-6.1-sol' }, { provider: 'claude', account_ids: ['max-a'] }],
    }) as { message: string };
    expect(startRun).toHaveBeenCalledWith(expect.objectContaining({
      routing: { workers: [{ provider: 'codex', model: 'gpt-6.1-sol' }, { provider: 'claude', accountProfileIds: ['max-a'] }] },
    }));
    expect(result.message).toContain('James\'s saved Plan Queue choice for workers and checkers was used instead of the one you passed.');
  });
});


it('maps nested snake_case routing and preserves authenticated identity', async () => {
  const coordinator = new PlanQueueCoordinator();
  const control = vi.spyOn(coordinator, 'control').mockResolvedValue();
  await createPlanQueueToolOperations(() => coordinator).control('parent', {
    action: 'set-routing', run_id: 'run', routing: { workers: [{ provider: 'codex', account_ids: ['account'] }], verifiers: [{ provider: 'claude' }] }, move_in_progress: true,
  });
  expect(control).toHaveBeenCalledWith({ action: 'set-routing', runId: 'run', routing: { workers: [{ provider: 'codex', accountProfileIds: ['account'] }], verifiers: [{ provider: 'claude' }] }, moveInProgress: true }, 'parent');
});

it('keeps the authenticated caller for request and approved handover routes', async () => {
  const coordinator = new PlanQueueCoordinator();
  const control = vi.spyOn(coordinator, 'control').mockResolvedValue();
  const ops = createPlanQueueToolOperations(() => coordinator);
  await ops.control('requester', { action: 'request-handover', run_id: 'run' });
  await ops.control('owner', { action: 'handover', run_id: 'run', target_instance_id: 'requester' });
  expect(control.mock.calls).toEqual([
    [{ action: 'request-handover', runId: 'run' }, 'requester'],
    [{ action: 'handover', runId: 'run', targetInstanceId: 'requester' }, 'owner'],
  ]);
});

it('passes a step-up choice through start and set-routing, and names it when James\'s saved one won', async () => {
  const coordinator = new PlanQueueCoordinator();
  const startRun = vi.spyOn(coordinator, 'startRun').mockResolvedValue({ run: { id: 'new-run', parentInstanceId: 'caller', kind: 'plans',
    workspaceCwd: '/repo', status: 'running', config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, routing: { workers: [{ provider: 'claude', model: 'haiku' }], verifiers: [], stepUp: { provider: 'claude', model: 'opus' } } },
    workerProvider: 'claude', relaxedSettings: [], startedAt: 1, endedAt: null,
    items: [{ id: 'item', runId: 'new-run', sourceRef: '/repo/a_plan.md', state: 'fixing', round: 0, erroredRounds: 0, branchName: 'queue/a', worktreePath: null,
      baseCommit: null, checkpointCommit: null, landedCommit: null, workerInstanceId: null, verifierInstanceId: null, question: null, answer: null,
      parkReason: null, detail: null, verdict: null, steppedUpAt: Date.UTC(2026, 9, 27), createdAt: 1, updatedAt: 1 }] },
  excluded: [], routingSetAside: ['workers', 'step-up'], accountNotes: [], checklistSetAside: false });
  const ops = createPlanQueueToolOperations(() => coordinator);
  const result = await ops.start('caller', { kind: 'plans', step_up: { provider: 'codex', account_ids: ['pro'] } }) as {
    message: string; routing: { stepUp: string }; items: { handedToStepUpAt?: string }[];
  };
  expect(startRun).toHaveBeenCalledWith(expect.objectContaining({ routing: { stepUp: { provider: 'codex', accountProfileIds: ['pro'] } } }));
  expect(result.message).toContain('James\'s saved Plan Queue choice for workers and the step-up worker was used instead of the one you passed.');
  expect(result.routing.stepUp).toBe('claude / opus');
  expect(result.items[0].handedToStepUpAt).toBe('2026-10-27T00:00:00.000Z');

  const control = vi.spyOn(coordinator, 'control').mockResolvedValue();
  await ops.control('parent', { action: 'set-routing', run_id: 'run', routing: { workers: [], verifiers: [], step_up: { provider: 'claude', model: 'opus' } } });
  expect(control).toHaveBeenCalledWith({ action: 'set-routing', runId: 'run', routing: { workers: [], verifiers: [], stepUp: { provider: 'claude', model: 'opus' } } }, 'parent');
});

it('carries a per-run thinking level through start and set-routing and reads it back in the run summary', async () => {
  const coordinator = new PlanQueueCoordinator();
  const routing = { workers: [{ provider: 'claude', model: 'sonnet', reasoningEffort: 'low' as const }], verifiers: [],
    stepUp: { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'high' as const } };
  vi.spyOn(coordinator, 'startRun').mockResolvedValue({ run: { id: 'ab-run', parentInstanceId: 'caller', kind: 'plans',
    workspaceCwd: '/repo', status: 'running', config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, routing },
    workerProvider: 'claude', relaxedSettings: [], startedAt: 1, endedAt: null, items: [] },
  excluded: [], routingSetAside: [], accountNotes: [], checklistSetAside: false });
  const ops = createPlanQueueToolOperations(() => coordinator);
  const started = await ops.start('caller', { kind: 'plans', workers: [{ provider: 'claude', model: 'sonnet', effort: 'low' }] }) as {
    routing: { workers: string; stepUp: string };
  };
  expect(started.routing.workers).toBe('claude / sonnet (thinking: low)');
  expect(started.routing.stepUp).toBe('claude / claude-opus-5-5 (thinking: high)');

  const control = vi.spyOn(coordinator, 'control').mockResolvedValue();
  await ops.control('parent', { action: 'set-routing', run_id: 'ab-run', routing: {
    workers: [{ provider: 'claude', model: 'sonnet', effort: 'low' }, { provider: 'claude', effort: null }], verifiers: [],
    step_up: { provider: 'claude', model: 'claude-opus-5-5', effort: 'high' } } });
  expect(control).toHaveBeenCalledWith({ action: 'set-routing', runId: 'ab-run', routing: {
    workers: [{ provider: 'claude', model: 'sonnet', reasoningEffort: 'low' }, { provider: 'claude', reasoningEffort: null }], verifiers: [],
    stepUp: { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'high' } } }, 'parent');
});

describe('plan_queue_start workspace (step 6.4)', () => {
  const folders: string[] = [];
  afterEach(() => { saved.folders = []; saved.links = []; for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });
  const project = (): string => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'pq-workspace-')));
    folders.push(folder);
    execFileSync('git', ['init', '-q'], { cwd: folder });
    return folder;
  };

  it('refuses a folder that is not on the saved list, in plain words, and starts nothing', async () => {
    const coordinator = new PlanQueueCoordinator();
    const startRun = vi.spyOn(coordinator, 'startRun');
    saved.folders = ['/work/shop'];
    await expect(createPlanQueueToolOperations(() => coordinator).start('caller', { kind: 'plans', workspace: '/work/elsewhere' }))
      .rejects.toThrow(/\/work\/elsewhere is not on James's Plan Queue folder list.*James can add it on the Plan Queue page.*\$AIO_MCP settings set planQueueFolders/);
    expect(startRun).not.toHaveBeenCalled();
  });

  it('refuses every folder while the list is empty', async () => {
    const coordinator = new PlanQueueCoordinator();
    const startRun = vi.spyOn(coordinator, 'startRun');
    await expect(createPlanQueueToolOperations(() => coordinator).start('caller', { kind: 'plans', workspace: project() })).rejects.toThrow(/not on James's Plan Queue folder list/);
    expect(startRun).not.toHaveBeenCalled();
  });

  it('starts the run in a listed project folder', async () => {
    const coordinator = new PlanQueueCoordinator();
    const folder = project();
    saved.folders = [folder];
    const startRun = vi.spyOn(coordinator, 'startRun').mockResolvedValue(emptyRun(folder));
    await createPlanQueueToolOperations(() => coordinator).start('caller', { kind: 'plans', workspace: folder });
    expect(startRun).toHaveBeenCalledWith(expect.objectContaining({ parentInstanceId: 'caller', workspaceCwd: folder }));
  });

  it('starts the run in a folder that is linked to a Linear project but not on the folder list, copying nothing between the two settings', async () => {
    const coordinator = new PlanQueueCoordinator();
    const folder = project();
    saved.links = [{ folder }];
    const startRun = vi.spyOn(coordinator, 'startRun').mockResolvedValue(emptyRun(folder));
    await createPlanQueueToolOperations(() => coordinator).start('caller', { kind: 'plans', workspace: folder });
    expect(startRun).toHaveBeenCalledWith(expect.objectContaining({ parentInstanceId: 'caller', workspaceCwd: folder }));
    // The mocked settings have no way to write, so a copy into either list would have thrown; both are as they were.
    expect(saved.folders).toEqual([]);
    expect(saved.links).toEqual([{ folder }]);
  });

  it('still refuses a folder that is on neither list, even when other folders are listed and linked', async () => {
    const coordinator = new PlanQueueCoordinator();
    const startRun = vi.spyOn(coordinator, 'startRun');
    saved.folders = ['/work/shop'];
    saved.links = [{ folder: '/work/blog' }];
    await expect(createPlanQueueToolOperations(() => coordinator).start('caller', { kind: 'plans', workspace: project() }))
      .rejects.toThrow(/is not on James's Plan Queue folder list/);
    expect(startRun).not.toHaveBeenCalled();
  });

  it('refuses a linked folder that has stopped being the top folder of a project', async () => {
    const coordinator = new PlanQueueCoordinator();
    const startRun = vi.spyOn(coordinator, 'startRun');
    const folder = project();
    saved.links = [{ folder: join(folder, 'packages') }];
    mkdirSync(join(folder, 'packages'));
    await expect(createPlanQueueToolOperations(() => coordinator).start('caller', { kind: 'plans', workspace: join(folder, 'packages') }))
      .rejects.toThrow(/is a folder inside the project at/);
    expect(startRun).not.toHaveBeenCalled();
  });

  it('reads the two settings apart: a listed folder is not a link, and a link is not a listed folder', () => {
    saved.folders = ['/work/listed'];
    saved.links = [{ folder: '/work/linked' }];
    expect(readLinkedPlanQueueFolders()).toEqual(['/work/linked']);
    expect(saved.folders).toEqual(['/work/listed']);
  });

  it('still starts in the session\'s own folder when no workspace is named, whatever is on the list', async () => {
    const coordinator = new PlanQueueCoordinator();
    const startRun = vi.spyOn(coordinator, 'startRun').mockResolvedValue(emptyRun('/repo'));
    await createPlanQueueToolOperations(() => coordinator).start('caller', { kind: 'plans' });
    expect(startRun.mock.calls[0]?.[0]).not.toHaveProperty('workspaceCwd');
  });
});

describe('Plan Queue tool operations: live-test children', () => {
  afterEach(() => _resetLivetestChildServiceForTesting());

  const hostWith = (child: boolean) => ({
    instances: {
      getInstance: (id: string) => (id === 'child' && child ? { id, status: 'idle' as const, outputBuffer: [], metadata: { [LIVETEST_CHILD_OWNER_KEY]: 'worker' } } : undefined),
      getAllInstances: () => [], createInstance: vi.fn(), sendInput: vi.fn(), terminateInstance: vi.fn(),
    },
    getRun: () => null, isProviderExcluded: () => false, resolveWorker: () => ({ error: 'No worker computers in this test.' }),
  });

  it('treats a live-test child as queue-spawned (no queue controls), but never an ordinary session', () => {
    const coordinator = new PlanQueueCoordinator();
    vi.spyOn(coordinator, 'isInitialized').mockReturnValue(true);
    vi.spyOn(coordinator, 'isQueueInstance').mockReturnValue(false);
    const ops = createPlanQueueToolOperations(() => coordinator);
    initializeLivetestChildService(hostWith(true));
    expect(ops.isQueueInstance('child')).toBe(true);
    expect(ops.isQueueInstance('someone-else')).toBe(false);
  });

  it('refuses the child tools, plainly, before the Plan Queue has started', () => {
    const ops = createPlanQueueToolOperations(() => new PlanQueueCoordinator());
    expect(() => ops.livetestChildRead('worker', { child_id: 'c' })).toThrow('Plan Queue has not started');
  });

  it('answers the child tools through the service for the authenticated caller', async () => {
    initializeLivetestChildService(hostWith(false));
    const ops = createPlanQueueToolOperations(() => new PlanQueueCoordinator());
    await expect(ops.livetestChildStart('worker', { provider: 'codex', task: 'x' })).rejects.toThrow('Only a Plan Queue live-test worker or checker');
    await expect(ops.livetestChildRemove('worker', { child_id: 'c' })).rejects.toThrow('Only a Plan Queue live-test worker or checker');
  });
});

describe('Plan Queue tool operations: put-checker-back', () => {
  const run = { id: 'run', parentInstanceId: 'chat', parentHistoryThreadId: null, kind: 'plans' as const, workspaceCwd: '/repo', status: 'running' as const,
    config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null, workerProvider: null, workerModel: null, startedAt: 1, endedAt: null };

  /** A queue whose reviewer `antigravity` has been left out by two failed starts, with its notice written on one job. */
  function leftOut() {
    const db = new Database(':memory:') as unknown as SqliteDriver;
    runLoopMigrations(db);
    const store = new PlanQueueStore(db);
    store.upsertRun(run);
    store.upsertItem(newPlanQueueItem('item', 'run', '/repo/a_plan.md', 1, { state: 'verifying' }));
    const host = { store, history: store.history, getItem: (id: string) => store.getItem(id)!, notifyParent: vi.fn() };
    noteCheckerStartFailed(host, run, 'item', 'antigravity');
    noteCheckerStartFailed(host, run, 'item', 'antigravity');
    const coordinator = new PlanQueueCoordinator();
    vi.spyOn(coordinator, 'store', 'get').mockReturnValue(store);
    const control = vi.spyOn(coordinator, 'control');
    const putBackEvents = () => db.prepare('SELECT detail_head AS detail FROM plan_queue_item_events WHERE reason = ?').all<{ detail: string }>(CHECKER_PUT_BACK);
    return { coordinator, store, control, putBackEvents };
  }

  it('puts the reviewer back, says so in a plain sentence, and records one event', async () => {
    const { coordinator, store, control, putBackEvents } = leftOut();
    vi.spyOn(coordinator, 'isQueueInstance').mockReturnValue(false);
    const result = await createPlanQueueToolOperations(() => coordinator).control('some-chat', { action: 'put-checker-back', provider: 'Antigravity' });
    expect(result).toEqual({ done: true, message: 'The Antigravity reviewer is back in use in the Plan Queue.' });
    expect(store.checkerHealth.isOut('antigravity', Date.now())).toBe(false);
    expect(putBackEvents()).toHaveLength(1);
    expect(control).not.toHaveBeenCalled();
  });

  it('says there was nothing to put back for a reviewer that was not left out', async () => {
    const { coordinator, putBackEvents } = leftOut();
    vi.spyOn(coordinator, 'isQueueInstance').mockReturnValue(false);
    const result = await createPlanQueueToolOperations(() => coordinator).control('some-chat', { action: 'put-checker-back', provider: 'cursor' });
    expect(result).toEqual({ done: true, message: 'The Cursor reviewer was not left out, so there was nothing to put back.' });
    expect(putBackEvents()).toHaveLength(0);
  });

  it('is refused from a session the queue started, and changes nothing', async () => {
    const { coordinator, store, putBackEvents } = leftOut();
    vi.spyOn(coordinator, 'isQueueInstance').mockReturnValue(true);
    await expect(createPlanQueueToolOperations(() => coordinator).control('queue-checker', { action: 'put-checker-back', provider: 'antigravity' }))
      .rejects.toThrow('cannot put a reviewer back');
    expect(store.checkerHealth.isOut('antigravity', Date.now())).toBe(true);
    expect(putBackEvents()).toHaveLength(0);
  });

  it('takes a provider and nothing else', () => {
    expect(PlanQueueControlArgsSchema.parse({ action: 'put-checker-back', provider: ' antigravity ' })).toEqual({ action: 'put-checker-back', provider: 'antigravity' });
    expect(() => PlanQueueControlArgsSchema.parse({ action: 'put-checker-back' })).toThrow();
    expect(() => PlanQueueControlArgsSchema.parse({ action: 'put-checker-back', provider: 'antigravity', run_id: 'run' })).toThrow();
  });
});
