import { ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanQueueItemDto } from '@contracts/schemas/plan-queue';
import type { SinceLastLookedFinishedJob, SinceLastLookedSummary } from '../../../../shared/types/since-last-looked.types';
import { SinceLastLookedIpcService } from '../../core/services/ipc/since-last-looked-ipc.service';
import { dayAndTime } from '../settings/spare-usage-status-line';
import { SinceLastLookedPageComponent } from './since-last-looked-page.component';

const specDirectory = dirname(fileURLToPath(import.meta.url));
const template = readFileSync(resolve(specDirectory, './since-last-looked-page.component.html'), 'utf8');
const styles = readFileSync(resolve(specDirectory, './since-last-looked-page.component.scss'), 'utf8');

await resolveComponentResources((url) => {
  if (url.endsWith('since-last-looked-page.component.html')) return Promise.resolve(template);
  if (url.endsWith('since-last-looked-page.component.scss')) return Promise.resolve(styles);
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

describe('SinceLastLookedPageComponent', () => {
  const get = vi.fn();
  const mark = vi.fn();
  let fixture: ComponentFixture<SinceLastLookedPageComponent>;

  beforeEach(() => {
    get.mockReset();
    mark.mockReset().mockResolvedValue({ success: true });
    TestBed.configureTestingModule({
      imports: [SinceLastLookedPageComponent],
      providers: [provideRouter([]), { provide: SinceLastLookedIpcService, useValue: { get, mark } }],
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

  /** Leaves the page and lets the save and the read after it finish. */
  async function leave(): Promise<void> {
    fixture.destroy();
    await flush();
  }

  const alerts = (page: HTMLElement) => Array.from(page.querySelectorAll('[role="alert"]')).map(text);

  const text = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ').trim();
  const links = (page: HTMLElement) => Array.from(page.querySelectorAll('a'))
    .map((link) => [text(link), link.getAttribute('href')]);

  it('shows its title, the time it counts from, and the empty text when nothing finished', async () => {
    const page = await open(summaryOf([]));

    expect(text(page.querySelector('h1'))).toBe('Since you last looked');
    expect(text(page.querySelector('.slq-since'))).toBe(`Since ${dayAndTime(SINCE)}.`);
    expect(text(page.querySelector('h2'))).toBe('Finished (0)');
    expect(text(page.querySelector('.slq-empty'))).toBe('Nothing has finished since you last looked.');
    expect(page.querySelector('li')).toBeNull();
    expect(links(page)).toEqual([]);
  });

  it('does not say nothing finished before the first read arrives', () => {
    get.mockReturnValue(new Promise(() => undefined));
    fixture = TestBed.createComponent(SinceLastLookedPageComponent);
    fixture.detectChanges();

    const page = fixture.nativeElement as HTMLElement;
    expect(text(page)).toBe('Since you last looked');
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

    expect(alerts(page)).toEqual(['Harness could not load what finished. Try again']);
    expect(page.querySelector('.slq-empty')).toBeNull();

    get.mockResolvedValue({ success: true, data: summaryOf([job('one')]) });
    (page.querySelector('button') as HTMLButtonElement).click();
    await settle();

    expect(alerts(page)).toEqual([]);
    expect(text(page.querySelector('h2'))).toBe('Finished (1)');
  });

  it('does not show jobs already looked at when the reads after leaving fail', async () => {
    await open(summaryOf([job('reviewed')]));
    get.mockResolvedValue({ success: false, error: { message: 'boom' } });
    await leave();
    expect(mark).toHaveBeenCalledExactlyOnceWith(NOW);

    const page = await show();

    expect(alerts(page)).toEqual(['Harness could not load what finished. Try again']);
    expect(page.querySelector('li')).toBeNull();
    expect(page.querySelector('h2')).toBeNull();
    expect(page.querySelector('.slq-since')).toBeNull();
  });

  it.each([
    ['the save is still on its way', () => mark.mockReturnValue(new Promise(() => undefined))],
    ['the read after the save is still on its way', () => get.mockReturnValue(new Promise(() => undefined))],
    ['the read after the save has answered', () => undefined],
  ])('shows nothing from before until its own read answers, reopened while %s', async (_when, hold) => {
    await open(summaryOf([job('reviewed')]));
    hold();
    await leave();
    get.mockReturnValue(new Promise(() => undefined));

    const page = await show();

    expect(mark).toHaveBeenCalledExactlyOnceWith(NOW);
    expect(text(page)).toBe('Since you last looked');
  });

  it('marks nothing when it is left before its own read answers, whatever was read earlier', async () => {
    await open(summaryOf([job('one')]));
    await leave();
    get.mockReturnValue(new Promise(() => undefined));
    await show();

    await leave();

    expect(mark).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['fails', { success: false, error: { message: 'boom' } }],
    ['answers', { success: true, data: { ...summaryOf([]), since: NOW, now: NOW + 5 } }],
  ])('keeps and marks its own read when the read after an earlier visit\'s save %s later', async (_how, late) => {
    await open(summaryOf([job('reviewed')]));
    let answerSave: (response: { success: boolean }) => void = () => undefined;
    mark.mockReturnValueOnce(new Promise((resolve) => { answerSave = resolve; }));
    await leave();
    const own = { ...summaryOf([job('new')]), now: NOW + 1 };
    const page = await open(own);
    expect(text(page.querySelector('h3'))).toBe('new');

    get.mockResolvedValue(late);
    answerSave({ success: true });
    await settle();

    expect(get).toHaveBeenCalledTimes(3);
    expect(alerts(page)).toEqual([]);
    expect(text(page.querySelector('.slq-since'))).toBe(`Since ${dayAndTime(SINCE)}.`);
    expect(Array.from(page.querySelectorAll('h3')).map(text)).toEqual(['new']);
    await leave();
    expect(mark.mock.calls).toEqual([[NOW], [own.now]]);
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
});
