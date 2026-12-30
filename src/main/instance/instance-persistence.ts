/**
 * Instance Persistence Manager - Session export, import, and storage
 */

import { getOutputStorageManager } from '../memory/output-storage';
import { getLogger } from '../logging/logger';
import { buildReplayContinuityMessage } from '../session/replay-continuity';
import { retainedPromptsForFork, retainedPromptsMissingFrom } from './prompt-retention';
import { normalizeOpenCodeAdditionalDirectories } from '../../shared/utils/opencode-additional-directories';
import { normalizeRecoveryNodePlacement } from '../session/session-recovery-node-placement';
import { normalizeRecoveryExecutionLocation } from '../session/session-recovery-execution-location';
import { requireOpenCodeNativeForkPlacement } from './lifecycle/opencode-native-fork-placement';
import { isLinearRunSession, linearRunSessionMark } from '../../shared/utils/linear-run-session';
import { isMailTriageSession, mailTriageMark } from '../mail-watch/mail-triage-tools';
import { memberProfileIdOf } from '../../shared/utils/mobile-profile-stamp';
import { getMobileDeviceRegistry } from '../mobile-gateway/mobile-device-registry';
import { memberSessionPolicy } from '../mobile-gateway/mobile-gateway-member-session';
import { MEMBER_SESSION_NOT_ON_THEIR_COMPUTER } from './lifecycle/member-session-spawn-guard';
import type {
  Instance,
  InstanceCreateConfig,
  ExportedSession,
  ForkConfig,
  OutputMessage
} from '../../shared/types/instance.types';

/**
 * Dependencies required by the persistence manager
 */
export interface PersistenceDependencies {
  getInstance: (id: string) => Instance | undefined;
  createInstance: (config: InstanceCreateConfig) => Promise<Instance>;
  supportsNativeFork?: (instanceId: string) => boolean;
  forkNativeSession?: (instanceId: string) => Promise<string | undefined>;
}

const logger = getLogger('InstancePersistence');

/** What a fork keeps even when it starts over on default settings, because it still holds the same conversation. */
function keptMarks(metadata: Instance['metadata']): Record<string, true> | undefined {
  const marks = { ...linearRunSessionMark(isLinearRunSession(metadata)), ...mailTriageMark(isMailTriageSession(metadata)) };
  return Object.keys(marks).length > 0 ? marks : undefined;
}

export class InstancePersistenceManager {
  private outputStorage = getOutputStorageManager();
  private deps: PersistenceDependencies;

  constructor(deps: PersistenceDependencies) {
    this.deps = deps;
  }

  // ============================================
  // Historical Output Loading
  // ============================================

  /**
   * Load historical output from disk for an instance
   */
  async loadHistoricalOutput(
    instanceId: string,
    limit?: number
  ): Promise<OutputMessage[]> {
    return this.outputStorage.loadMessages(instanceId, { limit });
  }

  /**
   * Get storage stats for an instance
   */
  getInstanceStorageStats(instanceId: string) {
    return this.outputStorage.getInstanceStats(instanceId);
  }

  /**
   * Delete storage for an instance
   */
  async deleteInstanceStorage(instanceId: string): Promise<void> {
    await this.outputStorage.deleteInstance(instanceId);
  }

  // ============================================
  // Fork Instance
  // ============================================

  /**
   * Fork an instance at a specific message point
   */
  async forkInstance(config: ForkConfig): Promise<Instance> {
    const sourceInstance = this.deps.getInstance(config.instanceId);
    if (!sourceInstance) {
      throw new Error(`Instance ${config.instanceId} not found`);
    }

    const forkSourceMessages = await this.buildForkSourceMessages(config.instanceId, sourceInstance.outputBuffer);

    const { forkIndex, sourceMessage } = this.resolveForkPoint(config, forkSourceMessages);

    // Copy messages up to the fork point
    const forkedMessages = forkSourceMessages.slice(0, forkIndex);

    // Create new instance with forked messages.
    // initialPrompt (when set by edit-and-resend) is sent inside background
    // init right after the CLI spawns, bypassing the renderer's status-gated
    // queue. The queue would otherwise race the 'idle' transition.
    //
    // When supersedeSource is true (the edit-and-resend flow), inherit the
    // source's historyThreadId. The fork is the same logical conversation
    // thread, just with an edited message. Sharing the threadId means:
    //   1. The rail's history-side filter (which drops history entries whose
    //      threadId matches a live instance) hides the source's pre-archive
    //      history entry as soon as the fork is live — no duplicate row.
    //   2. history-manager.archiveInstance() dedupes on threadId, so when the
    //      fork later archives it replaces (not appends to) any prior entry
    //      for this thread on disk. Only crash revivals merge with the prior
    //      entry, and a fork never carries that marker (see below).
    // Non-supersede forks (explicit divergent branches) keep getting a fresh
    // threadId so both branches remain independently visible.
    // A trim may have evicted the original ask from every source
    // buildForkSourceMessages can see, so carry the source's retained prompts
    // across. Kept out of forkedMessages itself: `atMessageIndex` addresses
    // that array by position.
    const inheritedPrompts = retainedPromptsForFork(
      sourceInstance.retainedPrompts,
      forkedMessages,
      forkSourceMessages[forkIndex],
    );
    const initialContextBlock = this.buildInitialContextBlockForFork(
      forkedMessages,
      config,
      inheritedPrompts,
    );
    const executionLocation = config.preserveRuntimeSettings === false ? undefined
      : normalizeRecoveryExecutionLocation(sourceInstance.executionLocation);
    const createConfig: InstanceCreateConfig = {
      workingDirectory: sourceInstance.workingDirectory,
      nodePlacement: config.preserveRuntimeSettings === false ? undefined : normalizeRecoveryNodePlacement(sourceInstance.nodePlacement),
      additionalDirectories: config.preserveRuntimeSettings === false ? undefined
        : normalizeOpenCodeAdditionalDirectories(sourceInstance.additionalDirectories, sourceInstance.provider),
      displayName:
        config.displayName || `Fork of ${sourceInstance.displayName}`,
      historyThreadId: config.supersedeSource === true
        ? sourceInstance.historyThreadId
        : undefined,
      yoloMode: config.preserveRuntimeSettings === false ? undefined : sourceInstance.yoloMode,
      agentId: config.preserveRuntimeSettings === false ? undefined : sourceInstance.agentId,
      modelOverride: config.preserveRuntimeSettings === false ? undefined : sourceInstance.currentModel,
      // `?? null` matters: a fork preserves the runtime exactly, and an
      // instance with no stored effort is one that runs provider-decided.
      // Passing `undefined` would read as "unchosen" and re-apply the app
      // default, silently escalating the fork.
      reasoningEffort: config.preserveRuntimeSettings === false
        ? undefined
        : sourceInstance.reasoningEffort ?? null,
      provider: config.preserveRuntimeSettings === false ? undefined : sourceInstance.provider,
      forceNodeId: executionLocation?.type === 'remote' ? executionLocation.nodeId : undefined,
      // A fork is a new branch, never a crash revival. The revival marker lets
      // re-archiving restore a trimmed transcript (archive-message-merge.ts),
      // which would resurrect the branch an edit-and-resend discarded.
      // A fork that starts over on default settings still works on the source's Linear ticket, if any, so it keeps
      // the Linear run mark (`linear-run-session.ts`). One an email started stays held to reading (`mail-triage-tools.ts`).
      metadata: config.preserveRuntimeSettings === false || !sourceInstance.metadata
        ? keptMarks(sourceInstance.metadata)
        : withoutContinuityRevivalMarker(sourceInstance.metadata),
      initialOutputBuffer: forkedMessages,
      initialRetainedPrompts: inheritedPrompts,
      initialPrompt: config.initialPrompt,
      // An edit keeps the typed mark only when the message being edited was typed
      // by a person: resending a Harness or agent prompt does not make it James's words.
      initialPromptOrigin: sourceMessage?.type === 'user' && sourceMessage.metadata?.inputOrigin?.kind === 'person'
        ? config.initialPromptOrigin : undefined,
      initialContextBlock,
      attachments: config.attachments ?? sourceMessage?.attachments,
    };
    // A phone-app member's fork stays theirs: on their computer, on the folder and accounts saved for them now (a
    // provider with none ticked is refused) and never failing over. A removed person has only the source's fence.
    const memberId = memberProfileIdOf(sourceInstance.metadata);
    if (memberId) {
      if (!createConfig.forceNodeId) throw new Error(MEMBER_SESSION_NOT_ON_THEIR_COMPUTER);
      const member = getMobileDeviceRegistry().getMember(memberId);
      Object.assign(createConfig, member
        ? { ...memberSessionPolicy(member, sourceInstance.provider), metadata: createConfig.metadata }
        : { allowedAccountProfileIds: sourceInstance.allowedAccountProfileIds, failoverProviders: [] });
    }
    const nativeForkEligible = sourceInstance.provider === 'opencode' && sourceInstance.status === 'idle'
      && config.preserveRuntimeSettings !== false && config.supersedeSource !== true && forkIndex === forkSourceMessages.length
      && this.deps.supportsNativeFork?.(sourceInstance.id) === true;
    if (nativeForkEligible) {
      const nativePlacement = requireOpenCodeNativeForkPlacement(createConfig.nodePlacement);
      const clonedSessionId = await this.deps.forkNativeSession?.(sourceInstance.id);
      if (clonedSessionId) {
        createConfig.nodePlacement = nativePlacement;
        createConfig.metadata = { ...createConfig.metadata, openCodeForkSessionId: clonedSessionId };
        createConfig.initialContextBlock = undefined;
      }
    }
    const forkedInstance = await this.deps.createInstance(createConfig);

    logger.info('Instance forked', {
      sourceId: sourceInstance.id,
      forkIndex,
      forkedId: forkedInstance.id,
      sourceMessageId: config.sourceMessageId,
      forkAfterMessageId: config.forkAfterMessageId,
      atMessageId: config.atMessageId,
      preservedRuntimeSettings: config.preserveRuntimeSettings !== false,
    });

    return forkedInstance;
  }

  private resolveForkPoint(
    config: ForkConfig,
    messages: OutputMessage[],
  ): { forkIndex: number; sourceMessage?: OutputMessage } {
    const sourceMessageId = config.sourceMessageId ?? config.atMessageId;
    const sourceMessage = sourceMessageId
      ? messages.find((message) => message.id === sourceMessageId)
      : undefined;

    if (config.forkAfterMessageId) {
      const index = messages.findIndex((message) => message.id === config.forkAfterMessageId);
      if (index >= 0) {
        return {
          forkIndex: Math.min(index + 1, messages.length),
          sourceMessage,
        };
      }
    }

    if (sourceMessageId) {
      const index = messages.findIndex((message) => message.id === sourceMessageId);
      if (index >= 0) {
        return {
          forkIndex: Math.max(0, index),
          sourceMessage: messages[index],
        };
      }
    }

    if (config.atMessageIndex !== undefined) {
      const forkIndex = Math.min(config.atMessageIndex, messages.length);
      return {
        forkIndex,
        sourceMessage: messages[forkIndex],
      };
    }

    return { forkIndex: messages.length };
  }

  private buildInitialContextBlockForFork(
    forkedMessages: OutputMessage[],
    config: ForkConfig,
    inheritedPrompts: readonly OutputMessage[] = [],
  ): string | undefined {
    const hasInitialPayload =
      (typeof config.initialPrompt === 'string' && config.initialPrompt.length > 0)
      || Boolean(config.attachments?.length);
    if (!hasInitialPayload || forkedMessages.length === 0) {
      return undefined;
    }

    const reason = config.supersedeSource === true
      ? 'edit-and-resend-fork'
      : 'session-fork';
    const continuity = buildReplayContinuityMessage(
      [...inheritedPrompts, ...forkedMessages],
      { reason },
    );
    if (!continuity) {
      return undefined;
    }

    return [
      continuity,
      '',
      'The next user message is the fork prompt. Use the transcript above as prior context, then answer the next user message directly.',
    ].join('\n');
  }

  private async buildForkSourceMessages(
    instanceId: string,
    liveMessages: OutputMessage[],
  ): Promise<OutputMessage[]> {
    const historicalMessages = await this.outputStorage.loadMessages(instanceId);
    if (historicalMessages.length === 0) {
      return liveMessages;
    }

    const merged = [...historicalMessages, ...liveMessages];
    const seenIds = new Set<string>();
    const deduped: OutputMessage[] = [];

    for (const message of merged) {
      if (seenIds.has(message.id)) {
        continue;
      }

      seenIds.add(message.id);
      deduped.push(message);
    }

    return deduped;
  }

  // ============================================
  // Session Export
  // ============================================

  /**
   * Export an instance to JSON format
   */
  exportSession(instanceId: string): ExportedSession {
    const instance = this.deps.getInstance(instanceId);
    if (!instance) {
      throw new Error(`Instance ${instanceId} not found`);
    }

    // A trim may already have evicted the opening prompt from the live buffer.
    // Exporting the buffer alone would hand the user a transcript missing the
    // request that started the conversation.
    const messages = [
      ...retainedPromptsMissingFrom(instance.retainedPrompts, instance.outputBuffer),
      ...instance.outputBuffer,
    ].sort((a, b) => a.timestamp - b.timestamp);

    return {
      version: '1.0',
      exportedAt: Date.now(),
      metadata: {
        displayName: instance.displayName,
        createdAt: instance.createdAt,
        workingDirectory: instance.workingDirectory,
        agentId: instance.agentId,
        agentMode: instance.agentMode,
        totalMessages: messages.length,
        contextUsage: instance.contextUsage,
        ...mailTriageMark(isMailTriageSession(instance.metadata)),
      },
      messages
    };
  }

  /**
   * Export an instance to Markdown format
   */
  exportSessionMarkdown(instanceId: string): string {
    const session = this.exportSession(instanceId);
    const lines: string[] = [];

    lines.push(`# ${session.metadata.displayName}`);
    lines.push('');
    lines.push(
      `**Created:** ${new Date(session.metadata.createdAt).toLocaleString()}`
    );
    lines.push(`**Working Directory:** ${session.metadata.workingDirectory}`);
    lines.push(
      `**Agent:** ${session.metadata.agentId} (${session.metadata.agentMode})`
    );
    lines.push(`**Messages:** ${session.metadata.totalMessages}`);
    lines.push('');
    lines.push('---');
    lines.push('');

    for (const msg of session.messages) {
      const time = new Date(msg.timestamp).toLocaleTimeString();
      const rolePrefix =
        msg.type === 'user'
          ? '**User**'
          : msg.type === 'assistant'
            ? '**Assistant**'
            : msg.type === 'system'
              ? '_System_'
              : msg.type === 'tool_use'
                ? '`Tool`'
                : msg.type === 'tool_result'
                  ? '`Result`'
                  : '**Error**';

      lines.push(`### ${rolePrefix} (${time})`);
      lines.push('');

      if (msg.type === 'tool_use' && msg.metadata) {
        lines.push(`Using tool: \`${msg.metadata['name'] || 'unknown'}\``);
      } else if (msg.type === 'tool_result') {
        lines.push('```');
        lines.push(
          msg.content.slice(0, 500) + (msg.content.length > 500 ? '...' : '')
        );
        lines.push('```');
      } else {
        lines.push(msg.content);
      }

      lines.push('');
    }

    return lines.join('\n');
  }

  // ============================================
  // Session Import
  // ============================================

  /**
   * Import a session from exported JSON
   */
  async importSession(
    session: ExportedSession,
    workingDirectory?: string
  ): Promise<Instance> {
    const instance = await this.deps.createInstance({
      workingDirectory: workingDirectory || session.metadata.workingDirectory,
      displayName: `Imported: ${session.metadata.displayName}`,
      agentId: session.metadata.agentId,
      // Only Claude can be held to reading, whatever the default is.
      ...(session.metadata.mailTriage === true ? { provider: 'claude' as const, yoloMode: false, metadata: mailTriageMark(true) } : {}),
      initialOutputBuffer: session.messages
    });

    logger.info('Session imported', { messageCount: session.messages.length, instanceId: instance.id });

    return instance;
  }
}

function withoutContinuityRevivalMarker(metadata: Record<string, unknown>): Record<string, unknown> {
  const { continuityRevival: _continuityRevival, openCodeForkSessionId: _forkSessionId, transcriptKnown: _transcriptKnown, ...rest } = metadata;
  return rest;
}
