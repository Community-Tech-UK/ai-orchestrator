import type { InstanceBackgroundWork } from '../../shared/types/instance.types';
import { registerCleanup } from '../util/cleanup-registry';
import {
  getInstanceAsyncWorkRegistry,
  type InstanceAsyncWorkChangedEvent,
  type InstanceAsyncWorkRegistry,
} from './instance-async-work-registry';
import { getSelfWakeupTracker, type SelfWakeupTracker } from './self-wakeup-tracker';

export interface InstanceAsyncWorkPublisherHost {
  queueInstanceUpdate(
    instanceId: string,
    update: { backgroundWork?: InstanceBackgroundWork | null; wakeupDueAt?: number | null },
  ): void;
}

/**
 * Mirrors the registry's live background work onto the instance and the
 * renderer state stream, so an idle session that is still waiting on a
 * background task is visibly different from one that has finished.
 */
export function bindInstanceAsyncWorkPublisher(
  registry: InstanceAsyncWorkRegistry,
  host: InstanceAsyncWorkPublisherHost,
): () => void {
  const onChanged = ({ instanceId, summary }: InstanceAsyncWorkChangedEvent): void => {
    host.queueInstanceUpdate(instanceId, { backgroundWork: summary });
  };
  registry.on('work:changed', onChanged);
  return () => registry.off('work:changed', onChanged);
}

/** The same for Claude's own wake-up timer: a session waiting on one has not finished either. */
export function bindSelfWakeupPublisher(tracker: SelfWakeupTracker, host: InstanceAsyncWorkPublisherHost): () => void {
  return tracker.onChange((instanceId, dueAt) => host.queueInstanceUpdate(instanceId, { wakeupDueAt: dueAt }));
}

let unbind: (() => void) | null = null;

export function initializeInstanceAsyncWorkPublisher(host: InstanceAsyncWorkPublisherHost): void {
  unbind?.();
  const unbindWork = bindInstanceAsyncWorkPublisher(getInstanceAsyncWorkRegistry(), host);
  const unbindWakeups = bindSelfWakeupPublisher(getSelfWakeupTracker(), host);
  unbind = () => {
    unbindWork();
    unbindWakeups();
  };
  registerCleanup(() => {
    unbind?.();
    unbind = null;
  });
}
