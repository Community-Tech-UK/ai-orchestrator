/**
 * Per-instance registry of sessions that start without the Browser Gateway and Computer Use instruction texts.
 *
 * Same shape and reasoning as `linear-run-session-scoping.ts`: `getAdapterGuidanceBlocks` holds only the spawn options, so
 * `createInstance` writes the flag here and every spawn and respawn reads it back by instance id. The tools stay attached;
 * only the text is left out. `removeInstanceComputerUseMode` also clears it (the text it governs is the desktop one, and
 * `InstanceManager` has no room for another removal line).
 */
import { getRLMDatabase } from '../../persistence/rlm-database';
import { automationBrowserQuiet } from '../../automations/automation-browser-use';
import { getLogger } from '../../logging/logger';

const logger = getLogger('LeanToolGuidance');
const leanInstances = new Set<string>();

export type LeanToolGuidanceReason = 'queue-worker' | 'quiet-automation';

/**
 * Why a new session should start without the browser and desktop text, or null when it should keep it. A queue worker
 * leaves it out unless the run is a live test or a capability repair (`planQueueLiveChecks`); a scheduled job leaves it out
 * when its last ten runs never used the browser. Everything else keeps it. A history that cannot be read keeps it.
 */
export function leaveOutToolGuidance(metadata: Record<string, unknown> | undefined, now = Date.now()): LeanToolGuidanceReason | null {
  if (metadata?.['planQueueRole'] === 'worker') return metadata['planQueueLiveChecks'] === true ? null : 'queue-worker';
  const automationId = metadata?.['automationId'];
  if (typeof automationId !== 'string' || automationId.length === 0) return null;
  const runId = metadata?.['automationRunId'];
  try {
    return automationBrowserQuiet(getRLMDatabase().getRawDb(), automationId, typeof runId === 'string' ? runId : undefined, now)
      ? 'quiet-automation' : null;
  } catch (error) {
    logger.warn('Could not read the job\'s browser history; keeping browser and desktop instructions', {
      automationId, error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export function setInstanceLeanToolGuidance(instanceId: string, reason: LeanToolGuidanceReason | null): void {
  if (reason === null) {
    leanInstances.delete(instanceId);
    return;
  }
  leanInstances.add(instanceId);
  logger.info('Left out browser and desktop instructions', { instanceId, reason });
}

export function isInstanceLeanToolGuidance(instanceId: string | undefined): boolean {
  return instanceId !== undefined && leanInstances.has(instanceId);
}

export function removeInstanceLeanToolGuidance(instanceId: string): void {
  leanInstances.delete(instanceId);
}

export function _resetLeanToolGuidanceScopingForTesting(): void {
  leanInstances.clear();
}
