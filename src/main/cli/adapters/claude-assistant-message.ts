/**
 * Claude CLI `assistant` stream-message handling.
 *
 * Extracted from `claude-cli-adapter.ts` so the adapter stays inside its LOC
 * ceiling. Callers pass the live adapter host; this module does not own
 * adapter state. Behaviour matches the previous `processCliMessage` case.
 */

import type { CliStreamMessage } from '../../../shared/types/cli.types';
import type { InstanceStatus, ThinkingContent } from '../../../shared/types/instance.types';
import { generateId } from '../../../shared/utils/id-generator';
import { extractThinkingContent } from '../../../shared/utils/thinking-extractor';
import { parseClaudeStreamError } from './claude-stream-error';
import { CLAUDE_API_ERROR_REPLY, isClaudeApiErrorReply } from './claude-api-error-reply';
import { parseClaudeAsyncWorkToolUse, type CliAsyncWorkEvent } from './claude-cli-async-work';
import { sanitizeClaudeToolInput } from './claude-cli-self-wakeup';
import { observeClaudeAssistantTelemetry } from './claude-assistant-telemetry';
import type { RawCliPayload } from './claude-cli-adapter.types';

export interface ClaudeAssistantMessageHost {
  emit(event: string, ...args: unknown[]): boolean;
  rememberToolUse(toolUseId: string | undefined, toolName: string | undefined, input: unknown): void;
  emitAsyncWork(event: CliAsyncWorkEvent | null): void;
  emitAskUserQuestionInputRequired(
    toolUseId: string | undefined,
    input: unknown,
    timestamp: number,
    fallbackText?: string,
  ): void;
  livePermissions?: { hasPending(): boolean };
  lastKnownContextWindow: number;
  hasPerCallUsageThisTurn: boolean;
  lastObservedContextUsage: { used: number; total: number } | null;
}

export function processClaudeAssistantMessage(
  host: ClaudeAssistantMessageHost,
  message: CliStreamMessage,
  raw: RawCliPayload,
): void {
  const assistantMsg = raw;
  const assistantTimestamp = message.timestamp || Date.now();

  const streamError = parseClaudeStreamError(assistantMsg);
  if (streamError) {
    host.emit('error', streamError.error);
    return;
  }
  // A frame tagged with a tool call belongs to a helper agent: remember the
  // model it ran, and keep its request size out of the main-thread occupancy.
  observeClaudeAssistantTelemetry(host, assistantMsg);
  const fromHelper = Boolean(assistantMsg.parent_tool_use_id);
  // Claude Code's own report of a failed API call keeps its label, so a reader can tell it from the model's words.
  const apiErrorReply = isClaudeApiErrorReply(assistantMsg);

  let precedingText = '';
  let pendingThinking: ThinkingContent[] = [];

  const emitAssistantTextBlock = (rawText: string): void => {
    const extracted = extractThinkingContent(rawText, { headerStyle: false });
    const response = extracted.response;
    const blockThinking = [
      ...pendingThinking,
      ...extracted.thinking.map(t => ({ ...t, timestamp: assistantTimestamp })),
    ];
    pendingThinking = [];
    if (response.trim() || blockThinking.length > 0) {
      host.emit('output', {
        id: generateId(),
        timestamp: assistantTimestamp,
        type: 'assistant',
        content: response,
        thinking: blockThinking.length > 0 ? blockThinking : undefined,
        thinkingExtracted: true,
        ...(apiErrorReply ? { metadata: { [CLAUDE_API_ERROR_REPLY]: true } } : {}),
      });
    }
    if (response.trim()) {
      precedingText = precedingText ? `${precedingText}\n${response}` : response;
    }
  };

  if (assistantMsg.message?.content) {
    for (const block of assistantMsg.message.content) {
      if (block.type === 'thinking' && block.thinking) {
        pendingThinking.push({
          id: generateId(),
          content: block.thinking,
          format: 'structured',
          timestamp: assistantTimestamp,
        });
      } else if (block.type === 'text' && block.text) {
        emitAssistantTextBlock(block.text);
      } else if (block.type === 'tool_use' && block.name) {
        const toolUseId = block.id || generateId();
        const toolInput = sanitizeClaudeToolInput(block.name, block.input || {});
        host.rememberToolUse(toolUseId, block.name, toolInput);
        host.emitAsyncWork(parseClaudeAsyncWorkToolUse(block.name, toolUseId, toolInput));

        host.emit('output', {
          id: generateId(),
          timestamp: assistantTimestamp,
          type: 'tool_use',
          content: `Using tool: ${block.name}`,
          metadata: {
            name: block.name,
            id: toolUseId,
            input: toolInput,
          },
        });

        if (block.name === 'AskUserQuestion') {
          host.emitAskUserQuestionInputRequired(
            toolUseId,
            toolInput,
            assistantTimestamp,
            precedingText,
          );
        }
      }
    }
  } else if (typeof assistantMsg.content === 'string') {
    emitAssistantTextBlock(assistantMsg.content);
  }

  if (pendingThinking.length > 0) {
    host.emit('output', {
      id: generateId(),
      timestamp: assistantTimestamp,
      type: 'assistant',
      content: '',
      thinking: pendingThinking,
      thinkingExtracted: true,
    });
  }

  if (assistantMsg.message?.usage && !fromHelper) {
    const usage = assistantMsg.message.usage;
    const mainThread = !assistantMsg.parent_tool_use_id;
    const totalUsedTokens =
      (usage.input_tokens || 0) +
      (usage.cache_creation_input_tokens || 0) +
      (usage.cache_read_input_tokens || 0) +
      (usage.output_tokens || 0);

    const contextWindow = host.lastKnownContextWindow;
    const percentage = (totalUsedTokens / contextWindow) * 100;

    if (mainThread) {
      host.hasPerCallUsageThisTurn = true;
      host.lastObservedContextUsage = { used: totalUsedTokens, total: contextWindow };
    }
    host.emit('context', {
      used: totalUsedTokens,
      total: contextWindow,
      percentage: Math.min(percentage, 100),
      uncachedInput: usage.input_tokens ?? 0,
      cacheRead: usage.cache_read_input_tokens ?? 0,
      cacheWrite: usage.cache_creation_input_tokens ?? 0,
      mainThread,
      // Provider call identity: frames of ONE model call share `message.id`
      // and re-report the same call usage, so the accounting layer charges the
      // call once. Occupancy above updates on every frame regardless.
      ...(typeof assistantMsg.message.id === 'string' && assistantMsg.message.id
        ? { callId: assistantMsg.message.id }
        : {}),
    });
  }

  // Only the main thread marks the session busy. A background helper keeps writing frames after the main turn
  // has ended, and no later result would set the session idle again (check 27.2, 10 December 2026).
  if (!fromHelper && !host.livePermissions?.hasPending()) host.emit('status', 'busy' as InstanceStatus);
}
