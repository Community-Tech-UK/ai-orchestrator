/**
 * Callers for the Plan Queue live-test child tools, in a live-test copy of Harness only.
 *
 * The four `plan_queue_livetest_child_*` tools are offered only to a queue-made worker or checker, and the service
 * behind them checks that session's role and run (`plan-queue-livetest-child.ts`). A test copy had no way to be that
 * caller with a chosen role and run, so the refusals (an ordinary plans run, a triage session, another session's child)
 * could not be exercised. This module makes provider-free stand-in sessions that carry the queue's own role and run marks,
 * and runs the real tool definitions as one of them.
 *
 * Bounds:
 * - The handlers that reach this exist only in a live-test copy, and every method refuses without the copy's profile folder.
 * - A caller is made only for a test queue run this copy's fixtures made, and only the session carrying this module's own
 *   owner mark can ever be a caller or be removed here: a production session, a queue worker, or any other session is
 *   refused. The mark is on the session itself, so it survives a restart.
 * - No capability secret is read or passed: the real tool definitions are built for the stand-in's id, exactly as for any
 *   queue session, so the tools' own checks and refusal wording apply.
 * - At most `CHILD_CALLER_LIMIT` callers at once. Removing one ends its children and deletes only the folder this module
 *   made for it, and only when that folder is a plain folder inside the caller folder.
 * - A caller on a worker computer is not supported: a stand-in cannot run on a node, and fixtures keep their jobs here.
 */
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join, sep } from 'node:path';
import { z } from 'zod';
import type { InstanceStatus } from '@contracts/types/instance-events';
import type { CanonicalCliType } from '../../shared/types/settings.types';
import { claimLiveTestQuestionFolder, MAX_LIVE_TEST_QUESTION_SESSIONS, releaseLiveTestQuestionFolder } from '../cli/adapters/live-test-question-fixtures';
import { getLogger } from '../logging/logger';
import type { McpServerToolDefinition } from '../mcp/mcp-server-tools';
import type { PlanQueueInstancePort, PlanQueueInstanceRecord } from './plan-queue-host';

const logger = getLogger('PlanQueueLivetestChildCall');

export const CHILD_CALLER_LIMIT = 4;
/** The mark on a stand-in caller, naming the test queue run (fixture) it belongs to. */
export const CHILD_CALLER_MARK = 'livetestChildCallerFixtureId';
const CALLER_FOLDER = 'child-callers';
const ENDED: ReadonlySet<InstanceStatus> = new Set<InstanceStatus>(['terminated', 'failed', 'error', 'cancelled', 'superseded']);
const TOOLS = ['start', 'read', 'message', 'remove'] as const;

/** Added by the preload bridge; sender trust remains the authority boundary. */
const AUTH = { ipcAuthToken: z.string().optional() };
export const ChildCallerCreateSchema = z.object({
  fixtureId: z.string().regex(/^[a-f0-9-]{36}$/),
  role: z.enum(['worker', 'verifier', 'triage']),
  ...AUTH,
}).strict();
export const ChildCallerRemoveSchema = z.object({ callerInstanceId: z.string().min(1).max(200), ...AUTH }).strict();
export const ChildCallSchema = z.object({
  callerInstanceId: z.string().min(1).max(200),
  tool: z.enum(TOOLS),
  /** Validated by the real tool, which is strict about its own fields. */
  args: z.record(z.string(), z.unknown()).default({}),
  ...AUTH,
}).strict();
export type ChildCallerCreate = z.infer<typeof ChildCallerCreateSchema>;
export type ChildCall = z.infer<typeof ChildCallSchema>;

export interface ChildCallerDeps {
  /** The verified live-test profile folder, or null outside a live-test copy. */
  dataPath: () => string | null;
  instances: Pick<PlanQueueInstancePort, 'getInstance' | 'getAllInstances' | 'terminateInstance'> & {
    createInstance(config: {
      workingDirectory: string; provider: CanonicalCliType; yoloMode: boolean; displayName: string; metadata: Record<string, unknown>;
    }): Promise<{ id: string }>;
  };
  /** The test queue runs this copy's fixtures made. */
  fixtures: () => ReadonlyArray<{ fixtureId: string; runId: string | null; kind: 'plans' | 'livetests' }>;
  /** The real queue tools offered to one session. */
  toolsFor: (callerInstanceId: string) => McpServerToolDefinition[];
  /** Takes away the children a caller started. */
  removeChildrenOf: (callerInstanceId: string) => Promise<void>;
}

export interface ChildCallerSummary { callerInstanceId: string; role: string; fixtureId: string; runId: string; runKind: 'plans' | 'livetests' }

export class LivetestChildCallers {
  constructor(private readonly deps: ChildCallerDeps) {}

  private base(): string {
    const dataPath = this.deps.dataPath();
    if (!dataPath) throw new Error('Live-test child callers can only be made in a live-test copy of Harness. This is not one.');
    return join(dataPath, CALLER_FOLDER);
  }

  private liveCallers(): PlanQueueInstanceRecord[] {
    return this.deps.instances.getAllInstances().filter(instance => typeof instance.metadata?.[CHILD_CALLER_MARK] === 'string' && !ENDED.has(instance.status));
  }

  /** The stand-in this module made, or a refusal in one plain reason. */
  private requireCaller(callerInstanceId: string): PlanQueueInstanceRecord {
    this.base();
    const caller = this.deps.instances.getInstance(callerInstanceId);
    if (!caller || typeof caller.metadata?.[CHILD_CALLER_MARK] !== 'string') {
      throw new Error('That session was not made as a live-test child caller by this copy, so it will not be used or removed here.');
    }
    return caller;
  }

  async create(input: Pick<ChildCallerCreate, 'fixtureId' | 'role'>): Promise<ChildCallerSummary> {
    const base = this.base();
    const fixture = this.deps.fixtures().find(candidate => candidate.fixtureId === input.fixtureId);
    if (!fixture) throw new Error(`This copy made no test queue run ${input.fixtureId}, so no caller can belong to it.`);
    if (!fixture.runId) throw new Error('That test queue run never started, so no caller can belong to it.');
    if (this.liveCallers().length >= CHILD_CALLER_LIMIT) {
      throw new Error(`This copy already has ${CHILD_CALLER_LIMIT} live-test child callers. Remove one first.`);
    }
    mkdirSync(base, { recursive: true, mode: 0o700 });
    const folder = mkdtempSync(join(base, 'caller-'));
    if (!claimLiveTestQuestionFolder(folder)) {
      rmSync(folder, { recursive: true, force: true });
      throw new Error(`At most ${MAX_LIVE_TEST_QUESTION_SESSIONS} stand-in sessions may exist at once in this copy. Remove one first.`);
    }
    try {
      const instance = await this.deps.instances.createInstance({
        workingDirectory: folder,
        provider: 'opencode',
        yoloMode: false,
        displayName: `Live-test child caller (${input.role})`,
        metadata: { planQueueRole: input.role, planQueueRunId: fixture.runId, [CHILD_CALLER_MARK]: fixture.fixtureId },
      });
      logger.info('Live-test child caller made', { callerId: instance.id, role: input.role, fixtureId: fixture.fixtureId });
      return { callerInstanceId: instance.id, role: input.role, fixtureId: fixture.fixtureId, runId: fixture.runId, runKind: fixture.kind };
    } catch (error) {
      releaseLiveTestQuestionFolder(folder);
      rmSync(folder, { recursive: true, force: true });
      throw error;
    }
  }

  /** Runs the real tool for one of this module's callers; a refusal comes back as the tool's own error. */
  async call(input: Pick<ChildCall, 'callerInstanceId' | 'tool' | 'args'>): Promise<unknown> {
    this.requireCaller(input.callerInstanceId);
    const name = `plan_queue_livetest_child_${input.tool}`;
    const tool = this.deps.toolsFor(input.callerInstanceId).find(candidate => candidate.name === name);
    if (!tool) throw new Error(`The queue does not offer ${name} to that session.`);
    return tool.handler(input.args);
  }

  async remove(callerInstanceId: string): Promise<{ callerInstanceId: string; removed: true }> {
    const caller = this.requireCaller(callerInstanceId);
    const folder = caller.workingDirectory ?? '';
    try {
      await this.deps.removeChildrenOf(callerInstanceId);
      // Already closed some other way: nothing to stop, but its folder is still ours to clean up.
      if (!ENDED.has(caller.status)) await this.deps.instances.terminateInstance(callerInstanceId, false);
    } finally {
      this.discardFolder(folder);
    }
    logger.info('Live-test child caller removed', { callerId: callerInstanceId });
    return { callerInstanceId, removed: true };
  }

  /** Deletes the folder only when it is a plain folder directly inside the caller folder. */
  private discardFolder(folder: string): void {
    const base = this.base();
    releaseLiveTestQuestionFolder(folder);
    let stat;
    try { stat = lstatSync(folder); } catch { return; }
    const inside = realpathSync(folder).startsWith(`${realpathSync(base)}${sep}`);
    if (stat.isSymbolicLink() || !stat.isDirectory() || !inside) {
      throw new Error(`The caller folder ${folder} is not a plain folder inside the caller folder, so it was left alone.`);
    }
    rmSync(folder, { recursive: true, force: true });
  }
}
