import {
  POST_DELIVERY_UNANSWERED_MIN,
  PRE_DELIVERY_INCAPABLE_MIN,
  type BrowserDeliveryHealth,
  type BrowserPreDeliveryCapability,
} from './browser-worker-agent-skew';

/**
 * Rolling answered/unanswered record for commands that were successfully
 * DELIVERED to an extension channel.
 *
 * Deliberately separate from the command store's pre-delivery outcomes, which
 * answer a different question. Pre-delivery asks "can we hand a command off?";
 * this asks "does anything actually run?". An MV3 service worker can keep its
 * long-poll loop alive after the half that executes commands has died, so every
 * delivery-side signal stays green while nothing works — windows-pc spent 9.3h
 * in exactly that state on 2026-09-20, reported as `commandsDeliverable: true`.
 */
export interface BrowserExtensionDeliveryOutcome {
  answered: boolean;
  /** When the outcome became known. */
  at: number;
  /**
   * The command's place in the order commands were sent. History is kept in this
   * order, so an outcome that becomes known late (a long command's timeout, a late
   * reply) takes its place among the commands sent around it and cannot end a run
   * of newer misses.
   */
  sentOrder: number;
  reason?: string;
  /**
   * Set while the coordinator has only given up waiting: the extension may still
   * answer, so the outcome is left out of the verdict until this time passes.
   */
  provisionalUntil?: number;
}

const POST_DELIVERY_WINDOW = 5;
/** How many given-up commands, and for how long, a late reply can still redeem. */
const GIVEN_UP_COMMAND_MEMORY = 64;
const GIVEN_UP_COMMAND_TTL_MS = 120_000;
/**
 * How long a command the coordinator gave up on stays out of the verdict. Replies
 * were seen 6.7 and 7.3 seconds after queueing, behind probe windows of 4 seconds,
 * while a Chrome pop-up held a tab (13 Dec 2026). A dead extension never replies,
 * so it is still reported once this has passed.
 */
export const BROWSER_GIVEN_UP_GRACE_MS = 15_000;

interface GivenUpCommand<TQueueKey> {
  queueKey: TQueueKey;
  at: number;
  outcome: BrowserExtensionDeliveryOutcome;
}

function isSettled(outcome: BrowserExtensionDeliveryOutcome, now: number): boolean {
  return outcome.provisionalUntil === undefined || outcome.provisionalUntil <= now;
}

function describeHistory(
  allOutcomes: readonly BrowserExtensionDeliveryOutcome[],
  now: number,
): BrowserDeliveryHealth {
  const recent = allOutcomes.filter((outcome) => isSettled(outcome, now));
  let consecutiveUnanswered = 0;
  for (let index = recent.length - 1; index >= 0; index -= 1) {
    if (recent[index]?.answered !== false) break;
    consecutiveUnanswered += 1;
  }
  const last = recent.at(-1);
  const unanswered = consecutiveUnanswered >= POST_DELIVERY_UNANSWERED_MIN;
  return {
    commandsAnswered: !unanswered,
    consecutiveUnanswered,
    ...(unanswered && last?.at !== undefined ? { lastUnansweredAt: last.at } : {}),
    ...(unanswered && last?.reason ? { lastReason: last.reason } : {}),
  };
}

/**
 * History is kept per extension install (Chrome profile) on the queue, keyed
 * '' for builds that report no install id. One profile whose service worker
 * polls but no longer executes must not mark a healthy profile on the same
 * machine as unanswered.
 */
export class BrowserExtensionDeliveryHealthTracker<TQueueKey> {
  private readonly outcomes = new Map<TQueueKey, Map<string, BrowserExtensionDeliveryOutcome[]>>();
  private readonly givenUp = new Map<string, GivenUpCommand<TQueueKey>>();

  /**
   * The coordinator stopped waiting for a delivered command (no receipt, or no
   * result in its window). Counts as unanswered once the grace period has passed
   * without a reply; a reply that turns up before then, or later, replaces this
   * outcome (see recordLateReply). With a Chrome pop-up open on a tab the
   * extension was seen to answer 1.5 to 7 seconds late (13 Dec 2026), after short
   * probe windows had already expired, and three such expiries marked the whole
   * computer `commands_unanswered` although every command was in fact answered.
   */
  recordUnanswered(
    queueKey: TQueueKey,
    commandId: string,
    sentOrder: number,
    reason: string,
    extensionInstanceId?: string,
  ): void {
    const at = Date.now();
    const outcome: BrowserExtensionDeliveryOutcome = {
      answered: false, at, sentOrder, reason, provisionalUntil: at + BROWSER_GIVEN_UP_GRACE_MS,
    };
    this.record(queueKey, outcome, extensionInstanceId);
    this.givenUp.set(commandId, { queueKey, at, outcome });
    for (const [id, entry] of this.givenUp) {
      if (this.givenUp.size <= GIVEN_UP_COMMAND_MEMORY && at - entry.at <= GIVEN_UP_COMMAND_TTL_MS) break;
      this.givenUp.delete(id);
    }
  }

  /**
   * A result arrived for a command nobody is waiting for. When it is one this
   * tracker marked unanswered, that command's own outcome is settled by it: the
   * extension really answered (answered), or only its own watchdog reported a bare
   * timeout (still unanswered, and no longer provisional because the extension
   * has now said so). Only that one outcome changes: newer commands still without
   * a reply stay as they are.
   */
  recordLateReply(queueKey: TQueueKey, commandId: string, answered: boolean): void {
    const late = this.givenUp.get(commandId);
    if (!late) return;
    this.givenUp.delete(commandId);
    if (late.queueKey !== queueKey || Date.now() - late.at > GIVEN_UP_COMMAND_TTL_MS) return;
    delete late.outcome.provisionalUntil;
    if (answered) {
      late.outcome.answered = true;
      delete late.outcome.reason;
    }
  }

  record(
    queueKey: TQueueKey,
    outcome: BrowserExtensionDeliveryOutcome,
    extensionInstanceId?: string,
  ): void {
    let byInstance = this.outcomes.get(queueKey);
    if (!byInstance) {
      byInstance = new Map<string, BrowserExtensionDeliveryOutcome[]>();
      this.outcomes.set(queueKey, byInstance);
    }
    const recent = byInstance.get(extensionInstanceId ?? '') ?? [];
    let position = recent.length;
    while (position > 0 && recent[position - 1]!.sentOrder > outcome.sentOrder) position -= 1;
    recent.splice(position, 0, outcome);
    // The window holds the last few SETTLED outcomes. Commands still inside their
    // grace period are capped separately, and the cap never discards one: past it,
    // the oldest settles at once as the miss it is (a late reply can still redeem
    // it while it is remembered). Discarding instead let more than the cap's worth
    // of misses per grace period keep every miss provisional for as long as they
    // kept coming, and the verdict green with no reply at all.
    const now = Date.now();
    const provisional = recent.filter((entry) => !isSettled(entry, now));
    for (const entry of provisional.slice(0, Math.max(0, provisional.length - GIVEN_UP_COMMAND_MEMORY))) {
      delete entry.provisionalUntil;
    }
    let settledCount = recent.filter((entry) => isSettled(entry, now)).length;
    while (settledCount > POST_DELIVERY_WINDOW) {
      recent.splice(recent.findIndex((entry) => isSettled(entry, now)), 1);
      settledCount -= 1;
    }
    byInstance.set(extensionInstanceId ?? '', recent);
  }

  /**
   * With an install id: that Chrome profile's own history. Without one: the
   * queue is unanswered only when every profile with history is, so a single
   * answering profile keeps the machine usable.
   *
   * An empty window reports healthy: a channel nobody has asked to do anything
   * is not evidence of a fault, and reporting one would flip every idle node to
   * broken the moment it connected.
   */
  describe(queueKey: TQueueKey, extensionInstanceId?: string): BrowserDeliveryHealth {
    const now = Date.now();
    const byInstance = this.outcomes.get(queueKey);
    if (extensionInstanceId !== undefined || !byInstance || byInstance.size <= 1) {
      return describeHistory(
        extensionInstanceId !== undefined
          ? byInstance?.get(extensionInstanceId) ?? []
          : [...(byInstance?.values() ?? [])][0] ?? [],
        now,
      );
    }
    const described = [...byInstance.values()].map((history) => describeHistory(history, now));
    return described.find((health) => health.commandsAnswered) ?? described[0]!;
  }

  /**
   * Drop a channel's history — after a recovery attempt actually succeeds, or
   * when the queue is rejected and the channel that reconnects is a new one.
   * Either way the channel is judged on what it does NEXT rather than staying
   * condemned by the timeouts that preceded it.
   */
  clear(queueKey: TQueueKey): void {
    this.outcomes.delete(queueKey);
    for (const [id, entry] of this.givenUp) {
      if (entry.queueKey === queueKey) this.givenUp.delete(id);
    }
  }
}

interface PreDeliveryOutcome {
  delivered: boolean;
  reason?: string;
}

const PRE_DELIVERY_WINDOW = 5;

/**
 * Rolling handed-off/refused record per queue: "can we hand a command off at
 * all?". Every recent attempt refused before delivery means the channel's
 * polls cannot take commands (an incompatible runtime, for example).
 */
export class BrowserExtensionPreDeliveryTracker<TQueueKey> {
  private readonly outcomes = new Map<TQueueKey, PreDeliveryOutcome[]>();

  record(queueKey: TQueueKey, outcome: PreDeliveryOutcome): void {
    const recent = this.outcomes.get(queueKey) ?? [];
    recent.push(outcome);
    if (recent.length > PRE_DELIVERY_WINDOW) {
      recent.shift();
    }
    this.outcomes.set(queueKey, recent);
  }

  describe(queueKey: TQueueKey): BrowserPreDeliveryCapability {
    const recent = this.outcomes.get(queueKey) ?? [];
    const rejections = recent.filter((outcome) => !outcome.delivered);
    const allRejected = recent.length >= PRE_DELIVERY_INCAPABLE_MIN
      && rejections.length === recent.length;
    const lastReason = rejections.at(-1)?.reason;
    return {
      commandsDeliverable: !allRejected,
      ...(allRejected && lastReason ? { reason: lastReason } : {}),
    };
  }

  clear(queueKey: TQueueKey): void {
    this.outcomes.delete(queueKey);
  }
}
