import type { Instance, InstanceStatus, OutputMessage, FileAttachment } from '../../../shared/types/instance.types';
import { generateId } from '../../../shared/utils/id-generator';
import type { CliAdapter } from '../../cli/adapters/adapter-factory';
import { isSurfacedToUserError } from '../../cli/adapters/surfaced-error';
import { getLogger } from '../../logging/logger';
import { presentFailure } from '../instance-failure-presentation';
import { errorDiagnostic } from '../../logging/source-diagnostics';
import { getTurnFileBaselineService } from '../../vcs/turn-file-baseline';
import { GlobalPauseService } from '../../global-pause/global-pause-service';
import { getSessionQueueService } from '../../session/session-queue-service';
import { assertAutomaticStartupCurrent, isAutomaticStartupCancelled } from '../../work-admission/automatic-startup';

import { hasAgentOpening, isInitialPromptHeld, sendInitialPromptToAdapter, settleAgentOpening } from './initial-prompt-dispatch';

import { isOrchestratorPausedError } from '../../pause/orchestrator-paused-error';
import { isUnsupportedOrchestratorAttachmentError } from '../orchestrator-attachment-fallback';
import { getHarnessGuidance, type HarnessGuidanceHandle } from '../../orchestration/harness-guidance';

const logger = getLogger('InitialPromptRecovery');
const pendingQueue = new WeakMap<Instance, { queued: boolean }>();
export function hasPendingInitialPrompt(instance: Instance): boolean { return pendingQueue.has(instance); }
export async function retryPendingInitialPrompt(instance: Instance): Promise<void> {
  if (pendingQueue.has(instance)) await queueInitialPromptForResume(instance);
}

/** Prepared at trusted first-person assembly; delivery, not assembly, owns commit. */
export interface InitialPromptGuidance extends HarnessGuidanceHandle {
  contextBlockBeforeGuidance?: string;
}

export interface PendingInitialPrompt {
  readonly message: string;
  readonly queuedMessage: string;
  readonly contextBlock: string | undefined;
  deliveryToken?: symbol;
}

// Process-local provenance only. This neither schedules a retry nor survives app restart.
const pendingInitialPrompts = new WeakMap<Instance, PendingInitialPrompt>();

function withContext(message: string, contextBlock?: string): string {
  return contextBlock?.trim() ? `${contextBlock}\n\n${message}` : message;
}

/** Exact generated payload matching; never infer person provenance from text patterns. */
export function findPendingInitialPrompt(instance: Instance, message: string): PendingInitialPrompt | undefined {
  const pending = pendingInitialPrompts.get(instance);
  return pending && (message === pending.message || message === pending.queuedMessage) ? pending : undefined;
}

function deliveryCommit(instance: Instance, pending: PendingInitialPrompt, guidance: HarnessGuidanceHandle): () => void {
  const token = Symbol('initial-guidance-delivery');
  pending.deliveryToken = token;
  return () => {
    guidance.commit();
    if (pendingInitialPrompts.get(instance) === pending && pending.deliveryToken === token) {
      pendingInitialPrompts.delete(instance);
    }
  };
}

/** Re-select for the current conversation after readiness/preparation awaits. */
export function takePendingInitialPromptGuidance(instance: Instance, pending: PendingInitialPrompt): HarnessGuidanceHandle {
  const guidance = getHarnessGuidance().takeHarnessGuidance(instance, pending.message, 'later-turn');
  return {
    text: [pending.contextBlock, guidance.text].filter(Boolean).join('\n\n') || null,
    commit: deliveryCommit(instance, pending, guidance),
  };
}

export interface InitialPromptSendDeps {
  providerLimitGate?: DirectTurnProviderLimitGate;
  queuePausedPrompt(params: { instance: Instance; message: string; attachments?: FileAttachment[] }): void;
  emitAttachmentDropWarnings(instance: Instance, adapterName: string, attachments: FileAttachment[]): void;
}

/**
 * The direct initial turn and its attachment retry share one actual-delivery boundary. False when the message was not
 * handed to the provider: a limit or a pause holds it to be sent again later, or nothing was left of it to send.
 */
export async function sendInitialPromptWithAttachmentFallback(params: {
  instance: Instance;
  adapter: CliAdapter;
  resolvedCliType: string;
  message: string;
  contextBlock?: string;
  attachments?: FileAttachment[];
  guidance?: InitialPromptGuidance;
}, deps: InitialPromptSendDeps): Promise<boolean> {
  const { instance, adapter, resolvedCliType, message, guidance } = params;
  const runtimeMessage = withContext(message, params.contextBlock);
  if (hasAgentOpening(instance)) {
    await sendInitialPromptToAdapter(instance, adapter, runtimeMessage);
    return true;
  }
  const queuedMessage = guidance ? withContext(message, guidance.contextBlockBeforeGuidance) : runtimeMessage;
  let commit: (() => void) | undefined;
  if (guidance?.text) {
    const pending: PendingInitialPrompt = { message, queuedMessage, contextBlock: guidance.contextBlockBeforeGuidance };
    pendingInitialPrompts.set(instance, pending);
    commit = deliveryCommit(instance, pending, guidance);
  }
  const limitGate = deps.providerLimitGate;
  if (limitGate?.holdBeforeSend(instance, message)) return false;
  let attachments = params.attachments;
  try {
    await sendInitialPromptToAdapter(instance, adapter, runtimeMessage, attachments);
    commit?.();
    return true;
  } catch (initialError) {
    if (isOrchestratorPausedError(initialError)) {
      deps.queuePausedPrompt({ instance, message: queuedMessage, attachments });
      return false;
    }
    if (limitGate?.handleSendError(instance, adapter, initialError, message)) return false;
    if (!attachments?.length || !isUnsupportedOrchestratorAttachmentError(initialError)) throw initialError;
    deps.emitAttachmentDropWarnings(instance, adapter.getName(), attachments);
    if (!runtimeMessage.trim()) {
      logger.info('Dropped unsupported attachments from attachment-only initial prompt', {
        instanceId: instance.id, provider: resolvedCliType,
      });
      return false;
    }
    attachments = undefined;
    try {
      await sendInitialPromptToAdapter(instance, adapter, runtimeMessage, attachments);
      commit?.();
      return true;
    } catch (retryError) {
      if (isOrchestratorPausedError(retryError)) {
        deps.queuePausedPrompt({ instance, message: queuedMessage, attachments });
        return false;
      }
      if (limitGate?.handleSendError(instance, adapter, retryError, message)) return false;
      throw retryError;
    }
  }
}

/**
 * The regular-session provider-limit funnel, for a turn sent directly to the
 * adapter. Both methods return true when the limit took ownership of the turn
 * (parked, or moving to another pool account that re-sends `prompt`).
 */
export interface DirectTurnProviderLimitGate {
  holdBeforeSend(instance: Instance, prompt: string): boolean;
  handleSendError(instance: Instance, adapter: CliAdapter, error: unknown, prompt: string): boolean;
}

export interface InitialPromptRecoveryDeps {
  transitionState(instance: Instance, status: InstanceStatus): void;
  queueUpdate(instance: Instance): void;
  addToOutputBuffer(instance: Instance, message: OutputMessage): void;
  emitOutput(instanceId: string, message: OutputMessage): void;
}

/**
 * Deliver the create-time initial prompt after the CLI has already spawned and
 * settled to idle. Post-spawn the instance is a real, live session, so a failure
 * delivering the first turn must NOT be fatal: throwing here propagates to the
 * create failure path, which tears down the live runtime and parks the session
 * in `error` as one that could not start (see failed-creation-retention.ts).
 *
 * Codex in particular fails this first turn in several ways while the session is
 * healthy — context-cost recovery pausing on an unconfirmed interrupt, or the
 * app-server dropping mid-turn. In every such case we keep the session, surface
 * the reason, and settle it back to idle so the user can simply resend.
 *
 * An in-flight abort is the one exception: it is a deliberate teardown, so we
 * rethrow and let the caller's rollback path run as before.
 */
export async function deliverInitialPromptAfterSpawn(
  instance: Instance,
  signal: AbortSignal,
  send: () => Promise<unknown>,
  deps: InitialPromptRecoveryDeps,
): Promise<void> {
  assertAutomaticStartupCurrent();
  if (GlobalPauseService.peek()?.holdsAutomaticInput(instance.id)) {
    if (settleAgentOpening(instance, 'failed')) return;
    await queueInitialPromptForResume(instance);
    return;
  }
  try {
    await getTurnFileBaselineService().beforeDispatch(instance.id, instance);
    signal.throwIfAborted();
    await send();
  } catch (error) {
    const opening = settleAgentOpening(instance, 'failed');
    if (isInitialPromptHeld(error)) {
      if (opening) return;
      await queueInitialPromptForResume(instance);
      return;
    }
    if (signal.aborted || isAutomaticStartupCancelled(error)) throw error;
    logger.error(
      'Initial prompt failed after successful spawn; preserving session',
      undefined,
      { instanceId: instance.id, ...errorDiagnostic(error) },
    );
    preserveSession(instance, error, deps, opening !== 'accepted' && !isSurfacedToUserError(error), opening === 'uncertain');
  }
}

/** Queue persistence failures propagate so Pause cannot report a safe restart. */
async function queueInitialPromptForResume(instance: Instance): Promise<void> {
  const initial = [...instance.outputBuffer].reverse().find(message => message.type === 'user');
  if (!initial) throw new Error('The first message could not be saved for Resume');
  const pending = pendingQueue.get(instance) ?? { queued: false };
  pendingQueue.set(instance, pending);
  if (!pending.queued) await getSessionQueueService().enqueueUserMessage({ instanceId: instance.id, message: initial.content,
    attachments: initial.attachments?.map(attachment => ({ ...attachment, data: attachment.data ?? '' })),
    sourceMetadata: { seededAlready: true } });
  pending.queued = true;
  GlobalPauseService.peek()?.markInitialPromptQueued(instance.id);
  pendingQueue.delete(instance);
}

/**
 * Keep an instance alive and usable after its create-time initial prompt failed:
 * settle the runtime back to idle (a failed first turn may have left it busy) and
 * post a system notice so the user understands the first message did not send and
 * can resend — instead of the session silently disappearing.
 *
 * The notice is skipped when the adapter already explained the failure in the
 * transcript. That covers a first turn that ran for a long time and then paused
 * (a Codex context recovery), where "could not be delivered" would be false.
 */
function preserveSession(
  instance: Instance,
  error: unknown,
  deps: InitialPromptRecoveryDeps,
  postNotice: boolean,
  uncertain: boolean,
): void {
  if (
    instance.status !== 'idle' &&
    instance.status !== 'terminated' &&
    instance.status !== 'error'
  ) {
    try {
      deps.transitionState(instance, 'idle');
    } catch {
      // The state machine may forbid the transition from a terminal-ish state;
      // the notice below still keeps the user informed.
    }
  }
  deps.queueUpdate(instance);
  if (!postNotice) return;

  // The provider's own text is the real reason: presentFailure puts a plain sentence on screen and keeps
  // the cleaned reason under Details (errorPresentation.rawDetail).
  const failure = presentFailure({
    error,
    message: error instanceof Error ? error.message : String(error),
    instance,
    lead: uncertain
      ? 'Harness could not confirm whether the first message arrived. Check the session before sending it again.'
      : 'The first message could not be delivered, but the session was kept open. Send it again.',
  });
  const notice: OutputMessage = {
    id: generateId(),
    timestamp: Date.now(),
    type: 'system',
    content: failure.content,
    metadata: {
      source: 'initial-prompt-failed',
      initialPromptFailed: true,
      ...failure.metadata,
    },
  };
  deps.addToOutputBuffer(instance, notice);
  deps.emitOutput(instance.id, notice);
}
