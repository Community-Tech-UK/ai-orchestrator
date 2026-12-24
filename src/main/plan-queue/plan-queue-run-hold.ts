/** Pausing retains the worktree and branch; an unsafe checkout parks without Git writes. */
import { NEVER_USE_HOLD_REASON } from './plan-queue-account-rules';
import { isOwnCheckout, UnresolvedMergeError, revertToSnapshot, snapshotTree, type TreeSnapshot } from './plan-queue-git';
import type { PlanQueueFlowHost } from './plan-queue-host';
import { hasCheckout, InvalidQueueCheckoutError } from './plan-queue-orphan-checkout';
import { describePlanningMoves } from './plan-queue-planning-files';
import { directChangesForItem } from './plan-queue-direct-changes';
import { PlanQueueCheckoutOwnershipError, readProvisionedPaths } from './plan-queue-worktree';
import { workSourceFor } from './plan-queue-work-sources';
import { isTicketHoldNote } from './plan-queue-ticket-ask';
import type { PlanQueueItem } from './plan-queue.types';

const USAGE_WAIT_PREFIX = 'Waiting for usage: ';
const ACCOUNT_WAIT_PREFIX = 'Waiting for an account: ';
const USAGE_MOVE_PREFIX = 'Moving to another provider: ';
/**
 * Saved on items by builds before 2026-11-02, when queue checkouts counted toward
 * the app-wide worktree limit. The queue no longer writes it, but queued rows
 * still carry it and must not reach a worker as an instruction.
 */
const LEGACY_WORKTREE_WAIT_NOTE = 'Waiting for a free worktree (Harness allows 5 at once).';

/**
 * The note on work held because its route has no usage left; the queue tries it again at `nextTryAt`. `noAccount` is for a
 * route no account can start on: `reason` is then whole sentences naming the account fault, and the note is not a usage wait.
 */
export function usageWaitNote(reason: string, noAccount: boolean, nextTryAt: number): string {
  const next = `Next try at ${new Date(nextTryAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })}.`;
  if (noAccount) return `${ACCOUNT_WAIT_PREFIX}${reason} To use other accounts, change this run's providers and accounts on the Plan Queue page. ${next}`;
  return `${USAGE_WAIT_PREFIX}${reason}. ${next}`;
}

/**
 * Why a held job is held when it is not James's pause: its provider has no usage, or no account can start it, with the time
 * of its next try as the note gives it (24-hour clock). Read back from the note `usageWaitNote` writes, in this one place,
 * so the page need not read note text. Null for any other hold.
 */
export function usageHoldOf(detail: string | null | undefined): { kind: 'usage' | 'account'; nextTry: string | null } | null {
  const kind = detail?.startsWith(USAGE_WAIT_PREFIX) ? 'usage' : detail?.startsWith(ACCOUNT_WAIT_PREFIX) ? 'account' : null;
  return kind ? { kind, nextTry: /Next try at (\d{2}:\d{2})\.$/.exec(detail ?? '')?.[1] ?? null } : null;
}

/** The note on a job that waited two hours and is starting on another provider: a hold note, so the queue starts it at once. */
export function usageMoveNote(from: string, to: string): string {
  return `${USAGE_MOVE_PREFIX}${from} had no usage for two hours, so this is starting on ${to}.`;
}

/** A hold's note on the item: a status for James, never an instruction to send the worker, and cleared when held work restarts. */
export function isHoldNote(detail: string | null | undefined): boolean {
  if (detail && /^(?:Worker on |Review on |Checks assigned to )/.test(detail)) return true;
  return detail === LEGACY_WORKTREE_WAIT_NOTE || detail === 'Paused' || detail === NEVER_USE_HOLD_REASON || !!detail?.startsWith(USAGE_WAIT_PREFIX) || !!detail?.startsWith(ACCOUNT_WAIT_PREFIX) || !!detail?.startsWith(USAGE_MOVE_PREFIX) || isTicketHoldNote(detail);
}

/** Why a held or parked item is resumed: James's action, the queue moving it off a never-use account, or usage or an account coming back. */
export function resumeReason(item: PlanQueueItem): string {
  if (!item.heldAt) return 'James resumed this parked item';
  if (item.detail === NEVER_USE_HOLD_REASON) return 'the queue moved this item off an account on your never-use list';
  if (item.detail?.startsWith(ACCOUNT_WAIT_PREFIX)) return 'it waited for an account that could start it';
  if (item.detail?.startsWith(USAGE_MOVE_PREFIX)) return 'it waited two hours for usage, so it moved to another provider';
  return item.detail?.startsWith(USAGE_WAIT_PREFIX)
    ? 'it waited for usage to come back on its provider'
    : 'James resumed this paused item';
}

export class PlanQueueSpawnRunPaused extends Error {
  constructor(readonly instanceId?: string, options?: ErrorOptions) {
    super('This Plan Queue run is paused. Resume carries on from the same branch.', options);
  }
}

/** Lock must be held. Stop writers before checkpointing their final edits. */
export async function holdItem(
  host: PlanQueueFlowHost,
  item: PlanQueueItem,
  stopInstance: (id: string) => Promise<void>,
  restoreVerifier: (item: PlanQueueItem) => Promise<void>,
  reason = 'Paused',
  /** After the writers stop and before the checkpoint: a job on another computer takes its changes back here. */
  beforeCheckpoint?: (item: PlanQueueItem) => Promise<PlanQueueItem>,
): Promise<void> {
  if (!['preparing', 'working', 'fixing', 'verifying', 'awaiting-slot', 'queued'].includes(item.state)) return;
  if (item.state === 'queued' && !item.branchName && !item.worktreePath
    && !item.workerInstanceId && !item.verifierInstanceId) return;
  const verifying = item.state === 'verifying';
  const original = item;
  // Read when needed, not up front: the pause checkpoint below can move more planning files, and
  // the resumed worker is told where they went, as the normal fix path does.
  const pendingInstructionNow = async (): Promise<string | null> => original.pendingInstruction
    ?? (original.verdict?.verdict === 'FAIL'
      ? await workSourceFor(original.sourceKind).workerPrompts.fix(host.getRun(original.runId), original, original.round, host.getRun(original.runId).config.maxRounds, original.verdict.findings,
        await describePlanningMoves(host.getRun(original.runId).workspaceCwd, original.id), await directChangesForItem(host.getRun(original.runId), original))
      : original.detail && !isHoldNote(original.detail) ? original.detail : null);
  await Promise.all([item.workerInstanceId, item.verifierInstanceId].filter((id): id is string => Boolean(id)).map(stopInstance));
  if (verifying) {
    try { await restoreVerifier(item); }
    catch (error) {
      if (!(error instanceof InvalidQueueCheckoutError)) throw error;
      parkAfterVerifierRestoreFailure(host, { ...item, pendingInstruction: await pendingInstructionNow() }, error, reason); return;
    }
  }
  // A half-removed folder has nothing to checkpoint; its work is on the branch.
  else if (item.worktreePath && await hasCheckout(item.worktreePath)) {
    try { item = await host.worktrees.checkpoint(beforeCheckpoint ? await beforeCheckpoint(item) : item, 'paused'); }
    catch (error) {
      if (error instanceof PlanQueueCheckoutOwnershipError) {
        // Writers are stopped and the checkpoint made no Git writes. Keep the
        // refused checkout exactly as it is, without retrying parking cleanup.
        host.transition(item, 'parked', {
          heldAt: null, pendingInstruction: await pendingInstructionNow(), workerInstanceId: null, verifierInstanceId: null,
          question: null, parkReason: 'worktree-error', detail: error.message,
        });
        return;
      }
      if (!(error instanceof UnresolvedMergeError)) throw error;
    }
  }
  const patch = {
    heldAt: item.heldAt ?? Date.now(), pendingInstruction: await pendingInstructionNow(),
    // James's pause keeps any note that is not an earlier hold's. A hold the queue makes (usage, an account, a ticket) is why
    // the job waits, so its reason replaces every note: the page reads the wait and its next try from it.
    workerInstanceId: null, verifierInstanceId: null, question: null,
    detail: reason === 'Paused' && item.detail && !isHoldNote(item.detail) ? item.detail : reason,
  };
  const state = verifying || item.state === 'awaiting-slot' ? 'awaiting-slot' : 'queued';
  if (item.state === state) host.save({ ...item, ...patch });
  else host.transition(item, state, patch);
}

/** Writers must already be stopped. Keep the refused checkout for inspection. */
export function parkAfterVerifierRestoreFailure(host: PlanQueueFlowHost, item: PlanQueueItem, error: unknown, context = ''): void {
  host.transition(host.getItem(item.id), 'parked', {
    heldAt: null, workerInstanceId: null, verifierInstanceId: null, question: null, parkReason: 'worktree-error',
    pendingInstruction: item.pendingInstruction,
    detail: `${context ? `${context.replace(/[.!?]$/, '')}. ` : ''}Could not restore the saved work. Review the work folder before choosing Resume. ${error instanceof Error ? error.message : String(error)}`.slice(0, 8000),
  });
  host.requestPump();
}

export async function restoreVerifierTree(item: PlanQueueItem, repoRoot: string, before?: TreeSnapshot): Promise<void> {
  if (item.verifierInstanceId?.startsWith('queue-readonly-')) return;
  if (before && item.worktreePath) await revertToSnapshot(item.worktreePath, before, repoRoot, item.branchName!);
  else await restoreCheckpointAfterVerification(item, repoRoot);
}

/**
 * Recovery baseline also works when the process lost its in-memory snapshot.
 * A missing or half-removed checkout has nothing to restore; its work is on the branch.
 */
export async function restoreCheckpointAfterVerification(item: PlanQueueItem, repoRoot: string): Promise<void> {
  if (item.verifierInstanceId?.startsWith('queue-readonly-')) return;
  if (!item.worktreePath || !item.checkpointCommit || !(await isOwnCheckout(item.worktreePath))) return;
  const provisioned = await readProvisionedPaths(item.worktreePath);
  const isProvisioned = (file: string) => provisioned.some((p) => file === p || file.startsWith(`${p}/`));
  const current = await snapshotTree(item.worktreePath);
  await revertToSnapshot(item.worktreePath, {
    head: item.checkpointCommit,
    status: current.status.filter((line) => line.startsWith('??') && isProvisioned(line.slice(3))),
  }, repoRoot, item.branchName!);
}
