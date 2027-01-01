import { computed, signal, ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoopOutstandingItemPayload } from '@contracts/schemas/loop';
import type { PlanQueueItemDto } from '@contracts/schemas/plan-queue';
import type { NeedsYouEntry } from '../../../../shared/attention/needs-you';
import type { AwayRunCard } from '../../../../shared/types/away-recap-summary';
import type { SinceLastLookedFinishedJob, SinceLastLookedSummary } from '../../../../shared/types/since-last-looked.types';
import { LoopIpcService } from '../../core/services/ipc/loop-ipc.service';
import { SinceLastLookedIpcService } from '../../core/services/ipc/since-last-looked-ipc.service';
import { SessionNavigator } from '../../core/services/session-navigator.service';
import { PermissionApprovalsStore } from '../../core/state/permission-approvals.store';
import { SessionWatcherStore } from '../../core/state/session-watcher.store';
import { SideChatStore } from '../../core/state/side-chat.store';
import { SinceLastLookedStore } from '../../core/state/since-last-looked.store';
import { dayAndTime } from '../settings/spare-usage-status-line';
import { NeedsYouStore } from '../workboard/needs-you.store';
import { SinceLastLookedPageComponent } from './since-last-looked-page.component';

const specDirectory = dirname(fileURLToPath(import.meta.url));
const template = readFileSync(resolve(specDirectory, './since-last-looked-page.component.html'), 'utf8');
const styles = readFileSync(resolve(specDirectory, './since-last-looked-page.component.scss'), 'utf8');

await resolveComponentResources((url) => {
  if (url.endsWith('since-last-looked-page.component.html')) return Promise.resolve(template);
  if (url.endsWith('since-last-looked-page.component.scss')) return Promise.resolve(styles);
  // The request row draws a loop's question with its own component.
  if (url.includes('loop-question-row')) return Promise.resolve(readFileSync(resolve(specDirectory, '../loop', url), 'utf8'));
  return Promise.reject(new Error(`Unexpected resource: ${url}`));
});

const SINCE = Date.UTC(2026, 11, 22, 9, 0);
const NOW = Date.UTC(2026, 11, 23, 9, 0);

function job(id: string, item: Partial<PlanQueueItemDto> = {}): SinceLastLookedFinishedJob {
  return {
    at: SINCE + 60_000,
    workspaceCwd: '/repo',
    item: { id, sourceRef: `/repo/docs/plans/${id}_plan.md`, workerReport: null, ...item } as PlanQueueItemDto,
  };
}

function summaryOf(jobs: SinceLastLookedFinishedJob[], total = jobs.length): SinceLastLookedSummary {
  return { since: SINCE, now: NOW, finished: { total, jobs }, lines: [], loops: [] };
}

function entry(id: string, title: string): NeedsYouEntry {
  return { key: `permission-request:${id}`, source: 'permission-request', kind: 'answer', title, instanceId: id, since: 1, version: '1' };
}

function loop(runId: string, outcome: AwayRunCard['outcome'], goal: string): AwayRunCard {
  return {
    runId, chatId: `chat-${runId}`, goal, outcome, status: 'completed', iterations: 1, durationMs: 1,
    costCents: 0, outstandingCount: 0, endReason: null,
  };
}

describe('SinceLastLookedPageComponent', () => {
  const get = vi.fn();
  const mark = vi.fn();
  const openSession = vi.fn();
  const entries = signal<NeedsYouEntry[]>([]);
  const outstanding = signal<LoopOutstandingItemPayload[]>([]);
  const needsYou = { entries, count: computed(() => entries().length), outstanding, markSeen: vi.fn() };
  let fixture: ComponentFixture<SinceLastLookedPageComponent>;

  beforeEach(() => {
    get.mockReset();
    mark.mockReset().mockResolvedValue({ success: true });
    openSession.mockReset();
    entries.set([]);
    outstanding.set([]);
    TestBed.configureTestingModule({
      imports: [SinceLastLookedPageComponent],
      providers: [
        provideRouter([]),
        { provide: SinceLastLookedIpcService, useValue: { get, mark } },
        { provide: NeedsYouStore, useValue: needsYou },
        // What the request row itself asks for.
        { provide: SessionNavigator, useValue: { openSession } },
        { provide: LoopIpcService, useValue: {} },
        { provide: SideChatStore, useValue: { attentionList: () => [] } },
        { provide: PermissionApprovalsStore, useValue: { now: signal(NOW) } },
        { provide: SessionWatcherStore, useValue: { flagFor: () => undefined } },
      ],
    });
  });

  /** Lets requests that have already been answered finish. */
  const flush = () => new Promise((resolve) => setTimeout(resolve));

  async function settle(): Promise<void> {
    await flush();
    fixture.detectChanges();
  }

  /** Opens the page with whatever `get` answers. */
  async function show(): Promise<HTMLElement> {
    fixture = TestBed.createComponent(SinceLastLookedPageComponent);
    fixture.detectChanges();
    await settle();
    return fixture.nativeElement as HTMLElement;
  }

  function open(summary: SinceLastLookedSummary): Promise<HTMLElement> {
    get.mockResolvedValue({ success: true, data: summary });
    return show();
  }

  /** Leaves the page and lets the save finish. */
  async function leave(): Promise<void> {
    fixture.destroy();
    await flush();
  }

  const alerts = (page: HTMLElement) => Array.from(page.querySelectorAll('[role="alert"]')).map(text);

  const text = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ').trim();
  const links = (page: HTMLElement) => Array.from(page.querySelectorAll('a'))
    .map((link) => [text(link), link.getAttribute('href')]);
  const headings = (page: HTMLElement) => Array.from(page.querySelectorAll('h2')).map(text);
  /** Each "Other things Harness did" row, as the words of its parts. */
  const otherRows = (page: HTMLElement) => Array.from(page.querySelectorAll('[aria-labelledby="slq-other-heading"] li'))
    .map((row) => Array.from(row.children).map(text));

  it('shows its title, the time it counts from, and the empty text when nothing finished', async () => {
    const page = await open(summaryOf([]));

    expect(text(page.querySelector('h1'))).toBe('Since you last looked');
    expect(text(page.querySelector('.slq-since'))).toBe(`Since ${dayAndTime(SINCE)}.`);
    expect(headings(page)).toEqual(['Finished (0)', 'Needs you (0)']);
    expect(text(page.querySelector('.slq-empty'))).toBe('Nothing has finished since you last looked.');
    expect(page.querySelector('li')).toBeNull();
    expect(links(page)).toEqual([]);
  });

  it('does not say nothing finished before the first read arrives', () => {
    get.mockReturnValue(new Promise(() => undefined));
    fixture = TestBed.createComponent(SinceLastLookedPageComponent);
    fixture.detectChanges();

    const page = fixture.nativeElement as HTMLElement;
    expect(alerts(page)).toEqual([]);
    expect(headings(page)).toEqual(['Needs you (0)']);
    expect(text(page)).not.toContain('Nothing has finished');
    expect(page.querySelector('.slq-since')).toBeNull();
  });

  it('names a plain job from its document and links to it in Plan Queue', async () => {
    const page = await open(summaryOf([job('desk-crm')]));

    expect(text(page.querySelector('h2'))).toBe('Finished (1)');
    expect(text(page.querySelector('h3'))).toBe('desk-crm');
    expect(page.querySelector('.slq-step')).toBeNull();
    expect(page.querySelector('.slq-summary')).toBeNull();
    expect(text(page.querySelector('.slq-time'))).toBe(dayAndTime(SINCE + 60_000));
    expect(links(page)).toEqual([
      ['Open in Plan Queue', '/plan-queue?document=%2Frepo%2Fdocs%2Fplans%2Fdesk-crm_plan.md'],
    ]);
  });

  it('shows a title, the step and the start of the summary for a step job', async () => {
    const summary = `Changed /Users/someone/repo/src/a.ts. ${'x'.repeat(300)}`;
    const page = await open(summaryOf([job('steps', {
      title: 'ABC-1 Tidy the desk',
      step: { number: 3, position: 3, of: 22, waitingFor: null },
      workerReport: { summary, asBuilt: '', checksRun: [], deferredChecks: [], followUps: [] },
    })]));

    expect(text(page.querySelector('h3'))).toBe('ABC-1 Tidy the desk');
    expect(text(page.querySelector('.slq-step'))).toBe('Step 3 of 22');
    const shown = 'Changed …/a.ts. '.concat('x'.repeat(300)).slice(0, 200);
    expect(text(page.querySelector('.slq-summary'))).toBe(`${shown}…`);
  });

  it('counts the jobs it does not list and links to the Plan Queue', async () => {
    const page = await open(summaryOf([job('one'), job('two')], 33));

    expect(text(page.querySelector('h2'))).toBe('Finished (33)');
    expect(page.querySelectorAll('li')).toHaveLength(2);
    expect(text(page.querySelector('.slq-more'))).toBe('And 31 more. Open the Plan Queue');
    expect(links(page).at(-1)).toEqual(['Open the Plan Queue', '/plan-queue']);
  });

  it('has no "more" line when every job is listed', async () => {
    const page = await open(summaryOf([job('one')]));

    expect(page.querySelector('.slq-more')).toBeNull();
  });

  it('reads when it opens and marks what it showed as looked at when it is left', async () => {
    await open(summaryOf([job('one')]));
    expect(get).toHaveBeenCalledTimes(1);
    expect(mark).not.toHaveBeenCalled();

    fixture.destroy();

    expect(mark).toHaveBeenCalledExactlyOnceWith(NOW);
  });

  it('keeps its read from the notice row, even one that answers after the page is left', async () => {
    let answer: (response: unknown) => void = () => undefined;
    get.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await show();

    await leave();
    answer({ success: true, data: summaryOf([job('one')]) });
    await flush();

    expect(TestBed.inject(SinceLastLookedStore).counts()).toEqual({ finished: 0, other: 0 });
  });

  it('marks nothing when it is left before anything could be read', () => {
    get.mockReturnValue(new Promise(() => undefined));
    fixture = TestBed.createComponent(SinceLastLookedPageComponent);
    fixture.detectChanges();

    fixture.destroy();

    expect(mark).not.toHaveBeenCalled();
  });

  it.each([
    ['refused', () => Promise.resolve({ success: false, error: { message: 'boom' } })],
    ['rejected', () => Promise.reject(new Error('boom'))],
  ] as const)('says a %s read failed rather than showing an empty page, and reads again on request', async (_how, fail) => {
    get.mockImplementation(fail);
    const page = await show();

    expect(alerts(page)).toEqual(['Harness could not load what happened since you last looked. Try again']);
    expect(headings(page)).toEqual(['Needs you (0)']);

    get.mockResolvedValue({ success: true, data: summaryOf([job('one')]) });
    (page.querySelector('button') as HTMLButtonElement).click();
    await settle();

    expect(alerts(page)).toEqual([]);
    expect(text(page.querySelector('h2'))).toBe('Finished (1)');
  });

  it('does not show jobs already looked at when the read on reopening fails', async () => {
    await open(summaryOf([job('reviewed')]));
    get.mockResolvedValue({ success: false, error: { message: 'boom' } });
    await leave();
    expect(mark).toHaveBeenCalledExactlyOnceWith(NOW);

    const page = await show();

    expect(alerts(page)).toEqual(['Harness could not load what happened since you last looked. Try again']);
    expect(page.querySelector('li')).toBeNull();
    expect(headings(page)).toEqual(['Needs you (0)']);
    expect(page.querySelector('.slq-since')).toBeNull();
  });

  it.each([
    ['the save is still on its way', () => mark.mockReturnValue(new Promise(() => undefined))],
    ['the save has answered', () => undefined],
  ])('shows nothing from before until its own read answers, reopened while %s', async (_when, hold) => {
    await open(summaryOf([job('reviewed')]));
    hold();
    await leave();
    get.mockReturnValue(new Promise(() => undefined));

    const page = await show();

    expect(mark).toHaveBeenCalledExactlyOnceWith(NOW);
    expect(alerts(page)).toEqual([]);
    expect(headings(page)).toEqual(['Needs you (0)']);
    expect(page.querySelector('li')).toBeNull();
    expect(page.querySelector('.slq-since')).toBeNull();
  });

  it('marks nothing when it is left before its own read answers, whatever was read earlier', async () => {
    await open(summaryOf([job('one')]));
    await leave();
    get.mockReturnValue(new Promise(() => undefined));
    await show();

    await leave();

    expect(mark).toHaveBeenCalledTimes(1);
  });

  it('keeps and marks its own read when the notice row reads something else meanwhile', async () => {
    const page = await open(summaryOf([job('shown')]));
    get.mockResolvedValue({ success: true, data: { ...summaryOf([job('later')]), now: NOW + 1 } });

    await TestBed.inject(SinceLastLookedStore).refresh();
    fixture.detectChanges();

    expect(Array.from(page.querySelectorAll('h3')).map(text)).toEqual(['shown']);
    await leave();
    expect(mark).toHaveBeenCalledExactlyOnceWith(NOW);
  });

  it('reads again when Harness comes to the front, and marks what it then showed', async () => {
    const page = await open(summaryOf([]));
    get.mockResolvedValue({ success: true, data: { ...summaryOf([job('overnight')]), now: NOW + 1 } });

    window.dispatchEvent(new Event('focus'));
    await settle();

    expect(headings(page)).toEqual(['Finished (1)', 'Needs you (0)']);
    expect(Array.from(page.querySelectorAll('h3')).map(text)).toEqual(['overnight']);
    await leave();
    expect(mark).toHaveBeenCalledExactlyOnceWith(NOW + 1);
  });

  it('does not mark a read that answers as the page is left, before it could be drawn', async () => {
    await open(summaryOf([]));
    get.mockResolvedValue({ success: true, data: { ...summaryOf([job('overnight')]), now: NOW + 1 } });
    // A notification does this: it brings Harness to the front and opens a session at once.
    window.dispatchEvent(new Event('focus'));
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();

    await leave();

    expect(mark).toHaveBeenCalledExactlyOnceWith(NOW);
  });

  it('keeps what it showed when the read on coming to the front fails', async () => {
    const page = await open(summaryOf([job('one')]));
    get.mockResolvedValue({ success: false, error: { message: 'boom' } });

    window.dispatchEvent(new Event('focus'));
    await settle();

    expect(alerts(page)).toEqual([]);
    expect(Array.from(page.querySelectorAll('h3')).map(text)).toEqual(['one']);
    await leave();
    expect(mark).toHaveBeenCalledExactlyOnceWith(NOW);
  });

  it('keeps what it read when a second "Try again" fails after the first worked', async () => {
    get.mockResolvedValue({ success: false, error: { message: 'boom' } });
    const page = await show();
    const button = page.querySelector('button') as HTMLButtonElement;
    get.mockResolvedValueOnce({ success: true, data: summaryOf([job('one')]) });
    button.click();
    button.click();
    await settle();

    expect(get).toHaveBeenCalledTimes(3);
    expect(alerts(page)).toEqual([]);
    expect(page.querySelectorAll('li')).toHaveLength(1);
    await leave();
    expect(mark).toHaveBeenCalledExactlyOnceWith(NOW);
  });

  it('says when leaving did not save the time, until a save succeeds', async () => {
    await open(summaryOf([job('one')]));
    mark.mockResolvedValue({ success: false, error: { message: 'disk full' } });
    await leave();

    const page = await show();
    expect(alerts(page)).toEqual([
      'Harness could not save that you looked, so things you have already seen may show again.',
    ]);
    expect(page.querySelectorAll('li')).toHaveLength(1);

    mark.mockResolvedValue({ success: true });
    await leave();
    expect(alerts(await show())).toEqual([]);
  });

  it('shows the Needs you list with its number, one request row per entry in order', async () => {
    entries.set([entry('b', 'Allow the second tool'), entry('a', 'Allow the first tool')]);
    const page = await open(summaryOf([]));

    expect(headings(page)).toEqual(['Finished (0)', `Needs you (${TestBed.inject(NeedsYouStore).count()})`]);
    expect(headings(page)[1]).toBe('Needs you (2)');
    const rows = Array.from(page.querySelectorAll('app-needs-you-request-row'));
    expect(rows.map((row) => text(row.querySelector('.request-title'))))
      .toEqual(['Allow the second tool', 'Allow the first tool']);
    expect(page.textContent).not.toContain('Nothing needs you.');

    (rows[0].querySelector('button') as HTMLButtonElement).click();
    expect(openSession).toHaveBeenCalledExactlyOnceWith('b');
  });

  it('makes each Needs you row one list item, a loop question included', async () => {
    outstanding.set([{
      id: 'q', loopRunId: 'loop', chatId: 'a', workspaceCwd: '/repo', kind: 'open-question', status: 'open',
      loopStatus: 'paused', firstSeenRound: 1, riskClass: null, userResponse: null, recommendedAnswer: null,
      text: 'Which file?', createdAt: 1, updatedAt: 1, resolvedAt: null,
    }]);
    entries.set([
      entry('a', 'Allow the tool'),
      { key: 'loop-question:q', source: 'loop-question', kind: 'answer', title: 'Question', since: 2, version: '2' },
    ]);
    const page = await open(summaryOf([]));

    const items = Array.from(page.querySelectorAll('[aria-labelledby="slq-needs-you-heading"] [role="listitem"]'));
    expect(items).toHaveLength(2);
    expect(items.filter((item) => item.parentElement?.closest('[role="listitem"], li'))).toEqual([]);
    expect(items[1].closest('app-loop-question-row')).not.toBeNull();
  });

  it('follows the Needs you list while open, and says when nothing needs you', async () => {
    const page = await open(summaryOf([]));
    const section = page.querySelector('[aria-labelledby="slq-needs-you-heading"]');
    expect(Array.from(section?.children ?? []).map(text)).toEqual(['Needs you (0)', 'Nothing needs you.']);

    entries.set([entry('a', 'Allow the tool')]);
    fixture.detectChanges();

    expect(text(section?.querySelector('h2') ?? null)).toBe('Needs you (1)');
    expect(page.querySelectorAll('app-needs-you-request-row')).toHaveLength(1);
    expect(text(section)).not.toContain('Nothing needs you.');
  });

  it('has no "Other things Harness did" group without lines or ended loop runs', async () => {
    const page = await open(summaryOf([job('one')]));

    expect(headings(page)).toEqual(['Finished (1)', 'Needs you (0)']);
    expect(page.textContent).not.toContain('Other things Harness did');
  });

  it('lists added lines, with a link only for a line that has a route', async () => {
    const page = await open({
      ...summaryOf([]),
      lines: [
        { key: 'learning:1', at: NOW, text: 'Learned two things.', route: '/plan-queue?document=%2Frepo%2Fa_plan.md', linkLabel: 'Open' },
        { key: 'tidy:1', at: SINCE, text: 'Tidied old sessions.' },
      ],
    });

    expect(headings(page).at(-1)).toBe('Other things Harness did (2)');
    expect(otherRows(page)).toEqual([['Learned two things.', 'Open'], ['Tidied old sessions.']]);
    expect(links(page)).toEqual([['Open', '/plan-queue?document=%2Frepo%2Fa_plan.md']]);
    expect(page.querySelector('a')?.getAttribute('aria-label')).toBe('Open: Learned two things.');
    expect(page.querySelector('button')).toBeNull();
  });

  it('words each ended loop run by how it ended and opens its session', async () => {
    const page = await open({
      ...summaryOf([]),
      lines: [{ key: 'tidy:1', at: SINCE, text: 'Tidied old sessions.' }],
      loops: [loop('one', 'needs-you', 'Fix the build'), loop('two', 'stopped-short', 'Tidy the desk'), loop('three', 'finished', 'Add a test')],
    });

    expect(headings(page).at(-1)).toBe('Other things Harness did (4)');
    expect(otherRows(page)).toEqual([
      ['Tidied old sessions.'],
      ['Loop needs you: Fix the build', 'Open session'],
      ['Loop stopped short: Tidy the desk', 'Open session'],
      ['Loop finished: Add a test', 'Open session'],
    ]);

    const buttons = page.querySelectorAll('button');
    expect(buttons[1].getAttribute('aria-label')).toBe('Open session: Loop stopped short: Tidy the desk');
    buttons[1].click();
    expect(openSession).toHaveBeenCalledExactlyOnceWith('chat-two');
  });
});
