import { describe, expect, it } from 'vitest';
import {
  awaitsYou,
  displayStatusColor,
  displayStatusLabel,
  isActiveSessionStatus,
  isInterruptRecovery,
  isLiveActivityCandidate,
  isWorkingOrLooping,
  liveActivityStatusLabel,
  loopQuestionKindLabel,
  loopQuestionStatusLabel,
  loopRunLabel,
  loopStatusLabel,
  statusColor,
} from './status';

describe('desktop-aligned active session status', () => {
  it('includes current live and hibernated states and excludes terminal and error states', () => {
    const activeStatuses = [
      'initializing',
      'ready',
      'idle',
      'busy',
      'processing',
      'thinking_deeply',
      'waiting_for_input',
      'waiting_for_permission',
      'interrupting',
      'cancelling',
      'interrupt-escalating',
      'respawning',
      'hibernating',
      'hibernated',
      'waking',
      'degraded',
    ];
    const inactiveStatuses = [
      'cancelled',
      'superseded',
      'error',
      'failed',
      'terminated',
    ];

    expect(activeStatuses.map((status) => isActiveSessionStatus(status))).toEqual(
      activeStatuses.map(() => true),
    );
    expect(inactiveStatuses.map((status) => isActiveSessionStatus(status))).toEqual(
      inactiveStatuses.map(() => false),
    );
  });
});

describe('loop-aware session status display', () => {
  it('treats idle looping sessions as active loop sessions', () => {
    const session = { status: 'idle', isLooping: true };

    expect(displayStatusLabel(session)).toBe('Loop running');
    expect(displayStatusColor(session)).toBe('#a78bfa');
    expect(isWorkingOrLooping(session)).toBe(true);
    expect(isLiveActivityCandidate(session)).toBe(true);
    expect(liveActivityStatusLabel(session)).toBe('looping');
  });

  it('keeps attention states ahead of loop state', () => {
    const session = { status: 'waiting_for_permission', isLooping: true };

    expect(displayStatusLabel(session)).toBe('Needs your OK');
    expect(displayStatusColor(session)).toBe('#f59e0b');
    expect(isLiveActivityCandidate(session)).toBe(true);
    expect(liveActivityStatusLabel(session)).toBe('needs approval');
  });

  it('keeps normal working sessions active without a loop flag', () => {
    const session = { status: 'busy' };

    expect(displayStatusLabel(session)).toBe('Working');
    expect(displayStatusColor(session)).toBe('#3b82f6');
    expect(isWorkingOrLooping(session)).toBe(true);
    expect(isLiveActivityCandidate(session)).toBe(true);
    expect(liveActivityStatusLabel(session)).toBe('working');
  });
});

describe('what the host says a session waits for', () => {
  const question = { needsYou: true, label: 'Needs your answer', tone: 'attention', line: 'Asked you: Shall I?' };
  const parked = { needsYou: false, label: 'Asleep', tone: 'asleep', line: 'Paused until your Claude allowance resets' };

  it.each(['idle', 'hibernated'])('puts an open question ahead of %s and of a running loop', (status) => {
    for (const isLooping of [false, true]) {
      const session = { status, isLooping, waiting: question };
      expect([displayStatusLabel(session), displayStatusColor(session), awaitsYou(session)]).toEqual(['Needs your answer', '#f59e0b', true]);
    }
  });

  it('does not count a loop paused for you as running', () => {
    expect(isWorkingOrLooping({ status: 'idle', isLooping: true, waiting: question })).toBe(false);
    expect(isWorkingOrLooping({ status: 'busy', isLooping: true, waiting: question })).toBe(true);
    expect(isWorkingOrLooping({ status: 'idle', isLooping: true, waiting: parked })).toBe(true);
  });

  it('shows a wait that needs nobody, but keeps a running loop ahead of it', () => {
    expect(displayStatusLabel({ status: 'idle', waiting: parked })).toBe('Asleep');
    expect(awaitsYou({ status: 'idle', waiting: parked })).toBe(false);
    expect(displayStatusLabel({ status: 'idle', isLooping: true, waiting: parked })).toBe('Loop running');
  });

  it("keeps a live prompt's own words, and survives a tone it does not know", () => {
    expect(displayStatusLabel({ status: 'waiting_for_permission', waiting: question })).toBe('Needs your OK');
    expect(displayStatusColor({ status: 'idle', waiting: { ...parked, tone: 'new-tone' } })).toBe('#10b981');
  });
});

describe('lock-screen key for a session that is waiting on you', () => {
  it('sends a loop paused for you as waiting, not as looping', () => {
    const waiting = { needsYou: true, label: 'Loop paused', tone: 'attention', line: 'Stuck: needs your decision' };
    expect(liveActivityStatusLabel({ status: 'idle', isLooping: true, waiting })).toBe('waiting');
  });

  it('sends a question as waiting, not as needs approval', () => {
    const session = { status: 'waiting_for_input' };

    expect(isLiveActivityCandidate(session)).toBe(true);
    expect(liveActivityStatusLabel(session)).toBe('waiting');
  });

  it('keeps a permission prompt as needs approval, including while a loop runs', () => {
    expect(liveActivityStatusLabel({ status: 'waiting_for_permission' })).toBe('needs approval');
    expect(liveActivityStatusLabel({ status: 'waiting_for_permission', isLooping: true })).toBe('needs approval');
    expect(liveActivityStatusLabel({ status: 'waiting_for_input', isLooping: true })).toBe('waiting');
  });
});

describe('colours follow the desktop status tones', () => {
  it('draws a forced stop in the error colour and a stop in progress in the working colour', () => {
    expect(statusColor('interrupt-escalating')).toBe('#ef4444');
    expect(statusColor('cancelling')).toBe('#b89a66');
    expect(statusColor('interrupting')).toBe('#b89a66');
  });
});

describe('interrupt recovery', () => {
  it('flags the statuses where a second stop would cancel the session', () => {
    for (const status of ['respawning', 'interrupting', 'cancelling', 'interrupt-escalating']) {
      expect(isInterruptRecovery(status)).toBe(true);
    }
  });

  it('leaves a normal running turn interruptible', () => {
    for (const status of ['busy', 'processing', 'thinking_deeply', 'idle', '']) {
      expect(isInterruptRecovery(status)).toBe(false);
    }
  });
});

describe('loop status wording (mirrors desktop loopStatusLabel)', () => {
  it('uses the desktop wording for every loop status', () => {
    expect(loopStatusLabel('completed')).toBe('completed');
    expect(loopStatusLabel('completed-needs-review')).toBe('ended, see notes');
    expect(loopStatusLabel('attempt-failed')).toBe('stopped: a step failed');
    expect(loopStatusLabel('cancelled')).toBe('cancelled');
    expect(loopStatusLabel('failed')).toBe('failed');
    expect(loopStatusLabel('cap-reached')).toBe('cap');
    expect(loopStatusLabel('error')).toBe('error');
    expect(loopStatusLabel('no-progress')).toBe('no-progress');
    expect(loopStatusLabel('provider-limit')).toBe('provider limit');
    expect(loopStatusLabel('cost-exceeded')).toBe('cost exceeded');
    expect(loopStatusLabel('needs-human-arbitration')).toBe('needs arbitration');
    expect(loopStatusLabel('reviewer-unreliable')).toBe('reviewer unreliable');
    expect(loopStatusLabel('reviewer-unavailable')).toBe('reviewer unavailable');
    expect(loopStatusLabel('builder-unreliable')).toBe('builder unreliable');
    expect(loopStatusLabel('paused')).toBe('paused');
    expect(loopStatusLabel('running')).toBe('running');
  });

  it('passes an unknown status through unchanged', () => {
    expect(loopStatusLabel('brand-new-state')).toBe('brand-new-state');
  });

  it('shows what a paused run needs from the user when the computer says so', () => {
    expect(loopRunLabel({ status: 'paused', statusLabel: 'needs your sign-off' })).toBe('needs your sign-off');
    expect(loopRunLabel({ status: 'paused' })).toBe('paused');
  });
});

describe('loop question wording', () => {
  it('names every outstanding kind and status', () => {
    expect(loopQuestionKindLabel('needs-human')).toBe('Waiting for you');
    expect(loopQuestionKindLabel('decision-applied')).toBe('Decision applied, tell me if wrong');
    expect(loopQuestionKindLabel('open-question')).toBe('Open question');
    expect(loopQuestionKindLabel('for-information')).toBe('For information');
    expect(loopQuestionStatusLabel('open')).toBe('Open');
    expect(loopQuestionStatusLabel('resolved')).toBe('Resolved');
    expect(loopQuestionStatusLabel('dismissed')).toBe('Dismissed');
  });
});
