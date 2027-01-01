import { Component, ɵresolveComponentResources as resolveComponentResources, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkboardPageComponent } from './workboard-page.component';

// The page uses inline template + styles, but it transitively imports
// InstanceDetailComponent (external templateUrl/styleUrl) before that import is
// swapped for a stub. TestBed still queues those defs for resolution, so empty
// every external resource; the real InstanceDetail never renders here.
await resolveComponentResources(() => Promise.resolve(''));
import { WorkboardStore } from './workboard.store';
import { InstanceDetailComponent } from '../instance-detail/instance-detail.component';
import { workboardSpecialistTarget } from './workboard-source-summary.component';
import { LoopStore } from '../../core/state/loop.store';
import { InstanceIpcService } from '../../core/services/ipc/instance-ipc.service';
import type { WorkboardItem, WorkboardLanes } from './workboard.types';
import { NeedsYouRequestRowComponent } from './needs-you-request-row.component';
import type { NeedsYouEntry } from '../../../../shared/attention/needs-you';
import { input } from '@angular/core';

const NOW = 1_700_000_000_000;

@Component({ selector: 'app-instance-detail', standalone: true, template: '<div class="stub-detail"></div>' })
class StubInstanceDetailComponent {}
@Component({ selector: 'app-needs-you-request-row', standalone: true, template: '<span>{{ entry().title }}</span>' })
class StubRequestRowComponent { readonly entry = input.required<NeedsYouEntry>(); }

function emptyLanes(): WorkboardLanes {
  return { 'needs-you': [], working: [], waiting: [], done: [] };
}

function item(overrides: Partial<WorkboardItem> = {}): WorkboardItem {
  const kind = overrides.primary?.kind ?? 'instance';
  const id = overrides.id ?? `${kind}:x`;
  return {
    id,
    primary: {
      kind,
      id: 'x',
      rawStatus: 'busy',
      phase: 'running',
      lane: 'working',
      attentionLevel: 'working',
      updatedAt: NOW,
      terminal: false,
    },
    relations: [],
    lane: 'working',
    attentionLevel: 'working',
    title: 'Build session',
    workspaceId: '/repo/project',
    workingDirectory: '/repo/project',
    statusLabel: 'Busy',
    updatedAt: NOW,
    ...overrides,
  };
}

function makeFakeStore() {
  const lanes = signal<WorkboardLanes>(emptyLanes());
  const selectedItemId = signal<string | null>(null);
  const selectedWorkboardItem = signal<WorkboardItem | null>(null);
  return {
    lanes,
    requests: signal<NeedsYouEntry[]>([]),
    selectedItemId,
    selectedWorkboardItem,
    visibleCount: signal(0),
    snoozedCount: signal(0),
    clearSnoozes: vi.fn(),
    selectedWorkspaceId: signal('all'),
    workspaceOptions: signal([
      { id: 'all', label: 'All workspaces', workingDirectory: '' },
      { id: '/repo/project', label: 'project', workingDirectory: '/repo/project' },
    ]),
    refreshing: signal(false),
    loopError: signal<string | null>(null),
    repoJobError: signal<string | null>(null),
    automationError: signal<string | null>(null),
    memoryReviewError: signal<string | null>(null),
    selectWorkspace: vi.fn(),
    selectItem: vi.fn((id: string) => selectedItemId.set(id)),
    clearSelection: vi.fn(() => {
      selectedItemId.set(null);
      selectedWorkboardItem.set(null);
    }),
    refresh: vi.fn(async () => { /* noop */ }),
    advanceClock: vi.fn(),
    retryLoops: vi.fn(async () => { /* noop */ }),
    retryRepoJobs: vi.fn(async () => { /* noop */ }),
    retryAutomations: vi.fn(async () => { /* noop */ }),
    retryMemoryReviews: vi.fn(async () => { /* noop */ }),
    // WS-C2: WorkboardCardComponent reads snooze state directly off the store.
    isSnoozed: vi.fn(() => false),
    snoozeItem: vi.fn(),
    unsnoozeItem: vi.fn(),
    markItemSeen: vi.fn(),
  };
}

describe('WorkboardPageComponent', () => {
  let store: ReturnType<typeof makeFakeStore>;
  let router: { navigateByUrl: ReturnType<typeof vi.fn> };

  async function render() {
    await TestBed.compileComponents();
    const fixture = TestBed.createComponent(WorkboardPageComponent);
    fixture.detectChanges();
    return fixture;
  }

  beforeEach(() => {
    store = makeFakeStore();
    router = { navigateByUrl: vi.fn() };
    TestBed.configureTestingModule({
      imports: [WorkboardPageComponent],
      providers: [
        { provide: Router, useValue: router },
        // WS-C2: WorkboardCardComponent injects these directly for act-from-the-card.
        { provide: LoopStore, useValue: { resume: vi.fn(async () => { /* noop */ }) } },
        {
          provide: InstanceIpcService,
          useValue: {
            listUserActionRequestsForInstance: vi.fn(async () => ({ success: true, data: [] })),
            respondToUserAction: vi.fn(async () => ({ success: true })),
          },
        },
      ],
    });
    TestBed.overrideComponent(WorkboardPageComponent, {
      remove: { imports: [InstanceDetailComponent, NeedsYouRequestRowComponent], providers: [WorkboardStore] },
      add: {
        imports: [StubInstanceDetailComponent, StubRequestRowComponent],
        providers: [{ provide: WorkboardStore, useValue: store }],
      },
    });
  });

  it('offers Show for the count of hidden snoozed cards', async () => {
    store.snoozedCount.set(2); const fixture = await render();
    const show = fixture.nativeElement.querySelector('.wb-snoozed button') as HTMLButtonElement;
    expect(show?.textContent).toBe('Show'); expect(fixture.nativeElement.textContent).toContain('2 snoozed');
    show.click(); expect(store.clearSnoozes).toHaveBeenCalledOnce();
  });
  it('renders the four lane headings in order even when empty', async () => {
    const fixture = await render();
    const headings = Array.from(
      fixture.nativeElement.querySelectorAll('.wb-lane-name'),
    ).map((el) => (el as HTMLElement).textContent?.trim());
    expect(headings).toEqual(['Needs you', 'Working', 'Waiting', 'Done / Ready']);
  });

  it('renders request rows before work cards and includes them in the lane count', async () => {
    store.requests.set([{ key: 'doc-review:r', source: 'doc-review', kind: 'answer', title: 'Review plan', since: 1, version: '1' }]);
    const lanes = emptyLanes(); lanes['needs-you'] = [item({ lane: 'needs-you' })]; store.lanes.set(lanes);
    const fixture = await render();
    const lane = fixture.nativeElement.querySelector('[data-lane="needs-you"]');
    expect(lane.querySelector('.wb-lane-cards').firstElementChild.tagName).toBe('APP-NEEDS-YOU-REQUEST-ROW');
    expect(lane.querySelector('.wb-lane-count').textContent.trim()).toBe('2');
  });

  it('shows the specific empty-state text for each empty lane', async () => {
    const fixture = await render();
    const empties = Array.from(fixture.nativeElement.querySelectorAll('.wb-lane-empty')).map((el) =>
      (el as HTMLElement).textContent?.trim(),
    );
    expect(empties).toEqual(['All clear', 'Nothing active', 'Nothing queued or paused', 'No recent completions']);
  });

  it('renders counts and cards from the store lane selectors', async () => {
    const lanes = emptyLanes();
    lanes.working = [item({ id: 'instance:a', title: 'Alpha' })];
    lanes['needs-you'] = [
      item({
        id: 'repo-job:b',
        title: 'PR review',
        lane: 'needs-you',
        attentionLevel: 'failed',
        primary: { kind: 'repo-job', id: 'b', rawStatus: 'failed', phase: 'failed', lane: 'needs-you', attentionLevel: 'failed', updatedAt: NOW, terminal: true },
        statusLabel: 'Failed',
        progress: 80,
      }),
    ];
    store.lanes.set(lanes);
    const fixture = await render();

    const counts = Array.from(fixture.nativeElement.querySelectorAll('.wb-lane-count')).map((el) =>
      (el as HTMLElement).textContent?.trim(),
    );
    expect(counts).toEqual(['1', '1', '0', '0']);
    expect(fixture.nativeElement.textContent).toContain('Alpha');
    expect(fixture.nativeElement.textContent).toContain('PR review');
    // Card content: source badge + status + progress.
    expect(fixture.nativeElement.textContent).toContain('Repo job');
    expect(fixture.nativeElement.textContent).toContain('80%');
  });

  it('uses a native button root for each card (keyboard reachable, no custom handlers)', async () => {
    const lanes = emptyLanes();
    lanes.working = [item({ id: 'instance:a' })];
    store.lanes.set(lanes);
    const fixture = await render();
    const card = fixture.nativeElement.querySelector('app-workboard-card button');
    expect(card).toBeTruthy();
    expect((card as HTMLElement).tagName).toBe('BUTTON');
  });

  it('activating a card calls store.selectItem and exposes an accessible selected state', async () => {
    const lanes = emptyLanes();
    lanes.working = [item({ id: 'instance:a' })];
    store.lanes.set(lanes);
    store.selectedItemId.set('instance:a');
    const fixture = await render();

    const card = fixture.nativeElement.querySelector('app-workboard-card button') as HTMLButtonElement;
    expect(card.getAttribute('aria-pressed')).toBe('true');
    card.click();
    expect(store.selectItem).toHaveBeenCalledWith('instance:a');
  });

  it('delegates workspace selection to the store', async () => {
    const fixture = await render();
    const select = fixture.nativeElement.querySelector('.wb-workspace-select') as HTMLSelectElement;
    select.value = '/repo/project';
    select.dispatchEvent(new Event('change'));
    expect(store.selectWorkspace).toHaveBeenCalledWith('/repo/project');
  });

  it('renders a source-specific warning + Retry while other cards remain', async () => {
    const lanes = emptyLanes();
    lanes.working = [item({ id: 'instance:a', title: 'Alpha' })];
    store.lanes.set(lanes);
    store.loopError.set('store offline');
    const fixture = await render();

    expect(fixture.nativeElement.textContent).toContain('store offline');
    const retry = fixture.nativeElement.querySelector('.wb-source-error button') as HTMLButtonElement;
    expect(retry.textContent?.trim()).toBe('Retry');
    retry.click();
    expect(store.retryLoops).toHaveBeenCalled();
    // Other source cards still render.
    expect(fixture.nativeElement.textContent).toContain('Alpha');
  });

  it('renders the memory-review source warning + Retry when the review source fails', async () => {
    const lanes = emptyLanes();
    lanes.working = [item({ id: 'instance:a', title: 'Alpha' })];
    store.lanes.set(lanes);
    store.memoryReviewError.set('review store offline');
    const fixture = await render();

    expect(fixture.nativeElement.textContent).toContain('Memory reviews: review store offline');
    const retry = fixture.nativeElement.querySelector('.wb-source-error button') as HTMLButtonElement;
    expect(retry.textContent?.trim()).toBe('Retry');
    retry.click();
    expect(store.retryMemoryReviews).toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('Alpha');
  });

  it('keeps existing cards during a refresh (no empty-state swap)', async () => {
    const lanes = emptyLanes();
    lanes.working = [item({ id: 'instance:a', title: 'Alpha' })];
    store.lanes.set(lanes);
    store.refreshing.set(true);
    const fixture = await render();
    expect(fixture.nativeElement.textContent).toContain('Alpha');
    expect(fixture.nativeElement.querySelector('.wb-lane[data-lane="working"] .wb-lane-empty')).toBeNull();
  });

  // ── Task 7: detail pane ──

  it('shows a placeholder when nothing is selected', async () => {
    const fixture = await render();
    expect(fixture.nativeElement.querySelector('.wb-detail-placeholder')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('app-instance-detail')).toBeNull();
    expect(fixture.nativeElement.querySelector('app-workboard-source-summary')).toBeNull();
  });

  it('renders the embedded instance transcript for an instance-linked selection only', async () => {
    store.selectedItemId.set('instance:a');
    store.selectedWorkboardItem.set(item({ id: 'instance:a', instanceId: 'inst-1' }));
    const fixture = await render();
    expect(fixture.nativeElement.querySelector('app-instance-detail')).toBeTruthy();
    // No second source-summary transcript implementation.
    expect(fixture.nativeElement.querySelector('app-workboard-source-summary')).toBeNull();
  });

  it('renders the source summary for a selection with no linked instance', async () => {
    store.selectedItemId.set('automation-run:r');
    store.selectedWorkboardItem.set(
      item({
        id: 'automation-run:r',
        instanceId: undefined,
        primary: { kind: 'automation-run', id: 'r', rawStatus: 'failed', phase: 'failed', lane: 'needs-you', attentionLevel: 'failed', updatedAt: NOW, terminal: true },
      }),
    );
    const fixture = await render();
    expect(fixture.nativeElement.querySelector('app-workboard-source-summary')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('app-instance-detail')).toBeNull();
  });

  it('navigates to the specialist route from the source summary', async () => {
    store.selectedItemId.set('repo-job:b');
    store.selectedWorkboardItem.set(
      item({
        id: 'repo-job:b',
        instanceId: undefined,
        primary: { kind: 'repo-job', id: 'b', rawStatus: 'failed', phase: 'failed', lane: 'needs-you', attentionLevel: 'failed', updatedAt: NOW, terminal: true },
      }),
    );
    const fixture = await render();
    const open = fixture.nativeElement.querySelector('.wb-summary-open') as HTMLButtonElement;
    open.click();
    expect(router.navigateByUrl).toHaveBeenCalledWith('/tasks');
  });

  it('Back to Work clears the selection', async () => {
    store.selectedItemId.set('instance:a');
    store.selectedWorkboardItem.set(item({ id: 'instance:a', instanceId: 'inst-1' }));
    const fixture = await render();
    const back = fixture.nativeElement.querySelector('.wb-back') as HTMLButtonElement;
    expect(back).toBeTruthy();
    expect(back.textContent?.trim()).toBe('← Back to Work');
    back.click();
    expect(store.clearSelection).toHaveBeenCalled();
  });

  it('is headed Work, with the lanes labelled Work lanes', async () => {
    const fixture = await render();
    expect(fixture.nativeElement.querySelector('h1.wb-title')?.textContent?.trim()).toBe('Work');
    expect(fixture.nativeElement.querySelector('section.wb-board')?.getAttribute('aria-label')).toBe('Work lanes');
  });

  it('closes the detail view gracefully when the selected item disappears', async () => {
    store.selectedItemId.set('instance:a');
    store.selectedWorkboardItem.set(item({ id: 'instance:a', instanceId: 'inst-1' }));
    const fixture = await render();
    expect(fixture.nativeElement.querySelector('app-instance-detail')).toBeTruthy();

    store.selectedWorkboardItem.set(null);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-instance-detail')).toBeNull();
    expect(fixture.nativeElement.querySelector('.wb-detail-placeholder')).toBeTruthy();
  });
});

describe('workboardSpecialistTarget', () => {
  it.each([
    ['repo-job', '/tasks'],
    ['automation-run', '/automations?automationId=job-1'],
    ['loop-run', '/'],
    ['instance', '/'],
    ['memory-review', '/memory-review'],
  ] as const)('routes %s to its specialist page', (kind, route) => {
    const source = item();
    source.primary.kind = kind;
    if (kind === 'automation-run') source.automationId = 'job-1';
    expect(workboardSpecialistTarget(source)?.route).toBe(route);
  });
});
