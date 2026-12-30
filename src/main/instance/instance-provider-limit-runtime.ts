import type { Instance } from '../../shared/types/instance.types';
import type { CommunicationDependencies } from './instance-communication.types';
import { getInstanceProviderLimitHandler } from './instance-provider-limit-handler';
import { currentAccountProfileId } from '../providers/account-pool/account-failover-coordinator';
import { detectErrorProviderLimit, readAdapterRateLimitTelemetry } from './instance-provider-limit-detection';
import { getLogger } from '../logging/logger';
import { assertGlobalPauseInputCurrent, runWithGlobalPauseInput } from '../global-pause/global-pause-input';
import type { InstanceSendInputOptions } from './instance-input-cancellation';
import { globalPauseHoldsAutomaticInput } from '../global-pause/global-pause-service';
import { getSessionQueueService } from '../session/session-queue-service';

const logger = getLogger('InstanceProviderLimitRuntime');

/** Builds the regular-session provider-limit callbacks for InstanceManager. */
export function createProviderLimitCommunicationCallbacks(
  getInstance: (instanceId: string) => Instance | undefined,
): Pick<CommunicationDependencies, 'onProviderLimitTurn' | 'checkKnownProviderLimitBeforeSend'> {
  return {
    onProviderLimitTurn: (params) => {
      const instance = getInstance(params.instanceId);
      if (!instance) return 'skipped';
      return getInstanceProviderLimitHandler().maybePark({
        instanceId: params.instanceId,
        provider: instance.provider,
        model: instance.currentModel ?? null,
        resetAtHint: params.resetAtHint,
        quotaBlind: params.quotaBlind,
        reason: params.reason,
        resumePrompt: params.resumePrompt,
        accountProfileId: currentAccountProfileId(instance),
      });
    },
    checkKnownProviderLimitBeforeSend: (params) => {
      // Email watching keeps the match and offers it again, so the limit must not keep a copy of its prompt to send later.
      if (params.autoContinuation && params.resumeTurn?.internalSource === 'mail-match') return getInstanceProviderLimitHandler().holdAutomatedTurn(params.instanceId, 'send') ? 'held' : 'skipped';
      const instance = getInstance(params.instanceId);
      return getInstanceProviderLimitHandler().maybeParkKnown({
        instanceId: params.instanceId,
        provider: params.provider,
        model: params.model,
        reason: 'Known active provider limit; holding the turn until the provider reset time',
        resumePrompt: params.prompt,
        accountProfileId: instance ? currentAccountProfileId(instance) : null,
      });
    },
  };
}

/**
 * An orchestration response that was not delivered: when the provider refused
 * it on a usage limit, hand that to the park/account-switch funnel with nothing
 * to re-send (the response itself waits in admission), exactly as a refused
 * user turn would be. When the funnel declines to park (automatic resume is
 * off) the limit it just recorded still holds the response, hold-only. Any
 * other failure waits too while the session is parked or its account has a
 * known limit. False otherwise, including when the check itself throws; the
 * response then fails as before, with its transcript note.
 */
export function holdRejectedOrchestrationResponse(
  instance: Instance | undefined,
  adapter: unknown,
  error: Error,
): boolean {
  if (!instance) return false;
  if (globalPauseHoldsAutomaticInput(instance.id)) return true;
  try {
    return holdRejected(instance, adapter, error);
  } catch (checkError) {
    logger.warn('Could not check an undelivered orchestration response against provider limits; failing it', {
      instanceId: instance.id,
      error: checkError instanceof Error ? checkError.message : String(checkError),
    });
    return false;
  }
}

function holdRejected(instance: Instance, adapter: unknown, error: Error): boolean {
  const signal = detectErrorProviderLimit(error, error.message, readAdapterRateLimitTelemetry(adapter), instance.provider);
  const handler = getInstanceProviderLimitHandler();
  if (!signal) return handler.holdAutomatedTurn(instance.id);
  const outcome = handler.maybePark({
    instanceId: instance.id,
    provider: instance.provider,
    model: instance.currentModel ?? null,
    resetAtHint: signal.resetAtHint,
    quotaBlind: signal.quotaBlind,
    reason: signal.reason,
    resumePrompt: null,
    accountProfileId: currentAccountProfileId(instance),
  });
  return outcome !== 'skipped' || handler.holdAutomatedTurn(instance.id);
}

/**
 * Queued input keeps its durable admission while the session is parked or
 * moving accounts. The handler receives no queued prompt to resend. An
 * unreadable limit state fails open, matching queued orchestration delivery.
 */
export function holdQueuedInstanceInput(instanceId: string): boolean {
  if (globalPauseHoldsAutomaticInput(instanceId)) return true;
  try {
    return getInstanceProviderLimitHandler().holdAutomatedTurn(instanceId);
  } catch (checkError) {
    logger.warn('Could not check queued input against provider limits; sending it', {
      instanceId,
      error: checkError instanceof Error ? checkError.message : String(checkError),
    });
    return false;
  }
}


/** Whether a held or queued user turn goes out as soon as this session's park ends. */
export function userTurnFollowsPark(instanceId: string): boolean {
  const limits = getInstanceProviderLimitHandler();
  if (!limits.isParked(instanceId)) return false;
  if (limits.hasHeldTurn(instanceId)) return true;
  try {
    return getSessionQueueService().hasQueuedMessages(instanceId);
  } catch (checkError) {
    logger.warn('Could not read the queued input for a parked session', {
      instanceId,
      error: checkError instanceof Error ? checkError.message : String(checkError),
    });
    return false;
  }
}

/** Queued prompts wait in their durable queue instead of joining another turn's resender. */
export async function assertQueuedInputProviderReady(instanceId: string, options: InstanceSendInputOptions): Promise<void> {
  await runWithGlobalPauseInput(instanceId, options, async () => {
    assertGlobalPauseInputCurrent(instanceId, options);
    if (holdQueuedInstanceInput(instanceId)) throw new Error('Queued input is waiting for the provider limit to clear');
  });
}
