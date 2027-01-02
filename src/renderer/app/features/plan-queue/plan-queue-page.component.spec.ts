import { signal, ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanQueueHealth, PlanQueueItemDto, PlanQueueRouting, PlanQueueRunDto } from '@contracts/schemas/plan-queue';
import { CopilotAccountIpcService } from '../../core/services/ipc/copilot-account-ipc.service';
import { PlanQueueIpcService } from '../../core/services/ipc/plan-queue-ipc.service';
import { ProviderAccountIpcService } from '../../core/services/ipc/provider-account-ipc.service';
import { HistoryStore } from '../../core/state/history.store';
import { InstanceStore } from '../../core/state/instance.store';
import { PlanQueueStore } from '../../core/state/plan-queue.store';
import { PlanQueueSetAsideStore } from '../../core/state/plan-queue-set-aside.store';
import { SettingsStore } from '../../core/state/settings.store';
import { SpareTimeStore } from '../../core/state/spare-time.store';
import { By } from '@angular/platform-browser';
import { PlanQueueStartFormComponent } from './components/plan-queue-start-form.component';
import { PlanQueuePageComponent } from './plan-queue-page.component';
import { followed, followedJob, progressOf } from './plan-queue-set-aside.test-helpers';

const specDirectory = dirname(fileURLToPath(import.meta.url));
const componentsDirectory = resolve(specDirectory, './components');

/** Every template/style this page transitively renders, keyed by filename. */
const resources = new Map<string, string>();
for (const dir of [specDirectory, componentsDirectory]) {
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.html') || name.endsWith('.scss')) {
      resources.set(name, readFileSync(resolve(dir, name), 'utf8'));
    }
  }
}

await resolveComponentResources((url) => {
  for (const [name, content] of resources) {
    if (url.endsWith(name)) return Promise.resolve(content);
  }
  if (url.endsWith('.html') || url.endsWith('.scss')) return Promise.resolve('');
  return Promise.reject(new Error(`Unexpected resource: ${url}`));
});

function makeRun(overrides: Partial<PlanQueueRunDto> = {}): PlanQueueRunDto {
  return {
    id: 'run-1',
    parentInstanceId: 'inst-1',
    kind: 'plans',
    workspaceCwd: '/repo',
    status: 'running',
    config: {
      workerSlots: 3,
      verificationSlots: 2,
      maxRounds: 3,
      maxLoadAverage: 30,
      postMergeGate: [],
      verifierGates: [],
      relaxSettings: false,
    },
    workerProvider: 'claude',
    relaxedSettings: [],
    startedAt: 1,
    endedAt: null,
    items: [],
    ...overrides,
  };
}

const NEEDS_ANSWER_ITEM: PlanQueueItemDto = {
  id: 'item-1',
  runId: 'run-x',
  sourceRef: 'docs/plans/a_plan.md',
  state: 'needs-answer',
  round: 1,
  erroredRounds: 0,
  branchName: null,
  worktreePath: null,
  baseCommit: null,
  checkpointCommit: null,
  landedCommit: null,
  workerInstanceId: null,
  verifierInstanceId: null,
  question: { question: 'Pick one', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] },
  answer: null,
  parkReason: null,
  detail: null,
  verdict: null,
  createdAt: 1,
  updatedAt: 1,
};

const NOT_SET_UP = {
  state: 'not-set-up', usable: false, reason: null, connectorId: null, connectorName: null, userName: null,
  workspaceName: null, checkedAt: null, connectorProblem: null, unreachableCause: null, retryAt: null,
};

const PARKED_ITEM: PlanQueueItemDto = {
  ...NEEDS_ANSWER_ITEM,
  id: 'item-parked',
  state: 'parked',
  round: 3,
  erroredRounds: 1,
  branchName: 'plan-queue/a-plan',
  question: null,
  parkReason: 'round-limit',
};

describe('PlanQueuePageComponent', () => {
  let fixture: ComponentFixture<PlanQueuePageComponent>;
  let store: {
    allRuns: ReturnType<typeof signal<PlanQueueRunDto[]>>;
    reconcilerAlerts: ReturnType<typeof signal<unknown[]>>;
    isLoading: ReturnType<typeof signal<boolean>>;
    lastError: ReturnType<typeof signal<string | null>>;
    lastErrorNeedsCheckerSetting: ReturnType<typeof signal<boolean>>;
    retryProgress: ReturnType<typeof signal<{ done: number; total: number; stopping: boolean } | null>>;
    retryLandings: ReturnType<typeof vi.fn>;
    stopRetrying: ReturnType<typeof vi.fn>;
    needsAnswerItems: ReturnType<typeof signal<unknown[]>>;
    questionGroups: ReturnType<typeof signal<unknown[]>>;
    parkedItems: ReturnType<typeof signal<unknown[]>>;
    needJamesReal: ReturnType<typeof signal<unknown[]>>;
    policyGatedCount: ReturnType<typeof signal<number>>;
    queueHealth: ReturnType<typeof signal<PlanQueueHealth | null>>;
    ensureWired: ReturnType<typeof vi.fn>;
    load: ReturnType<typeof vi.fn>;
    refreshAlerts: ReturnType<typeof vi.fn>;
    startRun: ReturnType<typeof vi.fn>;
    answer: ReturnType<typeof vi.fn>;
    control: ReturnType<typeof vi.fn>;
    diffstat: ReturnType<typeof vi.fn>;
  };
  let settings: ReturnType<typeof signal<{ planQueueRouting: PlanQueueRouting; providersExcludedFromAutomation: string[] }>>;
  let providerAccounts: ReturnType<typeof vi.fn>;
  let setSelectedInstance: ReturnType<typeof vi.fn>;
  let rootInstances: ReturnType<typeof signal<Record<string, unknown>[]>>;
  let instances: ReturnType<typeof signal<Record<string, unknown>[]>>;
  let ipcControl: ReturnType<typeof vi.fn>;
  let history: { entries: ReturnType<typeof signal<Record<string, unknown>[]>>; error: ReturnType<typeof signal<string | null>>; loadHistory: ReturnType<typeof vi.fn>; restoreEntry: ReturnType<typeof vi.fn> };
  const setInstanceMessages = vi.fn(), setInstanceRestoreMode = vi.fn();
  let setAsideIpc: Record<'setAsideList' | 'startSetAsideAgent' | 'setAsideStop' | 'setAsideCheckAgain' | 'onSetAsideChanged', ReturnType<typeof vi.fn>>;

  function clickTab(label: string): void {
    const tab = Array.from(fixture.nativeElement.querySelectorAll('[role="tab"]') as NodeListOf<HTMLButtonElement>)
      .find(button => button.textContent?.trim() === label)!;
    tab.click(); fixture.detectChanges();
  }

  beforeEach(async () => {
    settings = signal({ planQueueRouting: { workers: [], verifiers: [] }, providersExcludedFromAutomation: [] });
    providerAccounts = vi.fn().mockResolvedValue({ profiles: [], pools: {} });
    rootInstances = signal<Record<string, unknown>[]>([
      { id: 'inst-1', displayName: 'Root session', provider: 'claude', workingDirectory: '/repo-a' },
    ]);
    instances = signal<Record<string, unknown>[]>([]);
    history = { entries: signal<Record<string, unknown>[]>([]), error: signal<string | null>(null), loadHistory: vi.fn().mockResolvedValue(undefined), restoreEntry: vi.fn() };
    setInstanceMessages.mockClear(); setInstanceRestoreMode.mockClear();
    ipcControl = vi.fn().mockResolvedValue({ success: true, data: null });
    setAsideIpc = { setAsideList: vi.fn().mockResolvedValue({ success: true, data: { projects: [] } }), startSetAsideAgent: vi.fn().mockResolvedValue({ success: true, data: { projects: [] } }),
      setAsideStop: vi.fn().mockResolvedValue({ success: true, data: null }), setAsideCheckAgain: vi.fn().mockResolvedValue({ success: true, data: null }), onSetAsideChanged: vi.fn(() => () => undefined) };
    store = {
      allRuns: signal([]),
      reconcilerAlerts: signal([]),
      isLoading: signal(false),
      lastError: signal(null),
      lastErrorNeedsCheckerSetting: signal(false),
      retryProgress: signal<{ done: number; total: number; stopping: boolean } | null>(null),
      retryLandings: vi.fn().mockResolvedValue(undefined),
      stopRetrying: vi.fn(),
      needsAnswerItems: signal([]),
      questionGroups: signal([]),
      parkedItems: signal([]),
      needJamesReal: signal([]),
      policyGatedCount: signal(0),
      queueHealth: signal<PlanQueueHealth | null>(null),
      ensureWired: vi.fn(),
      load: vi.fn().mockResolvedValue(undefined),
      refreshAlerts: vi.fn().mockResolvedValue(undefined),
      startRun: vi.fn().mockResolvedValue({ success: true, data: { run: makeRun(), excluded: [] } }),
      answer: vi.fn().mockResolvedValue(undefined),
      control: vi.fn().mockResolvedValue(undefined),
      diffstat: vi.fn().mockResolvedValue(''),
    };
    setSelectedInstance = vi.fn();

    await TestBed.configureTestingModule({
      imports: [PlanQueuePageComponent],
      providers: [
        provideRouter([{ path: 'plan-queue', children: [] }]),
        { provide: PlanQueueStore, useValue: store },
        { provide: PlanQueueIpcService, useValue: { ...setAsideIpc, control: ipcControl, linearList: vi.fn().mockResolvedValue({ success: true, data: { connectors: [], connection: NOT_SET_UP } }), linearLinks: vi.fn().mockResolvedValue({ success: true, data: { links: [] } }), linearProjects: vi.fn().mockResolvedValue({ success: true, data: { teams: [] } }), linearTeamChoices: vi.fn().mockResolvedValue({ success: true, data: { teams: [], providers: [], routingProviders: [] } }), linearTeamsCheck: vi.fn().mockResolvedValue({ success: true, data: { checkedAt: 1, teams: [] } }), preview: vi.fn().mockResolvedValue({ success: true, data: { found: 1, hiddenCopies: 0, hiddenCountComplete: true } }) } },
        {
          provide: SettingsStore,
          useValue: {
            settings,
            error: signal(null),
            clearError: vi.fn(),
            set: vi.fn().mockResolvedValue(undefined),
          },
        },
        { provide: SpareTimeStore, useValue: { list: signal(null), isLoading: signal(false), error: signal(null), ensureLoaded: vi.fn(), load: vi.fn() } },
        { provide: ProviderAccountIpcService, useValue: { list: providerAccounts } },
        { provide: CopilotAccountIpcService, useValue: { list: vi.fn().mockResolvedValue([]) } },
        {
          provide: InstanceStore,
          useValue: { rootInstances, instances, setSelectedInstance, setInstanceMessages, setInstanceRestoreMode },
        },
        { provide: HistoryStore, useValue: history },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(PlanQueuePageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
  });

  it('wires the store and loads on init', () => {
    expect(store.ensureWired).toHaveBeenCalledTimes(1);
    expect(store.load).toHaveBeenCalledTimes(1);
  });

  it('opens Now, hides empty alerts, and switches to Setup with the keyboard', () => {
    const tabs = Array.from(fixture.nativeElement.querySelectorAll('[role="tab"]')) as HTMLButtonElement[];
    expect(tabs.map(tab => tab.textContent?.trim())).toEqual(['Now', 'Set aside', 'Setup']);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(fixture.nativeElement.querySelector('.pq-section-alerts')).toBeNull();
    tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    fixture.detectChanges();
    expect(tabs[2].getAttribute('aria-selected')).toBe('true');
    expect(fixture.nativeElement.querySelector('app-plan-queue-account-rules-panel')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('app-plan-queue-folder-checklists-panel')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.pq-section-start')).toBeNull();
  });

  it('maps root instances into parent session options for the start form', () => {
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Root session (claude)');
    expect(text).toContain('/repo-a');
  });

  it('keeps hidden sidechat runtimes out of both start and handover session choices', () => {
    const sidechat = { id: 'sidechat', displayName: 'Sidechat runtime', provider: 'claude',
      workingDirectory: '/repo-a', status: 'idle', parentId: null,
      metadata: { hideFromProjectRail: true, sideChatId: 'chat' } };
    rootInstances.update(current => [sidechat, ...current]);
    instances.set([sidechat, { id: 'inst-2', displayName: 'Other session', provider: 'codex',
      workingDirectory: '/repo-a', status: 'idle', parentId: null }]);
    fixture.detectChanges();

    expect(fixture.componentInstance['parentSessions']().map(session => session.id)).toEqual(['inst-1']);
    expect(fixture.componentInstance['runSessions']().map(session => session.id)).toEqual(['inst-2']);
    const select = fixture.nativeElement.querySelector('app-plan-queue-start-form select') as HTMLSelectElement;
    expect(Array.from(select.options).map(option => option.value)).not.toContain('sidechat');
  });

  it('starts a run via the store when the start form emits', async () => {
    const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
    select.value = 'inst-1';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();

    (fixture.nativeElement.querySelector('button[type="submit"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(store.startRun).toHaveBeenCalledWith({ parentInstanceId: 'inst-1', kind: 'plans', workspaceCwd: '/repo-a' });
  });

  it('previews bulk skip and leaves a job that starts before confirmation alone', async () => {
    const queued = { ...NEEDS_ANSWER_ITEM, state: 'queued' as const, question: null };
    store.allRuns.set([makeRun({ items: [queued, { ...queued, id: 'other', sourceRef: 'other_plan.md' }] })]);
    fixture.detectChanges(); await fixture.whenStable();
    const button = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find(b => b.textContent?.includes('Skip all not started'));
    expect(button).toBeDefined(); button!.click(); fixture.detectChanges();
    expect(store.control).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('Will change');
    store.allRuns.set([makeRun({ items: [{ ...queued, state: 'working', workerInstanceId: 'worker' }, { ...queued, id: 'other', sourceRef: 'other_plan.md' }] })]);
    fixture.detectChanges();
    const confirm = fixture.nativeElement.querySelector('.pq-confirm-skip') as HTMLButtonElement;
    confirm.click();
    expect(store.control).toHaveBeenCalledExactlyOnceWith({ action: 'skip-item', itemId: 'other' });
  });

  it('shows an attention banner when items need an answer', async () => {
    store.needsAnswerItems.set([{ id: 'item-1' }]);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('1 item needs your answer');
  });

  it('opens only the linked document across runs, expands its backlog and keeps the answer through refresh', async () => {
    const sourceRef = '/repo/space & hash # question ? ü_plan.md';
    const items = Array.from({ length: 37 }, (_, index) => ({ ...NEEDS_ANSWER_ITEM,
      id: `item-${index}`, sourceRef: index < 12 ? sourceRef : `/repo/other-${index}_plan.md` }));
    const groups = [
      { runId: 'run-x', kind: 'plans', workspaceCwd: '/repo', items },
      { runId: 'run-y', kind: 'livetests', workspaceCwd: '/repo', items: [{ ...NEEDS_ANSWER_ITEM, id: 'second-run', runId: 'run-y', sourceRef }] },
    ];
    store.questionGroups.set(groups);
    store.needsAnswerItems.set(items);
    await TestBed.inject(Router).navigateByUrl(`/plan-queue?document=${encodeURIComponent(sourceRef)}`);
    fixture.detectChanges(); await fixture.whenStable();

    const questions = fixture.nativeElement.querySelector('.pq-section-questions') as HTMLElement;
    expect(questions.querySelectorAll('.pq-question-card')).toHaveLength(13);
    expect(questions.querySelectorAll('details[open]')).toHaveLength(2);
    expect(questions.textContent).not.toContain('other-');
    expect(document.activeElement?.id).toBe('pq-questions-heading');

    const cards = questions.querySelectorAll('.pq-question-card');
    const radio = cards[12].querySelector('input[value="b"]') as HTMLInputElement;
    radio.dispatchEvent(new Event('change')); fixture.detectChanges();
    radio.focus();
    store.questionGroups.set(structuredClone(groups));
    fixture.detectChanges(); await fixture.whenStable();
    expect(radio.checked).toBe(true);
    expect(document.activeElement).toBe(radio);
    (cards[12].querySelector('.pq-question-submit') as HTMLButtonElement).click();
    expect(store.answer).toHaveBeenCalledWith('second-run', { optionId: 'b' });
  });

  it('follows a new document on the mounted page, returns to Now and can show all questions again', async () => {
    const first = NEEDS_ANSWER_ITEM.sourceRef;
    const second = '/repo/second_plan.md';
    const items = [NEEDS_ANSWER_ITEM, { ...NEEDS_ANSWER_ITEM, id: 'second', sourceRef: second }];
    store.needsAnswerItems.set(items);
    store.questionGroups.set([{ runId: 'run-x', kind: 'plans', workspaceCwd: '/repo', items }]);
    const router = TestBed.inject(Router);
    await router.navigateByUrl(`/plan-queue?document=${encodeURIComponent(first)}`);
    fixture.detectChanges(); await fixture.whenStable();
    expect(fixture.nativeElement.querySelectorAll('.pq-question-card')).toHaveLength(1);
    clickTab('Setup');
    await router.navigateByUrl(`/plan-queue?document=${encodeURIComponent(second)}`);
    fixture.detectChanges(); await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('#pq-tab-now').getAttribute('aria-selected')).toBe('true');
    expect(fixture.nativeElement.querySelector('.pq-question-doc').textContent).toContain('second_plan.md');
    expect(document.activeElement?.id).toBe('pq-questions-heading');
    (fixture.nativeElement.querySelector('.pq-section-questions a') as HTMLAnchorElement).click();
    await fixture.whenStable(); fixture.detectChanges();
    expect(router.url).toBe('/plan-queue');
    expect(fixture.nativeElement.querySelectorAll('.pq-question-card')).toHaveLength(2);
  });

  it('distinguishes loading, a failed load and an answered document link', async () => {
    store.isLoading.set(true);
    await TestBed.inject(Router).navigateByUrl('/plan-queue?document=old_plan.md');
    fixture.detectChanges(); await fixture.whenStable();
    const text = () => fixture.nativeElement.querySelector('.pq-section-questions').textContent as string;
    expect(text()).toContain('Loading questions');
    expect(text()).not.toContain('no questions waiting');
    store.isLoading.set(false);
    store.lastError.set('Could not load questions');
    fixture.detectChanges();
    expect(text()).not.toContain('no questions waiting');
    store.lastError.set(null);
    fixture.detectChanges(); await fixture.whenStable();
    expect(text()).toContain('This document has no questions waiting for your answer.');
    expect(fixture.nativeElement.querySelector('.pq-section-questions a').textContent).toBe('Show all questions');
  });

  it('reveals a newly linked document even when the previous document in the same run was folded', async () => {
    const items = [NEEDS_ANSWER_ITEM, { ...NEEDS_ANSWER_ITEM, id: 'second', sourceRef: '/repo/second_plan.md' }];
    store.needsAnswerItems.set(items);
    store.questionGroups.set([{ runId: 'run-x', kind: 'plans', workspaceCwd: '/repo', items }]);
    const router = TestBed.inject(Router);
    await router.navigateByUrl(`/plan-queue?document=${encodeURIComponent(items[0].sourceRef)}`);
    fixture.detectChanges(); await fixture.whenStable();
    (fixture.nativeElement.querySelector('.pq-question-group') as HTMLDetailsElement).open = false;
    await router.navigateByUrl(`/plan-queue?document=${encodeURIComponent(items[1].sourceRef)}`);
    fixture.detectChanges(); await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.pq-question-doc').textContent).toContain('second_plan.md');
    expect((fixture.nativeElement.querySelector('.pq-question-group') as HTMLDetailsElement).open).toBe(true);
  });

  it('focuses the returned document after navigating away and back during a refresh, without taking focus on ordinary refreshes', async () => {
    const items = [NEEDS_ANSWER_ITEM, { ...NEEDS_ANSWER_ITEM, id: 'second', sourceRef: '/repo/second_plan.md' }];
    store.needsAnswerItems.set(items);
    store.questionGroups.set([{ runId: 'run-x', kind: 'plans', workspaceCwd: '/repo', items }]);
    const router = TestBed.inject(Router);
    const open = async (sourceRef: string) => {
      await router.navigateByUrl(`/plan-queue?document=${encodeURIComponent(sourceRef)}`);
      fixture.detectChanges(); await fixture.whenStable();
    };
    await open(items[0].sourceRef);
    const radio = fixture.nativeElement.querySelector('.pq-question-card input') as HTMLInputElement;
    radio.focus();
    store.isLoading.set(true); fixture.detectChanges();
    store.isLoading.set(false); fixture.detectChanges(); await fixture.whenStable();
    expect(document.activeElement).toBe(radio);

    store.isLoading.set(true); fixture.detectChanges();
    await open(items[1].sourceRef);
    await open(items[0].sourceRef);
    store.isLoading.set(false); fixture.detectChanges(); await fixture.whenStable();
    expect(document.activeElement?.id).toBe('pq-questions-heading');
  });

  it('owns its scrolling, because the Control Center content cell clips overflow', () => {
    const host = getComputedStyle(fixture.nativeElement as HTMLElement);
    expect(host.overflowY).toBe('auto');
    expect(host.height).toBe('100%');
  });

  it('opens Setup at the Linear section when the Start preview asks for it', async () => {
    const form = fixture.debugElement.query(By.directive(PlanQueueStartFormComponent)).componentInstance as PlanQueueStartFormComponent;
    form.openLinearSetup.emit();
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const tabs = Array.from(fixture.nativeElement.querySelectorAll('[role="tab"]')) as HTMLButtonElement[];
    expect(tabs[2].getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement?.id).toBe('pq-linear-heading');
  });

  it('keeps questions and current work in Now, retained work in Set aside, and accounts in Setup', async () => {
    store.needsAnswerItems.set([NEEDS_ANSWER_ITEM]);
    store.questionGroups.set([{ runId: 'run-x', kind: 'plans', workspaceCwd: '/repo', items: [NEEDS_ANSWER_ITEM] }]);
    store.needJamesReal.set([{ runId: 'run-1', itemId: 'item-1', sourceRef: 'docs/x.md', check: 'c', reason: 'r' }]);
    store.parkedItems.set([PARKED_ITEM]); fixture.detectChanges(); await fixture.whenStable();
    const headings = () => Array.from(fixture.nativeElement.querySelectorAll('section.pq-section h2') as NodeListOf<HTMLElement>).map(h => h.textContent?.trim());
    expect(headings()).toEqual(['Needs your answer', 'Runs', 'Start a run', 'Spare time', 'Queue health', 'Live checks that need you']);
    clickTab('Set aside'); expect(headings()).toEqual(['Set aside']);
    clickTab('Setup'); expect(headings()).toEqual(['Providers and accounts', 'Account rules', 'Checks for each project folder', 'Folders a session may start a run in', 'Linear']);
    const folderListPurpose = fixture.nativeElement.querySelector('.pq-section-folder-list .pq-purpose')?.textContent ?? '';
    expect(folderListPurpose).toContain('on this list or is linked to a Linear project');
    expect(folderListPurpose).toContain('not added to this one');
    expect(fixture.nativeElement.querySelector('.pq-section-linear app-plan-queue-linear-folder-links-panel')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.pq-section-linear app-plan-queue-linear-teams-panel')).not.toBeNull();
  });

  it('has a read-only Spare time section: no confirm and no Take back, and its purpose line says approval is in Linear', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    const section = fixture.nativeElement.querySelector('.pq-section-spare-time') as HTMLElement;
    expect(section.querySelector('.pq-purpose')?.textContent).toContain('move it to its team\'s ready status in Linear');
    expect(section.textContent).not.toMatch(/confirm|take back|read and/i);
    expect(Array.from(section.querySelectorAll('button'), (button) => button.textContent?.trim())).toEqual(['Refresh']);
  });

  it('shows the surfaced error from the store', async () => {
    store.lastError.set('Failed to start plan queue run');
    fixture.detectChanges();
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Failed to start plan queue run');
    expect(fixture.nativeElement.querySelector('.pq-error .pq-error-action')).toBeNull();
  });

  it('offers Choose reviewers on a run refused for want of a checker, which opens the providers and accounts editor (LT-1231)', async () => {
    store.lastError.set('None of the chosen checkers can check this run: they all use codex.');
    store.lastErrorNeedsCheckerSetting.set(true);
    fixture.detectChanges();
    await fixture.whenStable();

    const action = fixture.nativeElement.querySelector('.pq-error[role="alert"] button.pq-error-action') as HTMLButtonElement;
    expect(action.textContent?.trim()).toBe('Choose reviewers');
    action.click();
    fixture.detectChanges();
    await fixture.whenStable();

    const setupTab = fixture.nativeElement.querySelector('#pq-tab-setup') as HTMLElement;
    expect(setupTab.getAttribute('aria-selected')).toBe('true');
    expect(fixture.nativeElement.querySelector('.pq-section-routing app-plan-queue-routing-panel')).not.toBeNull();
    expect(document.activeElement?.id).toBe('pq-routing-heading');
  });

  it('links alerts to the existing housekeeping card and refreshes them', () => {
    store.reconcilerAlerts.set([{ kind: 'unowned-worktree', path: '/tmp/test' }]);
    clickTab('Set aside');
    const panel = fixture.nativeElement.querySelector('.pq-section-alerts') as HTMLElement;
    expect(panel.querySelector('a')?.getAttribute('href')).toBe('/settings?tab=doctor');
    panel.querySelector('button')!.click();
    expect(store.refreshAlerts).toHaveBeenCalledTimes(1);
  });

  it('shows Queue health in plain words in Now, and Refresh loads it again', () => {
    expect(fixture.nativeElement.querySelector('.pq-section-health')?.textContent).toContain('Not available yet.');
    store.queueHealth.set({
      windowDays: 14, since: 0,
      attemptsLanded: { count: 7, of: 10, share: 0.7 }, documentsLanded: { count: 5, of: 8, share: 0.625 },
      passesNotLanded: { count: 0, of: 6, share: 0 }, firstCheckPassed: { count: 3, of: 6, share: 0.5 },
      freeSlotToStart: { count: 2, medianMs: 30_000 }, checkTime: { count: 4, medianMs: 600_000 },
      landingTime: { count: 3, medianMs: 300_000, syncMs: null, mergeCheckMs: null, commitCheckMs: 240_000, publishMs: null },
      waiting: { waitingMs: 60_000, workingMs: 180_000, share: 0.25 }, setAsideRounds: { items: 1, rounds: 3 }, timedOutChecks: { count: 1, of: 4, share: 0.25 }, setAsideNow: 2, repeatFailingTests: [], lateFindings: { critical: 0, high: 0, medium: 0, low: 0 },
    });
    fixture.detectChanges();
    const section = fixture.nativeElement.querySelector('.pq-section-health') as HTMLElement;
    expect(section.querySelector('h2')?.textContent).toBe('Queue health, last 14 days');
    expect(section.textContent).toContain('Attempts that land');
    expect(section.textContent).toContain('70% (7 of 10 finished attempts)');
    expect(section.textContent).toContain('30 seconds typically (2 starts)');
    expect(section.textContent).toContain('3 rounds on 1 item');
    store.load.mockClear();
    (section.querySelector('.pq-health-refresh') as HTMLButtonElement).click();
    expect(store.load).toHaveBeenCalledTimes(1);
  });

  it('renders the empty-runs message with no runs loaded', () => {
    expect(fixture.nativeElement.textContent).toContain('No plan queue runs yet.');
  });

  it('shows the empty state when Set aside has no retained work', () => {
    clickTab('Set aside');
    expect(fixture.nativeElement.querySelector('#pq-panel-aside')?.textContent).toContain('No work set aside.');
  });

  it('renders loaded runs and forwards a pause action to the store control call', async () => {
    store.allRuns.set([makeRun({ id: 'run-x', status: 'running' })]);
    fixture.detectChanges();
    await fixture.whenStable();

    const runButtons = fixture.nativeElement.querySelectorAll('.pq-run-controls button');
    (runButtons[0] as HTMLButtonElement).click();

    expect(store.control).toHaveBeenCalledWith({ action: 'pause', runId: 'run-x' });
  });

  it('names each run’s parent session and moves the run to a session James chooses', async () => {
    instances.set([
      { id: 'inst-1', displayName: 'Owner', provider: 'codex', status: 'busy', parentId: null, workingDirectory: '/repo' },
      { id: 'inst-2', displayName: 'Taker', provider: 'codex', status: 'idle', parentId: null, workingDirectory: '/repo' },
      { id: 'inst-helper', displayName: 'Helper', provider: 'claude', status: 'idle', parentId: 'inst-1', workingDirectory: '/repo' },
      { id: 'inst-queue', displayName: 'Queue · a', provider: 'claude', status: 'idle', parentId: null, workingDirectory: '/repo', metadata: { planQueueRole: 'worker' } },
      { id: 'inst-failed', displayName: 'Broken', provider: 'claude', status: 'failed', parentId: null, workingDirectory: '/repo' },
      { id: 'inst-set-aside', displayName: 'Sort out set-aside work: repo', provider: 'claude', status: 'idle', parentId: null, workingDirectory: '/repo',
        metadata: { planQueueSetAsideFolder: '/repo' } },
    ]);
    store.allRuns.set([makeRun({ id: 'run-x', status: 'running', parentInstanceId: 'inst-1' })]);
    fixture.detectChanges();
    await fixture.whenStable();

    const owner = fixture.nativeElement.querySelector('.pq-run-owner') as HTMLElement;
    expect(owner.textContent).toContain('Parent session: Owner (codex) — /repo');
    (owner.querySelector('.pq-run-owner-change') as HTMLButtonElement).click();
    fixture.detectChanges();
    const select = owner.querySelector('select') as HTMLSelectElement;
    expect(Array.from(select.options).map(option => option.textContent?.trim()))
      .toEqual(['Choose a session…', 'Taker (codex) — /repo', 'Sort out set-aside work: repo (claude) — /repo']);
    select.value = 'inst-2';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    (owner.querySelector('.pq-run-owner-confirm') as HTMLButtonElement).click();
    await fixture.whenStable();

    expect(ipcControl).toHaveBeenCalledWith({ action: 'handover', runId: 'run-x', targetInstanceId: 'inst-2' });
    expect(store.control).not.toHaveBeenCalled();
  });

  it('names a helper session that owns a run, and says when the owner is no longer open', async () => {
    store.allRuns.set([makeRun({ id: 'run-x', status: 'running', parentInstanceId: 'inst-helper' })]);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.pq-run-owner')?.textContent).toContain('Parent session: a session that is no longer open');

    instances.set([{ id: 'inst-helper', displayName: 'Helper', provider: 'claude', status: 'idle', parentId: 'inst-1', workingDirectory: '/repo' }]);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.pq-run-owner')?.textContent).toContain('Parent session: Helper (claude) — /repo');
  });

  it('forwards Setup controls after Choose a reviewer, retaining Cancel and Skip confirmations', async () => {
    const parked = { ...PARKED_ITEM, parkReason: 'no-diverse-verifier' as const };
    const working = { ...NEEDS_ANSWER_ITEM, id: 'working', state: 'working' as const, question: null, workerInstanceId: 'worker-live' };
    const queued = { ...NEEDS_ANSWER_ITEM, id: 'queued', state: 'queued' as const, question: null };
    store.allRuns.set([makeRun({ id: 'run-x', items: [parked, working, queued] })]);
    store.parkedItems.set([parked]);
    clickTab('Set aside');
    const choose = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find(button => button.textContent?.trim() === 'Choose a reviewer')!;
    choose.click(); fixture.detectChanges(); await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('#pq-tab-setup').getAttribute('aria-selected')).toBe('true');
    const setup = fixture.nativeElement.querySelector('#pq-panel-setup') as HTMLElement;
    const pause = Array.from(setup.querySelectorAll('.pq-run-controls button')).find(button => button.textContent?.trim() === 'Pause') as HTMLButtonElement;
    pause.click();
    expect(store.control).toHaveBeenCalledExactlyOnceWith({ action: 'pause', runId: 'run-x' });
    store.control.mockClear();
    store.allRuns.set([makeRun({ id: 'run-x', status: 'paused', items: [parked, working, queued] })]);
    fixture.detectChanges();
    (setup.querySelector('.pq-resume') as HTMLButtonElement).click();
    expect(store.control).toHaveBeenCalledExactlyOnceWith({ action: 'resume', runId: 'run-x' });
    store.control.mockClear();
    (setup.querySelector('.pq-cancel') as HTMLButtonElement).click(); fixture.detectChanges();
    expect(store.control).not.toHaveBeenCalled();
    (setup.querySelector('.pq-confirm-yes') as HTMLButtonElement).click();
    expect(store.control).toHaveBeenCalledExactlyOnceWith({ action: 'cancel', runId: 'run-x' });
    store.control.mockClear();
    const documents = setup.querySelector('.pq-run-documents') as HTMLDetailsElement;
    documents.open = true; fixture.detectChanges();
    (setup.querySelector('.pq-item-skip') as HTMLButtonElement).click(); fixture.detectChanges();
    expect(store.control).not.toHaveBeenCalled();
    (setup.querySelector('.pq-skip-confirm-yes') as HTMLButtonElement).click();
    expect(store.control).toHaveBeenCalledExactlyOnceWith({ action: 'skip-item', itemId: 'queued' });
    store.control.mockClear();
    store.allRuns.set([makeRun({ id: 'run-x', items: [parked, working] })]);
    clickTab('Now');
    const nowPause = Array.from(fixture.nativeElement.querySelectorAll('.pq-run-controls button') as NodeListOf<HTMLButtonElement>)
      .find(button => button.textContent?.trim() === 'Pause')!;
    nowPause.click();
    expect(store.control).toHaveBeenCalledExactlyOnceWith({ action: 'pause', runId: 'run-x' });
  });

  it('forwards an answer from the questions section to store.answer with the item and option ids', async () => {
    store.needsAnswerItems.set([NEEDS_ANSWER_ITEM]);
    store.questionGroups.set([{ runId: 'run-x', kind: 'plans', workspaceCwd: '/repo', items: [NEEDS_ANSWER_ITEM] }]);
    fixture.detectChanges();
    await fixture.whenStable();

    const radio = fixture.nativeElement.querySelector('.pq-section-questions .pq-question-options input[type="radio"]') as HTMLInputElement;
    radio.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('.pq-question-submit') as HTMLButtonElement).click();

    expect(store.answer).toHaveBeenCalledWith('item-1', { optionId: radio.value });
  });

  it('shows parked work and forwards a discard confirmation to store.control', async () => {
    store.parkedItems.set([PARKED_ITEM]);
    fixture.detectChanges();
    await fixture.whenStable();

    clickTab('Set aside');
    (fixture.nativeElement.querySelector('.pq-discard') as HTMLButtonElement).click();
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('.pq-confirm-yes') as HTMLButtonElement).click();

    expect(store.control).toHaveBeenCalledWith({ action: 'discard-item', itemId: 'item-parked' });
  });

  it('presses once for every project, hidden ones included, without leaving the page, and opens a session on request', async () => {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    store.parkedItems.set([PARKED_ITEM]);
    store.allRuns.set([makeRun({ id: 'run-x', status: 'completed', workspaceCwd: '/repo' })]);
    clickTab('Set aside');
    const search = fixture.nativeElement.querySelector('.pq-parked-search') as HTMLInputElement;
    search.value = 'nothing like it'; search.dispatchEvent(new Event('input'));
    // A busy project outside the runs this page has loaded.
    setAsideIpc.setAsideList.mockResolvedValue({ success: true, data: { projects: [followed(progressOf('/unseen', [followedJob('far', 'working', { onList: false })]))] } });
    (fixture.nativeElement.querySelector('.pq-sort-out-all') as HTMLButtonElement).click();
    await fixture.whenStable(); fixture.detectChanges();
    expect(setAsideIpc.startSetAsideAgent.mock.calls).toEqual([[undefined]]);
    expect(fixture.nativeElement.querySelector('.pq-follow-line').textContent).toContain('Of 1 document, 1 in progress.');
    expect(navigate).not.toHaveBeenCalled();
    instances.set([{ id: 'agent-1', status: 'idle', metadata: {} }]);
    (fixture.nativeElement.querySelector('.pq-sort-out-open') as HTMLButtonElement).click();
    expect(setSelectedInstance).toHaveBeenCalledWith('agent-1');
    expect(navigate).toHaveBeenCalledWith(['/']);
  });

  describe('opening a session that has closed', () => {
    const question = { need: 'decision' as const, question: 'Keep it?', recommendation: null, tried: null, unlocks: null, itemIds: ['a'] };
    const open = async (overrides: Parameters<typeof progressOf>[2] = {}): Promise<void> => {
      setAsideIpc.setAsideList.mockResolvedValue({ success: true, data: { projects: [followed(progressOf('/repo', [followedJob('a', 'needs-you')], { ...overrides, agent: { status: 'gone', ...overrides.agent } }))] } });
      clickTab('Now'); clickTab('Set aside');
      await fixture.whenStable(); fixture.detectChanges();
      const button = fixture.nativeElement.querySelector('.pq-sort-out-open') as HTMLButtonElement;
      button.click(); button.click();
      await fixture.whenStable(); fixture.detectChanges();
    };
    const entry = (id: string, endedAt: number) => ({ id, originalInstanceId: 'agent-1', endedAt, historyThreadId: 'thread-1', workingDirectory: '/repo' });
    let navigate: ReturnType<typeof vi.spyOn>;
    beforeEach(() => { navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true); });

    it('brings the newest copy back from History once, with its messages, and goes to it', async () => {
      history.entries.set([entry('older', 1), entry('newest', 2), { ...entry('someone else', 3), originalInstanceId: 'other', historyThreadId: 'thread-9' }]);
      history.restoreEntry.mockResolvedValue({ success: true, instanceId: 'agent-2', restoredMessages: [{ id: 'm' }], restoreMode: 'native-resume' });
      await open();
      expect(history.restoreEntry.mock.calls).toEqual([['newest', '/repo']]);
      expect(setInstanceMessages).toHaveBeenCalledWith('agent-2', [{ id: 'm' }]);
      expect(setInstanceRestoreMode).toHaveBeenCalledWith('agent-2', 'native-resume');
      expect(setSelectedInstance.mock.calls).toEqual([['agent-2']]);
      expect(navigate).toHaveBeenCalledWith(['/']);
    });

    it('finds a conversation that was reopened and closed again, by its thread', async () => {
      history.entries.set([{ ...entry('again', 5), originalInstanceId: 'agent-2' }]);
      history.restoreEntry.mockResolvedValue({ success: true, instanceId: 'agent-3' });
      await open({ state: 'finished', endedAt: 200 });
      expect(history.restoreEntry.mock.calls).toEqual([['again', '/repo']]);
    });

    it('goes to a copy that is already open instead of making another', async () => {
      history.entries.set([entry('newest', 2)]);
      instances.set([{ id: 'agent-1', status: 'terminated', historyThreadId: 'thread-1', metadata: {} }, { id: 'agent-3', status: 'idle', historyThreadId: 'thread-1', metadata: {} }]);
      // A request that never recorded its conversation finds it through History.
      await open({ agent: { threadId: null } });
      expect(setSelectedInstance.mock.calls).toEqual([['agent-3']]);
      setSelectedInstance.mockClear(); history.loadHistory.mockClear();
      await open({ revision: 2 });
      expect(setSelectedInstance).toHaveBeenLastCalledWith('agent-3');
      expect(history.loadHistory).not.toHaveBeenCalled();
      expect(history.restoreEntry).not.toHaveBeenCalled();
    });

    it('stays on the page and says so when it cannot be reopened', async () => {
      const trouble = () => (fixture.nativeElement.querySelector('app-plan-queue-follow-up [role="alert"]') as HTMLElement).textContent!.trim();
      await open({ state: 'finished', endedAt: 200, questions: [question] });
      expect(trouble()).toBe('That session is no longer in History.');
      await open({ revision: 2, questions: [question] });
      expect(trouble()).toBe('That session is no longer in History. Put your answer in the job\'s document, then press Resume on the job.');
      history.entries.set([entry('newest', 2)]);
      history.restoreEntry.mockResolvedValue({ success: false, error: 'Its folder is missing.' });
      (fixture.nativeElement.querySelector('.pq-sort-out-open') as HTMLButtonElement).click();
      await fixture.whenStable(); fixture.detectChanges();
      expect(trouble()).toBe('That session could not be reopened. Its folder is missing.');
      expect(setSelectedInstance).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
      // Once it does open, the page no longer says it could not be.
      history.restoreEntry.mockResolvedValue({ success: true, instanceId: 'agent-2' });
      (fixture.nativeElement.querySelector('.pq-sort-out-open') as HTMLButtonElement).click();
      await fixture.whenStable(); fixture.detectChanges();
      expect(setSelectedInstance).toHaveBeenCalledWith('agent-2');
      expect(TestBed.inject(PlanQueueSetAsideStore).actionError()).toBeNull();
    });
  });

  it('listens from the start and reads the followed projects again each time Set aside opens', async () => {
    expect(setAsideIpc.onSetAsideChanged).toHaveBeenCalledTimes(1);
    expect(setAsideIpc.setAsideList).not.toHaveBeenCalled();
    clickTab('Set aside'); clickTab('Now'); clickTab('Set aside');
    await fixture.whenStable();
    expect(setAsideIpc.setAsideList).toHaveBeenCalledTimes(2);
  });

  it('narrows the list from the status buttons', async () => {
    store.allRuns.set([makeRun({ id: 'run-x', status: 'completed', workspaceCwd: '/repo' })]);
    store.parkedItems.set([PARKED_ITEM, { ...PARKED_ITEM, id: 'item-two', sourceRef: 'docs/plans/two_plan.md' }]);
    setAsideIpc.setAsideList.mockResolvedValue({ success: true, data: { projects: [followed(progressOf('/repo', [followedJob('item-parked', 'needs-you'), followedJob('item-two', 'working')]))] } });
    clickTab('Set aside');
    await fixture.whenStable(); fixture.detectChanges();
    const filter = [...fixture.nativeElement.querySelectorAll('.pq-follow-filter') as NodeListOf<HTMLButtonElement>].find((button) => button.textContent?.includes('Need you'))!;
    filter.click(); fixture.detectChanges();
    expect([...fixture.nativeElement.querySelectorAll('.pq-parked-item') as NodeListOf<HTMLElement>].map((card) => card.dataset['job'])).toEqual(['item-parked']);
  });

  it('follows each folder\'s newest Set aside session', () => {
    instances.set([
      { id: 'old', status: 'idle', createdAt: 1, metadata: { planQueueSetAsideFolder: '/repo' } },
      { id: 'new', status: 'failed', createdAt: 2, metadata: { planQueueSetAsideFolder: '/repo' } },
      { id: 'done', status: 'idle', createdAt: 1, metadata: { planQueueSetAsideFolder: '/other' } },
      { id: 'plain', status: 'busy', createdAt: 3 },
    ]);
    expect([...fixture.componentInstance['setAsideAgents']()]).toEqual([
      ['/repo', { state: 'stopped', instanceId: 'new' }], ['/other', { state: 'finished', instanceId: 'done' }],
    ]);
  });

  it('warns that Discard deletes work', async () => {
    store.parkedItems.set([PARKED_ITEM]);
    clickTab('Set aside');
    expect(fixture.nativeElement.textContent).toContain('including any work that never reached main');
    expect(fixture.nativeElement.textContent).not.toContain('safe clean-up');
  });

  it('shows the need-James panel only when there is something to report', async () => {
    expect(fixture.nativeElement.querySelector('.pq-need-james')).toBeNull();

    store.needJamesReal.set([{ runId: 'run-1', itemId: 'item-1', sourceRef: 'docs/x.md', check: 'c', reason: 'r' }]);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector('.pq-need-james')).not.toBeNull();
  });
  it('forwards Try merging again to the retry-landing control action', async () => {
    store.parkedItems.set([{ ...PARKED_ITEM, parkReason: 'land-blocked',
      verdict: { verdict: 'PASS', findings: [], gatesRun: [], documentComplete: true, needJames: [] },
    }]); fixture.detectChanges(); await fixture.whenStable();
    clickTab('Set aside');
    fixture.nativeElement.querySelector('.pq-retry-landing').click();
    expect(store.control).toHaveBeenCalledWith({ action: 'retry-landing', itemId: 'item-parked' });
  });

  it('sends Try merging all again to the store and shows its progress with a way to stop', async () => {
    store.parkedItems.set([{ ...PARKED_ITEM, parkReason: 'land-blocked',
      verdict: { verdict: 'PASS', findings: [], gatesRun: [], documentComplete: true, needJames: [] },
    }]); fixture.detectChanges(); await fixture.whenStable();
    clickTab('Set aside');
    fixture.nativeElement.querySelector('.pq-bulk-retry').click(); fixture.detectChanges();
    fixture.nativeElement.querySelector('.pq-bulk-confirm').click();
    expect(store.retryLandings).toHaveBeenCalledWith(['item-parked']);
    store.retryProgress.set({ done: 0, total: 1, stopping: false }); fixture.detectChanges();
    fixture.nativeElement.querySelector('.pq-stop-retrying').click();
    expect(store.stopRetrying).toHaveBeenCalled();
  });

  it('shows counted global controls only for running and paused runs and dispatches them', () => {
    expect(fixture.nativeElement.querySelector('.pq-pause-all')).toBeNull();
    expect(fixture.nativeElement.querySelector('.pq-resume-all')).toBeNull();
    store.allRuns.set([makeRun(), makeRun({ id: 'paused', status: 'paused' }), makeRun({ id: 'done', status: 'completed' })]);
    fixture.detectChanges();
    const pause = fixture.nativeElement.querySelector('.pq-pause-all') as HTMLButtonElement;
    const resume = fixture.nativeElement.querySelector('.pq-resume-all') as HTMLButtonElement;
    expect(pause.textContent).toContain('Pause all (1 running)');
    expect(resume.textContent).toContain('Resume all (1 paused)');
    pause.click(); resume.click();
    expect(store.control).toHaveBeenCalledWith({ action: 'pause-all' });
    expect(store.control).toHaveBeenCalledWith({ action: 'resume-all' });
    expect(fixture.nativeElement.querySelector('.pq-section-runs .pq-purpose').textContent).toContain("Pause stops the run's sessions now");
  });

  it('counts and controls active runs older than fifty recent finished runs', () => {
    const history = Array.from({ length: 50 }, (_, index) => makeRun({ id: `finished-${index}`, status: 'completed', startedAt: 100 + index }));
    store.allRuns.set([...history,
      makeRun({ id: 'old-running', startedAt: 1 }),
      makeRun({ id: 'old-paused', status: 'paused', startedAt: 2, kind: 'livetests' }),
    ]);
    fixture.detectChanges();
    const pause = fixture.nativeElement.querySelector('.pq-pause-all') as HTMLButtonElement;
    const resume = fixture.nativeElement.querySelector('.pq-resume-all') as HTMLButtonElement;
    expect(pause.textContent).toContain('Pause all (1 running)');
    expect(resume.textContent).toContain('Resume all (1 paused)');
    expect(fixture.nativeElement.querySelectorAll('.pq-run')).toHaveLength(2);
    expect(fixture.nativeElement.querySelector('.pq-history summary').textContent).toContain('History (50)');
    pause.click(); resume.click();
    expect(store.control).toHaveBeenCalledWith({ action: 'pause-all' });
    expect(store.control).toHaveBeenCalledWith({ action: 'resume-all' });
  });

  it('folds terminal runs into history and preserves routing changes when an old run is opened', async () => {
    const history = Array.from({ length: 50 }, (_, index) => makeRun({ id: `inert-${index}`, status: 'completed', startedAt: 100 + index }));
    const completed = makeRun({ id: 'old-completed', status: 'completed', startedAt: 2,
      items: [{ ...PARKED_ITEM, runId: 'old-completed' }] });
    const cancelled = makeRun({ id: 'old-cancelled', status: 'cancelled', kind: 'livetests', startedAt: 1,
      items: [{ ...PARKED_ITEM, runId: 'old-cancelled', branchName: null, parkReason: 'triage-failed' }] });
    store.allRuns.set([...history, completed, cancelled, makeRun({ id: 'running' }), makeRun({ id: 'paused', status: 'paused' })]);
    fixture.detectChanges(); await fixture.whenStable();
    expect(fixture.nativeElement.querySelectorAll('.pq-run')).toHaveLength(2);
    expect(fixture.nativeElement.querySelector('.pq-pause-all').textContent).toContain('Pause all (1 running)');
    expect(fixture.nativeElement.querySelector('.pq-resume-all').textContent).toContain('Resume all (1 paused)');
    const rows = fixture.nativeElement.querySelectorAll('.pq-history-run') as NodeListOf<HTMLDetailsElement>;
    expect(rows).toHaveLength(52);
    for (const row of [rows[50], rows[51]]) {
      row.open = true; row.dispatchEvent(new Event('toggle')); fixture.detectChanges(); await fixture.whenStable();
      const change = row.querySelector('.pq-run-change') as HTMLButtonElement;
      expect(change.textContent?.trim()).toBe('Change');
      change.click(); fixture.detectChanges(); await fixture.whenStable();
      expect(row.querySelector('app-plan-queue-routing-panel')).not.toBeNull();
      expect(row.querySelector('.pq-routing-move-progress')).toBeNull();
      // Each old run still holds a set-aside job, which only its owner can act on, so it can be moved.
      expect(row.querySelector('.pq-run-owner-change')).not.toBeNull();
    }
    expect(fixture.nativeElement.querySelectorAll('.pq-section-runs > app-plan-queue-run-list .pq-run-owner')).toHaveLength(2);
    expect(store.control).not.toHaveBeenCalled();
  });

  it('names Harness in History as the owner of a finished run it started, and leaves a finished chat run as it was', async () => {
    store.allRuns.set([makeRun({ id: 'by-harness', parentInstanceId: 'harness', status: 'completed', startedAt: 2 }),
      makeRun({ id: 'by-chat', status: 'completed', startedAt: 1 })]);
    fixture.detectChanges(); await fixture.whenStable();
    const rows = Array.from(fixture.nativeElement.querySelectorAll('.pq-history-run') as NodeListOf<HTMLDetailsElement>);
    for (const row of rows) { row.open = true; row.dispatchEvent(new Event('toggle')); }
    fixture.detectChanges(); await fixture.whenStable();
    expect(rows.map(row => row.querySelector('.pq-run-owner')?.textContent?.trim())).toEqual(['Parent session: Harness', undefined]);
  });

  it('opens Change for the selected run, saves its routing, and keeps saved defaults separate', async () => {
    store.control.mockResolvedValue({ success: true, data: null });
    store.allRuns.set([makeRun({ id: 'edit-me', status: 'paused', config: { ...makeRun().config, routing: { workers: [{ provider: 'claude', model: 'opus' }], verifiers: [] } } })]);
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('.pq-run-change') as HTMLButtonElement).click();
    fixture.detectChanges(); await fixture.whenStable();
    const editor = fixture.nativeElement.querySelector('.pq-run app-plan-queue-routing-panel') as HTMLElement;
    const model = editor.querySelector('.pq-routing-workers input[type="text"]') as HTMLInputElement;
    expect(model.value).toBe('opus');
    model.value = 'sonnet'; model.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    (editor.querySelector('.pq-routing-save') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(store.control).toHaveBeenCalledWith({ action: 'set-routing', runId: 'edit-me', routing: { workers: [{ provider: 'claude', model: 'sonnet' }], verifiers: [] } });
    // The saved choice's editor stays closed: only this run's editor is open.
    expect(fixture.nativeElement.querySelectorAll('app-plan-queue-routing-panel')).toHaveLength(1);
    expect(editor.querySelector('.pq-routing-move-progress')).toBeNull();
  });

  it('keeps the saved choice in Setup and opens its editor with Change', async () => {
    store.allRuns.set(Array.from({ length: 30 }, (_, index) => makeRun({ id: `run-${index}` })));
    settings.set({ planQueueRouting: { workers: [{ provider: 'codex', model: 'gpt-6.1-sol' }, { provider: 'claude' }], verifiers: [] }, providersExcludedFromAutomation: [] });
    fixture.detectChanges();
    await fixture.whenStable();

    clickTab('Setup');
    const section = fixture.nativeElement.querySelector('.pq-section-routing') as HTMLElement;
    expect(fixture.nativeElement.querySelector('.pq-section-runs')).toBeNull();
    expect(section.querySelector('.pq-defaults-summary')?.textContent?.trim())
      .toBe('Workers: codex/gpt-6.1-sol, then claude · Reviewers: automatic');
    expect(section.querySelector('app-plan-queue-routing-panel')).toBeNull();

    const change = section.querySelector('.pq-defaults-change') as HTMLButtonElement;
    expect(change.getAttribute('aria-expanded')).toBe('false');
    expect(change.getAttribute('aria-label')).toBe('Change providers and accounts');
    change.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(section.querySelector('app-plan-queue-routing-panel')).not.toBeNull();
    expect(change.textContent?.trim()).toBe('Close');
    expect(change.getAttribute('aria-expanded')).toBe('true');
    expect(change.getAttribute('aria-label')).toBe('Close providers and accounts');

    settings.set({ planQueueRouting: { workers: [], verifiers: [] }, providersExcludedFromAutomation: [] });
    fixture.detectChanges();
    expect(section.querySelector('.pq-defaults-summary')?.textContent?.trim())
      .toBe('Workers: same as the session that starts the run · Reviewers: automatic');
  });

  it('names accounts in the summaries, and reads a saved value in the old shape', async () => {
    providerAccounts.mockResolvedValue({ profiles: [{ id: 'legacy', provider: 'codex', label: 'ChatGPT SUAS' }], pools: {} });
    settings.set({ planQueueRouting: { worker: { provider: 'codex', accountProfileIds: ['legacy'] }, verifiers: [] } as unknown as PlanQueueRouting, providersExcludedFromAutomation: [] });
    store.allRuns.set([makeRun({ id: 'labelled', config: { ...makeRun().config, routing: { workers: [{ provider: 'codex', accountProfileIds: ['legacy'] }], verifiers: [] } } })]);
    fixture.componentInstance.ngOnInit();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
    await fixture.whenStable();

    clickTab('Setup');
    expect(fixture.nativeElement.querySelector('.pq-defaults-summary')?.textContent?.trim())
      .toBe('Workers: codex (accounts: ChatGPT SUAS) · Reviewers: automatic');
    clickTab('Now');
    expect(fixture.nativeElement.querySelector('.pq-run-routing')?.textContent?.trim())
      .toBe('Workers: codex (accounts: ChatGPT SUAS) · Reviewers: automatic');
  });

});
