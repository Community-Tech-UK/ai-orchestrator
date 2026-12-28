import { generateId } from '../../../shared/utils/id-generator';
import type { InstanceCreateConfig, OutputMessage } from '../../../shared/types/instance.types';
import { personInputOrigin } from '../person-input-origin';
import { internalInputMetadata } from '../internal-input-provenance';
import { getInputTurnRegistry } from '../input-turn-registry';

export function getSeededInitialUserMessage(config: InstanceCreateConfig): OutputMessage | undefined {
  // A restored transcript is display state, never permission to start a new provider turn.
  if (!config.initialPrompt?.length && !config.attachments?.length) return undefined;
  const outputBuffer = config.initialOutputBuffer;
  if (!outputBuffer || outputBuffer.length === 0) {
    return undefined;
  }

  const lastMessage = outputBuffer[outputBuffer.length - 1];
  const expectedAttachmentCount = config.attachments?.length ?? 0;
  const actualAttachmentCount = lastMessage.attachments?.length ?? 0;

  if (
    lastMessage.type === 'user'
    && lastMessage.content === (config.initialPrompt ?? '')
    && actualAttachmentCount === expectedAttachmentCount
  ) {
    return lastMessage;
  }

  return undefined;
}

/** The seeded first message was submitted just now, not replayed from a restored or recovered transcript. */
export function isCurrentSubmission(config: InstanceCreateConfig): boolean {
  return config.initialUserMessageSource === 'current-submission'
    && !config.resume && !config.isRestoredSession && config.metadata?.['reason'] !== 'crash-recovery';
}

/**
 * Sends a new session's first message, which never passes through `InstanceManager.sendInput`, and records it as the
 * session's latest input as that does. It counts as a person's only when they have just typed it: a replayed message
 * keeps its old mark for display, but nobody typed it into this session. `send` says whether the provider was given the
 * message: one that a limit or a pause held must not be credited with the next turn Harness starts.
 */
export async function sendAsFirstInput(
  instanceId: string,
  config: InstanceCreateConfig,
  message: OutputMessage,
  send: () => Promise<boolean>,
): Promise<void> {
  const registry = getInputTurnRegistry();
  const origin = isCurrentSubmission(config) ? message.metadata?.inputOrigin : config.initialPromptOrigin;
  registry.noteInput(instanceId, { messageId: message.id, personTypedAt: origin ? personInputOrigin(origin).typedAt : null });
  let delivered = false;
  try {
    delivered = await send();
  } finally {
    if (!delivered) registry.noteInputFailed(instanceId, message.id);
  }
}

export function createInitialUserMessage(config: InstanceCreateConfig): OutputMessage | undefined {
  if (config.agentOpeningPrompt) {
    return {
      id: generateId(), timestamp: Date.now(), type: 'system',
      content: config.agentOpeningPrompt.text,
      metadata: { internalInput: internalInputMetadata('project-session-agent') },
    };
  }
  const hasText = typeof config.initialPrompt === 'string' && config.initialPrompt.length > 0;
  const hasAttachments = Boolean(config.attachments?.length);

  if (!hasText && !hasAttachments) {
    return undefined;
  }

  return {
    id: generateId(),
    timestamp: Date.now(),
    type: 'user',
    content: config.initialPrompt ?? '',
    ...(config.initialPromptOrigin ? { metadata: { inputOrigin: personInputOrigin(config.initialPromptOrigin) } } : {}),
    attachments: config.attachments?.map((attachment) => ({
      name: attachment.name,
      type: attachment.type,
      size: attachment.size,
      data: attachment.data,
    })),
  };
}
