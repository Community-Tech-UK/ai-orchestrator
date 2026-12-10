import type { Instance } from '../../shared/types/instance.types';
import { createPromptHistoryEntryId } from '../../shared/types/prompt-history.types';
import { memberProfileIdOf } from '../../shared/utils/mobile-profile-stamp';
import { getLogger } from '../logging/logger';
import { errorDiagnostic } from '../logging/source-diagnostics';
import { getPromptHistoryService } from './prompt-history-service';

const logger = getLogger('InstanceManager');

/**
 * Remember a message sent to a running session in the owner's prompt history. A phone-app member's words are never
 * recorded there: it feeds the owner's project memory.
 */
export function recordSentPrompt(instance: Instance, message: string, wasSlashCommand: boolean): void {
  if (!message.trim() || memberProfileIdOf(instance.metadata)) return;
  try {
    getPromptHistoryService().record({
      instanceId: instance.id,
      id: createPromptHistoryEntryId(),
      text: message.trim(),
      createdAt: Date.now(),
      projectPath: instance.workingDirectory,
      provider: instance.provider,
      model: instance.currentModel,
      wasSlashCommand,
    });
  } catch (error) {
    logger.warn('Failed to record prompt history in main process', {
      instanceId: instance.id,
      ...errorDiagnostic(error),
    });
  }
}
