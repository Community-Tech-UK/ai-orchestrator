import { ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanQueueSetAsideStartResult } from '@contracts/schemas/plan-queue';
import { PlanQueueIpcService } from '../../../core/services/ipc/plan-queue-ipc.service';
import { PlanQueueSetAsideStore } from '../../../core/state/plan-queue-set-aside.store';
import { copyFor } from '../../../shared/tooltip/tooltip-copy';
import { followed, followedJob, progressOf, wordsOf as text } from '../plan-queue-set-aside.test-helpers';
import { PlanQueueFollowUpComponent } from './plan-queue-follow-up.component';

const directory = dirname(fileURLToPath(import.meta.url));
await resolveComponentResources((url) => {
  const name = url.split('/').at(-1)!;
  return Promise.resolve(name.startsWith('plan-queue-follow-up.') ? readFileSync(resolve(directory, name), 'utf8') : '');
});

describe('PlanQueueFollowUpComponent', () => {
  let fixture: ComponentFixture<PlanQueueFollowUpComponent>;
  let element: HTMLElement;
  const ipc = { setAsideList: vi.fn(), startSetAsideAgent: vi.fn(), setAsideStop: vi.fn(), setAsideCheckAgain: vi.fn(), onSetAsideChanged: vi.fn(() => () => undefined) };
  const all = (selector: string): HTMLElement[] => [...element.querySelectorAll<HTMLElement>(selector)];
  const show = async (...projects: ReturnType<typeof followed>[]): Promise<void> => {
    ipc.setAsideList.mockResolvedValue({ success: true, data: { projects } });
    await TestBed.inject(PlanQueueSetAsideStore).load();
    fixture.detectChanges();
  };
  const setAside = (...folders: string[]): void => {
    fixture.componentRef.setInput('runs', folders.map((folder) => ({ id: `run-${folder}`, workspaceCwd: folder })));
    fixture.componentRef.setInput('items', folders.map((folder) => ({ id: `item-${folder}`, runId: `run-${folder}` })));
    fixture.detectChanges();
  };
  const settle = async (): Promise<void> => { await fixture.whenStable(); fixture.detectChanges(); };

  beforeEach(async () => {
    vi.clearAllMocks();
    ipc.setAsideList.mockResolvedValue({ success: true, data: { projects: [] } });
    ipc.startSetAsideAgent.mockResolvedValue({ success: true, data: { projects: [] } });
    ipc.setAsideStop.mockResolvedValue({ success: true, data: null });
    ipc.setAsideCheckAgain.mockResolvedValue({ success: true, data: null });
    await TestBed.configureTestingModule({ imports: [PlanQueueFollowUpComponent], providers: [{ provide: PlanQueueIpcService, useValue: ipc }] }).compileComponents();
    fixture = TestBed.createComponent(PlanQueueFollowUpComponent);
    element = fixture.nativeElement;
    fixture.detectChanges();
  });

  it('shows nothing when nothing is set aside or followed', () => {
    expect(text(element)).toBe('');
  });

  it('says beside the button what it covers, what it can do and that it costs usage', () => {
    setAside('/work/a');
    const words = text(element.querySelector('.pq-sort-out > p'));
    for (const phrase of ['every set-aside job in every project', 'a search or status hides', 'without the final checks', 'discarded work for 30 days', 'fix faults in a project or in Harness itself', 'commits those fixes on this computer but never pushes', 'provider usage']) expect(words).toContain(phrase);
  });

  it('sends one press for everything, then says what happened in each project, a failure included', async () => {
    setAside('/work/big', '/work/busy', '/work/same', '/work/also', '/work/bad');
    const results: PlanQueueSetAsideStartResult[] = [
      { workspaceCwd: '/work/big', outcome: 'started', jobs: 12, added: 12, instanceId: 'a', message: null },
      { workspaceCwd: '/work/busy', outcome: 'joined', jobs: 5, added: 1, instanceId: 'b', message: null },
      { workspaceCwd: '/work/same', outcome: 'already-active', jobs: 5, added: 0, instanceId: 'c', message: null },
      { workspaceCwd: '/work/also', outcome: 'already-active', jobs: 5, added: 0, instanceId: 'd', message: null },
      { workspaceCwd: '/work/bad', outcome: 'failed', jobs: 2, added: 2, instanceId: null, message: 'No provider is available.' },
    ];
    let reply!: (value: unknown) => void;
    ipc.startSetAsideAgent.mockReturnValue(new Promise((done) => { reply = done; }));
    const button = element.querySelector<HTMLButtonElement>('.pq-sort-out-all')!;
    button.click(); button.click();
    fixture.detectChanges();
    expect(text(element.querySelector('.pq-follow-summary'))).toBe('Starting…');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    reply({ success: true, data: { projects: results } });
    await vi.waitFor(() => expect(TestBed.inject(PlanQueueSetAsideStore).startingAll()).toBe(false));
    fixture.detectChanges();
    expect(ipc.startSetAsideAgent.mock.calls).toEqual([[undefined]]);
    expect(text(element.querySelector('.pq-follow-summary'))).toBe('Started following 12 jobs in big. Added 1 job in busy. Every set-aside job in same and also was already included. bad could not be started. No provider is available.');
    expect(button.getAttribute('aria-disabled')).not.toBe('true');
  });

  it('announces progress apart from what the press did, and narrows by status, never by colour alone', async () => {
    await show(followed(progressOf('/work/a', [followedJob('a', 'working'), followedJob('b', 'needs-you'), followedJob('c', 'repairing'), followedJob('d', 'waiting-worker')])));
    expect(all('[role="status"]').map(text)).toEqual(['', 'Of 4 documents, 2 in progress, 1 waiting for a worker and 1 needs you.']);
    const filters = () => all('.pq-follow-filter').map((button) => `${text(button)} ${button.getAttribute('aria-pressed')}`);
    expect(filters()).toEqual(['All true', 'In progress (2) false', 'Waiting for a worker (1) false', 'Need you (1) false']);
    all('.pq-follow-filter')[2].click();
    fixture.detectChanges();
    expect(fixture.componentInstance.group()).toBe('waiting');
    // The chosen status stays on offer once nothing has it.
    await show(followed(progressOf('/work/a', [followedJob('a', 'working')], { revision: 2 })));
    expect(filters()).toEqual(['All false', 'In progress (1) false', 'Waiting for a worker (0) true']);
    all('.pq-follow-filter')[2].click();
    expect(fixture.componentInstance.group()).toBeNull();
  });

  it('keeps the report, and says the session has ended apart from the jobs, with nothing left set aside', async () => {
    await show(followed(progressOf('/work/a', [followedJob('a', 'working', { onList: false }), followedJob('fix', 'waiting-worker', { role: 'linked', onList: false }), followedJob('other', 'needs-you', { role: 'linked', onList: false })], { agent: { status: 'idle' } })));
    const row = element.querySelector('.pq-sort-out-project')!;
    expect(text(row)).toContain('a (0 jobs set aside) Session finished its turn Read its report');
    expect(text(row)).toContain('Harness is following these jobs. Of 1 document, 1 in progress. 2 repairs and other linked jobs: 1 waiting for a worker, 1 needs you.');
    expect(element.querySelector('.pq-sort-out-all')).toBeNull();
    const opened: string[] = [];
    fixture.componentInstance.openAgent.subscribe((id) => opened.push(id));
    row.querySelector<HTMLButtonElement>('.pq-sort-out-open')!.click();
    expect(opened).toEqual(['agent-1']);
  });

  it('does not say every job still has its outcome once some have moved since', async () => {
    await show(followed(progressOf('/work/a', [followedJob('a', 'landed')], { state: 'finished', endedAt: 200 })));
    const row = () => text(element.querySelector('.pq-sort-out-project'));
    expect(row()).toContain('Every job reached an outcome');
    expect(row()).not.toContain('moved since');
    await show(followed(progressOf('/work/a', [followedJob('a', 'working')], { state: 'finished', endedAt: 200, revision: 2 })));
    expect(row()).toContain('Harness stopped following then, and some have moved since. Of 1 document, 1 in progress.');
  });

  it('stops following a project, saying that running jobs carry on, and offers to start again', async () => {
    setAside('/work/a');
    await show(followed(progressOf('/work/a', [followedJob('a', 'not-attempted')])));
    const stop = element.querySelector<HTMLButtonElement>('.pq-follow-stop')!;
    expect(text(stop)).toBe('Stop following this project');
    expect(stop.getAttribute('aria-label')).toBe('Stop following this project: a');
    expect(text(stop.parentElement)).toContain('Queued and running jobs carry on.');
    ipc.setAsideList.mockResolvedValue({ success: true, data: { projects: [followed(progressOf('/work/a', [followedJob('a', 'not-attempted')], { revision: 2, state: 'stopped', endedAt: 200 }))] } });
    stop.click();
    await settle();
    expect(ipc.setAsideStop).toHaveBeenCalledWith('/work/a');
    expect(text(element.querySelector('.pq-sort-out-project'))).toContain('Follow-up stopped');
    expect(element.querySelector('.pq-follow-stop')).toBeNull();
    element.querySelector<HTMLButtonElement>('.pq-sort-out-start')!.click();
    expect(ipc.startSetAsideAgent).toHaveBeenCalledWith('/work/a');
  });

  it('shows what went wrong without opening anything, with the way to retry it', async () => {
    await show(followed(progressOf('/work/a', [followedJob('a', 'held-up')], { agent: { status: 'failed', problem: 'The agent could not be started: no usage left.' } })),
      { ok: false, workspaceCwd: '/work/b', message: 'Could not check progress.' });
    const troubles = all('.pq-follow-trouble').map(text);
    expect(troubles).toEqual(['a: The agent could not be started: no usage left. Check again', 'b: Could not check progress. Retry']);
    element.querySelector<HTMLButtonElement>('.pq-follow-trouble .pq-check-again')!.click();
    await settle();
    expect(ipc.setAsideCheckAgain).toHaveBeenCalledWith({ workspaceCwd: '/work/a' });

    ipc.setAsideList.mockResolvedValueOnce({ success: false, error: { message: 'Database busy' } });
    element.querySelector<HTMLButtonElement>('.pq-follow-retry')!.click();
    await settle();
    expect(text(element.querySelector('[role="alert"]'))).toBe('Could not check progress, so this may be out of date. Database busy Retry');
    expect(element.querySelector('.pq-follow-line')).not.toBeNull();
    element.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    await settle();
    expect(element.querySelector('[role="alert"]')).toBeNull();
  });

  it('says when a project\'s agent is waiting for James, and opens its session', async () => {
    await show(followed(progressOf('/work/a', [followedJob('a', 'not-attempted')], { agent: { status: 'asking' } })));
    const line = element.querySelector('.pq-follow-trouble')!;
    expect(text(line)).toBe('a: The agent needs your permission or an answer before it can carry on. Open its session');
    expect(text(element.querySelector('.pq-sort-out-project'))).toContain('Session waiting for you');
    const opened: string[] = [];
    fixture.componentInstance.openAgent.subscribe((id) => opened.push(id));
    line.querySelector('button')!.click();
    expect(opened).toEqual(['agent-1']);
  });

  it('puts what only James can settle on the page, with where to answer it', async () => {
    fixture.componentRef.setInput('answerable', new Set(['queued']));
    await show(followed(progressOf('/work/a', [followedJob('a', 'needs-you'), followedJob('queued', 'needs-you')], { questions: [
      { need: 'decision', question: 'Keep the old export?', recommendation: 'Drop it', tried: 'Read both callers', unlocks: 'The merge', itemIds: ['a'] },
      { need: 'decision', question: 'Which name?', recommendation: null, tried: null, unlocks: null, itemIds: ['queued'] },
    ] })));
    const [asked, queued] = all('.pq-follow-questions li');
    expect(text(asked)).toBe('Keep the old export? a, 1 job. Recommended: Drop it Already tried: Read both callers What it unlocks: The merge Answer in its session');
    expect(text(queued)).toBe('Which name? a, 1 job. Answer on the Now tab');
    let shown = 0;
    fixture.componentInstance.showQuestions.subscribe(() => { shown += 1; });
    queued.querySelector('button')!.click();
    expect(shown).toBe(1);
  });

  it('offers a way to answer when the session has closed, or when the answer goes to the job itself', async () => {
    await show(followed(progressOf('/work/a', [followedJob('a', 'needs-you'), followedJob('b', 'needs-you', { next: 'Give what it asks for, then Resume the job.' })], { agent: { status: 'gone' }, questions: [
      { need: 'decision', question: 'Keep the old export?', recommendation: 'Drop it', tried: null, unlocks: null, itemIds: ['a'] },
      { need: 'approval', question: 'Sign the test account in', recommendation: null, tried: null, unlocks: null, itemIds: ['b'] },
    ] })));
    const [decision, approval] = all('.pq-follow-questions li');
    expect(text(decision)).toBe('Keep the old export? a, 1 job. Recommended: Drop it Reopen its session to answer');
    expect(text(approval)).toBe('Sign the test account in a, 1 job. Give what it asks for, then Resume the job.');
    expect(approval.querySelector('button')).toBeNull();
    const opened: string[] = [];
    fixture.componentInstance.openAgent.subscribe((id) => opened.push(id));
    decision.querySelector('button')!.click();
    const row = element.querySelector('.pq-sort-out-project')!;
    expect(text(row)).toContain('Session closed Reopen its session');
    row.querySelector<HTMLButtonElement>('.pq-sort-out-open')!.click();
    expect(opened).toEqual(['agent-1', 'agent-1']);
    fixture.componentRef.setInput('reopening', true);
    fixture.detectChanges();
    expect(text(element.querySelector('[role="status"]'))).toContain('Reopening its session…');
    // Back under a new id: every offer leads to that copy.
    fixture.componentRef.setInput('reopening', false);
    fixture.componentRef.setInput('openThreads', new Map([['thread-1', 'agent-2']]));
    fixture.detectChanges();
    expect(text(row)).toContain('Session open Open its session');
    expect(text(all('.pq-follow-questions button')[0])).toBe('Answer in its session');
    row.querySelector<HTMLButtonElement>('.pq-sort-out-open')!.click();
    expect(opened.at(-1)).toBe('agent-2');
  });

  it('keeps the keyboard in place when a press removes its own button', async () => {
    document.body.append(element);
    const job = followedJob('a', 'held-up', { canCheckAgain: true });
    setAside('/work/a');
    await show(followed(progressOf('/work/a', [job], { agent: { status: 'idle', problem: 'The agent was stopped.' } })));
    (element.querySelector('details') as HTMLDetailsElement).open = true;
    const next = (revision: number, state: 'open' | 'stopped') => ({ success: true, data: { projects: [followed(progressOf('/work/a', [{ ...job, canCheckAgain: false }], { revision, state, agent: { status: 'idle' } }))] } });
    const press = async (selector: string): Promise<void> => {
      const button = element.querySelector<HTMLButtonElement>(selector)!;
      button.focus(); button.click();
      await settle();
      expect(button.isConnected).toBe(false);
    };
    ipc.setAsideList.mockResolvedValue(next(2, 'open'));
    await press('.pq-follow-trouble .pq-check-again');
    expect(document.activeElement).toBe(element.querySelector('#pq-follow-line'));
    ipc.setAsideList.mockResolvedValue(next(3, 'stopped'));
    await press('.pq-follow-stop');
    expect(document.activeElement).toBe(element.querySelector('.pq-sort-out-project button'));
    // The chosen status goes when All replaces it.
    fixture.componentRef.setInput('group', 'finished');
    fixture.detectChanges();
    const chosen = all('.pq-follow-filter').find((button) => button.getAttribute('aria-pressed') === 'true')!;
    chosen.focus(); chosen.click();
    fixture.detectChanges(); await settle();
    expect(chosen.isConnected).toBe(false);
    expect(document.activeElement).toBe(element.querySelector('#pq-follow-line'));
    element.remove();
  });

  it('still reaches a session from before presses were recorded', () => {
    setAside('/work/a');
    fixture.componentRef.setInput('agents', new Map([['/work/a', { state: 'finished', instanceId: 'old' }]]));
    fixture.detectChanges();
    expect(text(element.querySelector('.pq-sort-out-project'))).toBe('a (1 job set aside) Session finished its turn Read its report Sort out again');
    expect(element.querySelector('.pq-follow-line')).toBeNull();
    expect(copyFor('planQueue.goWithRecommendationsStarting')).toBe('Already starting. Wait a moment.');
  });
});
