import type { InstanceStatus, InterruptOrigin } from '@contracts/types/instance-events';
import { isPersonStop } from '../instance/lifecycle/person-stop';

/** Statuses with a turn to stop. One already stopping is left alone: a second interrupt would end the session. */
const IN_TURN: ReadonlySet<InstanceStatus> = new Set<InstanceStatus>([
  'busy', 'processing', 'thinking_deeply', 'waiting_for_input', 'waiting_for_permission',
]);

type Listener<T> = (event: T) => void;
interface InterruptRequest { instanceId: string; origin: InterruptOrigin }
interface LoopStateChange { loopRunId: string; state?: { status?: string } }

interface BorrowedTurnInstances {
  on?(event: 'instance:interrupt-requested', listener: Listener<InterruptRequest>): unknown;
  off?(event: 'instance:interrupt-requested', listener: Listener<InterruptRequest>): unknown;
  getInstance(id: string): { status?: InstanceStatus } | undefined;
  interruptInstance(id: string, origin: InterruptOrigin): boolean;
}

interface LoopStateSource {
  on(event: 'loop:state-changed', listener: Listener<LoopStateChange>): unknown;
  off(event: 'loop:state-changed', listener: Listener<LoopStateChange>): unknown;
}

/**
 * Ties a loop step to the chat turn it runs in, when the loop borrows the chat's own session (LT-1552).
 *
 * - A person stopping the turn is remembered, because the step can then end as an error as well as a short reply, and
 *   an error on its own looks like a failed step to retry.
 * - Cancelling the loop stops the turn. The session belongs to the chat, so loop cleanup never touches it.
 */
export function watchBorrowedTurn(
  instances: BorrowedTurnInstances,
  loops: LoopStateSource,
  { loopRunId, chatId }: { loopRunId: string; chatId: string },
): { stoppedByPerson: () => boolean; end: () => void } {
  let stopped = false;
  const onInterrupt: Listener<InterruptRequest> = ({ instanceId, origin }) => {
    if (instanceId === chatId && isPersonStop(origin)) stopped = true;
  };
  const onLoopState: Listener<LoopStateChange> = (event) => {
    if (event.loopRunId !== loopRunId || event.state?.status !== 'cancelled') return;
    const status = instances.getInstance(chatId)?.status;
    if (status && IN_TURN.has(status)) instances.interruptInstance(chatId, 'loop-stop');
  };
  instances.on?.('instance:interrupt-requested', onInterrupt);
  loops.on('loop:state-changed', onLoopState);
  return {
    stoppedByPerson: () => stopped,
    end: () => {
      instances.off?.('instance:interrupt-requested', onInterrupt);
      loops.off('loop:state-changed', onLoopState);
    },
  };
}

/** Without it the agent takes the stop as still standing, and asks for a go-ahead every round until the loop gives up. */
const STEP_RESUMED_NOTE =
  'A person stopped the previous turn partway, then resumed this loop. Resuming is the go-ahead, so do not wait for, or '
  + 'ask for, permission to continue. Follow anything they have said since; otherwise pick up where the stop cut you off.';

interface StoppableLoops {
  getLoop(loopRunId: string): { pendingInterventions: readonly { source: string }[] } | undefined;
  pauseLoop(loopRunId: string): boolean;
  intervene(loopRunId: string, message: string, kind: 'queue', drainMode: undefined, source: 'person-stop'): boolean;
}

/** Pauses a loop whose step a person stopped, and leaves a note for the step that runs when they resume it. */
export function pauseStoppedLoop(loops: StoppableLoops, loopRunId: string): void {
  loops.pauseLoop(loopRunId);
  // A note stays queued until a step finishes, so a second stop before then already has one.
  if (loops.getLoop(loopRunId)?.pendingInterventions.some((input) => input.source === 'person-stop')) return;
  loops.intervene(loopRunId, STEP_RESUMED_NOTE, 'queue', undefined, 'person-stop');
}
