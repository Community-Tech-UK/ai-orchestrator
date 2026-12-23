import type { Instance } from '../../shared/types/instance.types';
import type { LoopState } from '../../shared/types/loop.types';
import type { MobileInstanceDto } from '../../shared/types/mobile-gateway.types';
import { presentInstanceStatus } from '../../shared/attention/instance-status-presentation';
import { LOOP_PAUSE_LABELS, loopPauseForYou } from '../../shared/attention/loop-pause';
import { sessionQuestionLine } from '../../shared/attention/needs-you';
import type { WatcherFlag } from '../session-watcher/session-watcher';

type MobileSessionWaiting = NonNullable<MobileInstanceDto['waiting']>;
export type WaitingLoopView = Pick<LoopState, 'status' | 'lastCompletionOutcome' | 'endEvidence' | 'pauseSignalId'>;

/** The phone shows a couple of lines; the whole question is in the conversation. */
const MAX_LINE_CHARS = 400;

/**
 * What a session is waiting for when its status alone does not say, in the desktop session list's words: a question
 * its last reply ended on, a loop paused for the user, a usage limit, a lost sign-in or background work.
 */
export function mobileSessionWaiting(
  instance: Pick<Instance, 'status' | 'waitReason' | 'backgroundWork'>,
  flag: Pick<WatcherFlag, 'question' | 'note' | 'since'> | undefined,
  loop: WaitingLoopView | undefined,
): MobileSessionWaiting | undefined {
  const answer = presentInstanceStatus('waiting_for_input');
  const pause = loop && loopPauseForYou(loop, loop.pauseSignalId);
  if (pause === 'sign-off') {
    return { needsYou: true, label: LOOP_PAUSE_LABELS[pause], tone: answer.tone, line: 'The loop is waiting for you to accept its work' };
  }
  if (pause) return { needsYou: true, label: 'Loop paused', tone: answer.tone, line: LOOP_PAUSE_LABELS[pause] };
  if (flag) {
    return { needsYou: true, label: answer.label, tone: answer.tone, line: shorten(sessionQuestionLine(flag)), since: flag.since };
  }
  const plain = presentInstanceStatus(instance.status);
  const shown = presentInstanceStatus(instance.status, instance.waitReason, { backgroundWorkCount: instance.backgroundWork?.count });
  if (shown.needsYou || shown.detail === plain.detail) return undefined;
  return { needsYou: false, label: shown.label, tone: shown.tone, line: shown.detail.charAt(0).toUpperCase() + shown.detail.slice(1) };
}

function shorten(line: string): string {
  return line.length <= MAX_LINE_CHARS ? line : `${line.slice(0, MAX_LINE_CHARS - 1)}…`;
}
