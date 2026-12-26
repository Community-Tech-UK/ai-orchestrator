/**
 * `INSTANCE_CREATE_WITH_MESSAGE` body + entry logging.
 *
 * Split out of `instance-handlers.ts` so the create path can be logged and
 * deduplicated without growing that file further.
 */

import { getLogger, type SubsystemLogger } from '../../logging/logger';
import { getCommandManager } from '../../commands/command-manager';
import { isSurfacedToUserError } from '../../cli/adapters/surfaced-error';
import { presentFailure } from '../../instance/instance-failure-presentation';
import { isGitRepository } from '../../git/git-probe-service';
import { getCommandExecution, parseCommandString } from '../../../shared/types/command.types';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import type { FileAttachment, Instance, InstanceProvider } from '../../../shared/types/instance.types';
import type { InstanceManager } from '../../instance/instance-manager';
import type { PersonInputOrigin } from '../../../shared/types/input-provenance.types';
import { createInitialUserMessage, serializeInstance } from './instance-handler-serializers';

const logger = getLogger('InstanceCreateWithMessage');

/** Shape actually consumed here; kept structural so the Zod type stays the source of truth. */
export interface CreateWithMessageInput {
  message: string;
  additionalDirectories?: string[];
  launchMode?: 'orchestrated' | 'interactive';
  agentId?: string;
  provider?: string;
  model?: string;
  reasoningEffort?: unknown;
  modelRuntimeTarget?: unknown;
  yoloMode?: boolean;
  bareMode?: boolean;
  fastMode?: boolean;
  forceNodeId?: string;
  preferOtherComputer?: boolean;
  nodePlacement?: unknown;
  browserToolsMode?: 'eager' | 'deferred' | 'off';
  hardened?: boolean;
  signalFence?: boolean;
  copilotAccountProfileId?: string;
  copilotConfirmProtectedOverride?: boolean;
  accountProfileId?: string;
  displayName?: string;
  origin?: PersonInputOrigin;
}

/**
 * Records that a submission reached the main process, before validation.
 *
 * Deliberately defensive about the payload shape: this runs on unvalidated
 * input, and its whole purpose is to leave evidence when that input is about
 * to be rejected.
 */
export function logCreateWithMessageReceived(logger: SubsystemLogger, payload: unknown): void {
  const record = (payload ?? {}) as Record<string, unknown>;
  const attachments = Array.isArray(record['attachments']) ? record['attachments'] : [];
  logger.info('IPC INSTANCE_CREATE_WITH_MESSAGE received', {
    submissionId: typeof record['idempotencyKey'] === 'string' ? record['idempotencyKey'] : null,
    workingDirectory: typeof record['workingDirectory'] === 'string' ? record['workingDirectory'] : null,
    messageLength: typeof record['message'] === 'string' ? record['message'].length : 0,
    attachmentsCount: attachments.length,
    attachmentNames: attachments
      .map((entry) => (entry as Record<string, unknown> | null)?.['name'])
      .filter((name): name is string => typeof name === 'string'),
  });
}

/**
 * Whether a first message a person typed names a Harness command, such as `/goal`, rather than text for the provider.
 * Throws when the command cannot run in this folder, so the composer keeps the message instead of starting a session.
 */
async function isTypedCommand(validated: CreateWithMessageInput, workingDirectory: string): Promise<boolean> {
  if (!validated.origin || !parseCommandString(validated.message)) return false;
  const resolved = await getCommandManager().resolveCommand(validated.message, workingDirectory);
  if (resolved.kind !== 'exact' && resolved.kind !== 'alias') return false;
  const { type } = getCommandExecution(resolved.command);
  if (type !== 'goal' && type !== 'prompt') return false;
  // A folder on another computer cannot be looked at from here.
  if (resolved.command.applicability?.requiresGitRepo && !validated.forceNodeId && !(await isGitRepository(workingDirectory))) {
    throw new Error(`/${resolved.command.name} needs a Git repository. Choose a folder that is one, then send again.`);
  }
  // The new-session screen puts attached folders after the command, so they reach it as arguments.
  if (type === 'prompt' && /\n\[Folder: /.test(validated.message) && !/\$\{?ARGUMENTS\b/.test(resolved.command.template)) {
    throw new Error(`/${resolved.command.name} does not use everything typed after it, so it would miss the attached folder. Remove the folder, then send again.`);
  }
  return true;
}

/** Run a new session's first command. The composer has let go of the message by now, so a failure must keep it here. */
async function runTypedCommand(
  manager: InstanceManager,
  instance: Instance,
  validated: CreateWithMessageInput,
  attachments: FileAttachment[] | undefined,
): Promise<void> {
  // A long turn trims the transcript, which moves its opening prompt to `retainedPrompts`.
  const hasTyped = (): boolean => [...(instance.retainedPrompts ?? []), ...instance.outputBuffer].some((message) => message.type === 'user');
  const keepTyped = (): void => {
    if (!hasTyped()) manager.emitOutputMessage(instance.id, createInitialUserMessage(validated.message, attachments, validated.origin));
  };
  try {
    await manager.sendInput(instance.id, validated.message, attachments, { origin: validated.origin });
    // A refused goal resolves, with its reason in the session but not what was typed.
    keepTyped();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('First command of a new session failed', { instanceId: instance.id, error: message });
    const started = hasTyped();
    keepTyped();
    if (isSurfacedToUserError(error)) return;
    // `sendInput` settles with the provider's turn, so a late failure can follow work already done.
    const failure = presentFailure({
      error,
      message,
      instance,
      lead: started
        ? 'Harness could not confirm that this command finished. Check the conversation before sending it again.'
        : 'This command did not run. Send it again to retry.',
    });
    manager.emitSystemMessage(instance.id, failure.content, { source: 'first-command', ...failure.metadata });
  }
}

export async function createInstanceWithMessage(
  manager: InstanceManager,
  validated: CreateWithMessageInput,
  workingDirectory: string,
  attachments: FileAttachment[] | undefined,
): Promise<IpcResponse> {
  // The create path hands its first message straight to the provider. Only `sendInput` runs commands, so a command
  // starts an empty session and is sent to it.
  const typedCommand = await isTypedCommand(validated, workingDirectory);
  const instance = await manager.createInstance({
    workingDirectory,
    additionalDirectories: validated.additionalDirectories ? [...validated.additionalDirectories] : undefined,
    ...(typedCommand ? {} : {
      initialPrompt: validated.message,
      initialUserMessageSource: 'current-submission' as const,
      attachments,
      initialOutputBuffer: [createInitialUserMessage(validated.message, attachments, validated.origin)],
    }),
    launchMode: validated.launchMode,
    agentId: validated.agentId,
    provider: validated.provider as InstanceProvider | undefined,
    modelOverride: validated.model,
    reasoningEffort: validated.reasoningEffort as never,
    modelRuntimeTarget: validated.modelRuntimeTarget as never,
    yoloMode: validated.yoloMode,
    bareMode: validated.bareMode,
    fastModeOverride: validated.fastMode,
    forceNodeId: validated.forceNodeId,
    ...(validated.preferOtherComputer ? { preferOtherComputer: true } : {}),
    nodePlacement: validated.nodePlacement as never,
    browserToolsMode: validated.browserToolsMode,
    hardened: validated.hardened,
    signalFence: validated.signalFence,
    copilotAccountProfileId: validated.copilotAccountProfileId,
    copilotConfirmProtectedOverride: validated.copilotConfirmProtectedOverride,
    accountProfileId: validated.accountProfileId,
    ...(validated.displayName ? { displayName: validated.displayName } : {}),
  });

  // Not awaited: it settles only when the provider's turn does.
  if (typedCommand) void runTypedCommand(manager, instance, validated, attachments);

  return { success: true, data: serializeInstance(instance) };
}
