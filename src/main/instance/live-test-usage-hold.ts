/**
 * Live-test copy only: hold one real completed turn's usage before it is booked, so a check can change the session's
 * settings while the usage is still "late", then release it unchanged.
 *
 * It defers the response through the same in-process mechanism a provider uses for late usage
 * (`deferred-response-usage.ts`), with the billing identity captured when the turn completed, just before booking
 * registers, and never edits the response. Only the live-test IPC handler can arm it, so in a normal app nothing is
 * ever held. The session must still be the arming caller's own when the turn is held and when it is released, and a
 * release also waits for the settings change to finish.
 */
import { randomUUID } from 'node:crypto';
import { deferResponseUsage, deferUntilResponseUsageSettled } from '../cli/adapters/deferred-response-usage';
import type { CliResponse } from '../cli/adapters/base-cli-adapter.types';
import { isModelSwitchAllowedStatus } from '../../shared/types/instance-status-policy';
import type { Instance } from '../../shared/types/instance.types';
import { normalizeUsage, type UsageLike } from '../../shared/util/usage-normalization';
import { isRuntimeChangeInFlight } from './lifecycle/adapter-loan-registry';

export type LiveTestUsageHoldState = 'armed' | 'held' | 'released' | 'cancelled' | 'expired';

type SessionSettings = Pick<Instance, 'reasoningEffort' | 'sessionId'>;
type LiveSession = SessionSettings & Pick<Instance, 'status' | 'desiredRuntime'>;

export interface LiveTestUsageHoldStatus {
  holdId: string;
  instanceId: string;
  state: LiveTestUsageHoldState;
  armedAt: number;
  heldAt: number | null;
  settledAt: number | null;
  /** The effort and provider session captured for the held turn: what its attribution row must carry. */
  effortAtHold: string | null;
  sessionIdAtHold: string | null;
  /** What the session showed when the hold ended; null while it is still armed or held, or if the session is gone. */
  effortAtSettle: string | null;
  sessionIdAtSettle: string | null;
}

interface Hold {
  status: LiveTestUsageHoldStatus;
  timeoutMs: number;
  readSession: () => LiveSession | undefined;
  ownsSession: () => boolean;
  timer?: ReturnType<typeof setTimeout>;
  finish?: () => void;
}

/** One hold at a time; the last one stays readable until the next is armed. */
let current: Hold | null = null;

const isOpen = (hold: Hold): boolean => hold.status.state === 'armed' || hold.status.state === 'held';

/** Ends an open hold. A held turn is always booked, however the hold ends. */
function settle(hold: Hold, state: 'released' | 'cancelled' | 'expired'): LiveTestUsageHoldStatus {
  if (!isOpen(hold)) return { ...hold.status };
  clearTimeout(hold.timer);
  const session = hold.readSession();
  hold.status = {
    ...hold.status,
    state,
    settledAt: Date.now(),
    effortAtSettle: session?.reasoningEffort ?? null,
    sessionIdAtSettle: session?.sessionId ?? null,
  };
  const finish = hold.finish;
  hold.finish = undefined;
  finish?.();
  return { ...hold.status };
}

/** Armed and held each get the full time limit. */
function restartTimer(hold: Hold): void {
  clearTimeout(hold.timer);
  hold.timer = setTimeout(() => { settle(hold, 'expired'); }, hold.timeoutMs);
}

/** Null when a hold is already armed or held. */
export function armLiveTestUsageHold(
  instanceId: string,
  timeoutMs: number,
  readSession: () => LiveSession | undefined,
  ownsSession: () => boolean,
): LiveTestUsageHoldStatus | null {
  if (current && isOpen(current)) return null;
  const hold: Hold = {
    status: {
      holdId: randomUUID(), instanceId, state: 'armed', armedAt: Date.now(), heldAt: null, settledAt: null,
      effortAtHold: null, sessionIdAtHold: null, effortAtSettle: null, sessionIdAtSettle: null,
    },
    timeoutMs,
    readSession,
    ownsSession,
  };
  restartTimer(hold);
  current = hold;
  return { ...hold.status };
}

/** A token count or cost above zero. Claude's parser gives `{}`, not nothing, for a turn that reported neither. */
function reportedUsage(response: CliResponse): boolean {
  const counts = normalizeUsage(response.usage as UsageLike | undefined) ?? {};
  return [response.usage?.cost, counts.input, counts.output, counts.cacheRead, counts.cacheWrite, counts.reasoning]
    .some((value) => (value ?? 0) > 0);
}

/**
 * Called as a completed turn is about to be booked, with the billing identity captured for it. Holds only the armed
 * session's next successful local Claude turn that reported usage, while the session is still owned, and leaves one the
 * provider is already holding alone.
 */
export function offerCompletionToLiveTestUsageHold(
  instanceId: string,
  response: CliResponse,
  identity: SessionSettings & Pick<Instance, 'provider' | 'executionLocation'>,
): void {
  const hold = current;
  if (!hold || hold.status.state !== 'armed' || hold.status.instanceId !== instanceId) return;
  // The session may have switched provider or computer since it was armed.
  if (identity.provider !== 'claude' || identity.executionLocation.type !== 'local') return;
  if (!reportedUsage(response) || response.metadata?.['turnErrored'] === true || response.metadata?.['compactionTurn'] === true) return;
  if (deferUntilResponseUsageSettled(response, () => undefined)) return;
  if (!hold.ownsSession()) return;
  hold.finish = deferResponseUsage(response);
  hold.status = {
    ...hold.status,
    state: 'held',
    heldAt: Date.now(),
    effortAtHold: identity.reasoningEffort ?? null,
    sessionIdAtHold: identity.sessionId,
  };
  restartTimer(hold);
}

/** Null for any id but the current hold's, so a stale owner reads and ends nothing. */
export function liveTestUsageHoldStatus(holdId: string): LiveTestUsageHoldStatus | null {
  return current?.status.holdId === holdId ? { ...current.status } : null;
}

/**
 * A change shows its new settings while its replacement session is still starting, and may yet fail: it has finished
 * only when nothing is queued or running and the session is ready again.
 */
function changeFinished(instanceId: string, session: LiveSession): boolean {
  return !isRuntimeChangeInFlight(instanceId) && session.desiredRuntime === undefined
    && session.status !== 'error' && isModelSwitchAllowedStatus(session.status);
}

export type LiveTestUsageHoldRefusal = 'unknown' | 'not_held' | 'not_owned' | 'change_unfinished' | 'effort_unchanged';

/** Books the held turn, but only once a finished change has left the owned session on another effort. */
export function releaseLiveTestUsageHold(holdId: string): LiveTestUsageHoldStatus | LiveTestUsageHoldRefusal {
  const hold = current;
  if (!hold || hold.status.holdId !== holdId) return 'unknown';
  if (hold.status.state !== 'held') return 'not_held';
  const session = hold.readSession();
  if (!session || !hold.ownsSession()) return 'not_owned';
  if (!changeFinished(hold.status.instanceId, session)) return 'change_unfinished';
  if ((session.reasoningEffort ?? null) === hold.status.effortAtHold) return 'effort_unchanged';
  return settle(hold, 'released');
}

/** Gives up: an armed hold is dropped and a held turn is booked. Null for any id but the current hold's. */
export function cancelLiveTestUsageHold(holdId: string): LiveTestUsageHoldStatus | null {
  return current?.status.holdId === holdId ? settle(current, 'cancelled') : null;
}

export function cancelLiveTestUsageHoldForInstance(instanceId: string): void {
  if (current?.status.instanceId === instanceId) settle(current, 'cancelled');
}

export function _resetForTesting(): void {
  if (current) clearTimeout(current.timer);
  current = null;
}
