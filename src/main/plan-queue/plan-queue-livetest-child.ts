/**
 * A disposable hardened session that a Plan Queue live-test worker (or its checker) can start, read, message and remove
 * within one turn.
 *
 * A queue worker is a parented session, so the orchestration role policy gives it no `spawn_child`, `message_child` or
 * `terminate_child`, and a command block is answered on a later turn anyway. A live check that needs a jailed (hardened)
 * session, for example "observe the progress prompt in a fresh hardened Codex session", could therefore not be run from
 * a worker. This is a separate, narrow route; the role policy is not loosened.
 *
 * Bounds:
 * - Only a queue worker or checker may ask, and only in a `livetests` run or a capability repair that is still running
 *   (starting or messaging), so an ordinary plan worker, triage, a parent or a user session cannot.
 * - The child is always hardened, never yolo, and `hardenedChildRefusal` decides whether the request can be honoured
 *   (remote computer, non-Mac, `auto` or an untested provider are refused with a plain reason).
 * - It is unattended work, so it routes as automation like the queue's own sessions (James's "never auto-pick" lists and
 *   account rules apply) and a provider on the global list, or on a repair's own list, is refused.
 * - The child is created without a parent. A parented child is ended by the generic child-completion handler after each
 *   turn, which would hide whether it goes idle only after completion.
 * - Read, message and remove act only on a session this caller started, found by the owner mark on the session itself,
 *   so a restart cannot lose it. Anything else is refused with one plain reason.
 * - `approve_tools` can pre-approve only the tools in `LIVETEST_CHILD_APPROVABLE_TOOLS` for that one child (a hardened
 *   child cannot ask), which lets a live check use a genuinely different session as a tool caller. The grant is on the
 *   child's metadata and enforced by the RPC server (see livetest-child-tool-approval.ts), so it ends with the child.
 * - At most `LIVETEST_CHILD_LIMIT` live children per owner. A child whose owner is gone or ended is removed when the
 *   owner is removed and again at the next start.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { InstanceStatus } from '@contracts/types/instance-events';
import type { CanonicalCliType } from '../../shared/types/settings.types';
import { canRunLinearTickets, isLinearRunSession, linearRunProviderRefusal, linearRunSessionMark } from '../../shared/utils/linear-run-session';
import { providerToolName } from '../../shared/display-names';
import { isLiveTestQuestionFolder } from '../cli/adapters/live-test-question-fixtures';
import { getLogger } from '../logging/logger';
import { hardenedChildRefusal } from '../orchestration/hardened-child-gate';
import { approvableToolsIn, LIVETEST_CHILD_APPROVED_TOOLS_KEY, type LivetestChildApprovableTool } from '../mcp/livetest-child-tool-approval';
import type { PlanQueueInstancePort, PlanQueueInstanceRecord } from './plan-queue-host';
import type { PlanQueueRun } from './plan-queue.types';

const logger = getLogger('PlanQueueLivetestChild');

export const LIVETEST_CHILD_LIMIT = 2;
/** The mark on a child naming the session that started it. */
export const LIVETEST_CHILD_OWNER_KEY = 'livetestChildOwnerId';
export const LIVETEST_CHILD_DEFAULT_LINES = 40;
export const LIVETEST_CHILD_MAX_LINES = 200;
const LINE_CHARS = 4_000;
const ENDED: ReadonlySet<InstanceStatus> = new Set<InstanceStatus>(['terminated', 'failed', 'error', 'cancelled', 'superseded']);

export interface LivetestChildHost {
  instances: Pick<PlanQueueInstancePort, 'createInstance' | 'sendInput' | 'terminateInstance' | 'getInstance' | 'getAllInstances'>;
  getRun(runId: string): Pick<PlanQueueRun, 'kind' | 'status' | 'config'> | null | undefined;
  /** James's "never auto-pick these providers" list. */
  isProviderExcluded(provider: string): boolean;
}

export interface LivetestChildStartArgs { provider: string; task: string; name?: string; model?: string; approve_tools?: readonly LivetestChildApprovableTool[] }
export interface LivetestChildStarted { childId: string; provider: string; hardened: true; status: InstanceStatus; workingDirectory: string }

const NOT_YOURS = 'No live-test child with that id was started by this session (it may already be removed).';

export class LivetestChildService {
  /** The latest start per owner. Starts for one owner run one at a time, so two concurrent calls cannot both pass the limit. */
  private readonly starts = new Map<string, Promise<unknown>>();

  constructor(private readonly host: LivetestChildHost) {}

  /** True for a session this service started; the plan queue tools treat it as queue-spawned (no queue controls). */
  isChild(instanceId: string): boolean {
    return typeof this.host.instances.getInstance(instanceId)?.metadata?.[LIVETEST_CHILD_OWNER_KEY] === 'string';
  }

  start(callerId: string, args: LivetestChildStartArgs): Promise<LivetestChildStarted> {
    const run = (this.starts.get(callerId) ?? Promise.resolve()).catch(() => undefined).then(() => this.startOne(callerId, args));
    this.starts.set(callerId, run);
    return run.finally(() => { if (this.starts.get(callerId) === run) this.starts.delete(callerId); });
  }

  private async startOne(callerId: string, args: LivetestChildStartArgs): Promise<LivetestChildStarted> {
    const { caller, run } = this.requireCaller(callerId, true);
    await this.reapOrphans();
    // An unknown name is refused below: only providers tested in the jail pass `hardenedChildRefusal`.
    const provider = args.provider as CanonicalCliType;
    const refusal = hardenedChildRefusal({ hardened: true, provider }, { provider: caller.provider, executionLocation: caller.executionLocation });
    if (refusal) throw new Error(`Cannot start a hardened test child: ${refusal}`);
    // The child of a session working on a Linear ticket is one too, so it must run where Linear's tools can be taken away.
    if (isLinearRunSession(caller.metadata) && !canRunLinearTickets(provider)) {
      throw new Error(`Cannot start a hardened test child: ${linearRunProviderRefusal([providerToolName(provider)])}`);
    }
    if (this.host.isProviderExcluded(provider) || run?.config.capabilityRepairExcludedProviders?.includes(provider)) {
      throw new Error(`Cannot start a hardened test child: ${provider} is on the "never auto-pick these providers" list for this work.`);
    }
    if (!caller.workingDirectory) throw new Error('Cannot start a hardened test child: this session has no working folder to give it.');
    if (this.liveChildrenOf(callerId).length >= LIVETEST_CHILD_LIMIT) {
      throw new Error(`Cannot start a hardened test child: this session already has ${LIVETEST_CHILD_LIMIT}. Remove one first.`);
    }
    const approvedTools = approvableToolsIn(args.approve_tools);
    const workingDirectory = isLiveTestQuestionFolder(caller.workingDirectory)
      // A stand-in caller's folder is claimed as an OpenCode-only question folder, where any other provider is refused;
      // the child gets its own plain folder inside it, which ends with the caller's folder.
      ? mkdtempSync(join(caller.workingDirectory, 'child-'))
      : caller.workingDirectory;
    let child;
    try {
      child = await this.host.instances.createInstance({
        workingDirectory,
        displayName: `Live test child: ${args.name?.trim() || args.provider}`,
        initialPrompt: args.task,
        provider,
        ...(args.model ? { modelOverride: args.model } : {}),
        hardened: true,
        yoloMode: false,
        accountRouteOrigin: 'automation',
        failoverProviders: [],
        metadata: {
          [LIVETEST_CHILD_OWNER_KEY]: callerId, spendPurpose: 'plan-queue',
          ...(approvedTools.length > 0 ? { [LIVETEST_CHILD_APPROVED_TOOLS_KEY]: approvedTools } : {}),
          ...linearRunSessionMark(isLinearRunSession(caller.metadata)),
        },
      });
    } catch (error) {
      if (workingDirectory !== caller.workingDirectory) rmSync(workingDirectory, { recursive: true, force: true });
      throw error;
    }
    logger.info('Live-test hardened child started', { ownerId: callerId, childId: child.id, provider, approvedTools });
    return {
      childId: child.id, provider, hardened: true,
      status: this.host.instances.getInstance(child.id)?.status ?? 'initializing', workingDirectory,
    };
  }

  read(callerId: string, childId: string, lastN = LIVETEST_CHILD_DEFAULT_LINES) {
    this.requireCaller(callerId, false);
    const child = this.requireOwned(callerId, childId);
    // `tool_outcome` is a miner-only record (see isVisibleOutputMessage); it is never shown to an agent.
    const visible = child.outputBuffer.filter((message) => message.type !== 'tool_outcome');
    const count = Math.min(Math.max(Math.trunc(lastN), 1), LIVETEST_CHILD_MAX_LINES);
    return {
      childId, status: child.status, hardened: child.hardened === true, provider: child.provider ?? null,
      totalLines: visible.length,
      output: visible.slice(-count).map((message) => `[${message.type}] ${message.content.length > LINE_CHARS ? `${message.content.slice(0, LINE_CHARS)}...[truncated]` : message.content}`),
    };
  }

  /** Queues the message and returns; the turn it starts is read with `read`, not awaited. */
  message(callerId: string, childId: string, message: string): { childId: string; queued: true } {
    this.requireCaller(callerId, true);
    const child = this.requireOwned(callerId, childId);
    if (ENDED.has(child.status)) throw new Error(`That test child has ended (${child.status}); start a new one.`);
    void this.host.instances.sendInput(childId, message, undefined, { internalSource: 'parent-agent-message' })
      .catch((error: unknown) => logger.warn('Live-test child message failed', { childId, error: error instanceof Error ? error.message : String(error) }));
    return { childId, queued: true };
  }

  async remove(callerId: string, childId: string): Promise<{ childId: string; removed: true }> {
    this.requireCaller(callerId, false);
    this.requireOwned(callerId, childId);
    await this.host.instances.terminateInstance(childId, true);
    logger.info('Live-test hardened child removed', { ownerId: callerId, childId });
    return { childId, removed: true };
  }

  /** The owner session was removed: take away every child it started. */
  async removeOwnedBy(ownerId: string): Promise<void> {
    await this.terminateAll(this.liveChildrenOf(ownerId));
  }

  /** Children whose owner is gone or ended (for example after a restart that kept the child but not its owner). */
  async reapOrphans(): Promise<void> {
    const orphans = this.host.instances.getAllInstances().filter((instance) => {
      const owner = instance.metadata?.[LIVETEST_CHILD_OWNER_KEY];
      if (typeof owner !== 'string' || ENDED.has(instance.status)) return false;
      const ownerInstance = this.host.instances.getInstance(owner);
      return !ownerInstance || ENDED.has(ownerInstance.status);
    });
    await this.terminateAll(orphans, 'owner gone or ended');
  }

  private async terminateAll(children: readonly PlanQueueInstanceRecord[], reason = 'owner removed'): Promise<void> {
    for (const child of children) {
      try {
        await this.host.instances.terminateInstance(child.id, true);
        logger.info('Live-test child ended', { childId: child.id, ownerId: child.metadata?.[LIVETEST_CHILD_OWNER_KEY], reason });
      } catch (error) {
        logger.warn('Could not remove a live-test child', { childId: child.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  private liveChildrenOf(ownerId: string): PlanQueueInstanceRecord[] {
    return this.host.instances.getAllInstances().filter((instance) => instance.metadata?.[LIVETEST_CHILD_OWNER_KEY] === ownerId && !ENDED.has(instance.status));
  }

  private requireOwned(callerId: string, childId: string): PlanQueueInstanceRecord {
    const child = this.host.instances.getInstance(childId);
    if (!child || child.metadata?.[LIVETEST_CHILD_OWNER_KEY] !== callerId) throw new Error(NOT_YOURS);
    return child;
  }

  /** `liveRun`: starting and messaging need the run still running; reading and removing (cleanup) do not. */
  private requireCaller(callerId: string, liveRun: boolean): { caller: PlanQueueInstanceRecord; run: ReturnType<LivetestChildHost['getRun']> } {
    const caller = this.host.instances.getInstance(callerId);
    const metadata = caller?.metadata;
    const role = metadata?.['planQueueRole'];
    if (!caller || (role !== 'worker' && role !== 'verifier')) {
      throw new Error('Only a Plan Queue live-test worker or checker can use hardened test children.');
    }
    if (!liveRun) return { caller, run: null };
    const runId = metadata?.['planQueueRunId'];
    const run = typeof runId === 'string' ? this.host.getRun(runId) : null;
    if (!run || run.status !== 'running' || (run.kind !== 'livetests' && !run.config.capabilityRepairId)) {
      throw new Error('Hardened test children are for a running live-test run or capability repair only.');
    }
    return { caller, run };
  }
}

let current: LivetestChildService | null = null;

/** Boot wiring (plan-queue-bootstrap.ts), where the real instance manager is at hand. */
export function initializeLivetestChildService(host: LivetestChildHost): LivetestChildService {
  current = new LivetestChildService(host);
  return current;
}

export function getLivetestChildService(): LivetestChildService {
  if (!current) throw new Error('Live-test children are not available yet: the Plan Queue has not started.');
  return current;
}

/** True for a session the service started; false before it exists. */
export function isLivetestChild(instanceId: string): boolean {
  return current?.isChild(instanceId) ?? false;
}

export function _resetLivetestChildServiceForTesting(): void {
  current = null;
}
