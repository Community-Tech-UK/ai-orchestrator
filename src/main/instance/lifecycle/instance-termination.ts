/**
 * InstanceTerminationCoordinator
 *
 * Owns instance teardown and cleanup policy so InstanceLifecycleManager can
 * stay focused on orchestration rather than disposal details.
 */

import { RemoteCliAdapter } from '../../cli/adapters/remote-cli-adapter';
import type { CliAdapter } from '../../cli/adapters/adapter-factory';
import { getLogger } from '../../logging/logger';
import type { ConversationEndStatus } from '../../../shared/types/history.types';
import type { Instance, InstanceStatus, InstanceWaitReason, OutputMessage } from '../../../shared/types/instance.types';
import { memberProfileIdOf } from '../../../shared/utils/mobile-profile-stamp';
import { emitPluginHook } from '../../plugins/hook-emitter';
import { normalizeProjectMemoryKey } from '../../memory/project-memory-key';
import { clearToolOutcomes } from '../../learning/tool-outcome-store';
import { getSessionContinuityManagerIfInitialized } from '../../session/session-continuity';
import { deleteTurnSupervisor } from '../../session/session-turn-supervisor';
import { getInstanceProviderLimitHandler } from '../instance-provider-limit-handler';
import { getInstanceAuthRepairHandler } from '../instance-auth-repair-handler';
import { deleteCircuitBreaker } from './respawn-circuit-breaker';
import { mergeSessionBranchToMain } from './session-branch-merge';
import { appendLostSelfWakeupNotice } from '../self-wakeup-tracker';
import { getAutoTitleService } from '../auto-title-service';
import { markAdapterStopping } from '../../providers/adapter-stop-state';

const logger = getLogger('InstanceTermination');

/**
 * Upper bound on a graceful terminate. Mirrors BaseCliAdapter.terminate(), which
 * sends SIGTERM and escalates to SIGKILL after 5s. Used only to compute the
 * `terminating` waitReason deadline surfaced to the renderer.
 */
const TERMINATE_GRACE_MS = 5_000;

export interface TranscriptImportOptions {
  wing: string;
  sourceFile: string;
}

export interface TerminateInstanceOptions {
  childPolicy?: Instance['terminationPolicy'];
  skipTranscriptMining?: boolean;
  /**
   * App-shutdown bulk terminate: keep the durable provider-limit resume
   * automation so a quota-parked session can still revive after restart. A
   * normal single-instance terminate cancels it — a deliberately closed
   * session must not be resurrected by its quota automation.
   */
  preserveDurableProviderResume?: boolean;
}

export interface InstanceTerminationDeps {
  onChildDetached?: (child: Instance) => void;
  getAdapter: (instanceId: string) => CliAdapter | undefined;
  getInstance: (instanceId: string) => Instance | undefined;
  deleteAdapter: (instanceId: string) => boolean | void;
  deleteInstance: (instanceId: string) => boolean | void;
  stopStuckTracking?: (instanceId: string) => void;
  deleteDiffTracker?: (instanceId: string) => void;
  deleteStateMachine?: (instanceId: string) => void;
  forceReleaseSessionMutex: (instanceId: string) => void;
  removeActivityDetector: (instanceId: string) => void;
  clearRecoveryHistory: (instanceId: string) => void;
  transitionState: (instance: Instance, status: InstanceStatus) => void;
  /**
   * Surface (or clear, with `null`) why the instance is currently waiting so a
   * long terminate is never a silent spinner (plan §4.G / E1). Optional so
   * lightweight constructions (and existing tests) need not provide it.
   */
  setWaitReason?: (instanceId: string, waitReason: InstanceWaitReason | null) => void;
  terminateChild: (instanceId: string, graceful: boolean, options?: TerminateInstanceOptions) => Promise<void>;
  unregisterSupervisor: (instanceId: string) => void;
  unregisterOrchestration: (instanceId: string) => void;
  clearFirstMessageTracking: (instanceId: string) => void;
  endRlmSession: (instanceId: string) => void;
  deleteOutputStorage: (instanceId: string) => Promise<void>;
  drainContextEvidence?: (instanceId: string) => Promise<void>;
  archiveInstance: (instance: Instance, status: ConversationEndStatus) => Promise<unknown>;
  importTranscript: (transcript: string, options: TranscriptImportOptions) => void;
  emitRemoved: (instanceId: string) => void;
  emitSystemOutput?: (instanceId: string, message: OutputMessage) => void;
}

export class InstanceTerminationCoordinator {
  /**
   * Sessions asked to close and not yet gone. App quit and "Close all" close every session at once.
   * One whose stop failed stays listed, so closing its parent tries it again.
   */
  private readonly closing = new Set<string>();

  constructor(private readonly deps: InstanceTerminationDeps) {}

  async terminateInstance(
    instanceId: string,
    graceful = true,
    options: TerminateInstanceOptions = {},
  ): Promise<void> {
    this.closing.add(instanceId);
    await this.closeInstance(instanceId, graceful, options);
    this.closing.delete(instanceId);
  }

  private async closeInstance(instanceId: string, graceful: boolean, options: TerminateInstanceOptions): Promise<void> {
    // Every termination route (including idle/child/bulk cleanup) crosses here.
    // Cancel naming before teardown awaits, so no late title changes the archive.
    getAutoTitleService().clearInstance(instanceId);
    const adapter = this.deps.getAdapter(instanceId);
    const instance = this.deps.getInstance(instanceId);

    // Capture clean-completion BEFORE teardown mutates status: a regular (root)
    // session that finished its turn sits at 'idle'; one killed mid-task does not.
    const finishedCleanlyOnEntry = !!instance && !instance.parentId && instance.status === 'idle';

    this.deps.forceReleaseSessionMutex(instanceId);
    this.deps.stopStuckTracking?.(instanceId);
    this.deps.deleteDiffTracker?.(instanceId);
    this.deps.removeActivityDetector(instanceId);
    this.deps.clearRecoveryHistory(instanceId);
    // A quota-parked instance holds an early-resume probe interval, a resume
    // timer, and Map entries keyed by this id — release them or they outlive
    // the instance (runs before the `!instance` early-return on purpose).
    getInstanceProviderLimitHandler().release(instanceId, {
      preserveDurableResume: options.preserveDurableProviderResume,
    });
    // Same reasoning for an auth-blocked instance: it holds a polling interval
    // and a Map entry keyed by this id.
    getInstanceAuthRepairHandler().forget(instanceId);

    if (instance) this.warnLostWakeup(instanceId, instance);

    if (adapter) {
      // LT-013: deliberate exit must not respawn and overwrite the archive's
      // provider-session anchor. Fence recovery before requesting the stop,
      // while preserving error/output/usage observers if termination refuses.
      markAdapterStopping(adapter);

      // §4.G/E1: a graceful terminate can sit in a SIGTERM→SIGKILL wait for up
      // to TERMINATE_GRACE_MS. Surface that wait so the user sees a reason, then
      // clear it (the instance still exists until deleteInstance() below).
      this.deps.setWaitReason?.(instanceId, {
        kind: 'terminating',
        force: !graceful,
        startedAt: Date.now(),
        deadlineAt: graceful ? Date.now() + TERMINATE_GRACE_MS : undefined,
      });
      try {
        await this.terminateAdapter(adapter, graceful);
      } finally {
        this.deps.setWaitReason?.(instanceId, null);
      }
      (adapter as { removeAllListeners?: () => void }).removeAllListeners?.();
      this.deps.deleteAdapter(instanceId);
    }

    if (!instance) {
      this.deps.deleteStateMachine?.(instanceId);
      clearToolOutcomes(instanceId);
      return;
    }

    await this.deps.drainContextEvidence?.(instanceId);
    await this.archiveRootConversation(instanceId, instance);
    await this.maybeMergeSessionBranch(instanceId, instance, graceful, finishedCleanlyOnEntry);
    // Bulk app shutdown has already archived the transcript above; skip only
    // the secondary RLM mining work on that latency-sensitive path.
    if (!options.skipTranscriptMining) {
      this.mineTranscript(instanceId, instance, 'terminate');
    }
    this.markTerminated(instance);
    instance.processId = null;

    await this.applyChildPolicy(instance, graceful, options.childPolicy);

    instance.childrenIds = [];
    this.deps.unregisterSupervisor(instanceId);
    this.deps.unregisterOrchestration(instanceId);
    this.deps.clearFirstMessageTracking(instanceId);
    this.deps.endRlmSession(instanceId);
    this.deleteOutputStorage(instanceId);
    this.deps.emitRemoved(instanceId);
    this.deps.deleteInstance(instanceId);
    this.deps.deleteStateMachine?.(instanceId);
    deleteTurnSupervisor(instanceId);
    deleteCircuitBreaker(instanceId);
    // LT-196: archiving (above) has already folded these in when it ran at all;
    // a skipped or covered archive must not leave them behind either.
    clearToolOutcomes(instanceId);
  }

  warnLostWakeup(instanceId: string, instance: Instance): void {
    const notice = appendLostSelfWakeupNotice(instance);
    if (notice) this.deps.emitSystemOutput?.(instanceId, notice);
  }

  mineTranscript(instanceId: string, instance: Instance, source: 'terminate' | 'hibernate'): void {
    // A phone-app member's conversation never goes into the owner's memory.
    if (instance.parentId || instance.outputBuffer.length < 4 || memberProfileIdOf(instance.metadata)) {
      return;
    }

    try {
      const transcript = instance.outputBuffer
        .filter((message) => message.type === 'user' || message.type === 'assistant')
        .map((message) => (message.type === 'user' ? `> ${message.content}` : message.content))
        .join('\n\n');

      if (transcript.length <= 100) {
        return;
      }

      this.deps.importTranscript(transcript, {
        wing: normalizeProjectMemoryKey(instance.workingDirectory) || instance.workingDirectory || 'default',
        sourceFile: `session://${instanceId}/${source}`,
      });

      logger.info(
        source === 'hibernate'
          ? 'Mined transcript before hibernation'
          : 'Mined transcript into verbatim storage',
        {
          instanceId,
          messageCount: instance.outputBuffer.length,
        },
      );
    } catch (error) {
      logger.warn(
        source === 'hibernate'
          ? 'Failed to mine transcript before hibernation'
          : 'Failed to mine transcript',
        {
          instanceId,
          error: error instanceof Error ? error.message : String(error),
        },
      );
    }
  }

  private async terminateAdapter(
    adapter: CliAdapter,
    graceful: boolean,
  ): Promise<void> {
    // A failed stop must retain the runtime and session so its owner can retry.
    await adapter.terminate(graceful);

    if (adapter instanceof RemoteCliAdapter) {
      adapter.forceCleanup();
    }
  }

  /**
   * A detached child is now a top-level session that History will archive on
   * close. Its autosave captured the old parent at tracking start, so update it
   * too, or crash recovery would keep treating it as a sub-agent.
   */
  private recordDetachedChild(childId: string): void {
    getSessionContinuityManagerIfInitialized()?.updateState(childId, { parentId: null })
      .catch((error: unknown) => {
        logger.warn('Failed to record detached child in session continuity', {
          childId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  private async archiveRootConversation(instanceId: string, instance: Instance): Promise<void> {
    if (instance.parentId) {
      return;
    }

    try {
      const status = instance.status === 'error' ? 'error' : 'completed';
      await this.deps.archiveInstance(instance, status);
      emitPluginHook('session.archived', {
        instanceId,
        historyThreadId: instance.historyThreadId,
        providerSessionId: instance.providerSessionId,
        messageCount: instance.outputBuffer.length,
        timestamp: Date.now(),
      });
    } catch (error) {
      logger.error('Failed to archive instance to history', error instanceof Error ? error : undefined, {
        instanceId,
      });
    }
  }

  /**
   * On a clean, user-ended root session (agent finished its turn -> 'idle'), merge the
   * working branch back into base and delete it. Off by default; opt in with
   * AIO_AUTO_MERGE_SESSION=1. Fail-safe: any error is logged and teardown continues.
   */
  private async maybeMergeSessionBranch(
    instanceId: string,
    instance: Instance,
    graceful: boolean,
    finishedCleanly: boolean,
  ): Promise<void> {
    if (
      process.env['AIO_AUTO_MERGE_SESSION'] !== '1' ||
      !graceful ||
      !finishedCleanly ||
      !instance.workingDirectory
    ) {
      return;
    }
    try {
      const result = await mergeSessionBranchToMain(instance.workingDirectory);
      if (result.merged) {
        logger.info('Auto-merged session branch into base on clean completion', {
          instanceId,
          branch: result.branch,
          base: result.base,
        });
      } else if (result.reason === 'conflict') {
        logger.warn('Session branch left intact: merge conflict with base', {
          instanceId,
          branch: result.branch,
          base: result.base,
        });
      } else {
        logger.info('Session branch merge-back skipped', { instanceId, reason: result.reason, detail: result.detail });
      }
    } catch (error) {
      logger.warn('Session branch merge-back failed; continuing teardown', {
        instanceId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private markTerminated(instance: Instance): void {
    if (instance.status !== 'terminated' && instance.status !== 'failed') {
      this.deps.transitionState(instance, 'terminated');
    }
  }

  /**
   * A Plan Queue run outlives the session that started it, so its workers and checkers are detached unless the caller
   * asked for the helpers to be closed. Stopping them with it set their jobs aside as crashed. One already being
   * closed itself keeps its parent, or it would be filed in History as a conversation of its own.
   */
  private async applyChildPolicy(instance: Instance, graceful: boolean, requested?: Instance['terminationPolicy']): Promise<void> {
    if (instance.parentId) {
      const parent = this.deps.getInstance(instance.parentId);
      if (parent) {
        parent.childrenIds = parent.childrenIds.filter((id) => id !== instance.id);
      }
    }

    const childrenToTerminate: string[] = [];

    switch (requested ?? instance.terminationPolicy) {
      case 'terminate-children':
        childrenToTerminate.push(...instance.childrenIds.filter(childId => requested || !this.queueChildToKeep(childId)));
        break;
      case 'orphan-children':
        for (const childId of instance.childrenIds) {
          const child = this.deps.getInstance(childId);
          if (child) {
            child.parentId = null;
            this.recordDetachedChild(childId);
            this.deps.onChildDetached?.(child);
            logger.info('Orphaned child instance', { childId, parentId: instance.id });
          }
        }
        break;
      case 'reparent-to-root':
        for (const childId of instance.childrenIds) {
          const child = this.deps.getInstance(childId);
          if (child) this.reparentToRoot(child, instance.id);
        }
        break;
    }

    for (const childId of childrenToTerminate) {
      // Named as the caller's choice, the helper's own policy also closes a queue session under that helper.
      const own = requested && this.deps.getInstance(childId)?.terminationPolicy;
      await this.deps.terminateChild(childId, graceful, ...(own ? [{ childPolicy: own }] : []));
    }
    if (requested) return;
    // Last, with nothing awaited before this session is deleted: until then the queue may hand it a session again.
    for (const childId of instance.childrenIds) {
      const child = this.queueChildToKeep(childId);
      if (child) this.reparentToRoot(child, instance.id);
    }
  }

  private queueChildToKeep(childId: string): Instance | undefined {
    const child = this.deps.getInstance(childId);
    return child?.metadata?.['planQueueRunId'] && !this.closing.has(childId) ? child : undefined;
  }

  private reparentToRoot(child: Instance, formerParentId: string): void {
    child.parentId = null;
    child.depth = 0;
    this.recordDetachedChild(child.id);
    this.deps.onChildDetached?.(child);
    logger.info('Reparented child instance to root', { childId: child.id, formerParentId });
  }

  private deleteOutputStorage(instanceId: string): void {
    this.deps.deleteOutputStorage(instanceId).catch((error) => {
      logger.error('Failed to clean up storage', error instanceof Error ? error : undefined, {
        instanceId,
      });
    });
  }
}
