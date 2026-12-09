/**
 * Runtime-change notices: the messages a session receives — and the user sees —
 * when its provider, model, thinking level or permission posture changes under
 * it mid-conversation.
 *
 * These are dual-purpose (LT-015). They are control messages the model needs in
 * order to reason correctly about what just happened to its runtime, *and* they
 * are the only signal the user gets that anything changed. Delivering them with
 * `adapter.sendInput` alone satisfies only the first: that call reaches the CLI
 * but never produces a visible transcript message, which is why every live check
 * asserting "the notice appears" failed against a working feature.
 *
 * Extracted from `runtime-reconciler.ts` to keep that file inside its LOC
 * budget, and so the notice wording is unit-testable without the reconciler.
 */

import { getLogger } from '../../logging/logger';
import type { CliAdapter } from '../../cli/adapters/adapter-factory';
import type { FileAttachment, Instance } from '../../../shared/types/instance.types';
import type { ReasoningEffort } from '../../../shared/types/provider.types';
import {
  prepareReplayImageCarryover,
  replayMessagesForImages,
} from '../../session/replay-image-carryover';
import { removeTurnStart } from '../turn-start-registry';

const logger = getLogger('RuntimeChangeNotices');

/** Notice kinds, mirrored into each notice's transcript metadata. */
export type RuntimeChangeNoticeKind =
  | 'yolo-mode-changed'
  | 'provider-changed'
  | 'model-changed'
  | 'copilot-account-changed'
  | 'account-changed'
  | 'stopped-helpers';

const PROVIDER_DEFAULT = 'provider default';

function effortLabel(effort: ReasoningEffort | null | undefined): string {
  return effort ?? PROVIDER_DEFAULT;
}

function modelLabel(model: string | undefined): string {
  return model || PROVIDER_DEFAULT;
}

/** Permission-posture change. */
export function yoloNoticeText(enabled: boolean): string {
  return enabled
    ? '[System: YOLO mode enabled - tool permissions are now pre-configured for this mode.]'
    : '[System: YOLO mode disabled - tool permissions will now require approval.]';
}

/** Cross-provider swap: context is carried over via replay, not resumed. */
export function providerChangeNoticeText(params: {
  oldProvider: string;
  oldModel: string | undefined;
  newProvider: string;
  newModel: string | undefined;
  oldReasoningEffort: ReasoningEffort | null | undefined;
  newReasoningEffort: ReasoningEffort | null | undefined;
}): string {
  return (
    `[System: Provider changed from ${params.oldProvider} (model ${modelLabel(params.oldModel)}) `
    + `to ${params.newProvider} (model ${modelLabel(params.newModel)}). `
    + `Thinking changed from ${effortLabel(params.oldReasoningEffort)} `
    + `to ${effortLabel(params.newReasoningEffort)}. `
    + 'Harness carries over the available summary and recent messages when replaying the conversation; earlier detail may be missing.]'
  );
}

/** Model/thinking changes may replay a bounded history; never promise a full copy. */
export function modelChangeNoticeText(params: {
  oldModel: string | undefined;
  newModel: string | undefined;
  oldReasoningEffort: ReasoningEffort | null | undefined;
  newReasoningEffort: ReasoningEffort | null | undefined;
}): string {
  return (
    `[System: Model changed from ${modelLabel(params.oldModel)} `
    + `to ${modelLabel(params.newModel)}. `
    + `Thinking changed from ${effortLabel(params.oldReasoningEffort)} `
    + `to ${effortLabel(params.newReasoningEffort)}. `
    + 'Replaying the conversation may summarise or omit earlier detail.]'
  );
}

/**
 * What the user reads when a Claude model or thinking change restarted the
 * session from a replay summary (plan 14d item 4). Says what changed (an
 * effort-only change is not "Model changed from X to X") and only claims a
 * summary of N messages when there was a conversation to summarise.
 */
export function claudeReplayUserText(params: {
  oldModel: string | undefined;
  newModel: string | undefined;
  oldReasoningEffort: ReasoningEffort | null | undefined;
  newReasoningEffort: ReasoningEffort | null | undefined;
  keptTurns: number;
}): string {
  const modelChanged = params.oldModel !== params.newModel;
  const effortChanged = params.oldReasoningEffort !== params.newReasoningEffort;
  const model = `Model changed from ${modelLabel(params.oldModel)} to ${modelLabel(params.newModel)}`;
  const thinking = `thinking from ${effortLabel(params.oldReasoningEffort)} to ${effortLabel(params.newReasoningEffort)}`;
  const change = !modelChanged && effortChanged
    ? `Thinking changed from ${effortLabel(params.oldReasoningEffort)} to ${effortLabel(params.newReasoningEffort)}.`
    : modelChanged && effortChanged
      ? `${model}, and ${thinking}.`
      : `${model}.`;
  if (params.keptTurns <= 0) {
    return `${change} Harness restarted this session. There was no earlier conversation to carry over.`;
  }
  const summarised = params.keptTurns === 1 ? 'the last message' : `the last ${params.keptTurns} messages`;
  return `${change} Harness restarted this session from a summary of ${summarised}.`
    + ' Tool results and file contents were not carried over, so the next reply may need to read files again.';
}

/**
 * GitHub Copilot account handoff. Deliberately explicit that the conversation
 * crossed accounts and that the provider session is new — a reader looking at
 * a Copilot transcript later must be able to tell which seat served which
 * turns, and the model must know its prior session no longer exists.
 */
export function copilotAccountChangeNoticeText(params: {
  oldProfileLabel: string | undefined;
  newProfileLabel: string | undefined;
}): string {
  return (
    `[System: GitHub Copilot account changed from ${params.oldProfileLabel ?? 'the previous account'} `
    + `to ${params.newProfileLabel ?? 'a different account'}. `
    + 'The previous Copilot session was ended and a new one started under the new account; '
    + 'conversation context has been carried over and is now being sent through that account.]'
  );
}

/**
 * Transcript note for a Claude/Codex account-pool handoff (spec §8.2 step 5):
 * `Account switched: <from> → <to> (<reason>)`. Labels only, never an identity.
 */
export function accountChangeNoticeText(params: {
  oldProfileLabel: string | undefined;
  newProfileLabel: string | undefined;
  reason: string;
}): string {
  return (
    `[System: Account switched: ${params.oldProfileLabel ?? 'previous account'} → `
    + `${params.newProfileLabel ?? 'another account'} (${params.reason}). `
    + 'The same conversation continues on the new account.]'
  );
}

/** One notice to deliver and render. */
export interface RuntimeChangeNotice {
  text: string;
  userText?: string;
  kind: RuntimeChangeNoticeKind;
}

/**
 * Decide which notices a runtime change should announce, in order.
 *
 * A pure permission flip announces only that. Anything else announces the
 * provider/model change, plus a second permission notice when a queued model
 * swap and a queued YOLO flip happen to land in the same reconcile pass.
 */
export function runtimeChangeNoticesFor(params: {
  isYoloOnlyChange: boolean;
  isProviderSwap: boolean;
  yoloModeChanged: boolean;
  nextYoloMode: boolean;
  oldProvider: string;
  newProvider: string;
  oldModel: string | undefined;
  newModel: string | undefined;
  oldReasoningEffort: ReasoningEffort | null | undefined;
  newReasoningEffort: ReasoningEffort | null | undefined;
  replayWindow?: { keptTurns: number; omittedTurns: number; maxChars: number };
  /** Set only on an explicit GitHub Copilot account handoff. */
  copilotAccountChange?: {
    oldProfileLabel: string | undefined;
    newProfileLabel: string | undefined;
  };
  /** Set on a Claude/Codex account-pool handoff. */
  accountChange?: {
    oldProfileLabel: string | undefined;
    newProfileLabel: string | undefined;
    reason: string;
  };
}): RuntimeChangeNotice[] {
  const yolo: RuntimeChangeNotice = {
    text: yoloNoticeText(params.nextYoloMode),
    userText: params.nextYoloMode
      ? 'Auto-approve is on: the agent now acts without asking.'
      : 'Auto-approve is off: the agent asks before acting.',
    kind: 'yolo-mode-changed',
  };
  const accountNotices: RuntimeChangeNotice[] = [
    ...(params.copilotAccountChange
      ? [{
          text: copilotAccountChangeNoticeText(params.copilotAccountChange),
          kind: 'copilot-account-changed' as const,
        }]
      : []),
    ...(params.accountChange
      ? [{ text: accountChangeNoticeText(params.accountChange), kind: 'account-changed' as const }]
      : []),
  ];
  // An account handoff that changes nothing else still has to be announced —
  // otherwise the only visible signal that a conversation crossed GitHub seats
  // would be absent from the transcript entirely.
  if (params.isYoloOnlyChange) return [...accountNotices, yolo];
  if (
    accountNotices.length > 0
    && !params.isProviderSwap
    && params.oldModel === params.newModel
    && params.oldReasoningEffort === params.newReasoningEffort
  ) {
    return params.yoloModeChanged ? [...accountNotices, yolo] : accountNotices;
  }

  const primary: RuntimeChangeNotice = params.isProviderSwap
    ? { text: providerChangeNoticeText(params), kind: 'provider-changed' }
    : {
        text: modelChangeNoticeText(params),
        kind: 'model-changed',
        ...(params.newProvider === 'claude' && params.replayWindow ? {
          userText: claudeReplayUserText({ ...params, keptTurns: params.replayWindow.keptTurns }),
        } : {}),
      };

  const base = [...accountNotices, primary];
  return params.yoloModeChanged ? [...base, yolo] : base;
}

/** How long to wait for the CLI to accept a notice before giving up on it. */
const NOTICE_DELIVERY_TIMEOUT_MS = 10_000;

function acceptsInlineImages(adapter: { getCapabilities?(): { vision?: boolean } }): boolean {
  try {
    return adapter.getCapabilities?.().vision === true;
  } catch (error) {
    logger.warn('Could not read provider image support; saving replay images as files', {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/**
 * Send to the CLI, but never wait forever (LT-030).
 *
 * Every post-swap `adapter.sendInput` shares one hazard: on a loop-bearing
 * session the loop reclaims the adapter for its next iteration the moment the
 * swap lands, and the send never settles. Anything awaiting it becomes dead
 * code — which is how a provider swap on a looping session silently produced no
 * notices at all and left `applyRuntimeChange` unresolved.
 *
 * A genuine rejection still propagates; only slowness is absorbed.
 */
export async function sendInputWithoutWedging(
  adapter: Pick<CliAdapter, 'sendInput'>,
  text: string,
  context: { instanceId: string; what: string },
  attachments?: FileAttachment[],
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  removeTurnStart(context.instanceId); // a post-change turn carries no label, not one left by an unfinished turn
  try {
    const send = attachments?.length
      ? adapter.sendInput(text, attachments)
      : adapter.sendInput(text);
    await Promise.race([
      send,
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          logger.warn('CLI did not accept a post-change message in time; continuing', {
            instanceId: context.instanceId,
            what: context.what,
            timeoutMs: NOTICE_DELIVERY_TIMEOUT_MS,
          });
          resolve();
        }, NOTICE_DELIVERY_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Announce a completed runtime change: every applicable notice, then the
 * loop-provider divergence line if this session now disagrees with a loop
 * running on it (LT-020).
 *
 * Lives here rather than in the reconciler so the ordering rules above — render
 * first, deliver bounded — apply to the whole sequence in one place.
 */
export async function announceRuntimeChangeSet(params: {
  instance: Instance;
  adapter: Pick<CliAdapter, 'sendInput'> & {
    queueNextPromptContext?(text: string): void;
    getCapabilities?(): { vision?: boolean };
  };
  /**
   * ACP account handoffs must never start a notice-only model turn
   * (`next-prompt`); `transcript-only` renders the notices and sends nothing.
   * `with-next-input` holds them for a user turn that is about to go out: on
   * their own they would replay that turn as the current objective, and the
   * model would do the same request twice.
   */
  delivery?: 'immediate' | 'next-prompt' | 'with-next-input' | 'transcript-only';
  notices: RuntimeChangeNotice[];
  emitSystemNotice(
    instance: Instance,
    content: string,
    metadata?: Record<string, unknown>,
  ): void;
  divergence?: string | null;
  /**
   * Extra control text to deliver in the SAME message as the notices — the
   * replay-continuity preamble on a non-resuming change.
   *
   * It must ride along rather than be sent separately (LT-030). On Codex,
   * `sendInput` starts a real model turn, so a second send lands on a runtime
   * that "already has an active turn" and is refused — and the reconciler
   * treated that as a failed change and reverted a swap it had already applied.
   * This was the root cause: the colliding sends were the reconciler's OWN, not
   * the loop's.
   */
  preamble?: string;
  /**
   * Called with the preamble (and the replayed images riding with it) just
   * before it is sent as its own turn. If that turn is stopped before the model
   * replies, the provider may never store it; the holder sends it again with
   * the next input.
   */
  holdUntilAnswered?(preamble: string, attachments?: FileAttachment[]): void;
  /** Runtime reconciliation supplies this to reject an owner lost during a callback or delivery. */
  assertCurrent?(): void;
}): Promise<void> {
  // Render first, always — this is the half the user sees, and it must not
  // depend on a CLI that may be slow, busy, or gone.
  for (const notice of params.notices) {
    params.assertCurrent?.();
    try {
      params.emitSystemNotice(params.instance, notice.userText ?? notice.text, { kind: notice.kind });
    } catch (error) {
      logger.warn('Runtime-change notice could not be rendered', {
        instanceId: params.instance.id,
        kind: notice.kind,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    params.assertCurrent?.();
  }
  if (params.divergence) {
    params.assertCurrent?.();
    try {
      params.emitSystemNotice(params.instance, params.divergence, {
        kind: 'loop-provider-divergence',
      });
    } catch (error) {
      // Same reasoning as the notices above: `emitSystemNotice` runs buffer,
      // streaming and persistence work plus arbitrary `output` listeners, and a
      // throw here would propagate into the reconciler's catch and revert a swap
      // that has already been applied and persisted.
      logger.warn('Loop-divergence notice could not be rendered', {
        instanceId: params.instance.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    params.assertCurrent?.();
  }
  if (params.delivery === 'transcript-only') return;

  // Then ONE delivery for the whole set — see `preamble` for why it cannot be
  // several. Images from the replayed turns ride in that same delivery.
  const imageCarryover = params.preamble?.trim()
    ? await prepareReplayImageCarryover({
      messages: replayMessagesForImages(params.instance),
      inline: params.delivery !== 'next-prompt' && acceptsInlineImages(params.adapter),
      sessionId: params.instance.sessionId,
      workingDirectory: params.instance.workingDirectory,
    })
    : null;
  const body = [params.preamble, ...params.notices.map((n) => n.text), imageCarryover?.note]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join('\n\n');
  params.assertCurrent?.();
  if (!body) return;
  if (params.delivery === 'next-prompt') {
    params.adapter.queueNextPromptContext?.(body);
    params.assertCurrent?.();
    return;
  }
  if (params.delivery === 'with-next-input') {
    params.holdUntilAnswered?.(body, imageCarryover?.attachments);
    params.assertCurrent?.();
    return;
  }
  if (params.preamble?.trim()) {
    const held = [params.preamble, imageCarryover?.note].filter((part): part is string => Boolean(part?.trim())).join('\n\n');
    // This replay owns the complete image list, including an empty one.
    params.holdUntilAnswered?.(held, imageCarryover?.attachments ?? []);
  }
  try {
    await sendInputWithoutWedging(params.adapter, body, {
      instanceId: params.instance.id,
      what: 'runtime-change-announcement',
    }, imageCarryover?.attachments);
  } catch (error) {
    // Best-effort by construction. The runtime change is already applied AND
    // its identity written through by the time we get here, so a refused send
    // — e.g. a provider whose runtime "already has an active turn" — must not
    // propagate and make the caller revert it. The user has the transcript
    // entries either way, and a held preamble goes out with the next input.
    logger.warn('Runtime-change announcement rendered but not delivered', {
      instanceId: params.instance.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  params.assertCurrent?.();
}
