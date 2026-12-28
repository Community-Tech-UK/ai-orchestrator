/**
 * Who may land a parked item without a passing check ("Land anyway").
 *
 * Allowed, and nothing else (Decision 6 of the Plan Queue autonomy plan):
 *   - James on the Plan Queue page (no caller);
 *   - the Set aside agent, on any run, which the control check authorises (see plan-queue-control-authority.ts);
 *   - the session that started the run, in the turn a person's message began,
 *     when that message is the latest input the session has had, no other turn
 *     has started since, and the person typed it after the item parked.
 * Everything else is refused with a plain reason: queue workers and checkers,
 * the stranded-run rescuer (landing is not a rescue action, see
 * STRANDED_RESCUE_ACTIONS), any other session, and a parent whose latest input
 * is a Harness notice, an automation prompt or another agent's message.
 * What the queue itself sends the parent about the run (its end summary, a
 * question, a capability-repair handoff) does not count as a later input once
 * James's message has started its turn (input-turn-registry.ts): refusing on it
 * made James send the same request twice.
 *
 * This checks who spoke, not what they said: an agent could still misread a
 * person's message, so the landing note and the queue's event record point at
 * that message and James can see what the landing was based on. The message text
 * itself is never copied into the commit, a Linear comment or the event record.
 */

import { describePersonTurnRefusal, type PersonTurnCheck } from '../instance/input-turn-registry';
import { getLogger } from '../logging/logger';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

const logger = getLogger('PlanQueueLandAnyway');

export interface LandAnywayPort {
  isQueueInstance(instanceId: string): boolean;
  instanceExists(instanceId: string): boolean;
  /** The latest-input and turn-count check kept by `InputTurnRegistry`. */
  checkPersonTurn(instanceId: string): PersonTurnCheck;
  /** When the item last moved into `parked`, from the queue's event record (not the row's `updated_at`). */
  lastParkedAt(itemId: string): number | null;
}

/** What the queue's event record keeps about who authorised the landing. No message text. */
export type LandAnywayReference =
  | { actor: 'page' }
  | { actor: 'set-aside'; instanceId: string }
  | { actor: 'session'; instanceId: string; messageId: string; typedAt: number };

export interface LandAnywayApproval {
  /** Follows "Landed without a verifier PASS" in the item's note. */
  by: string;
  reference: LandAnywayReference;
}

const PAGE_HINT = 'James can use Land anyway on the Plan Queue page.';

/** Local time as HH:MM, for the note ("after James's message at 14:02"). */
export function clockTime(epochMs: number): string {
  const date = new Date(epochMs);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** @param callerInstanceId set for MCP callers; undefined is the Plan Queue page. Throws a plain refusal. */
export function authorizeLandAnyway(
  run: PlanQueueRun,
  item: PlanQueueItem,
  callerInstanceId: string | undefined,
  port: LandAnywayPort,
): LandAnywayApproval {
  if (callerInstanceId === undefined) return { by: 'from the Plan Queue page', reference: { actor: 'page' } };

  if (port.isQueueInstance(callerInstanceId)) {
    throw new Error(`A queue worker or checker can't land work without a passing check. ${PAGE_HINT}`);
  }
  if (callerInstanceId !== run.parentInstanceId) {
    if (!port.instanceExists(run.parentInstanceId)) {
      throw new Error(`Landing without a passing check isn't a rescue action, so a session taking over a stranded run can't do it. ${PAGE_HINT} Use action "adopt" to take over the run so its items keep going; after that it needs a message from James.`);
    }
    throw new Error(`Only the session that started this Plan Queue run may do that. ${PAGE_HINT}`);
  }

  const turn = port.checkPersonTurn(callerInstanceId);
  if (!turn.ok) logger.info('Refused to land without a passing check', { itemId: item.id, caller: callerInstanceId, reason: turn.reason });
  if (!turn.ok) throw new Error(describePersonTurnRefusal(turn.reason, PAGE_HINT));
  const parkedAt = port.lastParkedAt(item.id);
  if (parkedAt === null) {
    throw new Error(`The queue has no record of when this item parked, so Harness can't tell whether James's message came after it. ${PAGE_HINT}`);
  }
  if (turn.typedAt <= parkedAt) {
    throw new Error(`James's latest message was sent before this item parked. Ask him to say it again now, or ${PAGE_HINT.toLowerCase()}`);
  }
  return {
    by: `by the session that started the run, after James's message at ${clockTime(turn.typedAt)}`,
    reference: { actor: 'session', instanceId: callerInstanceId, messageId: turn.messageId, typedAt: turn.typedAt },
  };
}
