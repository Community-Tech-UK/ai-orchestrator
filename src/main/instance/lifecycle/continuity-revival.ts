import { restoredOwnership } from '../session-ownership';
import { normalizeRecoveryNodePlacement } from '../../session/session-recovery-node-placement';
import { normalizeRecoveryExecutionLocation } from '../../session/session-recovery-execution-location';
import { normalizeOpenCodeAdditionalDirectories } from '../../../shared/utils/opencode-additional-directories';
import type { Instance, InstanceCreateConfig, OutputMessage } from '../../../shared/types/instance.types';
import type { ResolvedRecoveryCandidate } from '../../session/session-recovery-candidate-service';
import { buildReplayContinuityMessage } from '../../session/replay-continuity';
import { reconcileRecoveryTranscript } from '../../session/recovery-transcript-reconciler';
import {
  continuityEntryToOutputMessage,
  outputMessagesToContinuityEntries,
} from '../../session/continuity-message-projection';
import type { ConversationEntry, ResumeCursor, SessionState, StoppedHelper } from '../../session/session-continuity.types';
import {
  stoppedHelperNoticeText,
  stoppedHelperUserText,
  takeStoppedHelpersFromState,
} from '../../session/stopped-helper-resume-notice';
import { promptsFromDiscardedEntries } from '../prompt-retention';
import { isToolOutcomeMessage, isVisibleOutputMessage } from '../../../shared/types/tool-outcome';
import { recordToolOutcome } from '../../learning/tool-outcome-store';
import { computeResumeConfigFingerprint } from './session-recovery';
import { getMobileDeviceRegistry } from '../../mobile-gateway/mobile-device-registry';
import { memberAllowsAccount, memberAllowsProvider, memberSessionPolicy } from '../../mobile-gateway/mobile-gateway-member-session';
import { SET_ASIDE_FOLDER_METADATA } from '../../../shared/utils/plan-queue-set-aside-agent';
import { linearRunSessionMark } from '../../../shared/utils/linear-run-session';
import { mailTriageMark } from '../../mail-watch/mail-triage-tools';
import { restoreHistoryMessages, selectRestoredEntries } from './wake-buffer-restore';

/** Messages a document-review revival restores into its visible buffer. */
const REVIVED_MESSAGES = 100;
const RECOVERY_CURSOR_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1_000;
const FAILED_START_STATUSES = new Set([
  'failed', 'error', 'terminated', 'cancelled', 'superseded', 'hibernated',
]);
// Exhaustive over the union, so a new message type fails to compile here rather
// than silently making every archive that holds one unrecoverable (LT-196).
const OUTPUT_MESSAGE_TYPES = new Set<string>(Object.keys({
  assistant: true, user: true, system: true, tool_use: true, tool_result: true, tool_outcome: true, error: true,
} satisfies Record<OutputMessage['type'], true>));
const CONVERSATION_ROLES = new Set(['user', 'assistant', 'system', 'tool']);

export type ContinuityReviveRequest =
  | {
      sourceInstanceId: string;
      initialPrompt: string;
      reason: 'doc-review-submission';
    }
  | {
      sourceInstanceId: string;
      reason: 'crash-recovery';
      resolvedCandidate: ResolvedRecoveryCandidate;
    };

export interface ContinuityReviveResult {
  instanceId: string;
  restoreMode: 'native' | 'replay';
  recoveredMessageCount?: number;
}

export interface ContinuityRecoveryCreation {
  readonly instance: Instance;
  publish(): Promise<void>;
  rollback(cause: unknown): Promise<void>;
}

export interface ContinuityRevivalDeps {
  resumeSession(
    instanceId: string,
    options: { restoreMessages: boolean; restoreContext: boolean },
  ): Promise<SessionState | null>;
  createInstance(config: InstanceCreateConfig): Promise<Instance>;
  createRecoveryInstance?(config: InstanceCreateConfig): Promise<ContinuityRecoveryCreation>;
  queueContinuityPreamble?(instanceId: string, preamble: string): void;
  /**
   * Consume the stored stopped-helper list once the revival has succeeded, so
   * the carry-on notice is never repeated and a failed attempt keeps it
   * (usage-burn item 3.2).
   */
  takeStoppedHelpers?(instanceId: string): Promise<StoppedHelper[] | null>;
  now?(): number;
}

function recoveryValidationError(): Error {
  return new Error('Recovery candidate validation failed');
}

function requireNonEmptyString(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw recoveryValidationError();
  }
  return value.trim();
}

function optionalTrimmedString(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return requireNonEmptyString(value);
}

function normalizedWorkspace(value: string): string {
  const normalized = value.trim().replace(/\\/gu, '/').replace(/\/+$/gu, '');
  return normalized || '/';
}

function assertOutputMessage(message: OutputMessage): void {
  requireNonEmptyString(message.id);
  if (!OUTPUT_MESSAGE_TYPES.has(message.type)) throw recoveryValidationError();
  if (typeof message.content !== 'string' || !Number.isFinite(message.timestamp)) {
    throw recoveryValidationError();
  }
  if (message.metadata !== undefined
      && (message.metadata === null || typeof message.metadata !== 'object')) {
    throw recoveryValidationError();
  }
}

function assertConversationEntry(entry: ConversationEntry): void {
  requireNonEmptyString(entry.id);
  if (!CONVERSATION_ROLES.has(entry.role)) throw recoveryValidationError();
  if (typeof entry.content !== 'string' || !Number.isFinite(entry.timestamp)) {
    throw recoveryValidationError();
  }
  if (entry.tokens !== undefined && !Number.isFinite(entry.tokens)) {
    throw recoveryValidationError();
  }
  if (entry.thinking !== undefined && typeof entry.thinking !== 'string') {
    throw recoveryValidationError();
  }
  if (entry.isCompacted !== undefined && typeof entry.isCompacted !== 'boolean') {
    throw recoveryValidationError();
  }
  if (entry.toolUse) {
    requireNonEmptyString(entry.toolUse.toolName);
    if (entry.toolUse.output !== undefined && typeof entry.toolUse.output !== 'string') {
      throw recoveryValidationError();
    }
  }
}

function validateResolvedCandidate(
  requestSourceInstanceId: string,
  resolved: ResolvedRecoveryCandidate,
): void {
  const requestedSource = requireNonEmptyString(requestSourceInstanceId);
  const candidateSource = requireNonEmptyString(resolved.candidate.sourceInstanceId);
  const stateSource = requireNonEmptyString(resolved.continuityState.instanceId);
  if (requestedSource !== candidateSource || candidateSource !== stateSource) {
    throw recoveryValidationError();
  }

  requireNonEmptyString(resolved.candidate.recoveryKey);
  requireNonEmptyString(resolved.candidate.provider);
  requireNonEmptyString(resolved.continuityState.displayName);
  requireNonEmptyString(resolved.continuityState.agentId);
  if (typeof resolved.continuityState.modelId !== 'string'
      || !Array.isArray(resolved.continuityState.conversationHistory)) {
    throw recoveryValidationError();
  }
  const stateWorkspace = requireNonEmptyString(resolved.continuityState.workingDirectory);
  try {
    normalizeOpenCodeAdditionalDirectories(resolved.continuityState.additionalDirectories, resolved.continuityState.provider ?? resolved.candidate.provider);
    normalizeRecoveryExecutionLocation(resolved.continuityState.executionLocation);
    normalizeRecoveryNodePlacement(resolved.continuityState.nodePlacement);
  }
  catch { throw recoveryValidationError(); }
  if (!Number.isFinite(resolved.candidate.lastActivityAt)
      || !Number.isInteger(resolved.candidate.recoveredMessageCount)
      || resolved.candidate.recoveredMessageCount < 0) {
    throw recoveryValidationError();
  }
  if (resolved.continuityState.nativeResumeFailedAt !== undefined
      && resolved.continuityState.nativeResumeFailedAt !== null
      && !Number.isFinite(resolved.continuityState.nativeResumeFailedAt)) {
    throw recoveryValidationError();
  }

  const stateProvider = resolved.continuityState.provider;
  if (stateProvider && stateProvider !== resolved.candidate.provider) {
    throw recoveryValidationError();
  }
  const candidateWorkspace = optionalTrimmedString(resolved.candidate.workingDirectory);
  if (candidateWorkspace
      && normalizedWorkspace(candidateWorkspace) !== normalizedWorkspace(stateWorkspace)) {
    throw recoveryValidationError();
  }

  const candidateThread = optionalTrimmedString(resolved.candidate.historyThreadId);
  const stateThread = optionalTrimmedString(resolved.continuityState.historyThreadId);
  if (candidateThread && stateThread && candidateThread !== stateThread) {
    throw recoveryValidationError();
  }

  for (const entry of resolved.continuityState.conversationHistory) {
    assertConversationEntry(entry);
  }

  const history = resolved.historyConversation;
  if (!history) return;
  if (!history.entry || !Array.isArray(history.messages)) throw recoveryValidationError();
  const historyProvider = history.entry.provider;
  if (historyProvider && historyProvider !== resolved.candidate.provider) {
    throw recoveryValidationError();
  }
  const historyThread = optionalTrimmedString(history.entry.historyThreadId);
  const expectedThread = stateThread ?? candidateThread;
  if (historyThread && expectedThread && historyThread !== expectedThread) {
    throw recoveryValidationError();
  }
  for (const message of history.messages) assertOutputMessage(message);
}

function cloneOutputMessages(messages: readonly OutputMessage[]): OutputMessage[] {
  try {
    return structuredClone(messages) as OutputMessage[];
  } catch {
    throw recoveryValidationError();
  }
}

function buildRecoveryBuffer(resolved: ResolvedRecoveryCandidate): {
  initialOutputBuffer: OutputMessage[];
  recoveredMessageCount: number;
  toolOutcomes: OutputMessage[];
} {
  // LT-196: `tool_outcome` records never belong in a live buffer; they go back
  // to the side store once the replacement exists (see tool-outcome-store.ts).
  const archivedMessages = resolved.historyConversation?.messages ?? [];
  const archivedOutput = archivedMessages.filter(isVisibleOutputMessage);
  const archivedEntries = outputMessagesToContinuityEntries(archivedOutput);
  const reconciled = reconcileRecoveryTranscript(
    archivedEntries,
    resolved.continuityState.conversationHistory,
  );
  const recoveredSuffix = reconciled.messages
    .slice(reconciled.archivedCount)
    .map(continuityEntryToOutputMessage);
  return {
    initialOutputBuffer: [...cloneOutputMessages(archivedOutput), ...recoveredSuffix],
    recoveredMessageCount: reconciled.recoveredCount,
    toolOutcomes: archivedMessages.filter(isToolOutcomeMessage),
  };
}

/**
 * The transcript manual recovery would restore — the archived History prefix
 * plus the reconciled autosave suffix — after the same validation. Startup
 * autosave archiving uses it so both paths agree on what was recovered.
 */
export function buildVerifiedRecoveryBuffer(
  resolved: ResolvedRecoveryCandidate,
): ReturnType<typeof buildRecoveryBuffer> {
  validateResolvedCandidate(resolved.candidate.sourceInstanceId, resolved);
  try {
    return buildRecoveryBuffer(resolved);
  } catch {
    throw recoveryValidationError();
  }
}

/** A saved proof only applies when reconciliation retained the same full message material. */
function hasCompleteCheckpoint(state: SessionState, output: readonly OutputMessage[], knownRecoveredMessages: number): boolean {
  if (state.conversationHistoryComplete !== true
    || state.conversationHistory.length === 0 && (knownRecoveredMessages > 0 || output.length > 0)) return false;
  const actual = new Map(outputMessagesToContinuityEntries(output).map((entry) => [entry.id, JSON.stringify(entry)]));
  const expected = outputMessagesToContinuityEntries(state.conversationHistory.map(continuityEntryToOutputMessage));
  return expected.every((entry) => actual.get(entry.id) === JSON.stringify(entry));
}

function isValidNativeCursor(
  resolved: ResolvedRecoveryCandidate,
  cursor: ResumeCursor | null | undefined,
  now: number,
): cursor is ResumeCursor {
  if (!resolved.candidate.nativeResumeAvailable
      || resolved.continuityState.nativeResumeFailedAt !== undefined
        && resolved.continuityState.nativeResumeFailedAt !== null) {
    return false;
  }
  if (!cursor
      || typeof cursor.provider !== 'string'
      || typeof cursor.threadId !== 'string'
      || typeof cursor.workspacePath !== 'string'
      || !Number.isFinite(cursor.capturedAt)
      || cursor.threadId.trim().length === 0
      || cursor.capturedAt > now
      || cursor.capturedAt <= now - RECOVERY_CURSOR_MAX_AGE_MS) {
    return false;
  }
  const provider = resolved.continuityState.provider ?? resolved.candidate.provider;
  if (cursor.provider.trim() !== provider
      || normalizedWorkspace(cursor.workspacePath)
        !== normalizedWorkspace(resolved.continuityState.workingDirectory)) {
    return false;
  }
  const currentFingerprint = computeResumeConfigFingerprint({
    provider,
    model: resolved.continuityState.modelId,
    cwd: resolved.continuityState.workingDirectory,
    copilotProfileId: resolved.continuityState.copilotAccountProfileId,
  });
  return !cursor.configFingerprint
    || !currentFingerprint
    || cursor.configFingerprint === currentFingerprint;
}

async function reviveCrashRecovery(
  deps: ContinuityRevivalDeps,
  request: Extract<ContinuityReviveRequest, { reason: 'crash-recovery' }>,
): Promise<ContinuityReviveResult> {
  validateResolvedCandidate(request.sourceInstanceId, request.resolvedCandidate);
  if (!deps.createRecoveryInstance) throw recoveryValidationError();
  const resolved = request.resolvedCandidate;
  const state = resolved.continuityState;
  const executionLocation = normalizeRecoveryExecutionLocation(state.executionLocation);
  let recoveryBuffer: ReturnType<typeof buildRecoveryBuffer>;
  try {
    recoveryBuffer = buildRecoveryBuffer(resolved);
  } catch {
    throw recoveryValidationError();
  }
  const { initialOutputBuffer, recoveredMessageCount, toolOutcomes } = recoveryBuffer;
  const cursor = state.resumeCursor;
  const nativeCursor = isValidNativeCursor(resolved, cursor, deps.now?.() ?? Date.now())
    ? cursor
    : undefined;
  const historyThreadId = state.historyThreadId?.trim()
    || resolved.candidate.historyThreadId?.trim()
    || undefined;
  let replacement: Instance | undefined;
  let creation: ContinuityRecoveryCreation | undefined;
  // A revived member session stays the member's, on their account fence, and only on the computer set up for them: one
  // that ran anywhere else, or has no recorded computer, is not revived (it could land on this Mac or a shared computer),
  // and neither is one on a provider they are no longer allowed an account of. A native resume also keeps the account it
  // ran on, so that one must still be ticked; a replay is routed within the fence.
  const member = state.mobileProfileId ? getMobileDeviceRegistry().getMember(state.mobileProfileId) : undefined;
  const provider = state.provider ?? resolved.candidate.provider;
  if (member && (executionLocation?.type !== 'remote' || executionLocation.nodeId !== member.session?.workerNodeId
    || !memberAllowsProvider(member, provider) || (nativeCursor && !memberAllowsAccount(member, provider, state.accountProfileId)))) {
    throw recoveryValidationError();
  }
  const memberPolicy = member ? memberSessionPolicy(member, provider) : undefined;

  try {
    creation = await deps.createRecoveryInstance({
      ...restoredOwnership(state.sessionOwnership),
      workingDirectory: state.workingDirectory,
      nodePlacement: normalizeRecoveryNodePlacement(state.nodePlacement),
      ...(executionLocation?.type === 'remote' ? { forceNodeId: executionLocation.nodeId } : {}),
      additionalDirectories: normalizeOpenCodeAdditionalDirectories(state.additionalDirectories, provider),
      displayName: state.displayName,
      isRenamed: state.isRenamed,
      ...(state.watcherMuted ? { watcherMuted: true } : {}),
      isRestoredSession: true,
      ...(historyThreadId ? { historyThreadId } : {}),
      ...(nativeCursor ? { sessionId: nativeCursor.threadId.trim(), resume: true } : {}),
      initialOutputBuffer,
      agentId: state.agentId,
      provider,
      modelOverride: state.modelId?.trim() || undefined,
      copilotAccountProfileId: state.copilotAccountProfileId,
      ...memberPolicy,
      // Named, so a member's native resume stays on that account instead of falling to the default one.
      ...(member && nativeCursor ? { accountProfileId: state.accountProfileId } : {}),
      metadata: {
        ...memberPolicy?.metadata,
        ...(state.planQueueSetAsideFolder ? { [SET_ASIDE_FOLDER_METADATA]: state.planQueueSetAsideFolder } : {}),
        ...linearRunSessionMark(state.linearRunSession === true),
        ...mailTriageMark(state.mailTriage === true),
        continuityRevival: true,
        reason: request.reason,
        transcriptKnown: hasCompleteCheckpoint(state, initialOutputBuffer, resolved.candidate.recoveredMessageCount),
      },
    });
    replacement = creation.instance;
    if (!replacement.id?.trim() || replacement.id === request.sourceInstanceId) {
      throw new Error('Replacement runtime identity was not new');
    }
    for (const outcome of toolOutcomes) recordToolOutcome(replacement.id, outcome);
    const readyPromise = replacement.readyPromise;
    if (readyPromise) await readyPromise;
    if (FAILED_START_STATUSES.has(replacement.status)) {
      throw new Error('Replacement runtime did not become ready');
    }
    // Helpers that stopped with the crashed runtime get their one carry-on
    // notice (usage-burn item 3.2), joined into the single queued string so
    // nothing replaces it. The state copy is detached from disk: the take is
    // local, and the live recovery-key exclusion keeps the same session from
    // being offered again after revival.
    const stopped = takeStoppedHelpersFromState(state);
    const stoppedNotice = stopped.length > 0 ? stoppedHelperNoticeText(stopped, 'the restart') : undefined;
    if (!nativeCursor) {
      const preamble = buildReplayContinuityMessage(initialOutputBuffer, {
        reason: request.reason,
      });
      const body = [stoppedNotice, preamble].filter(Boolean).join('\n\n');
      if (body) {
        if (!deps.queueContinuityPreamble) {
          throw new Error('Replay continuity queue is unavailable');
        }
        deps.queueContinuityPreamble(replacement.id, body);
      }
    } else if (stoppedNotice) {
      deps.queueContinuityPreamble?.(replacement.id, stoppedNotice);
    }
    await creation.publish();
  } catch (error) {
    if (creation && replacement?.id && replacement.id !== request.sourceInstanceId) {
      try {
        await creation.rollback(error);
      } catch {
        // Preserve the original startup failure; lifecycle teardown is best effort.
      }
    }
    throw new Error('Recovery replacement failed to start');
  }

  return {
    instanceId: replacement.id,
    restoreMode: nativeCursor ? 'native' : 'replay',
    recoveredMessageCount,
  };
}

async function reviveDocReview(
  deps: ContinuityRevivalDeps,
  request: Extract<ContinuityReviveRequest, { reason: 'doc-review-submission' }>,
): Promise<ContinuityReviveResult> {
  const state = await deps.resumeSession(request.sourceInstanceId, {
    restoreMessages: true,
    restoreContext: true,
  });
  if (!state) throw new Error(`No archived continuity state exists for ${request.sourceInstanceId}`);

  const { kept, dropped } = selectRestoredEntries(state.conversationHistory, REVIVED_MESSAGES);
  const initialOutputBuffer = restoreHistoryMessages(kept, (entry) => `continuity-${entry.id}`);
  // Revival keeps only part of the history, so carry the prompts it drops or
  // the revived thread cannot state what it was originally asked to do.
  const initialRetainedPrompts = promptsFromDiscardedEntries(dropped, 'continuity-prompt-');
  // Helpers that stopped with the old runtime get their one carry-on notice
  // (usage-burn item 3.2): James reads the line in the restored buffer and the
  // model notice is queued below to ride with the next input. The stored list
  // itself is consumed only once the revival succeeds, so a failed attempt
  // keeps it for the retry.
  const stopped = takeStoppedHelpersFromState(state);
  const stoppedNotice = stopped.length > 0 ? stoppedHelperNoticeText(stopped, 'the restart') : undefined;
  if (stopped.length > 0) {
    initialOutputBuffer.push({
      id: `continuity-stopped-helpers-${request.sourceInstanceId}`,
      timestamp: deps.now?.() ?? Date.now(),
      type: 'system',
      content: stoppedHelperUserText(stopped.length, 'the restart'),
      metadata: { stoppedHelperResume: true },
    });
  }
  const nativeSessionId = !state.nativeResumeFailedAt ? state.sessionId?.trim() : undefined;
  const executionLocation = normalizeRecoveryExecutionLocation(state.executionLocation);
  const instance = await deps.createInstance({
    ...restoredOwnership(state.sessionOwnership),
    ...(executionLocation?.type === 'remote' ? { forceNodeId: executionLocation.nodeId } : {}),
    workingDirectory: state.workingDirectory,
    nodePlacement: normalizeRecoveryNodePlacement(state.nodePlacement),
    additionalDirectories: normalizeOpenCodeAdditionalDirectories(state.additionalDirectories, state.provider),
    displayName: state.displayName,
    isRenamed: state.isRenamed,
    ...(state.watcherMuted ? { watcherMuted: true } : {}),
    isRestoredSession: true,
    historyThreadId: state.historyThreadId?.trim() || request.sourceInstanceId,
    ...(nativeSessionId ? { sessionId: nativeSessionId, resume: true } : {}),
    initialOutputBuffer,
    initialRetainedPrompts,
    initialPrompt: request.initialPrompt,
    agentId: state.agentId,
    provider: state.provider,
    modelOverride: state.modelId || undefined,
    metadata: {
      ...linearRunSessionMark(state.linearRunSession === true),
      ...mailTriageMark(state.mailTriage === true),
      continuityRevival: true,
      sourceInstanceId: request.sourceInstanceId,
      reason: request.reason,
    },
  });
  if (instance.readyPromise) await instance.readyPromise;
  if (stoppedNotice) {
    await deps.takeStoppedHelpers?.(request.sourceInstanceId);
    deps.queueContinuityPreamble?.(instance.id, stoppedNotice);
  }
  return {
    instanceId: instance.id,
    restoreMode: nativeSessionId ? 'native' : 'replay',
  };
}

/** Build a new continuation from durable session state; never mutate the old runtime id. */
export async function reviveContinuitySession(
  deps: ContinuityRevivalDeps,
  request: ContinuityReviveRequest,
): Promise<ContinuityReviveResult> {
  return request.reason === 'crash-recovery'
    ? reviveCrashRecovery(deps, request)
    : reviveDocReview(deps, request);
}
/**
 * Revival rebuilds a new instance from durable session state and keeps only a
 * bounded window for document review, so retained prompts protect the original
 * request. Crash recovery instead reconciles the full archived prefix.
 */
