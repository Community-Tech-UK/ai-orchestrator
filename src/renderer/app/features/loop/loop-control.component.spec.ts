import {
  NO_ERRORS_SCHEMA,
  signal,
  ɵresolveComponentResources as resolveComponentResources,
} from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { By } from '@angular/platform-browser';
import type { LoopIterationPayload, LoopStatePayload } from '@contracts/schemas/loop';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIPBOARD_SERVICE } from '../../core/services/clipboard.service';
import { LoopIpcService, type LoopActivityPayload } from '../../core/services/ipc/loop-ipc.service';
import { ReactionIpcService } from '../../core/services/ipc/reaction-ipc.service';
import { LoopStore } from '../../core/state/loop.store';
import { ToolLoopAlertStore } from '../../core/state/tool-loop-alert.store';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import { LoopPanelOpenerService } from './loop-panel-opener.service';
import { LoopControlComponent } from './loop-control.component';
import { HelpDrawerService } from '../../shared/help/help-drawer.service';

// Angular verifies standalone component resources before TestBed applies the
// metadata override below, so resolve the extracted stylesheet for JIT tests.
/**
 * The template moved out of the component (B5 pushed the file past its LOC
 * ratchet), so it has to be loaded for real here — resolving it to '' would
 * render nothing and every DOM assertion below would pass or fail for the
 * wrong reason. Unrelated components left in the shared registry by other
 * specs still resolve to empty.
 */
const LOOP_CONTROL_TEMPLATE = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), './loop-control.component.html'),
  'utf8',
);

await resolveComponentResources((url) =>
  Promise.resolve(url.endsWith('loop-control.component.html') ? LOOP_CONTROL_TEMPLATE : ''));


/**
 * The pill's explanation lives in its `[appTooltip]` input, not in a DOM
 * attribute. It deliberately carries no `aria-label`: the span has visible text,
 * so that text is its accessible name, and `role="img"` + `aria-label` would
 * replace it (gates 9 and 10).
 */
function verdictTooltip(fixture: ComponentFixture<LoopControlComponent>): string {
  const el = fixture.debugElement.query(By.css('.ls-verdict'));
  expect(el, 'expected the verdict pill to render').toBeTruthy();
  return el.injector.get(AioTooltipDirective).appTooltip() ?? '';
}

describe('LoopControlComponent', () => {
  let fixture: ComponentFixture<LoopControlComponent>;
  let listeners: {
    stateChanged: Listener<{ loopRunId: string; state: LoopStatePayload }>[];
    iterationStarted: Listener<{ loopRunId: string; seq: number; stage: string }>[];
    activity: Listener<LoopActivityPayload>[];
    pausedNoProgress: Listener<{ loopRunId: string; signal: { id: string; message: string; verdict: string } }>[];
    freshEyesBlocked: Listener<Record<string, unknown>>[];
  };
  let ipc: {
    start: ReturnType<typeof vi.fn>;
    pause: ReturnType<typeof vi.fn>;
    resume: ReturnType<typeof vi.fn>;
    intervene: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
    listOutstanding: ReturnType<typeof vi.fn>;
    listRunsForChat: ReturnType<typeof vi.fn>;
    getIterations: ReturnType<typeof vi.fn>;
    getState: ReturnType<typeof vi.fn>;
    onStateChanged: ReturnType<typeof vi.fn>;
    onIterationStarted: ReturnType<typeof vi.fn>;
    onOutstandingChanged: ReturnType<typeof vi.fn>;
    onActivity: ReturnType<typeof vi.fn>;
    onIterationComplete: ReturnType<typeof vi.fn>;
    onPausedNoProgress: ReturnType<typeof vi.fn>;
    onClaimedDoneButFailed: ReturnType<typeof vi.fn>;
    onTerminalIntentRecorded: ReturnType<typeof vi.fn>;
    onTerminalIntentRejected: ReturnType<typeof vi.fn>;
    onFreshEyesReviewStarted: ReturnType<typeof vi.fn>;
    onFreshEyesReviewPassed: ReturnType<typeof vi.fn>;
    onFreshEyesReviewFailed: ReturnType<typeof vi.fn>;
    onFreshEyesReviewBlocked: ReturnType<typeof vi.fn>;
    onBranchSelect: ReturnType<typeof vi.fn>;
    onSteeringDowngraded: ReturnType<typeof vi.fn>;
    onFollowUpDrained: ReturnType<typeof vi.fn>;
    onCompleted: ReturnType<typeof vi.fn>;
    onCompletedNeedsReview: ReturnType<typeof vi.fn>;
    onFailed: ReturnType<typeof vi.fn>;
    onCapReached: ReturnType<typeof vi.fn>;
    onError: ReturnType<typeof vi.fn>;
    acceptCompletion: ReturnType<typeof vi.fn>;
    reportViewFocus: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    TestBed.resetTestingModule();
    listeners = {
      stateChanged: [],
      iterationStarted: [],
      activity: [],
      pausedNoProgress: [],
      freshEyesBlocked: [],
    };
    ipc = {
      start: vi.fn(),
      pause: vi.fn().mockResolvedValue({ success: true, data: { ok: true, state: { ...activeState(), status: 'paused' } } }),
      resume: vi.fn().mockResolvedValue({ success: true, data: { ok: true, state: { ...activeState(), status: 'running' } } }),
      intervene: vi.fn().mockResolvedValue({ success: true, data: { ok: true } }),
      cancel: vi.fn().mockResolvedValue({ success: true, data: { ok: true } }),
      listOutstanding: vi.fn().mockResolvedValue({ success: true, data: { items: [] } }),
      listRunsForChat: vi.fn().mockResolvedValue({ success: true, data: { runs: [] } }),
      getIterations: vi.fn().mockResolvedValue({
        success: true,
        data: { iterations: [loopIteration()] },
      }),
      getState: vi.fn(),
      onStateChanged: vi.fn((cb) => subscribe(listeners.stateChanged, cb)),
      onIterationStarted: vi.fn((cb) => subscribe(listeners.iterationStarted, cb)),
      onOutstandingChanged: vi.fn(() => noop),
      onActivity: vi.fn((cb) => subscribe(listeners.activity, cb)),
      onIterationComplete: vi.fn(() => noop),
      onPausedNoProgress: vi.fn((cb) => subscribe(listeners.pausedNoProgress, cb)),
      onClaimedDoneButFailed: vi.fn(() => noop),
      onTerminalIntentRecorded: vi.fn(() => noop),
      onTerminalIntentRejected: vi.fn(() => noop),
      onFreshEyesReviewStarted: vi.fn(() => noop),
      onFreshEyesReviewPassed: vi.fn(() => noop),
      onFreshEyesReviewFailed: vi.fn(() => noop),
      onFreshEyesReviewBlocked: vi.fn((cb) => subscribe(listeners.freshEyesBlocked, cb)),
      onBranchSelect: vi.fn(() => noop),
      onSteeringDowngraded: vi.fn(() => noop),
      onFollowUpDrained: vi.fn(() => noop),
      onCompleted: vi.fn(() => noop),
      onCompletedNeedsReview: vi.fn(() => noop),
      onFailed: vi.fn(() => noop),
      onCapReached: vi.fn(() => noop),
      onError: vi.fn(() => noop),
      acceptCompletion: vi.fn().mockResolvedValue({ success: true, data: { ok: true } }),
      reportViewFocus: vi.fn(),
    };

    TestBed.overrideComponent(LoopControlComponent, {
      set: {
        // `set` replaces the metadata wholesale, which puts back the
        // unresolved `templateUrl` the resolver above already handled. Pass the
        // real template through so the override does not blank the component.
        template: LOOP_CONTROL_TEMPLATE,
        templateUrl: undefined,
        styles: [],
        styleUrl: undefined,
        styleUrls: [],
        schemas: [NO_ERRORS_SCHEMA],
      },
    });

    await TestBed.configureTestingModule({
      imports: [LoopControlComponent],
      providers: [
        LoopStore,
        { provide: LoopIpcService, useValue: ipc },
        { provide: CLIPBOARD_SERVICE, useValue: clipboardMock() },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(LoopControlComponent);
    fixture.componentRef.setInput('chatId', 'chat-1');
    fixture.detectChanges();
  });

  it('reports the loop its HUD shows, and reports none when the view is left (4a change 3)', () => {
    // The HUD starts with no loop on screen.
    expect(ipc.reportViewFocus).toHaveBeenCalledWith(null);
    ipc.reportViewFocus.mockClear();

    listeners.stateChanged.forEach((cb) => cb({ loopRunId: 'loop-1', state: activeState() }));
    fixture.detectChanges();
    expect(ipc.reportViewFocus).toHaveBeenLastCalledWith('loop-1');

    fixture.destroy();
    expect(ipc.reportViewFocus).toHaveBeenLastCalledWith(null);
  });

  it('stops reporting the loop once its run ends', () => {
    ipc.reportViewFocus.mockClear();
    listeners.stateChanged.forEach((cb) => cb({ loopRunId: 'loop-1', state: activeState() }));
    fixture.detectChanges();
    expect(ipc.reportViewFocus).toHaveBeenLastCalledWith('loop-1');
    ipc.reportViewFocus.mockClear();

    // The run ends: no loop is on screen in this HUD any more.
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: { ...activeState(), status: 'completed', endedAt: 1778310004000, endReason: 'done' },
    }));
    fixture.detectChanges();
    expect(ipc.reportViewFocus).toHaveBeenLastCalledWith(null);
  });

  it('opens an inspectable trace with persisted iterations and full activity', async () => {
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: activeState(),
    }));
    listeners.activity.forEach((cb) => cb({
      loopRunId: 'loop-1',
      seq: 1,
      stage: 'IMPLEMENT',
      kind: 'assistant',
      message: 'Read state files to orient, then edited the target service and ran focused tests.',
      timestamp: 1778310002000,
    }));
    fixture.detectChanges();

    const inspect = fixture.nativeElement.querySelector('.ls-actions button[aria-label="Inspect loop trace"]') as HTMLButtonElement;
    inspect.click();
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();

    expect(ipc.getIterations).toHaveBeenCalledWith('loop-1');
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Loop trace');
    expect(text).toContain('iteration output that explains the child work');
    expect(text).toContain('Repeating the same work');
    expect(text).toContain('same work hash repeated');
    expect(text).toContain('Completed-file rename — not enough to stop on its own');
    expect(text).toContain('Verify ran and failed.');
    expect(text).not.toContain('A:WARN');
    expect(text).toContain('src/main/orchestration/loop-runner.ts (+12/-3)');
    expect(text).toContain('Read state files to orient, then edited the target service and ran focused tests.');
  });

  it('asks before stopping and keeps isolated work on its branch', async () => {
    const state = activeState(); state.config.isolateLoopWorkspaces = true;
    listeners.stateChanged.forEach(cb => cb({ loopRunId: state.id, state })); fixture.detectChanges();
    (fixture.nativeElement.querySelector('.ls-actions .ls-stop') as HTMLButtonElement).click();
    await settle(fixture);
    expect(ipc.cancel).not.toHaveBeenCalled();
    const confirm = fixture.nativeElement.querySelector('.loop-stop-confirm') as HTMLElement;
    expect(confirm.textContent).toContain('kept and not merged');
    const buttons = Array.from(confirm.querySelectorAll('button'));
    expect(buttons.map(button => button.textContent?.trim())).toEqual(['Keep running', 'Stop loop']);
    buttons[0].click(); await settle(fixture); expect(ipc.cancel).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('.loop-stop-confirm')).toBeNull();
    (fixture.nativeElement.querySelector('.ls-actions .ls-stop') as HTMLButtonElement).click(); await settle(fixture);
    (fixture.nativeElement.querySelector('.loop-stop-confirm .ls-stop') as HTMLButtonElement).click(); await settle(fixture);
    expect(ipc.cancel).toHaveBeenCalledWith('loop-1');
  });

  it('shows a plain end with the raw completion code only in closed Details', () => {
    listeners.stateChanged.forEach(cb => cb({ loopRunId: 'loop-1', state: { ...activeState(), status: 'completed', endedAt: 1778310060000, endReason: 'signal=done-promise' } })); fixture.detectChanges();
    const summary = fixture.nativeElement.querySelector('.loop-summary') as HTMLElement;
    expect(summary.querySelector('.lsum-status-pill')?.textContent?.trim()).toBe('Finished');
    expect(summary.querySelector('.lsum-reason')?.textContent).toContain('checks passed');
    expect(summary.querySelector('.lsum-line')?.textContent).toContain('Rounds finished: 1');
    const details = summary.querySelector('.lsum-details') as HTMLDetailsElement;
    expect(details.open).toBe(false); expect(details.textContent).toContain('signal=done-promise');
  });

  it('heads the end card with the same headline the chat summary uses', () => {
    listeners.stateChanged.forEach(cb => cb({ loopRunId: 'loop-1', state: { ...activeState(), status: 'cap-reached', endedAt: 1778310060000, endReason: 'cap=cost after 1 iteration(s)' } })); fixture.detectChanges();
    const pill = fixture.nativeElement.querySelector('.lsum-status-pill') as HTMLElement;
    expect(pill.textContent?.trim()).toBe('Stopped at the spending limit before finishing');
    expect(fixture.nativeElement.querySelector('.lsum-title')?.textContent).not.toContain('cap reached');
  });

  it('does not show an unpriced review call as free on the end card', () => {
    listeners.stateChanged.forEach(cb => cb({ loopRunId: 'loop-1', state: { ...activeState(), status: 'completed-needs-review', endedAt: 1778310060000, totalTokens: 124, totalCostCents: 0,
      spendByPurpose: { review: { tokens: 124, costCents: 0, knownCents: 0, calls: 1, unknownCalls: 1 } } } })); fixture.detectChanges();
    const line = fixture.nativeElement.querySelector('.loop-summary .lsum-line')?.textContent;
    expect(line).toContain('cost unknown'); expect(line).not.toContain('$0.00');
  });

  it('folds the end card to its result until Show details is pressed, and folds again for the next run', () => {
    const end = (id: string) => {
      listeners.stateChanged.forEach(cb => cb({ loopRunId: id, state: { ...activeState(), id, status: 'cancelled', endedAt: 1778310060000, endReason: 'user cancelled' } }));
      fixture.detectChanges();
    };
    const card = () => fixture.nativeElement.querySelector('.loop-summary') as HTMLElement;
    const toggle = () => card().querySelector('.lsum-title-actions [aria-expanded]') as HTMLButtonElement;
    const details = () => card().querySelector(`#${toggle().getAttribute('aria-controls')}`) as HTMLElement;
    end('loop-1');
    expect((fixture.nativeElement as HTMLElement).classList).toContain('has-content');
    expect(toggle().textContent?.trim()).toBe('Show details');
    expect(details().hidden).toBe(true);
    expect(details().contains(card().querySelector('.lsum-line'))).toBe(true);
    expect(details().contains(card().querySelector('.lsum-prompt-actions'))).toBe(true);
    expect(card().querySelector('.lsum-reason')?.textContent).toContain('You stopped it.');
    expect(card().querySelector('.loop-timeline__steps')).toBeNull();

    toggle().click(); fixture.detectChanges();
    expect(toggle().textContent?.trim()).toBe('Hide details');
    expect(details().hidden).toBe(false);
    expect(card().querySelector('.loop-timeline__steps')).toBeTruthy();

    end('loop-2');
    expect(details().hidden).toBe(true);
  });

  it('unfolds the end card with its trace and closes the trace when folded, because Hide trace is inside the fold', () => {
    listeners.stateChanged.forEach(cb => cb({ loopRunId: 'loop-1', state: { ...activeState(), status: 'cancelled', endedAt: 1778310060000 } })); fixture.detectChanges();
    const toggle = fixture.nativeElement.querySelector('.lsum-title-actions [aria-expanded]') as HTMLButtonElement;
    fixture.componentInstance.onTimelineRecovery('review-now'); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.loop-inspector')).toBeTruthy();
    expect(toggle.textContent?.trim()).toBe('Hide details');
    toggle.click(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.loop-inspector')).toBeNull();
    expect(toggle.textContent?.trim()).toBe('Show details');

    fixture.componentInstance.onTimelineRecovery('review-now'); fixture.componentInstance.onToggleInspector(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.loop-inspector')).toBeNull();
    expect(toggle.textContent?.trim()).toBe('Hide details');
  });

  it('does not show an earlier run’s end card beside a loop that is running', () => {
    listeners.stateChanged.forEach(cb => cb({ loopRunId: 'loop-1', state: { ...activeState(), status: 'cancelled', endedAt: 1778310060000 } })); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.loop-summary')).toBeTruthy();
    listeners.stateChanged.forEach(cb => cb({ loopRunId: 'loop-2', state: { ...activeState(), id: 'loop-2' } })); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.loop-card')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.loop-summary')).toBeNull();
    expect((fixture.nativeElement as HTMLElement).classList).toContain('has-content');
  });

  it('dismisses Stop confirmation with Escape without cancelling', async () => {
    listeners.stateChanged.forEach(cb => cb({ loopRunId: 'loop-1', state: activeState() })); fixture.detectChanges();
    (fixture.nativeElement.querySelector('.ls-actions .ls-stop') as HTMLButtonElement).click(); await settle(fixture);
    const row = fixture.nativeElement.querySelector('.loop-stop-confirm') as HTMLElement;
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle(fixture);
    expect(ipc.cancel).not.toHaveBeenCalled(); expect(fixture.nativeElement.querySelector('.loop-stop-confirm')).toBeNull();
  });

  it('opens a provider-switch reattempt only after confirming the old run stops', async () => {
    listeners.stateChanged.forEach(cb => cb({ loopRunId: 'loop-1', state: { ...activeState(), status: 'provider-limit', endedAt: null } })); fixture.detectChanges();
    fixture.componentInstance.onTimelineRecovery('wait-or-switch-provider'); await settle(fixture);
    const opener = TestBed.inject(LoopPanelOpenerService);
    expect(opener.pending()).toBeNull(); expect(ipc.cancel).not.toHaveBeenCalled();
    (fixture.nativeElement.querySelector('.loop-stop-confirm .ls-stop') as HTMLButtonElement).click(); await settle(fixture);
    expect(opener.pending()).toMatchObject({ chatId: 'chat-1', seedMessage: 'goal', seedPrompt: 'continue', source: 'reattempt-past-run' });
  });

  it('keeps merge-held check evidence and branch names visible on the end card', () => {
    const state = { ...activeState(), status: 'completed-needs-review' as const, endedAt: 1778310060000, endEvidence: { mergeHold: true },
      worktreeLifecycle: { managedByAio: true as const, phase: 'preserved' as const, baseBranch: 'main', sessionBranch: 'task-loop', updatedAt: 1778310060000 } };
    listeners.stateChanged.forEach(cb => cb({ loopRunId: 'loop-1', state })); fixture.detectChanges();
    const reason = fixture.nativeElement.querySelector('.lsum-reason')?.textContent;
    expect(reason).toContain('Nothing was merged'); expect(reason).toContain('task-loop');
    expect((fixture.nativeElement.querySelector('.lsum-managed') as HTMLElement).hidden).toBe(false);
  });

  it('restores the failed-step pause label from checkpoint evidence without a live banner', () => {
    const state = { ...activeState(), status: 'paused' as const, endEvidence: { attemptOutcome: 'failed' } };
    state.config.onFailedStep = 'pause';
    listeners.stateChanged.forEach(cb => cb({ loopRunId: state.id, state })); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.ls-pill')?.textContent).toContain('PAUSED · A STEP FAILED');
    const pill = fixture.debugElement.query(By.css('.ls-pill'));
    expect(pill.injector.get(AioTooltipDirective).appTooltip()).toContain('Check the files');
  });

  it('routes the status-strip pause button to the active loop', async () => {
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: activeState(),
    }));
    fixture.detectChanges();

    const pause = fixture.nativeElement.querySelector('.ls-actions button[aria-label="Pause loop"]') as HTMLButtonElement;
    pause.click();
    await settle(fixture);

    expect(ipc.pause).toHaveBeenCalledWith('loop-1');
    expect(fixture.nativeElement.textContent).toContain('Resume');
  });

  it('opens Loop Mode help from the active loop actions', () => {
    listeners.stateChanged.forEach(cb => cb({ loopRunId: 'loop-1', state: activeState() }));
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector('.ls-actions app-help-link button') as HTMLButtonElement;
    expect(button.getAttribute('aria-label')).toBe('Help: Loop Mode');
    button.click();
    expect(TestBed.inject(HelpDrawerService).target()).toEqual({ topic: 'loop' });
  });

  it('shows resume controls for a restored provider-limit checkpoint', async () => {
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: { ...activeState(), status: 'provider-limit', endedAt: null },
    }));
    fixture.detectChanges();

    const resume = fixture.nativeElement.querySelector('.ls-actions button[aria-label="Resume loop"]') as HTMLButtonElement | null;
    expect(fixture.nativeElement.textContent).toContain('PROVIDER LIMIT');
    expect(resume).toBeTruthy();

    resume!.click();
    await settle(fixture);

    expect(ipc.resume).toHaveBeenCalledWith('loop-1');
  });

  it('announces an asynchronous blocked worktree lifecycle as an assertive alert', () => {
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: {
        ...activeState(),
        status: 'completed',
        endedAt: 1778310005000,
        endReason: 'completed but promotion blocked',
        worktreeLifecycle: {
          managedByAio: true,
          phase: 'blocked',
          baseBranch: 'main',
          sessionBranch: 'task-loop-1',
          sessionTip: 'abc123',
          lastError: 'root checkout has uncommitted changes',
          updatedAt: 1778310005000,
        },
      },
    }));
    fixture.detectChanges();

    const status = fixture.nativeElement.querySelector('.lsum-managed') as HTMLElement;
    expect(status.getAttribute('role')).toBe('alert');
    expect(status.hidden).toBe(false);
    expect(status.getAttribute('aria-live')).toBe('assertive');
    expect(status.getAttribute('aria-atomic')).toBe('true');
  });

  it('shows a read-only run-config summary while the loop is active (LF-8)', () => {
    listeners.stateChanged.forEach((cb) => cb({ loopRunId: 'loop-1', state: activeState() }));
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Run configuration');
    expect(text).toContain('Provider');
    expect(text).toContain('claude');           // provider value
    expect(text).toContain('same-session');     // context strategy value
    expect(text).toContain('1.00M tok');        // configured maxTokens is an active cap
  });

  it('renders the active run as one card whose strip states the iteration cap in words', () => {
    listeners.stateChanged.forEach((cb) => cb({ loopRunId: 'loop-1', state: activeState() }));
    fixture.detectChanges();

    const card = fixture.nativeElement.querySelector('.loop-card') as HTMLElement | null;
    expect(card).toBeTruthy();
    expect(card!.querySelector('.loop-status')).toBeTruthy();
    expect(card!.querySelector('app-loop-causal-timeline')).toBeTruthy();
    expect(card!.querySelector('.loop-activity')).toBeTruthy();
    expect(statusStripText().replace(/\s+/g, ' ')).toMatch(/· max \d+ ·/);
    // The strip carries cost; a second spend meter here would contradict its
    // "pending" wording with a fabricated "$0.00".
    expect(card!.querySelector('.loop-timeline__spend')).toBeNull();
  });

  it('folds the details while keeping the controls, questions and live updates available', async () => {
    listeners.stateChanged.forEach(cb => cb({ loopRunId: 'loop-1', state: activeState() }));
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const toggle = root.querySelector<HTMLButtonElement>('.ls-actions button[aria-controls]')!;
    const details = root.querySelector<HTMLElement>('.loop-details')!;
    expect(toggle.getAttribute('aria-controls')).toBe(details.id);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.textContent?.trim()).toBe('Hide details');
    expect(details.hidden).toBe(false);
    expect(root.querySelector('.loop-timeline__steps')).toBeTruthy();
    const live = root.querySelector('.loop-timeline__announcement[aria-live="polite"]')!;
    for (const selector of ['.loop-meta', '.loop-runcfg', '.loop-activity']) {
      expect(details.querySelector(selector)).toBeTruthy();
    }

    toggle.click();
    fixture.detectChanges();
    expect(details.hidden).toBe(true);
    expect(root.querySelector('.loop-timeline__steps')).toBeNull();
    expect(root.querySelector('.loop-timeline__next')).toBeNull();
    expect(root.querySelector('.lr-hint-warn')).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent?.trim()).toBe('Show details');
    for (const selector of ['.ls-pill', '.ls-actions .ls-stop', 'app-loop-questions-chip']) {
      expect(root.querySelector(selector)!.closest('[hidden]')).toBeNull();
    }
    listeners.activity.forEach(cb => cb({
      loopRunId: 'loop-1', seq: 1, stage: 'IMPLEMENT', kind: 'assistant',
      message: 'Checked the latest changes.', timestamp: 1778310002000,
    }));
    root.querySelector<HTMLButtonElement>('[aria-label="Pause loop"]')!.click();
    await settle(fixture);
    expect(ipc.pause).toHaveBeenCalledWith('loop-1');
    expect(root.querySelector('[aria-label="Resume loop"]')).toBeTruthy();
    expect(details.hidden).toBe(true);
    expect(live.isConnected).toBe(true);
    expect(live.closest('[hidden]')).toBeNull();
    expect(live.textContent).toContain('stays paused');

    toggle.click();
    fixture.detectChanges();
    expect(details.hidden).toBe(false);
    expect(root.querySelector('.loop-timeline__steps')).toBeTruthy();
    expect(details.querySelector('.loop-activity')?.textContent).toContain('Checked the latest changes.');
  });

  it('keeps the auto-merge warning visible when armed and folded', async () => {
    vi.spyOn(TestBed.inject(ReactionIpcService), 'getState').mockResolvedValue({
      success: true, data: { armed: true, autoMergeAllowed: true },
    });
    const state = { ...activeState(), chatId: 'chat-2' };
    fixture.componentRef.setInput('chatId', state.chatId);
    listeners.stateChanged.forEach(cb => cb({ loopRunId: state.id, state }));
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.loop-reactions .lr-hint-warn')?.textContent).toContain('Auto-merge armed');
    root.querySelector<HTMLButtonElement>('.ls-actions button[aria-controls]')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.loop-details[hidden]')).toBeTruthy();
    const warning = Array.from(root.querySelectorAll('.lr-hint-warn')).find(el => !el.closest('[hidden]'));
    expect(warning?.textContent).toContain('Auto-merge armed');
  });

  it('keeps the stuck tool hint visible while folded', () => {
    vi.spyOn(TestBed.inject(ToolLoopAlertStore), 'hasCriticalAlert').mockReturnValue(true);
    listeners.stateChanged.forEach(cb => cb({ loopRunId: 'loop-1', state: activeState() }));
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('.ls-actions button[aria-controls]')!.click();
    fixture.detectChanges();
    const hint = root.querySelector('app-inline-hint [role="note"]')!;
    expect(hint.textContent).toContain('Nothing will stop this loop but you');
    expect(hint.closest('[hidden]')).toBeNull();
  });

  it('offers provider recovery while folded and still requires stop confirmation', async () => {
    const state = activeState();
    listeners.stateChanged.forEach(cb => cb({ loopRunId: state.id, state }));
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('.ls-actions button[aria-controls]')!.click();
    fixture.detectChanges();
    listeners.stateChanged.forEach(cb => cb({ loopRunId: state.id, state: { ...state, status: 'provider-limit' } }));
    fixture.detectChanges();
    const retry = root.querySelector<HTMLButtonElement>('button[data-recovery-id="wait-or-switch-provider"]')!;
    expect(retry.closest('[hidden], .sr-only')).toBeNull();
    expect(root.querySelector('.loop-timeline__steps')).toBeNull();
    retry.click();
    await settle(fixture);
    expect(root.querySelector('.loop-stop-confirm')).toBeTruthy();
    expect(ipc.cancel).not.toHaveBeenCalled();
  });

  it('remembers each goal when switching sessions and when the panel is recreated', () => {
    listeners.stateChanged.forEach(cb => {
      cb({ loopRunId: 'loop-1', state: activeState() });
      cb({ loopRunId: 'loop-2', state: { ...activeState(), id: 'loop-2', chatId: 'chat-2' } });
    });
    const visit = (chatId: string) => {
      fixture.componentRef.setInput('chatId', chatId);
      fixture.detectChanges();
      return fixture.nativeElement.querySelector('.loop-details') as HTMLElement;
    };
    expect(visit('chat-1').hidden).toBe(false);
    fixture.nativeElement.querySelector('.ls-actions button[aria-controls]').click();
    fixture.detectChanges();
    expect(visit('chat-2').hidden).toBe(false);
    expect(visit('chat-1').hidden).toBe(true);
    fixture.destroy();
    fixture = TestBed.createComponent(LoopControlComponent);
    expect(visit('chat-1').hidden).toBe(true);
  });

  it('shows new issues and review actions without reopening hidden details', () => {
    const state = activeState();
    listeners.stateChanged.forEach(cb => cb({ loopRunId: state.id, state }));
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('.ls-actions button[aria-controls]')!.click();
    fixture.detectChanges();
    listeners.stateChanged.forEach(cb => cb({ loopRunId: state.id, state: {
      ...state, lastIteration: loopIteration(),
      pingPong: {
        roundCount: 1, ledger: [], reviewerTokensUsed: 0, reviewerCostCents: 0,
        consecutiveUnreliableRounds: 0, consecutiveContradictoryRounds: 0,
        builderUnaddressedRounds: 0, lowOnlyChurnRounds: 0,
      },
    } }));
    fixture.detectChanges();
    expect(root.querySelector('.loop-details[hidden]')).toBeTruthy();
    expect(root.querySelector('app-loop-issue-card [role="status"]')!.closest('[hidden]')).toBeNull();
    const actions = Array.from(root.querySelectorAll('.lp-actions button'));
    expect(actions.map(button => button.textContent?.trim())).toEqual(['Skip round', 'Arbitrate']);
    for (const action of actions) expect(action.closest('[hidden]')).toBeNull();
  });

  it('opens the details for a new goal in the same session', () => {
    const show = (id: string) => {
      listeners.stateChanged.forEach(cb => cb({ loopRunId: id, state: { ...activeState(), id } }));
      fixture.detectChanges();
    };
    show('loop-1');
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('.ls-actions button[aria-controls]')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.loop-details[hidden]')).toBeTruthy();
    show('loop-2');
    expect(root.querySelector('.loop-details:not([hidden])')).toBeTruthy();
  });

  it('shows human iteration numbers, the effective execution path, and an unambiguous prior verdict', async () => {
    const state = activeState();
    state.config.executionCwd = '/tmp/project/.worktrees/loop-1';
    state.lastIteration = { ...loopIteration(), id: 'iter-loop-1-0', seq: 0 };
    listeners.stateChanged.forEach((cb) => cb({ loopRunId: 'loop-1', state }));
    listeners.iterationStarted.forEach((cb) => cb({
      loopRunId: 'loop-1',
      seq: 1,
      stage: 'IMPLEMENT',
    }));
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('round 2 running');
    expect(text).toContain('/tmp/project/.worktrees/loop-1');
    const activityPath = fixture.nativeElement.querySelector('.la-title code') as HTMLElement;
    expect(activityPath.textContent?.trim()).toBe('/tmp/project/.worktrees/loop-1');
    const verdict = fixture.nativeElement.querySelector('.ls-verdict') as HTMLElement;
    expect(verdict.textContent?.trim()).toBe('LAST ITER · WATCH');
    expect(verdict.getAttribute('aria-label')).toBeNull();
    // Gate 11: under a claimed-failed or awaiting-review banner the card is
    // suppressed and the banner shows static text, so this tooltip is the only
    // carrier of the explanation. It must be reachable without a mouse.
    expect(verdict.getAttribute('tabindex')).toBe('0');
    expect(verdictTooltip(fixture)).toContain('Last iteration: Repeating the same work');

    const card = fixture.nativeElement.querySelector('app-loop-issue-card') as HTMLElement;
    expect(card.textContent).toContain('Repeating the same work');
    expect(card.textContent).toContain('Usually fixable');
    expect(card.textContent).toContain('still running');
    expect(card.textContent).toContain('Give a hint');
    expect(card.textContent).not.toContain('G:CRITICAL');

    const inspect = fixture.nativeElement.querySelector('.ls-actions button[aria-label="Inspect loop trace"]') as HTMLButtonElement;
    inspect.click();
    await settle(fixture);
    const inspectorText = fixture.nativeElement.querySelector('.loop-inspector').textContent as string;
    expect(inspectorText).toContain('round 2 · IMPLEMENT · in progress');
    expect(inspectorText).toContain('round 2 · IMPLEMENT · watch');
    expect(inspectorText).toContain('Repeating the same work');
    expect(inspectorText).toContain('same work hash repeated');
    expect(inspectorText).not.toContain('A:WARN');
  });

  it('diagnoses a still-running loop whose last iteration went CRITICAL', () => {
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: {
        ...activeState(),
        status: 'running',
        lastIteration: {
          ...loopIteration(),
          progressVerdict: 'CRITICAL',
          progressSignals: [
            { id: 'G', verdict: 'CRITICAL', message: 'same tool called with identical args 4x' },
            { id: 'I', verdict: 'CRITICAL', message: 'read the same file 5x with no edit between' },
          ],
        },
      },
    }));
    fixture.detectChanges();

    const verdict = fixture.nativeElement.querySelector('.ls-verdict') as HTMLElement;
    expect(verdict.textContent?.trim()).toBe('LAST ITER · STUCK');

    const card = fixture.nativeElement.querySelector('app-loop-issue-card') as HTMLElement;
    expect(card).toBeTruthy();
    expect(card.textContent).toContain('Repeating the same tool calls and re-reading the same content');
    expect(card.textContent).toContain('still running');
    expect(card.textContent).toContain('pause on its own');
    expect(card.textContent).toContain('Usually fixable');
    expect(card.textContent).not.toContain('G:CRITICAL');
    expect(card.textContent).not.toContain('I:CRITICAL');

    // A running CRITICAL leads with the hint; Stop is offered but not primary.
    const primary = card.querySelector('button.primary') as HTMLButtonElement;
    expect(primary.textContent?.trim()).toBe('Give a hint');
    const labels = Array.from(card.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(labels).toEqual(['Give a hint', 'See why', 'Stop']);
  });

  it('says the loop is already changing approach when auto-unstick is in flight', () => {
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: {
        ...activeState(),
        status: 'running',
        autoUnstick: { seq: 0, attempt: 1, max: 2, signalId: 'G' },
        lastIteration: {
          ...loopIteration(),
          seq: 0,
          progressVerdict: 'CRITICAL',
          progressSignals: [
            { id: 'G', verdict: 'CRITICAL', message: 'Tool Edit called 43× in one iteration' },
          ],
        },
      },
    }));
    fixture.detectChanges();

    const card = fixture.nativeElement.querySelector('app-loop-issue-card') as HTMLElement;
    expect(card.textContent).toContain('trying a different approach on its own');
    expect(card.textContent).toContain('already changing approach');
    const primary = card.querySelector('button.primary') as HTMLButtonElement;
    expect(primary.textContent?.trim()).toBe('See why');
  });

  it('shows a loop left paused before a restart, with its sign-off label, Resume and Stop (LT-1313)', async () => {
    const savedPause = {
      ...activeState(),
      status: 'paused' as const,
      lastCompletionOutcome: 'unverifiable' as const,
      endEvidence: { finishChecks: [{ check: 'verify', result: 'failed', detail: 'exit 1' }] },
    };
    ipc.listRunsForChat.mockResolvedValue({ success: true, data: { runs: [{ id: 'loop-1', chatId: 'chat-1', status: 'paused', endedAt: null }] } });
    ipc.getState.mockResolvedValue({ success: true, data: { source: 'live', state: savedPause } });

    // A chat id set after creation, as when a session is opened.
    fixture = TestBed.createComponent(LoopControlComponent);
    (fixture.componentInstance as unknown as { chatId: () => string }).chatId = () => 'chat-1';
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();

    expect(ipc.getState).toHaveBeenCalledWith('loop-1');
    const el = fixture.nativeElement as HTMLElement;
    const labels = Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(labels).toContain('Resume');
    expect(labels).toContain('Stop');
    expect(el.querySelector('.ls-pill')?.textContent?.trim()).toBe('NEEDS YOUR SIGN-OFF');
  });

  it('offers Accept beside Resume and Stop for a finish sign-off pause, labelled as a sign-off (LT-1312)', () => {
    const reason = 'Finish checks need your sign-off. Accept as complete re-runs the full check.';
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: {
        ...activeState(),
        status: 'paused',
        lastCompletionOutcome: 'unverifiable',
        endEvidence: { finishChecks: [{ check: 'verify', result: 'failed', detail: 'exit 1' }] },
      },
    }));
    // The same pause also raises a BLOCKED signal, which used to win.
    listeners.pausedNoProgress.forEach((cb) => cb({
      loopRunId: 'loop-1',
      signal: { id: 'BLOCKED', verdict: 'CRITICAL', message: reason },
    }));
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const labels = Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(labels).toContain('Accept as complete');
    expect(labels).toContain('Resume');
    expect(labels).toContain('Stop');
    expect(el.querySelector('.ls-pill')?.textContent?.trim()).toBe('NEEDS YOUR SIGN-OFF');
    expect(el.textContent).not.toContain('BLOCKED');
    expect(el.querySelector('.loop-banner-title')?.textContent).toContain('Needs your sign-off');
  });

  it('names the real blocker instead of the previous iteration WARN', () => {
    // A BLOCKED / resource-governor / preflight pause is raised out of band and
    // never lands in the iteration's progressSignals, so the banner must lead
    // with the banner's own signal — not the stale WARN from iteration N.
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: {
        ...activeState(),
        status: 'paused',
        lastIteration: {
          ...loopIteration(),
          progressVerdict: 'WARN',
          progressSignals: [
            { id: 'G', verdict: 'WARN', message: 'Tool Read called 8x with identical args' },
          ],
        },
      },
    }));
    listeners.pausedNoProgress.forEach((cb) => cb({
      loopRunId: 'loop-1',
      signal: {
        id: 'BLOCKED',
        verdict: 'CRITICAL',
        message: 'BLOCKED.md present: needs a staging DB password',
      },
    }));
    fixture.detectChanges();

    const banner = fixture.nativeElement.querySelector('.loop-banner') as HTMLElement;
    const title = banner.querySelector('.loop-banner-title')?.textContent?.trim();
    expect(title).toBe('The loop is blocked and needs you');
    expect(title).not.toContain('Repeating the same tool calls');
    // The actual blocker text must survive into the banner body.
    expect(banner.textContent).toContain('BLOCKED.md present: needs a staging DB password');
    expect(banner.textContent).toContain('cannot continue on its own');
    expect(banner.textContent).toContain('Read the reason above');

    // The status strip renders alongside the banner — its chip tooltip must not
    // contradict it with the stale iteration reason.
    const verdict = fixture.nativeElement.querySelector('.ls-verdict') as HTMLElement;
    expect(verdictTooltip(fixture)).toContain('The loop is blocked and needs you');
    expect(verdictTooltip(fixture)).not.toContain('Repeating the same tool calls');
    // Gate 10: never fuse the pill's own verdict with the banner's reason into a
    // single accessible name — it announces "OK. The loop is blocked".
    expect(verdict.getAttribute('aria-label')).toBeNull();
  });

  it('does not blame progress for a provider-limit park or an awaiting-review pause', () => {
    // Both look "not running" but neither is a pause the loop imposed over
    // progress, so neither may claim the loop could not prove progress.
    for (const state of [
      { ...activeState(), status: 'provider-limit' as const, endedAt: null, lastIteration: loopIteration() },
      {
        ...activeState(),
        status: 'paused' as const,
        lastCompletionOutcome: 'unverifiable' as const,
        lastIteration: loopIteration(),
      },
    ]) {
      listeners.stateChanged.forEach((cb) => cb({ loopRunId: 'loop-1', state }));
      fixture.detectChanges();

      const card = fixture.nativeElement.querySelector('app-loop-issue-card') as HTMLElement;
      expect(card).toBeTruthy();
      expect(card.textContent).not.toContain('could not prove progress');
      expect(card.textContent).not.toContain('still running');
    }
  });

  it('does not blame progress when the operator paused the loop by hand', () => {
    // A manual pause never raises a no-progress banner, so the diagnosis card
    // is what the operator sees. It must not claim the loop stopped itself.
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: { ...activeState(), status: 'paused', lastIteration: loopIteration() },
    }));
    fixture.detectChanges();

    const card = fixture.nativeElement.querySelector('app-loop-issue-card') as HTMLElement;
    expect(card).toBeTruthy();
    expect(card.textContent).toContain('Repeating the same work');
    expect(card.textContent).not.toContain('could not prove progress');
    expect(card.textContent).not.toContain('still running');
    expect(card.textContent).toContain('before deciding whether to continue');
    // No self-pause means no "Resume anyway" CTA on the card; the status strip owns Resume.
    const labels = Array.from(card.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(labels).not.toContain('Resume anyway');
  });

  it('labels a completed verdict as prior when running state hydrates without an iteration-start event', () => {
    const state = activeState();
    state.lastIteration = { ...loopIteration(), id: 'iter-loop-1-0', seq: 0 };
    listeners.stateChanged.forEach((cb) => cb({ loopRunId: 'loop-1', state }));
    fixture.detectChanges();

    const verdict = fixture.nativeElement.querySelector('.ls-verdict') as HTMLElement;
    expect(verdict.textContent?.trim()).toBe('LAST ITER · WATCH');
    expect(verdict.getAttribute('aria-label')).toBeNull();
    expect(verdictTooltip(fixture)).toContain('Last iteration: Repeating the same work');
  });

  it('uses one-based summary labels and plain-language prompt roles', () => {
    const state = activeState();
    state.status = 'completed';
    state.endedAt = 1778310060000;
    state.lastIteration = loopIteration();
    listeners.stateChanged.forEach((cb) => cb({ loopRunId: 'loop-1', state }));
    fixture.detectChanges();

    const showPrompt = Array.from(
      fixture.nativeElement.querySelectorAll('.lsum-prompt-actions button'),
    ).find((button) => (button as HTMLButtonElement).textContent?.trim() === 'Show prompt') as HTMLButtonElement;
    showPrompt.click();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain("Last round's reply (round 2)");
    expect(text).toContain('First iteration prompt');
    expect(text).toContain('Later-iteration continuation');
    expect(text).not.toContain('Iteration 0 prompt');
  });

  it.each([
    ['completed', 'Finished', 'Shows the current state of this loop.'],
    ['completed-needs-review', 'Ended · see notes', 'The loop ended. Read its notes:'],
    ['attempt-failed', 'Stopped: a step failed', 'A step failed and the loop stopped without merging.'],
  ] as const)('makes the %s terminal explanation available on keyboard focus', (status, label, explanation) => {
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: { ...activeState(), status, endedAt: 1778310060000 },
    }));
    fixture.detectChanges();

    const pill = fixture.nativeElement.querySelector('.lsum-status-pill') as HTMLElement;
    expect(pill.textContent?.trim()).toBe(label);
    expect(pill.getAttribute('tabindex')).toBe('0');
    expect(pill.getAttribute('aria-label')).toBeNull();
    expect(pill.getAttribute('role')).toBeNull();

    // jsdom has no keyboard modality. Supply only :focus-visible; the real
    // focus event, directive, overlay, and description wiring still execute.
    const matches = pill.matches.bind(pill);
    const focusVisible = vi.spyOn(pill, 'matches').mockImplementation((selector) =>
      selector === ':focus-visible' || matches(selector));
    pill.focus();
    fixture.detectChanges();

    expect(document.activeElement).toBe(pill);
    const description = document.getElementById(pill.getAttribute('aria-describedby') ?? '');
    expect(description?.getAttribute('role')).toBe('tooltip');
    expect(description?.textContent).toContain(explanation);

    pill.blur();
    fixture.detectChanges();
    expect(pill.getAttribute('aria-describedby')).toBeNull();
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    focusVisible.mockRestore();
  });

  it('shows compact preflight and final-audit status without exposing absolute artifact paths', () => {
    const state = activeState();
    state.config.audit = {
      finalAuditMode: 'gate',
      preflightMode: 'record',
      planPacketMode: 'prompted',
      cleanlinessScan: true,
    };
    state.preflight = {
      status: 'failed',
      ranAt: 1778310001000,
      commands: [],
    };
    state.latestFinalAudit = {
      status: 'needs-review',
      ranAt: 1778310002000,
      coverage: {
        criteriaTotal: 2,
        criteriaVerified: 1,
        criteriaUnverified: 1,
        verifyCommandRan: true,
        repoComparisonRan: true,
        cleanlinessScanRan: true,
      },
      findings: [],
      changedFiles: ['src/a.ts'],
      reportPath: '/tmp/project/.aio-loop-state/loop-1/AUDIT.md',
    };

    listeners.stateChanged.forEach((cb) => cb({ loopRunId: 'loop-1', state }));
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Preflight failed');
    expect(text).toContain('Audit gate needs review');
    expect(text).toContain('AUDIT.md');
    expect(text).not.toContain('/tmp/project/.aio-loop-state/loop-1/AUDIT.md');
  });

  // Regression: a verify command that blew its wall-clock budget rendered as
  // "Preflight failed", indistinguishable from red tests. Record mode cannot
  // block the run, so a timeout there is "baseline unknown", not a red gate.
  it('labels a record-mode preflight timeout as an unknown baseline, not a failure', () => {
    const state = activeState();
    state.config.audit = {
      finalAuditMode: 'off',
      preflightMode: 'record',
      planPacketMode: 'prompted',
      cleanlinessScan: true,
    };
    state.preflight = {
      status: 'failed',
      ranAt: 1778310001000,
      commands: [{
        label: 'verify',
        command: 'npm run verify',
        status: 'failed',
        durationMs: 599_998,
        outputExcerpt: '(verify timed out after 600000ms)',
        failureKind: 'timeout',
      }],
    };

    listeners.stateChanged.forEach((cb) => cb({ loopRunId: 'loop-1', state }));
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Preflight baseline unknown');
    expect(text).not.toContain('Preflight failed');
    expect(text).not.toContain('Preflight timed out');
    const chip = fixture.nativeElement.querySelector('.lau-chip') as HTMLElement | null;
    expect(chip?.getAttribute('data-state')).toBe('skipped');
  });

  it('keeps a gating preflight timeout labelled as timed out', () => {
    const state = activeState();
    state.config.audit = {
      finalAuditMode: 'off',
      preflightMode: 'block',
      planPacketMode: 'prompted',
      cleanlinessScan: true,
    };
    state.preflight = {
      status: 'failed',
      ranAt: 1778310001000,
      commands: [{
        label: 'verify',
        command: 'npm run verify',
        status: 'failed',
        durationMs: 600_000,
        outputExcerpt: '(verify timed out after 600000ms)',
        failureKind: 'timeout',
      }],
    };

    listeners.stateChanged.forEach((cb) => cb({ loopRunId: 'loop-1', state }));
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Preflight timed out');
    expect(text).not.toContain('Preflight failed');
  });

  it('routes visible no-progress banner controls to the loop id', async () => {
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: {
        ...activeState(),
        status: 'paused',
        lastIteration: {
          ...loopIteration(),
          progressVerdict: 'CRITICAL',
          progressSignals: [
            { id: 'A', verdict: 'CRITICAL', message: 'Identical work hash repeated' },
          ],
        },
      },
    }));
    listeners.pausedNoProgress.forEach((cb) => cb({
      loopRunId: 'loop-1',
      signal: { id: 'A', message: 'Identical work hash repeated', verdict: 'CRITICAL' },
    }));
    fixture.detectChanges();

    const bannerText = fixture.nativeElement.querySelector('.loop-banner')?.textContent as string;
    expect(bannerText).toContain('Repeating the same work');
    expect(bannerText).toContain('will not continue');
    expect(bannerText).not.toContain('(signal A)');
    expect(fixture.nativeElement.querySelector('app-loop-issue-card')).toBeNull();

    // The banner "Inject hint" opens the in-app modal (window.prompt is a
    // no-op in the sandboxed renderer). The modal element is wired in, and
    // submitting it routes the hint to the active loop id.
    const ci = fixture.componentInstance as unknown as {
      hintModalOpen: () => boolean;
      hintMode: () => 'hint' | 'follow-up';
      onQueueFollowUp: () => void;
      onHintSubmitted: (message: string) => Promise<void>;
      onFixFindings: (message: string) => Promise<void>;
    };
    bannerButton('Inject hint').click();
    await settle(fixture);

    expect(ci.hintModalOpen()).toBe(true);
    expect(ci.hintMode()).toBe('hint');
    expect(fixture.nativeElement.querySelector('app-prompt-modal')).toBeTruthy();

    await ci.onHintSubmitted('try a different verification path');
    await settle(fixture);

    expect(ci.hintModalOpen()).toBe(false);
    // Task 18: the store threads kind + drainMode (undefined for a plain hint).
    // The hint is James's own words, so it is marked as typed by a person.
    expect(ipc.intervene).toHaveBeenCalledWith('loop-1', 'try a different verification path', undefined, undefined, { kind: 'person', typedAt: expect.any(Number) });

    // Task 18: queuing a follow-up sets the mode and enqueues with kind 'follow-up'.
    ci.onQueueFollowUp();
    expect(ci.hintMode()).toBe('follow-up');
    await ci.onHintSubmitted('check the edge case before finishing');
    expect(ipc.intervene).toHaveBeenLastCalledWith('loop-1', 'check the edge case before finishing', 'follow-up', undefined, { kind: 'person', typedAt: expect.any(Number) });

    // A steer built from review findings is not James's own words.
    await ci.onFixFindings('Fix the findings below');
    expect(ipc.intervene).toHaveBeenLastCalledWith('loop-1', 'Fix the findings below', 'steer', undefined, undefined);

    bannerButton('Resume anyway').click();
    await settle(fixture);

    expect(ipc.resume).toHaveBeenCalledWith('loop-1');
    expect(fixture.nativeElement.textContent).not.toContain('Loop paused — no progress');
  });

  describe('while the loop waits for an answer', () => {
    const pauseOn = (signalId: string, over: Partial<LoopStatePayload> = {}): void => {
      listeners.stateChanged.forEach((cb) => cb({
        loopRunId: 'loop-1',
        state: { ...activeState(), status: 'paused', pausedForInput: true, ...over },
      }));
      listeners.pausedNoProgress.forEach((cb) => cb({
        loopRunId: 'loop-1',
        signal: { id: signalId, message: 'BLOCKED.md present: Is photo.raw still wanted?', verdict: 'CRITICAL' },
      }));
      fixture.detectChanges();
    };
    const panel = () => fixture.componentInstance as unknown as {
      hintModalOpen: () => boolean;
      hintCopy: () => { heading: string };
      onHintSubmitted: (message: string) => Promise<void>;
      onHintCancelled: () => void;
    };
    const labels = (): (string | undefined)[] => Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.loop-banner button'),
    ).map((b) => b.textContent?.trim());

    it.each(['banner', 'timeline'])('asks for the answer from the %s, then sends it and resumes', async (from) => {
      pauseOn('BLOCKED');
      if (from === 'banner') bannerButton('Answer and resume').click();
      else (fixture.nativeElement.querySelector('.loop-timeline__recovery-btn') as HTMLButtonElement).click();
      await settle(fixture);
      expect(ipc.resume).not.toHaveBeenCalled();
      expect(panel().hintModalOpen()).toBe(true);
      expect(panel().hintCopy().heading).toBe('Answer and resume');

      await panel().onHintSubmitted('No, delete it.');
      expect(ipc.intervene.mock.calls.map((call) => call.slice(0, 3))).toEqual([['loop-1', 'No, delete it.', undefined]]);
      expect(ipc.resume).toHaveBeenCalledWith('loop-1');
      expect(ipc.intervene.mock.invocationCallOrder[0]).toBeLessThan(ipc.resume.mock.invocationCallOrder[0]);
    });

    it('stays paused when the box is closed or the answer cannot be sent', async () => {
      pauseOn('BLOCKED');
      bannerButton('Answer and resume').click();
      panel().onHintCancelled();
      expect(ipc.intervene).not.toHaveBeenCalled();

      ipc.intervene.mockResolvedValue({ success: false, error: { message: 'no such loop' } });
      bannerButton('Answer and resume').click();
      await panel().onHintSubmitted('No, delete it.');
      expect(ipc.resume).not.toHaveBeenCalled();
    });

    it('offers the answer in the banner only for a loop that asked for one', () => {
      pauseOn('BLOCKED');
      expect(labels()).toEqual(['Inspect', 'Answer and resume', 'Resume anyway', 'Stop']);
      pauseOn('BLOCKED', { pausedForInput: false });
      expect(labels()).toEqual(['Inspect', 'Inject hint', 'Resume anyway', 'Stop']);
      pauseOn('STEP_FAILED');
      expect(labels()).not.toContain('Answer and resume');
    });
  });

  it('stops a paused no-progress loop from the banner', async () => {
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: { ...activeState(), status: 'paused' },
    }));
    listeners.pausedNoProgress.forEach((cb) => cb({
      loopRunId: 'loop-1',
      signal: { id: 'A', message: 'Identical work hash repeated', verdict: 'CRITICAL' },
    }));
    fixture.detectChanges();

    bannerButton('Stop').click();
    await settle(fixture);

    expect(ipc.cancel).not.toHaveBeenCalled();
    (fixture.nativeElement.querySelector('.loop-stop-confirm .ls-stop') as HTMLButtonElement).click();
    await settle(fixture);
    expect(ipc.cancel).toHaveBeenCalledWith('loop-1');
    expect(fixture.nativeElement.textContent).not.toContain('Loop ·');
    expect(fixture.nativeElement.textContent).not.toContain('Loop paused — no progress');
  });

  it('reports the first in-flight iteration as pending rather than a settled zero', () => {
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: { ...activeState(), totalIterations: 0, totalTokens: 0, totalCostCents: 0 },
    }));
    listeners.iterationStarted.forEach((cb) => cb({ loopRunId: 'loop-1', seq: 0, stage: 'IMPLEMENT' }));
    fixture.detectChanges();

    const text = statusStripText();
    expect(text).toContain('tokens pending');
    expect(text).toContain('cost pending');
    expect(text).not.toContain('0 tok');
    expect(text).not.toContain('$0.00');
  });

  it('splits settled totals from the unsettled current turn once earlier iterations exist', () => {
    listeners.stateChanged.forEach((cb) => cb({ loopRunId: 'loop-1', state: activeState() }));
    listeners.iterationStarted.forEach((cb) => cb({ loopRunId: 'loop-1', seq: 1, stage: 'IMPLEMENT' }));
    fixture.detectChanges();

    const text = statusStripText();
    expect(text).toContain('2.0k tok settled + current pending');
    expect(text).toContain('$0.05 settled + current pending');
  });

  it('still reports pending usage for a renderer that connected mid-iteration', () => {
    // `runningIterationByLoop` is filled only by the live `loop:iteration-started`
    // push, so a reloaded renderer never sees one for the turn already in flight.
    // The run's own `running` status must still keep it off a settled zero.
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: { ...activeState(), totalIterations: 0, totalTokens: 0, totalCostCents: 0 },
    }));
    fixture.detectChanges();

    const text = statusStripText();
    expect(text).toContain('tokens pending');
    expect(text).toContain('cost pending');
    expect(text).not.toContain('0 tok');
    expect(text).not.toContain('$0.00');
    // `currentIterationElapsed()` is a hard 0 without a running iteration, so
    // the elapsed field must not claim the turn just started.
    expect(elapsedSegment()).toBe('pending');
  });

  it('shows a real elapsed time once the iteration-started event arrives', () => {
    listeners.stateChanged.forEach((cb) => cb({ loopRunId: 'loop-1', state: activeState() }));
    listeners.iterationStarted.forEach((cb) => cb({ loopRunId: 'loop-1', seq: 1, stage: 'IMPLEMENT' }));
    fixture.detectChanges();

    // Match the elapsed segment itself — the token segment also ends in
    // "current pending" once earlier iterations have settled.
    expect(elapsedSegment()).toBe('0s');
  });

  it('shows plain settled totals once the run is no longer running', () => {
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: { ...activeState(), status: 'paused' },
    }));
    fixture.detectChanges();

    const text = statusStripText();
    expect(text).toContain('2.0k tok');
    expect(text).toContain('$0.05');
    expect(text).not.toContain('pending');
    expect(elapsedSegment()).toBe('idle');
  });

  it('leaves time paused for a Harness restart out of the wall-time bar', () => {
    const state = activeState();
    vi.spyOn(Date, 'now').mockReturnValue(state.startedAt + 60 * 60_000);
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: { ...state, globalPauseClock: { pausedMs: 50 * 60_000 }, config: { ...state.config, caps: { ...state.config.caps, maxWallTimeMs: 30 * 60_000 } } },
    }));
    fixture.detectChanges();

    // One hour on the clock, fifty minutes of it paused: ten of thirty minutes used, not over the cap.
    expect(fixture.componentInstance.elapsed()).toBe(10 * 60_000);
    const time = fixture.componentInstance.inspectorProgress()?.metrics.find((metric) => metric.key === 'time');
    expect(time?.valueText).toBe('10m0s / 30m0s');
    expect(time?.pct).toBeCloseTo(33, 0);
  });

  /** The `· current <x> ·` segment of the status strip, whitespace-collapsed. */
  function elapsedSegment(): string {
    const match = /·\s*current\s+(.+?)\s*·\s*total/.exec(statusStripText().replace(/\s+/g, ' '));
    if (!match) throw new Error(`No current segment in: ${statusStripText()}`);
    return match[1];
  }

  function statusStripText(): string {
    const strip = fixture.nativeElement.querySelector('.ls-text') as HTMLElement | null;
    if (!strip) throw new Error('Missing loop status strip');
    return strip.textContent ?? '';
  }

  function bannerButton(label: string): HTMLButtonElement {
    const buttons = Array.from(
      fixture.nativeElement.querySelectorAll('.loop-banner-actions button'),
    ) as HTMLButtonElement[];
    const button = buttons.find((candidate) => candidate.textContent?.trim() === label);
    if (!button) throw new Error(`Missing banner button: ${label}`);
    return button;
  }
  /**
   * N4 — end to end through the REAL `LoopStore`, not a hand-built activity:
   * a genuine `loop:fresh-eyes-review-blocked` payload goes in, and the
   * component's own narrowing function has to produce a panel-ready detail
   * from whatever the store stored. If the store ever stops carrying the full
   * findings on `detail`, this fails.
   */
  it('turns a real fresh-eyes-blocked event into structured findings for the panel', () => {
    listeners.stateChanged.forEach((cb) => cb({ loopRunId: 'loop-1', state: activeState() }));
    fixture.detectChanges();

    listeners.freshEyesBlocked.forEach((cb) => cb({
      loopRunId: 'loop-1',
      signal: 'blocking-findings',
      reviewersUsed: ['codex'],
      summary: 'One problem.',
      blockingFindings: [{
        title: 'Null deref in the parser',
        body: 'The parser assumes a node exists.',
        severity: 'high',
        anchorStatus: 'verified',
        anchor: { file: 'src/parse.ts', lineRange: [40, 42], quote: 'node.value' },
      }],
      demotedFindings: [{ title: 'Style nit', demotedReason: 'anchor could not be verified' }],
    }));
    fixture.detectChanges();

    const component = fixture.componentInstance as unknown as {
      activity: () => { detail?: unknown }[];
      findingsDetail: (detail: unknown) => { blockingFindings: { title: string; anchor?: { quote: string } }[]; demotedFindings: unknown[] } | null;
    };
    const blocked = component.activity().map((e) => component.findingsDetail(e.detail)).find(Boolean);

    expect(blocked?.blockingFindings).toHaveLength(1);
    // The anchor is the part the flat activity line dropped.
    expect(blocked?.blockingFindings[0]?.anchor?.quote).toBe('node.value');
    expect(blocked?.demotedFindings).toHaveLength(1);
  });

  /**
   * B5 — the wiring, not the reducer. `loop-causal-timeline.spec.ts` covers the
   * reduction thoroughly; nothing covered the one line that connects it to the
   * live run, so breaking that integration point would have gone unnoticed.
   */
  it('derives a causal timeline from the live run', () => {
    expect(fixture.componentInstance.causalTimeline()).toBeNull();

    // A terminal run is not "active" for the chat, so there is no timeline to
    // show; `paused` is the interesting live case — blocked, and it says so.
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: { ...activeState(), status: 'paused', totalIterations: 7 },
    }));
    fixture.detectChanges();

    const timeline = fixture.componentInstance.causalTimeline();
    expect(timeline?.steps.map((s) => s.id)).toEqual(['work', 'verify', 'review', 'decision']);
    expect(timeline?.blockingStepId).toBe('work');
    expect(timeline?.nextAutomaticAction).toContain('stays paused until you resume');
  });

  it('keeps the causal timeline visible in the terminal summary with a working Run again action', () => {
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: { ...activeState(), status: 'cap-reached', endedAt: 1778310600000, endReason: 'iteration cap reached' },
    }));
    fixture.detectChanges();

    const summary = fixture.nativeElement.querySelector('.loop-summary') as HTMLElement;
    expect(summary.querySelector('app-loop-causal-timeline .loop-timeline')).toBeTruthy();
    expect(summary.textContent).toContain('Blocked at Terminal decision');
    expect(summary.querySelector('button[data-recovery-id="raise-cap"]')).toBeTruthy();
    expect(summary.querySelector('.loop-timeline__recovery-label[data-recovery-id="raise-cap"]')).toBeNull();
    expect(ipc.resume).not.toHaveBeenCalled();
  });

  it('routes a timeline recovery action to the resume handler', async () => {
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: { ...activeState(), status: 'paused' },
    }));
    fixture.detectChanges();

    fixture.componentInstance.onTimelineRecovery('resume');
    await fixture.whenStable();
    expect(ipc.resume).toHaveBeenCalled();
  });

  it('does not invent an action for a recovery that has none', async () => {
    listeners.stateChanged.forEach((cb) => cb({
      loopRunId: 'loop-1',
      state: { ...activeState(), status: 'paused' },
    }));
    fixture.detectChanges();
    ipc.resume.mockClear();

    fixture.componentInstance.onTimelineRecovery('review-now');
    await fixture.whenStable();
    expect(ipc.resume).not.toHaveBeenCalled();
  });

});

const noop = (): void => undefined;

type Listener<T> = (data: T) => void;

function subscribe<T>(target: Listener<T>[], cb: Listener<T>): () => void {
  target.push(cb);
  return () => {
    const index = target.indexOf(cb);
    if (index >= 0) target.splice(index, 1);
  };
}

async function settle(fixture: ComponentFixture<LoopControlComponent>): Promise<void> {
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve, 0));
  fixture.detectChanges();
}

function clipboardMock() {
  const lastResult = signal(null);
  const ok = vi.fn().mockResolvedValue({ ok: true });
  return {
    lastResult: lastResult.asReadonly(),
    copyText: ok,
    copyJSON: ok,
    copyImage: ok,
    copyMessage: ok,
  };
}

function activeState(): LoopStatePayload {
  return {
    id: 'loop-1',
    chatId: 'chat-1',
    status: 'running',
    currentStage: 'IMPLEMENT',
    totalIterations: 1,
    totalTokens: 2000,
    totalCostCents: 5,
    startedAt: 1778310000000,
    endedAt: null,
    pendingInterventions: [],
    terminalIntentHistory: [],
    completedFileRenameObserved: false,
    doneSentinelPresentAtStart: false,
    planChecklistFullyCheckedAtStart: false,
    uncompletedPlanFilesAtStart: [],
    manualReviewOnly: false,
    completionAttempts: 0,
    announceThenHaltNudgeCount: 0,
    loopTasksLedgerResolvedAtStart: false,
    tokensSinceLastTestImprovement: 0,
    highestTestPassCount: 0,
    iterationsOnCurrentStage: 1,
    recentWarnIterationSeqs: [],
    config: {
      initialPrompt: 'goal',
      iterationPrompt: 'continue',
      workspaceCwd: '/tmp/project',
      provider: 'claude',
      contextStrategy: 'same-session',
      caps: {
        maxIterations: 50,
        maxWallTimeMs: 14_400_000,
        maxTokens: 1_000_000,
        maxCostCents: 50_000,
      },
      progressThresholds: {
        identicalHashWarnConsecutive: 2,
        identicalHashCriticalConsecutive: 3,
        identicalHashCriticalWindow: 3,
        similarityWarnMean: 0.92,
        similarityCriticalMean: 0.98,
        stageWarnIterations: { PLAN: 2, REVIEW: 2, IMPLEMENT: 4 },
        stageCriticalIterations: { PLAN: 4, REVIEW: 4, IMPLEMENT: 8 },
        errorRepeatWarnInWindow: 2,
        errorRepeatCriticalInWindow: 3,
        tokensWithoutProgressWarn: 10_000,
        tokensWithoutProgressCritical: 20_000,
        pauseOnTokenBurn: false,
        toolRepeatWarnPerIteration: 20,
        toolRepeatCriticalPerIteration: 40,
        identicalToolCallConsecutiveCritical: 3,
        idempotentReadRepeatWarn: 3,
        testStagnationWarnIterations: 3,
        testStagnationCriticalIterations: 6,
        churnRatioWarn: 0.8,
        churnRatioCritical: 0.95,
        warnEscalationWindow: 3,
        warnEscalationCount: 2,
      },
      completion: {
        completedFilenamePattern: '_completed',
        donePromiseRegex: '',
        doneSentinelFile: '',
        verifyCommand: '',
        allowOperatorReviewedCompletion: false,
        verifyTimeoutMs: 120_000,
        runVerifyTwice: false,
        requireCompletedFileRename: false,
      },
      audit: {
        finalAuditMode: 'observe',
        preflightMode: 'off',
        planPacketMode: 'off',
        cleanlinessScan: true,
      },
      allowDestructiveOps: false,
      initialStage: 'IMPLEMENT',
      iterationTimeoutMs: 3_600_000,
      streamIdleTimeoutMs: 300_000,
    },
  };
}

function loopIteration(): LoopIterationPayload {
  return {
    id: 'iter-loop-1-1',
    loopRunId: 'loop-1',
    seq: 1,
    stage: 'IMPLEMENT',
    startedAt: 1778310000000,
    endedAt: 1778310060000,
    childInstanceId: 'child-1',
    tokens: 2000,
    costCents: 5,
    filesChanged: [
      {
        path: 'src/main/orchestration/loop-runner.ts',
        additions: 12,
        deletions: 3,
        contentHash: 'abc',
      },
    ],
    filesRead: [],
    toolCalls: [],
    errors: [],
    unresolvedToolCalls: false,
    testPassCount: 12,
    testFailCount: 0,
    workHash: 'hash',
    outputSimilarityToPrev: null,
    outputExcerpt: 'iteration output that explains the child work',
    outputFull: 'iteration output that explains the child work',
    progressVerdict: 'WARN',
    progressSignals: [
      { id: 'A', verdict: 'WARN', message: 'same work hash repeated' },
    ],
    completionSignalsFired: [
      { id: 'completed-rename', sufficient: false, detail: 'missing rename' },
    ],
    verifyStatus: 'failed',
    verifyOutputExcerpt: 'verify failed because rename was not observed',
  };
}
