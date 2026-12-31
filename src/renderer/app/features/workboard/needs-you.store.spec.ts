import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NeedsYouStore } from './needs-you.store';
import { InstanceStore } from '../../core/state/instance.store';
import { LoopStore } from '../../core/state/loop.store';
import { AutomationStore } from '../../core/state/automation.store';
import { RepoJobStore } from '../../core/state/repo-job.store';
import { PermissionApprovalsStore } from '../../core/state/permission-approvals.store';
import { BrowserApprovalsStore } from '../../core/state/browser-approvals.store';
import { PlanQueueStore } from '../../core/state/plan-queue.store';
import { PendingRequestStore } from '../../core/state/pending-request.store';
import { LocalAiGuardStore } from '../../core/state/local-ai-guard.store';
import { SideChatStore } from '../../core/state/side-chat.store';
import { MailAttentionStore } from '../../core/state/mail-attention.store';
import { ToolLoopAlertStore } from '../../core/state/tool-loop-alert.store';
import { LoopIpcService } from '../../core/services/ipc/loop-ipc.service';
import { ElectronIpcService } from '../../core/services/ipc/electron-ipc.service';
import { DocReviewStore } from '../doc-review/doc-review.store';
import { MemoryReviewStore } from '../memory-review/memory-review.store';
import type { Instance } from '../../core/state/instance/instance.types';
import type { LoopOutstandingItemPayload, LoopRunSummaryPayload, LoopStatePayload } from '@contracts/schemas/loop';
import type { LoopBanner } from '../../core/state/loop-store.types';
import type { MailAttention } from '../../../../shared/types/mail-watch.types';
import type { AutomationRun } from '../../../../shared/types/automation.types';
import { SinceLastLookedNeedsYouPayloadSchema } from '@contracts/schemas/since-last-looked';
import type { NeedsYouMirrorEntry } from '../../../../shared/types/since-last-looked.types';

type OutstandingReply = Awaited<ReturnType<LoopIpcService['listOutstanding']>>;
const outstandingItem: LoopOutstandingItemPayload = {
  id: 'open-item', loopRunId: 'loop', chatId: 'a', workspaceCwd: '/work/app',
  kind: 'decision-applied', status: 'open', loopStatus: 'paused', firstSeenRound: 1,
  riskClass: null, userResponse: null, recommendedAnswer: null,
  text: 'Use the existing helper', createdAt: 6, updatedAt: 6, resolvedAt: null,
};

describe('NeedsYouStore', () => {
  const instances = signal<Instance[]>([]), selectedInstanceId = signal<string | null>(null);
  const permissions = signal([]), now = signal(Date.now());
  const activeStates = signal(new Map<string, LoopStatePayload>()), banners = signal(new Map<string, LoopBanner | null>());
  const recentRuns = signal<LoopRunSummaryPayload[]>([]);
  const automationRuns = signal<AutomationRun[]>([]);
  const mail = signal<MailAttention>({ faults: [], reviews: 0, reviewsSince: null }), startMail = vi.fn();
  const setAttentionBadge = vi.fn().mockResolvedValue({ success: true });
  const sinceLastLookedSetNeedsYou = vi.fn().mockResolvedValue({ success: true });
  const refreshRecentRuns = vi.fn().mockResolvedValue({ ok: true });
  const listOutstanding = vi.fn().mockResolvedValue({ success: true, data: { items: [] } });
  const refreshRepo = vi.fn().mockResolvedValue(true), refreshMemory = vi.fn().mockResolvedValue(undefined);
  const failure = (status: Instance['status'] = 'failed', lastActivity = 42): Instance => ({
    id: 'a', displayName: 'Fix login', status, lastActivity, workingDirectory: '/work/app', provider: 'claude', parentId: null,
  } as Instance);
  beforeEach(() => {
    vi.useFakeTimers(); vi.setSystemTime(100); localStorage.clear(); vi.clearAllMocks();
    listOutstanding.mockReset().mockResolvedValue({ success: true, data: { items: [] } });
    instances.set([failure()]); selectedInstanceId.set(null); now.set(Date.now());
    activeStates.set(new Map()); banners.set(new Map()); recentRuns.set([]); automationRuns.set([]);
    TestBed.configureTestingModule({ providers: [
      { provide: InstanceStore, useValue: { instances, selectedInstanceId } },
      { provide: LoopStore, useValue: { recentRuns, activeStates, banners, ensureWired: vi.fn(), refreshRecentRuns } },
      { provide: AutomationStore, useValue: { runs: automationRuns, automations: signal([]), refresh: vi.fn().mockResolvedValue(undefined) } },
      { provide: RepoJobStore, useValue: { jobs: signal([]), refresh: refreshRepo } },
      { provide: PermissionApprovalsStore, useValue: { pendingRequests: permissions, now, startPolling: vi.fn() } },
      { provide: BrowserApprovalsStore, useValue: { pendingRequests: signal([]) } },
      { provide: PlanQueueStore, useValue: { needsAnswerItems: signal([]), ensureWired: vi.fn(), load: vi.fn().mockResolvedValue(undefined) } },
      { provide: PendingRequestStore, useValue: { forInstance: () => [] } },
      { provide: LocalAiGuardStore, useValue: { pendingFallbacks: signal([]) } },
      { provide: SideChatStore, useValue: { attentionList: signal([]), initialize: vi.fn().mockResolvedValue(undefined) } },
      { provide: ToolLoopAlertStore, useValue: { liveIds: signal(new Set()), alertFor: () => null } },
      { provide: MailAttentionStore, useValue: { attention: mail, initialize: startMail } },
      { provide: LoopIpcService, useValue: { listOutstanding, onOutstandingChanged: vi.fn(() => vi.fn()) } },
      { provide: ElectronIpcService, useValue: { getApi: () => ({ setAttentionBadge, sinceLastLookedSetNeedsYou }) } },
      { provide: DocReviewStore, useValue: { sessions: signal([]) } },
      { provide: MemoryReviewStore, useValue: { proposals: signal([]), refresh: refreshMemory } },
    ] });
  });
  afterEach(() => { TestBed.resetTestingModule(); vi.useRealTimers(); vi.restoreAllMocks(); });
  it('lists each problem with email until it is put right, and never lets it be marked as seen', () => {
    const store = TestBed.inject(NeedsYouStore);
    store.init();
    expect(startMail).toHaveBeenCalled();
    instances.set([]);
    mail.set({ faults: [{ id: 'connection:work', kind: 'connection-lost', message: 'Work mail needs signing in again.', since: 5 }], reviews: 2, reviewsSince: 9 });
    expect(store.entries().map(entry => entry.title)).toEqual(['2 emails need you to choose where they go', 'Work mail needs signing in again.']);
    store.markSeen('mail-fault:connection:work');
    expect(store.count()).toBe(2);
    mail.set({ faults: [], reviews: 0, reviewsSince: null });
    expect(store.count()).toBe(0);
  });
  it('keeps a hidden sidechat approval grouped under its parent without a standalone runtime card', () => {
    const parent = { kind: 'session' as const, historyThreadId: 'parent-thread', originNodeId: null };
    instances.set([{ ...failure('waiting_for_permission'), metadata: { hideFromProjectRail: true, sideChatId: 'sidechat' } }]);
    TestBed.overrideProvider(SideChatStore, { useValue: { attentionList: () => [{
      parent, parentTitle: 'Parent session', needsAttention: 1, attentionSince: 50, targetChatId: 'sidechat',
    }] } });
    TestBed.overrideProvider(PermissionApprovalsStore, { useValue: { now, pendingRequests: () => [{
      id: 'approval', instanceId: 'a', description: 'Allow tool', createdAt: 50, expiresAt: 200,
    }] } });
    TestBed.overrideProvider(BrowserApprovalsStore, { useValue: { pendingRequests: () => [{
      requestId: 'browser', instanceId: 'a', createdAt: 50, expiresAt: 200,
    }] } });
    const store = TestBed.inject(NeedsYouStore);
    expect(store.workItems()).toEqual([]);
    expect(store.entries()).toEqual([expect.objectContaining({ key: 'sidechat:session:parent-thread', source: 'sidechat' })]);
  });
  it('keeps a hidden sidechat question visible before its parent attention summary refreshes', () => {
    instances.set([{ ...failure('waiting_for_input'), metadata: { hideFromProjectRail: true, sideChatId: 'sidechat' } }]);
    TestBed.overrideProvider(PendingRequestStore, { useValue: { forInstance: () => [{
      kind: 'question', text: 'Pick the file to change', since: 50,
    }] } });
    const store = TestBed.inject(NeedsYouStore);
    // A question card is a question even without a question mark.
    expect(store.entries()).toEqual([expect.objectContaining({
      source: 'session-question', instanceId: 'a', detail: 'Asked you: Pick the file to change',
    })]);
  });
  it('keeps a raw browser approval visible while the hidden sidechat is still processing', () => {
    instances.set([{ ...failure('processing'), metadata: { hideFromProjectRail: true, sideChatId: 'sidechat' } }]);
    TestBed.overrideProvider(BrowserApprovalsStore, { useValue: { pendingRequests: () => [{
      requestId: 'browser', instanceId: 'a', createdAt: 50, expiresAt: 200,
    }] } });
    const store = TestBed.inject(NeedsYouStore);
    expect(store.entries()).toEqual([expect.objectContaining({ source: 'browser-approval', instanceId: 'a' })]);
  });
  it('keeps a new failure version visible until the selected session is selected again', () => {
    selectedInstanceId.set('a');
    const store = TestBed.inject(NeedsYouStore);
    TestBed.flushEffects();
    expect(store.count()).toBe(0);
    instances.set([failure('failed', 43)]);
    TestBed.flushEffects();
    expect(store.count()).toBe(1);
    selectedInstanceId.set(null); TestBed.flushEffects();
    selectedInstanceId.set('a'); TestBed.flushEffects();
    expect(store.count()).toBe(0);
  });
  it('raises a newly failing still-selected session without hiding its answers', () => {
    instances.set([failure('idle')]); selectedInstanceId.set('a');
    const store = TestBed.inject(NeedsYouStore);
    TestBed.flushEffects();
    instances.set([failure('failed', 43)]); TestBed.flushEffects();
    expect(store.count()).toBe(1);
    instances.set([failure('waiting_for_permission', 44)]); TestBed.flushEffects();
    selectedInstanceId.set(null); TestBed.flushEffects();
    selectedInstanceId.set('a'); TestBed.flushEffects();
    expect(store.count()).toBe(1);
    expect(store.answerEntries()).toHaveLength(1);
  });
  it('persists seen checks, re-raises a new failure version, and marks selected sessions seen', () => {
    const store = TestBed.inject(NeedsYouStore);
    expect(store.count()).toBe(1);
    store.markSeen('session:a'); expect(store.count()).toBe(0);
    expect(localStorage.getItem('harness.needs-you.seen.v1')).toContain('session:a');
    // A second store is a fresh reload over the same durable seen map.
    const reloaded = TestBed.runInInjectionContext(() => new NeedsYouStore());
    expect(reloaded.count()).toBe(0);
    instances.set([failure('failed', 43)]); expect(store.count()).toBe(1);
    selectedInstanceId.set('a'); TestBed.flushEffects(); expect(store.count()).toBe(0);
  });
  it('never marks answers seen and preserves the LT-481 snooze baseline until attention rises', () => {
    const store = TestBed.inject(NeedsYouStore);
    store.snooze('session:a'); TestBed.flushEffects(); expect(store.count()).toBe(0);
    // A status update at the same level does not clear the snooze.
    instances.set([failure('error', 43)]); TestBed.flushEffects(); expect(store.count()).toBe(0);
    instances.set([failure('waiting_for_permission', 44)]); TestBed.flushEffects();
    expect(store.count()).toBe(1); expect(store.answerEntries()).toHaveLength(1);
    expect(store.isSnoozed('session:a')).toBe(false);
    store.markSeen('session:a'); expect(store.count()).toBe(1);
  });
  it('says why each session needs you with its full status sentence', () => {
    instances.set([failure('error', 43)]);
    const store = TestBed.inject(NeedsYouStore);
    expect(store.reasonBySession().get('a')).toBe('Problem — the session hit an error');
    instances.set([{ ...failure('processing', 44), pendingApprovalCount: 1 }]);
    expect(store.reasonBySession().get('a')).toBe('Needs your OK — the agent is asking permission to do something');
  });
  it('never lets a snooze hide a question or approval someone is waiting on', () => {
    instances.set([failure('waiting_for_permission', 44)]);
    const store = TestBed.inject(NeedsYouStore);
    expect(store.answerEntries()).toHaveLength(1);
    store.snooze('session:a'); TestBed.flushEffects();
    expect(store.isSnoozed('session:a')).toBe(false); expect(store.snoozedCount()).toBe(0);
    expect(store.count()).toBe(1); expect(store.answerEntries()).toHaveLength(1); expect(store.sessionIds().has('a')).toBe(true);
    store.clearSnoozes(); expect(store.count()).toBe(1);
  });
  it('shows a snoozed session again the moment it starts waiting, before the clean-up effect has run', () => {
    instances.set([failure('processing', 43)]);
    const store = TestBed.inject(NeedsYouStore);
    store.snooze('session:a'); TestBed.flushEffects(); expect(store.isSnoozed('session:a')).toBe(true);
    instances.set([failure('waiting_for_permission', 44)]);
    // No flushEffects: the answer must not wait for the effect that drops the snooze.
    expect(store.answerEntries()).toHaveLength(1); expect(store.count()).toBe(1);
  });
  it('keeps an applied decision counted when its session is seen or the entry is opened', async () => {
    listOutstanding.mockResolvedValueOnce({ success: true, data: { items: [{
      id: 'd', kind: 'decision-applied', status: 'open', firstSeenRound: 1, riskClass: null,
      userResponse: null, text: 'Use the existing helper', chatId: 'a', createdAt: 6, updatedAt: 6,
    }] } });
    const store = TestBed.inject(NeedsYouStore); await store.refreshOutstanding();
    expect(store.count()).toBe(2);
    store.markSeenForInstance('a'); expect(store.count()).toBe(1);
    store.markSeen('loop-decision:d'); store.snooze('loop-decision:d');
    expect(store.count()).toBe(1); expect(store.entries()[0].kind).toBe('applied');
  });
  it('promotes live sign-off and step-failed pauses, while stranded and manual pauses stay uncounted', () => {
    instances.set([]);
    recentRuns.set([{ id: 'l', chatId: 'chat', status: 'paused', initialPrompt: 'Build', iterationPrompt: null,
      workspaceCwd: '/work', totalIterations: 1, totalTokens: 0, totalCostCents: 0, startedAt: 1, endedAt: null, endReason: null }]);
    const store = TestBed.inject(NeedsYouStore); expect(store.count()).toBe(0);
    const state = { id: 'l', chatId: 'chat', status: 'paused' } as LoopStatePayload;
    activeStates.set(new Map([['chat', state]])); expect(store.count()).toBe(0);
    activeStates.set(new Map([['chat', { ...state, lastCompletionOutcome: 'unverifiable' }]]));
    expect(store.pausedForYou().get('l')).toBe('sign-off'); expect(store.entries()[0].kind).toBe('answer');
    banners.set(new Map([['chat', { kind: 'no-progress', loopRunId: 'l', signalId: 'STEP_FAILED', message: 'A step failed', shownAt: 2 }]]));
    expect(store.pausedForYou().get('l')).toBe('step-failed');
    expect(store.workItems()[0].statusLabel).toBe('Paused: a step failed');
  });
  it('says what a loop needs in its own words, not the busy session status or a raw loop label', () => {
    instances.set([failure('processing', 43)]);
    const run = { id: 'l', chatId: 'a', status: 'paused', initialPrompt: 'Build', iterationPrompt: null,
      workspaceCwd: '/work/app', totalIterations: 3, totalTokens: 0, totalCostCents: 0, startedAt: 1, endedAt: null, endReason: null } as LoopRunSummaryPayload;
    recentRuns.set([run]);
    activeStates.set(new Map([['a', { id: 'l', chatId: 'a', status: 'paused', lastCompletionOutcome: 'unverifiable' } as LoopStatePayload]]));
    const store = TestBed.inject(NeedsYouStore);
    expect(store.reasonBySession().get('a')).toBe('Needs your sign-off');
    activeStates.set(new Map());
    recentRuns.set([{ ...run, status: 'needs-human-arbitration', endedAt: 90, endReason: 'disagreement' } as LoopRunSummaryPayload]);
    expect(store.reasonBySession().get('a')).toBe('Your call: the builder and the second model disagree');
  });
  it('names the loop, not the automation, when an automation ran a loop that wants its notes read', () => {
    instances.set([failure('idle', 43)]);
    recentRuns.set([{ id: 'l', chatId: 'a', status: 'completed-needs-review', initialPrompt: 'Build', iterationPrompt: null,
      workspaceCwd: '/work/app', totalIterations: 3, totalTokens: 0, totalCostCents: 0, startedAt: 1, endedAt: 90, endReason: null } as LoopRunSummaryPayload]);
    automationRuns.set([{ id: 'r', automationId: 'auto', status: 'succeeded', trigger: 'scheduled', scheduledAt: 1, startedAt: 1, finishedAt: 90,
      instanceId: null, loopRunId: 'l', error: null, outputSummary: null, outputFullRef: null, idempotencyKey: null, triggerSource: null,
      deliveryMode: 'notify', seenAt: null, createdAt: 1, updatedAt: 90, configSnapshot: null, attempt: 1, maxAttempts: 1 } as AutomationRun]);
    const store = TestBed.inject(NeedsYouStore);
    expect(store.workItems().find((item) => item.loopRunId === 'l')?.primary.kind).toBe('automation-run');
    expect(store.reasonBySession().get('a')).toBe('Ended · see notes');
  });
  it('debounces distinct badge counts and initializes the global sources once', async () => {
    const store = TestBed.inject(NeedsYouStore); store.init(); store.init();
    TestBed.flushEffects(); await vi.advanceTimersByTimeAsync(500);
    expect(setAttentionBadge).toHaveBeenCalledExactlyOnceWith(1);
    instances.set([{ ...failure(), contextUsage: { used: 1, total: 100, percentage: 1 } }]);
    TestBed.flushEffects(); await vi.advanceTimersByTimeAsync(500);
    expect(setAttentionBadge).toHaveBeenCalledTimes(1);
    expect(refreshRecentRuns).toHaveBeenCalledTimes(1);
    expect(listOutstanding).toHaveBeenCalledWith({ status: 'open', limit: 500 });
    window.dispatchEvent(new Event('focus')); await Promise.resolve();
    expect(refreshRepo).toHaveBeenCalledTimes(2); expect(refreshMemory).toHaveBeenCalledTimes(2);
  });

  /** Runs the effects and lets the badge's debounce pass. */
  async function debounce(): Promise<void> {
    TestBed.flushEffects();
    await vi.advanceTimersByTimeAsync(500);
  }

  const lastSent = () => sinceLastLookedSetNeedsYou.mock.lastCall?.[0] as NeedsYouMirrorEntry[];

  it('sends the entries with the number, in the same debounce', async () => {
    TestBed.inject(NeedsYouStore);
    TestBed.flushEffects(); await vi.advanceTimersByTimeAsync(499);
    expect(setAttentionBadge).not.toHaveBeenCalled();
    expect(sinceLastLookedSetNeedsYou).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    expect(setAttentionBadge).toHaveBeenCalledExactlyOnceWith(1);
    expect(sinceLastLookedSetNeedsYou).toHaveBeenCalledTimes(1);
    // Only the fields main takes: no route and no version.
    expect(lastSent()).toStrictEqual([{
      key: 'session:a', source: 'session', kind: 'check', title: 'Fix login', detail: expect.any(String),
      instanceId: 'a', sessionIds: undefined, since: 42,
    }]);
  });

  it('sends at most 200 entries, each cut to the lengths main accepts', async () => {
    const long = 'x'.repeat(2_500);
    instances.set(Array.from({ length: 205 }, (_, index) => ({ ...failure('failed'), id: `${long}${index}`, displayName: long })));
    // A pending question is what fills `detail` with the agent's own words.
    TestBed.overrideProvider(PendingRequestStore, { useValue: { forInstance: () => [{ kind: 'question', text: long, since: 50 }] } });
    const store = TestBed.inject(NeedsYouStore);
    await debounce();

    expect(store.count()).toBe(205);
    expect(setAttentionBadge).toHaveBeenCalledExactlyOnceWith(205);
    expect(lastSent()).toHaveLength(200);
    expect(lastSent()[0].title).toHaveLength(500);
    expect(lastSent()[0].detail).toHaveLength(2_000);
    expect(SinceLastLookedNeedsYouPayloadSchema.safeParse({ entries: lastSent() }).success).toBe(true);
  });

  it('entries change with the count unchanged: sent again', async () => {
    TestBed.inject(NeedsYouStore);
    await debounce();
    instances.set([{ ...failure(), displayName: 'Fix logout' }]);
    await debounce();

    expect(sinceLastLookedSetNeedsYou).toHaveBeenCalledTimes(2);
    expect(lastSent().map((sent) => sent.title)).toEqual(['Fix logout']);
  });

  it('same content recomputed: timer not restarted, nothing sent, also when only since moved', async () => {
    const store = TestBed.inject(NeedsYouStore);
    TestBed.flushEffects(); await vi.advanceTimersByTimeAsync(400);
    instances.set([failure('failed', 43)]);
    TestBed.flushEffects(); await vi.advanceTimersByTimeAsync(100);

    expect(store.entries()[0].since).toBe(43);
    expect(sinceLastLookedSetNeedsYou).toHaveBeenCalledTimes(1);
    expect(setAttentionBadge).toHaveBeenCalledTimes(1);

    instances.set([failure('failed', 44)]);
    await debounce();

    expect(store.entries()[0].since).toBe(44);
    expect(sinceLastLookedSetNeedsYou).toHaveBeenCalledTimes(1);
    expect(setAttentionBadge).toHaveBeenCalledTimes(1);
  });

  it('sends a sidechat entry with the ids of its sessions', async () => {
    const parent = { kind: 'session' as const, historyThreadId: 'parent-thread', originNodeId: null };
    const runtime = (id: string, sideChatId: string) => ({ ...failure('idle'), id, metadata: { hideFromProjectRail: true, sideChatId } });
    instances.set([runtime('one', 'sidechat'), runtime('other', 'another-sidechat'), runtime('two', 'sidechat')]);
    TestBed.overrideProvider(SideChatStore, { useValue: { attentionList: () => [{
      parent, parentTitle: 'Parent session', needsAttention: 1, attentionSince: 50, targetChatId: 'sidechat',
    }] } });
    TestBed.inject(NeedsYouStore);
    await debounce();

    expect(lastSent()).toEqual([expect.objectContaining({ source: 'sidechat', sessionIds: ['one', 'two'] })]);

    instances.set(Array.from({ length: 25 }, (_, index) => runtime(`run-${index}`, 'sidechat')));
    await debounce();

    expect(lastSent()[0].sessionIds).toHaveLength(20);
    expect(SinceLastLookedNeedsYouPayloadSchema.safeParse({ entries: lastSent() }).success).toBe(true);
  });

  it('looks through the sessions once for the list it sends, however many sidechats need you', async () => {
    let sessionReads = 0, attentionReads = 0;
    const sessions = Array.from({ length: 48 }, (_, index) => ({
      ...failure('idle'), id: `run-${index}`,
      get metadata() { sessionReads++; return { hideFromProjectRail: true, sideChatId: `sidechat-${index % 8}` }; },
    }));
    const attention = signal<unknown[]>([]);
    const needing = (count: number) => Array.from({ length: count }, (_, index) => ({
      parent: { kind: 'session', historyThreadId: `parent-${index}`, originNodeId: null },
      parentTitle: `Parent ${index}`, needsAttention: 1, attentionSince: 50 + index,
      get targetChatId() { attentionReads++; return `sidechat-${index}`; },
    }));
    TestBed.overrideProvider(SideChatStore, { useValue: { attentionList: attention } });
    TestBed.inject(NeedsYouStore);
    const readsFor = async (count: number) => {
      sessionReads = attentionReads = 0;
      // A new session list, as on every update of any session.
      instances.set([...sessions]); attention.set(needing(count));
      await debounce();
      expect(lastSent()).toHaveLength(count);
      return { sessionReads, attentionReads };
    };

    const one = await readsFor(1), eight = await readsFor(8);

    expect(lastSent()[7]).toMatchObject({ key: 'sidechat:session:parent-7', sessionIds: [7, 15, 23, 31, 39, 47].map((id) => `run-${id}`) });
    expect(eight).toEqual({ sessionReads: one.sessionReads, attentionReads: one.attentionReads * 8 });
  });

  it('a change past the 200 sent: the number is sent, the same list is not sent again', async () => {
    const failed = (index: number) => ({ ...failure('failed', 1_000 - index), id: `session-${index}` });
    instances.set(Array.from({ length: 200 }, (_, index) => failed(index)));
    TestBed.inject(NeedsYouStore);
    await debounce();
    // Older than every other check, so it sorts last and the first 200 stay as they were.
    instances.set(Array.from({ length: 201 }, (_, index) => failed(index)));
    await debounce();

    expect(setAttentionBadge.mock.calls).toEqual([[200], [201]]);
    expect(sinceLastLookedSetNeedsYou).toHaveBeenCalledTimes(1);
  });

  it('a change undone within the debounce: nothing sent', async () => {
    instances.set([]);
    TestBed.inject(NeedsYouStore);
    await debounce();
    instances.set([failure()]);
    TestBed.flushEffects(); await vi.advanceTimersByTimeAsync(100);
    instances.set([]);
    await debounce();

    expect(sinceLastLookedSetNeedsYou).toHaveBeenCalledExactlyOnceWith([]);
  });

  it.each(['rejection', 'unsuccessful reply'])('ignores a list main could not take (%s), and offers it again at the next send', async mode => {
    if (mode === 'rejection') sinceLastLookedSetNeedsYou.mockRejectedValueOnce(new Error('No handler'));
    else sinceLastLookedSetNeedsYou.mockResolvedValueOnce({ success: false, error: { message: 'Handler failed' } });
    TestBed.inject(NeedsYouStore);
    await debounce();
    expect(sinceLastLookedSetNeedsYou).toHaveBeenCalledTimes(1);

    instances.set([]);
    TestBed.flushEffects(); await vi.advanceTimersByTimeAsync(100);
    instances.set([failure()]);
    await debounce();

    expect(sinceLastLookedSetNeedsYou).toHaveBeenCalledTimes(2);
    expect(lastSent().map((sent) => sent.key)).toEqual(['session:a']);
  });

  it.each(['rejection', 'unsuccessful reply'])('a late failure of an older send (%s) leaves the newer list counted as sent', async mode => {
    let failOlder!: () => void;
    sinceLastLookedSetNeedsYou.mockImplementationOnce(() => new Promise((resolve, reject) => {
      failOlder = mode === 'rejection' ? () => reject(new Error('No handler')) : () => resolve({ success: false });
    }));
    TestBed.inject(NeedsYouStore);
    await debounce();
    instances.set([{ ...failure(), displayName: 'Fix logout' }]);
    await debounce();
    failOlder();
    await vi.advanceTimersByTimeAsync(0);

    // A change undone within the debounce reruns the send timer with the newer list unchanged.
    instances.set([]);
    TestBed.flushEffects(); await vi.advanceTimersByTimeAsync(100);
    instances.set([{ ...failure(), displayName: 'Fix logout' }]);
    await debounce();

    expect(sinceLastLookedSetNeedsYou).toHaveBeenCalledTimes(2);
    expect(lastSent().map((sent) => sent.title)).toEqual(['Fix logout']);
  });

  it('reports failed outstanding refreshes once per episode while retaining entries and count', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = TestBed.inject(NeedsYouStore);
    listOutstanding.mockResolvedValueOnce({ success: true, data: { items: [outstandingItem] } });
    await store.refreshOutstanding();
    expect(store.count()).toBe(2);
    expect(warn).not.toHaveBeenCalled();

    listOutstanding.mockResolvedValueOnce({ success: false, error: { message: 'Internal response details' } });
    await store.refreshOutstanding();
    listOutstanding.mockRejectedValueOnce(new Error('Internal transport details'));
    await store.refreshOutstanding();
    expect(store.outstanding()).toEqual([outstandingItem]);
    expect(store.count()).toBe(2);
    expect(warn).toHaveBeenCalledExactlyOnceWith('Unable to refresh open loop items. Keeping the last successful list.');

    await store.refreshOutstanding();
    expect(store.outstanding()).toEqual([]);
    expect(store.count()).toBe(1);
    listOutstanding.mockRejectedValueOnce(new Error('Internal transport details'));
    await store.refreshOutstanding();
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenLastCalledWith('Unable to refresh open loop items. Keeping the last successful list.');
  });

  it.each(['rejection', 'unsuccessful reply'])('ignores an older %s after a newer successful refresh', async mode => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = TestBed.inject(NeedsYouStore);
    let finish!: (value: OutstandingReply) => void;
    let fail!: (error: Error) => void;
    listOutstanding.mockImplementationOnce(() => new Promise<OutstandingReply>((resolve, reject) => { finish = resolve; fail = reject; }));
    const older = store.refreshOutstanding();
    listOutstanding.mockResolvedValueOnce({ success: true, data: { items: [outstandingItem] } });
    await store.refreshOutstanding();
    if (mode === 'rejection') fail(new Error('Obsolete transport details'));
    else finish({ success: false, error: { message: 'Obsolete response details' } });
    await older;
    expect(store.outstanding()).toEqual([outstandingItem]);
    expect(warn).not.toHaveBeenCalled();
    listOutstanding.mockRejectedValueOnce(new Error('Current transport details'));
    await store.refreshOutstanding();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('does not let an older success clear a current failure episode or replace retained entries', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = TestBed.inject(NeedsYouStore);
    listOutstanding.mockResolvedValueOnce({ success: true, data: { items: [outstandingItem] } });
    await store.refreshOutstanding();
    let finish!: (value: OutstandingReply) => void;
    listOutstanding.mockImplementationOnce(() => new Promise<OutstandingReply>(resolve => { finish = resolve; }));
    const older = store.refreshOutstanding();
    listOutstanding.mockRejectedValueOnce(new Error('Current transport details'));
    await store.refreshOutstanding();
    finish({ success: true, data: { items: [] } });
    await older;
    listOutstanding.mockRejectedValueOnce(new Error('Repeated transport details'));
    await store.refreshOutstanding();
    expect(store.outstanding()).toEqual([outstandingItem]);
    expect(store.count()).toBe(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
