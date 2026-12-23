import { describe, expect, it } from 'vitest';
import type { Instance } from '../../shared/types/instance.types';
import { mobileSessionWaiting } from './mobile-gateway-session-waiting';

const idle = { status: 'idle' } as Pick<Instance, 'status' | 'waitReason' | 'backgroundWork'>;
const flag = { question: 'Shall I push it?', since: 5 };

describe('mobileSessionWaiting', () => {
  it('says nothing for a session whose status already tells the whole story', () => {
    expect(mobileSessionWaiting(idle, undefined, undefined)).toBeUndefined();
    expect(mobileSessionWaiting({ ...idle, status: 'hibernated' }, undefined, undefined)).toBeUndefined();
    expect(mobileSessionWaiting({ ...idle, status: 'waiting_for_permission' }, undefined, undefined)).toBeUndefined();
  });

  it.each(['idle', 'hibernated'] as const)('reports the question a %s session ended on', (status) => {
    expect(mobileSessionWaiting({ ...idle, status }, flag, undefined)).toEqual({
      needsYou: true, label: 'Needs your answer', tone: 'attention', line: 'Asked you: Shall I push it?', since: 5,
    });
  });

  it("uses the watcher's own note when it has one, and shortens a long question", () => {
    expect(mobileSessionWaiting(idle, { ...flag, note: 'It kept stopping.' }, undefined)?.line).toBe('It kept stopping.');
    const long = mobileSessionWaiting(idle, { ...flag, question: `${'a'.repeat(900)}?` }, undefined)!.line;
    expect(long).toHaveLength(400);
    expect(long.endsWith('…')).toBe(true);
  });

  it.each([
    ['BLOCKED', 'Blocked: the agent asked for help'],
    ['STEP_FAILED', 'Paused: a step failed'],
    ['A', 'Stuck: needs your decision'],
  ])('gives the desktop reason for a loop paused with %s, ahead of a question', (pauseSignalId, line) => {
    expect(mobileSessionWaiting(idle, flag, { status: 'paused', pauseSignalId }))
      .toEqual({ needsYou: true, label: 'Loop paused', tone: 'attention', line });
  });

  it('asks for a sign-off only when the loop finished its work', () => {
    const signOff = { status: 'paused', lastCompletionOutcome: 'unverifiable', pauseSignalId: 'BLOCKED' } as const;
    expect(mobileSessionWaiting(idle, undefined, { ...signOff, endEvidence: { finishChecks: [] } }))
      .toMatchObject({ needsYou: true, label: 'Needs your sign-off' });
    expect(mobileSessionWaiting(idle, undefined, signOff)).toMatchObject({ line: 'Blocked: the agent asked for help' });
  });

  it('says nothing for a loop paused by hand or still running', () => {
    expect(mobileSessionWaiting(idle, undefined, { status: 'paused' })).toBeUndefined();
    expect(mobileSessionWaiting(idle, undefined, { status: 'running', lastCompletionOutcome: 'unverifiable' })).toBeUndefined();
  });

  it('reports a usage limit, a lost sign-in and background work without calling them a question', () => {
    expect(mobileSessionWaiting({ ...idle, waitReason: { kind: 'quota-park', provider: 'codex', resumeAt: 9 } }, undefined, undefined))
      .toEqual({ needsYou: false, label: 'Asleep', tone: 'asleep', line: expect.stringMatching(/^Paused until your .* allowance resets$/) });
    expect(mobileSessionWaiting({ ...idle, waitReason: { kind: 'auth-required', provider: 'codex', since: 9 } }, undefined, undefined))
      .toMatchObject({ needsYou: false, label: 'Problem', tone: 'warning', line: expect.stringMatching(/^Signed out of /) });
    expect(mobileSessionWaiting({ ...idle, backgroundWork: { count: 1 } as Instance['backgroundWork'] }, undefined, undefined))
      .toEqual({ needsYou: false, label: 'Working', tone: 'background', line: 'Waiting on background work' });
  });
});
