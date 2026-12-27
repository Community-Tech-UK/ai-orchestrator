/**
 * A goal that finished its work and only waits for the person's sign-off.
 * The finished state below is the shape of a real saved run (a question asked with /goal, no check command).
 */
import { NO_ERRORS_SCHEMA, ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LoopStatePayload } from '@contracts/schemas/loop';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { defaultLoopConfig } from '../../../../shared/types/loop.types';
import { CLIPBOARD_SERVICE } from '../../core/services/clipboard.service';
import { FileIpcService } from '../../core/services/ipc/file-ipc.service';
import { LoopIpcService } from '../../core/services/ipc/loop-ipc.service';
import { LoopStore } from '../../core/state/loop.store';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import { LoopControlComponent } from './loop-control.component';

const TEMPLATE = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), './loop-control.component.html'), 'utf8');
await resolveComponentResources((url) =>
  Promise.resolve(url.endsWith('loop-control.component.html') ? TEMPLATE : ''));

const STARTED = 1_798_391_703_254;
const ROUND_ENDED = STARTED + 36_561;
const ANSWER = 'The largest file is **data.bin** (5 MB).\n\n- found with `du`\n\n<promise>DONE</promise>';
const FAILURE = 'Completion cannot be confirmed: nothing could check it.';

function finishedState(over: Record<string, unknown> = {}): LoopStatePayload {
  const config = defaultLoopConfig('/tmp/project', 'Which file is the largest?');
  return {
    id: 'loop-1', chatId: 'chat-1', status: 'paused', currentStage: 'IMPLEMENT',
    totalIterations: 1, totalTokens: 2000, totalCostCents: 5, startedAt: STARTED, endedAt: null,
    globalPauseClock: { pausedMs: 0, pausedAt: ROUND_ENDED },
    pendingInterventions: [], terminalIntentHistory: [], completedFileRenameObserved: false,
    doneSentinelPresentAtStart: false, planChecklistFullyCheckedAtStart: false, uncompletedPlanFilesAtStart: [],
    manualReviewOnly: true, completionAttempts: 0, announceThenHaltNudgeCount: 0, loopTasksLedgerResolvedAtStart: false,
    tokensSinceLastTestImprovement: 0, highestTestPassCount: 0, iterationsOnCurrentStage: 1, recentWarnIterationSeqs: [],
    lastCompletionOutcome: 'unverifiable',
    config: { ...config, goalIntent: 'investigation', completion: { ...config.completion, verifyCommand: '' } },
    latestFinalAudit: auditWith([UNCHECKED]),
    lastIteration: round(),
    ...over,
  } as unknown as LoopStatePayload;
}

const UNCHECKED = {
  severity: 'review', code: 'repo-state-unavailable',
  message: 'Verify command did not run; operator review is required before accepting completion.',
};

function auditWith(findings: unknown[], status = 'needs-review') {
  return {
    status, ranAt: ROUND_ENDED, findings, changedFiles: [],
    coverage: {
      criteriaTotal: 0, criteriaVerified: 0, criteriaUnverified: 0,
      verifyCommandRan: false, repoComparisonRan: true, cleanlinessScanRan: true,
    },
  };
}

function round(over: Record<string, unknown> = {}) {
  return {
    id: 'iter-0', loopRunId: 'loop-1', seq: 0, stage: 'IMPLEMENT', startedAt: STARTED + 60, endedAt: ROUND_ENDED,
    childInstanceId: 'child-1', tokens: 2000, costCents: 5, filesChanged: [], filesRead: [], toolCalls: [], errors: [],
    unresolvedToolCalls: false, testPassCount: null, testFailCount: null, workHash: 'hash', outputSimilarityToPrev: null,
    outputExcerpt: ANSWER.slice(0, 20), outputFull: ANSWER, progressVerdict: 'OK', progressSignals: [],
    completionSignalsFired: [], verifyStatus: 'not-run', verifyOutputExcerpt: '', ...over,
  };
}

type Listener = (data: Record<string, unknown>) => void;

describe('loop panel while a finished run waits for sign-off', () => {
  let fixture: ComponentFixture<LoopControlComponent>;
  let listeners: Record<string, Listener[]>;
  let ipc: Record<string, ReturnType<typeof vi.fn>>;
  let openPath: MockInstance<FileIpcService['openPath']>;

  beforeEach(async () => {
    TestBed.resetTestingModule();
    listeners = {};
    const calls: Record<string, ReturnType<typeof vi.fn>> = {
      intervene: vi.fn().mockResolvedValue({ success: true, data: { ok: true } }),
      resume: vi.fn().mockImplementation(async () => ({
        success: true, data: { ok: true, state: finishedState({ status: 'running', lastCompletionOutcome: undefined }) },
      })),
      acceptCompletion: vi.fn().mockResolvedValue({ success: true, data: { ok: true } }),
      cancel: vi.fn().mockResolvedValue({ success: true, data: { ok: true } }),
      listOutstanding: vi.fn().mockResolvedValue({ success: true, data: { items: [] } }),
      listRunsForChat: vi.fn().mockResolvedValue({ success: true, data: { runs: [] } }),
      getIterations: vi.fn().mockResolvedValue({ success: true, data: { iterations: [] } }),
      getState: vi.fn(),
      reportViewFocus: vi.fn(),
    };
    // Every `onXxx` subscription records its listener, so a test can raise that event by name.
    ipc = new Proxy(calls, {
      get: (target, name) => {
        if (typeof name !== 'string') return undefined;
        if (/^on[A-Z]/.test(name) && !target[name]) {
          target[name] = vi.fn((cb: Listener) => { (listeners[name] ??= []).push(cb); return () => undefined; });
        }
        return target[name];
      },
    });
    TestBed.overrideComponent(LoopControlComponent, {
      set: { template: TEMPLATE, templateUrl: undefined, styles: [], styleUrl: undefined, styleUrls: [], schemas: [NO_ERRORS_SCHEMA] },
    });
    await TestBed.configureTestingModule({
      imports: [LoopControlComponent],
      providers: [
        LoopStore,
        { provide: LoopIpcService, useValue: ipc },
        { provide: CLIPBOARD_SERVICE, useValue: { lastResult: () => null, copyText: vi.fn().mockResolvedValue({ ok: true }) } },
      ],
    }).compileComponents();
    openPath = vi.spyOn(TestBed.inject(FileIpcService), 'openPath').mockResolvedValue(true);
    fixture = TestBed.createComponent(LoopControlComponent);
    (fixture.componentInstance as unknown as { chatId: () => string }).chatId = () => 'chat-1';
    fixture.detectChanges();
  });

  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const raise = (name: string, data: Record<string, unknown>): void => {
    listeners[name].forEach((cb) => cb({ loopRunId: 'loop-1', ...data }));
    fixture.detectChanges();
  };
  const show = (state: LoopStatePayload): void => raise('onStateChanged', { state });
  /** The live order: the run is on screen, main reports the pause, then the unconfirmed finish. */
  const finishLive = (state = finishedState()): void => {
    show({ ...state, status: 'running', lastCompletionOutcome: undefined });
    show(state);
    raise('onClaimedDoneButFailed', { signal: 'done-promise', failure: FAILURE });
  };
  const buttons = (label: string): HTMLButtonElement[] =>
    Array.from(el().querySelectorAll('button')).filter((b) => b.textContent?.trim() === label);
  const card = (): HTMLElement | null => el().querySelector('.sign-off');
  const settle = async (): Promise<void> => {
    await fixture.whenStable();
    await new Promise((done) => setTimeout(done, 0));
    fixture.detectChanges();
  };

  it('says it finished, shows the answer and has no red or blocked step', () => {
    finishLive();
    expect(card()?.querySelector('.sign-off__title')?.textContent?.trim()).toBe('Finished');
    expect(card()?.textContent).toContain('Check the answer, then accept it. Nothing has checked it automatically.');
    const answer = card()?.querySelector('.sign-off__answer') as HTMLElement;
    expect(answer.querySelector('strong')?.textContent).toBe('data.bin');
    expect(answer.textContent).not.toMatch(/promise|DONE/);
    expect(el().querySelector('.loop-banner')).toBeNull();
    expect(el().querySelectorAll('[data-state="blocked"], [data-state="needs-review"], [data-state="failed"]')).toHaveLength(0);
    expect(el().textContent).not.toMatch(/blocked|verify command|fresh-eyes|stays paused until you resume/i);
    expect(el().querySelector('[data-step-id="work"]')?.getAttribute('data-state')).toBe('done');
    expect(el().querySelector('[data-step-id="decision"]')?.textContent).toMatch(/Your sign-off\s*waiting for you/);
  });

  it('shows each action once, with no Resume, Hint or Follow-up beside them', () => {
    finishLive();
    for (const label of ['Accept as complete', 'Ask for more work', 'Stop', 'Inspect']) {
      expect(buttons(label), label).toHaveLength(1);
    }
    for (const label of ['Resume', 'Hint', 'Follow-up', 'Keep iterating (hint)']) {
      expect(buttons(label), label).toHaveLength(0);
    }
  });

  it('leaves the wait out of the time and counts one round as one round', () => {
    finishLive();
    const strip = el().querySelector('.ls-text')?.textContent ?? '';
    expect(strip).toContain('1 round run');
    expect(strip).not.toContain('1 rounds');
    expect(strip).toMatch(/total 3[67]s/);
    show(finishedState({ totalIterations: 2 }));
    expect(el().querySelector('.ls-text')?.textContent).toContain('2 rounds run');
  });

  it('looks the same after a restart, when no event was seen', () => {
    show(finishedState());
    expect(card()).not.toBeNull();
    expect(buttons('Accept as complete')).toHaveLength(1);
  });

  it('says work, not answer, when the goal was not a question', () => {
    const state = finishedState();
    state.config.goalIntent = 'implementation';
    finishLive(state);
    expect(card()?.textContent).toContain('Check the work, then accept it.');
  });

  it('never runs script or markup an answer carries', () => {
    finishLive(finishedState({ lastIteration: round({ outputFull: 'Hi <img src=x onerror="alert(1)"><script>alert(2)</script>' }) }));
    const answer = card()?.querySelector('.sign-off__answer') as HTMLElement;
    expect(answer.textContent).toContain('Hi');
    expect(answer.innerHTML).not.toMatch(/onerror|<script/);
  });

  it('opens a file named in the answer from the folder the run worked in', () => {
    finishLive(finishedState({ lastIteration: round({ outputFull: 'See `notes.txt`.' }) }));
    (card()?.querySelector('[data-file-path="notes.txt"]') as HTMLElement).click();
    expect(openPath).toHaveBeenCalledWith('/tmp/project/notes.txt');
  });

  it('names only the choices on screen when the status is hovered', () => {
    finishLive();
    const pill = fixture.debugElement.query(By.css('.ls-pill'));
    expect(pill.injector.get(AioTooltipDirective).appTooltip()).toBe('The work is finished. Accept it, ask for more, or stop.');
  });

  it('accepts from the card', async () => {
    finishLive();
    buttons('Accept as complete')[0].click();
    await settle();
    expect(ipc['acceptCompletion']).toHaveBeenCalledWith('loop-1');
  });

  it('asks before stopping, without saying a step is cut off', () => {
    finishLive();
    buttons('Stop')[0].click();
    fixture.detectChanges();
    const question = el().querySelector('.loop-stop-confirm') as HTMLElement;
    expect(question.textContent).toContain('Stop this loop without accepting its work?');
    expect(question.textContent).not.toContain('step in progress');
    expect(buttons('Go back')).toHaveLength(1);
    expect(ipc['cancel']).not.toHaveBeenCalled();
  });

  it('sends the request, then starts another round', async () => {
    finishLive();
    buttons('Ask for more work')[0].click();
    fixture.detectChanges();
    await fixture.componentInstance.onHintSubmitted('Also list the three smallest files.');
    expect(ipc['intervene'].mock.calls[0].slice(0, 2)).toEqual(['loop-1', 'Also list the three smallest files.']);
    expect(ipc['resume']).toHaveBeenCalledWith('loop-1');
    expect(ipc['intervene'].mock.invocationCallOrder[0]).toBeLessThan(ipc['resume'].mock.invocationCallOrder[0]);
  });

  it('does not start another round when the request could not be sent', async () => {
    ipc['intervene'].mockResolvedValue({ success: false, error: { message: 'no such loop' } });
    finishLive();
    buttons('Ask for more work')[0].click();
    await fixture.componentInstance.onHintSubmitted('More please');
    expect(ipc['resume']).not.toHaveBeenCalled();
  });

  it('keeps an accepted run calm, and says nothing checked it', () => {
    finishLive();
    show(finishedState({
      status: 'completed-needs-review', endedAt: ROUND_ENDED + 2_400_000, lastCompletionOutcome: 'accepted',
      endReason: 'operator accepted completion; no verify command — needs review', endEvidence: { acceptedUnchecked: true },
    }));
    const summary = el().querySelector('.loop-summary') as HTMLElement;
    expect(summary.querySelector('.lsum-status-pill')?.textContent?.trim()).toBe('Finished: you accepted it');
    expect(summary.querySelector('.lsum-reason')?.textContent).toContain('Nothing checked it automatically');
    expect(summary.querySelector('.lsum-line')?.textContent).toMatch(/· 3[67]s ·/);
    expect(summary.querySelectorAll('[data-state="blocked"]')).toHaveLength(0);
  });

  describe('a real problem keeps its warning', () => {
    const reviewer = (): LoopStatePayload['config'] => {
      const config = finishedState().config;
      return { ...config, completion: { ...config.completion, crossModelReview: { enabled: true } } } as LoopStatePayload['config'];
    };
    const cases: [string, () => LoopStatePayload][] = [
      ['a reviewer that gave no verdict', () => finishedState({ config: reviewer() })],
      ['a failed check', () => finishedState({ manualReviewOnly: false, lastIteration: round({ verifyStatus: 'failed' }) })],
      ['checks that passed but a review that did not finish', () => finishedState({ manualReviewOnly: false, lastIteration: round({ verifyStatus: 'passed' }) })],
      ['a final audit that found a fault', () => finishedState({
        latestFinalAudit: auditWith([UNCHECKED, { severity: 'blocking', code: 'ledger-open', message: 'LOOP_TASKS.md still has 2 open item(s).' }], 'failed'),
      })],
      ['a plan with unproven items', () => finishedState({
        latestFinalAudit: auditWith([UNCHECKED, { severity: 'review', code: 'plan-criteria-unproven', message: '2 plan criteria lack evidence.' }]),
      })],
      ['a round that made no progress', () => finishedState({ lastIteration: round({ progressVerdict: 'CRITICAL' }) })],
      ['a finish check waiting for a decision', () => finishedState({ endEvidence: { finishChecks: [{ check: 'verify', result: 'failed' }] } })],
      ['a pause before any round finished', () => finishedState({ lastIteration: undefined, totalIterations: 0 })],
    ];

    it.each(cases)('%s', (_name, state) => {
      finishLive(state());
      expect(card()).toBeNull();
      expect(el().querySelector('.loop-banner')).not.toBeNull();
      expect(el().querySelector('[data-step-id="work"]')?.getAttribute('data-state')).toBe('blocked');
      expect(buttons('Resume').length).toBeGreaterThan(0);
    });

    it.each([
      ['BLOCKED', 'BLOCKED'],
      ['STEP_FAILED', 'PAUSED · A STEP FAILED'],
    ])('a pause raised with %s', (id, pill) => {
      show(finishedState());
      raise('onPausedNoProgress', { signal: { id, verdict: 'CRITICAL', message: 'It needs help.' } });
      expect(card()).toBeNull();
      expect(el().querySelector('.ls-pill')?.textContent?.trim()).toBe(pill);
      expect(el().querySelector('.loop-banner')).not.toBeNull();
    });

    it('a failed step saved with the run, after a restart', () => {
      const state = finishedState({ endEvidence: { attemptOutcome: 'failed' } });
      state.config.onFailedStep = 'pause';
      show(state);
      expect(card()).toBeNull();
      expect(el().querySelector('.ls-pill')?.textContent?.trim()).toBe('PAUSED · A STEP FAILED');
    });

    it('a loop paused by hand is not called finished', () => {
      show(finishedState({ lastCompletionOutcome: undefined }));
      expect(card()).toBeNull();
      expect(buttons('Resume').length).toBeGreaterThan(0);
    });
  });
});
