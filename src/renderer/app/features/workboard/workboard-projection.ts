import type { LoopRunSummaryPayload } from '@contracts/schemas/loop';
import { presentInstanceStatus } from '../../../../shared/attention/instance-status-presentation';
import { loopStatusLabel } from '../loop/loop-formatters.util';
import { LOOP_PAUSE_LABELS } from '../../../../shared/attention/loop-pause';
import { ACCEPTED_UNCHECKED_HEADLINE, isAcceptedUnchecked } from '../../../../shared/loop/loop-end-wording';
import type { LoopStatus } from '../../../../shared/types/loop.types';
import type { InstanceStatus } from '../../core/state/instance/instance.types';
import type { Automation, AutomationRun } from '../../../../shared/types/automation.types';
import { automationRunLabel, isProviderLimitRunError, presentAutomationFailure } from '../../../../shared/copy/automation-failure-copy';
import { renderUserMessage } from '../../../../shared/copy/user-message';
import type { RepoJobRecord, RepoJobStatus } from '../../../../shared/types/repo-job.types';
import {
  automationRunStatusToPhase,
  instanceStatusToPhase,
  loopStatusToPhase,
  type WorkflowLifecyclePhase,
} from '../../../../shared/types/workflow-lifecycle.types';
import { NO_WORKSPACE_KEY, toWorkspaceId } from '../../../../shared/utils/workspace-key';
import {
  attentionLevelForAutomationRun,
  attentionLevelForInstanceStatus,
  attentionLevelForLoopStatus,
  attentionLevelForRepoJobStatus,
  isAtLeastAsUrgent,
  mostUrgentAttentionLevel,
  type AttentionLevel,
} from '../../../../shared/attention/attention-level';
import type {
  WorkboardInstanceInput,
  WorkboardItem,
  WorkboardMemoryReviewInput,
  WorkboardLane,
  WorkboardLanes,
  WorkboardProjectionInput,
  WorkboardRelation,
  WorkboardWorkspaceOption,
} from './workboard.types';
import { WORKBOARD_LANE_ORDER } from './workboard.types';

/** Terminal records stay visible for this long after their effective end time. */
export const WORKBOARD_RETENTION_WINDOW_MS = 24 * 60 * 60 * 1000;

function assertNever(value: never): never {
  throw new Error(`Unhandled Workboard status: ${String(value)}`);
}

// ---------------------------------------------------------------------------
// Source-status → attention-lane policy. WS-C2: the actual urgency ranking
// now lives in ONE place, `src/shared/attention/attention-level.ts` (shared
// by Workboard, the session picker, and the mobile gateway) — these
// functions are thin per-domain projections of that shared scale onto
// Workboard's four-lane display grouping. Each keeps its historic name and
// signature so existing callers/tests are unaffected.
// ---------------------------------------------------------------------------

/** Project a shared `AttentionLevel` onto Workboard's four-lane grouping.
 *  `blocked` / `failed` / `review` all collapse into `needs-you` — Workboard
 *  shows one lane for "needs you"; the finer split stays on `attentionLevel`
 *  for act-from-the-card and snoozing. */
export function attentionLevelToLane(level: AttentionLevel): WorkboardLane {
  switch (level) {
    case 'blocked':
    case 'failed':
    case 'review':
      return 'needs-you';
    case 'waiting':
      return 'waiting';
    case 'working':
      return 'working';
    case 'idle':
      return 'done';
    default:
      return assertNever(level);
  }
}

/** Instance status → lane (spec §4.2). */
export function instanceStatusToLane(status: InstanceStatus): WorkboardLane {
  return attentionLevelToLane(attentionLevelForInstanceStatus(status));
}

/** Loop status → lane (spec §4.2). `provider-limit` splits on `endedAt`:
 *  a null end is an active/resumable wait, a set end is a terminal attention. */
export function loopStatusToLane(status: LoopStatus, endedAt: number | null): WorkboardLane {
  return attentionLevelToLane(attentionLevelForLoopStatus(status, endedAt));
}

/** Automation run → lane (spec §4.2). */
export function automationRunToLane(run: Pick<AutomationRun, 'status' | 'error'>): WorkboardLane {
  return attentionLevelToLane(attentionLevelForAutomationRun(run));
}

/** Repository-job status → lane (spec §4.2). */
export function repoJobStatusToLane(status: RepoJobStatus): WorkboardLane {
  return attentionLevelToLane(attentionLevelForRepoJobStatus(status));
}

/**
 * WS-C2 snooze hand-raise predicate: true when an item should automatically
 * un-snooze, given its level now and the level it held when it was snoozed.
 *
 * LT-481: this was previously keyed on `current` alone and returned true for
 * anything that was not `working`/`waiting`. Every card in the Needs You lane
 * is `blocked`/`failed`/`review` by construction, so snoozing one cleared its
 * own snooze within a refresh tick — the button appeared to do nothing. The
 * baseline makes "raises its hand" mean an actual rise, not merely being
 * loud in the first place.
 *
 * A snooze clears when either:
 *  - the item finished (`idle`) — completion is always worth surfacing, even
 *    though `idle` is the *least* urgent rank; or
 *  - the item is at a "loud" level (not `working`/`waiting`) that is strictly
 *    more urgent than the level it held at snooze time.
 *
 * It survives `working`/`waiting` churn (including `working` → `waiting`,
 * which is a rank *rise* but carries no new demand on the user) and survives
 * staying at, or dropping below, its snooze-time urgency.
 *
 * A `blocked` item is never snoozed in the first place (`NeedsYouStore.snooze`):
 * nothing ranks above it, so its snooze could never end by itself.
 */
export function snoozeClearedByAttention(
  current: AttentionLevel,
  baseline: AttentionLevel,
): boolean {
  if (current === 'idle') return true;
  const quiet = current === 'working' || current === 'waiting';
  if (quiet) return false;
  return isAtLeastAsUrgent(current, baseline) && current !== baseline;
}

/** Repository jobs are not in the shared lifecycle module; project them here. */
export function repoJobStatusToPhase(status: RepoJobStatus): WorkflowLifecyclePhase {
  switch (status) {
    case 'queued':
      return 'pending';
    case 'running':
      return 'running';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    default:
      return assertNever(status);
  }
}

function isTerminalPhase(phase: WorkflowLifecyclePhase): boolean {
  return phase === 'completed' || phase === 'failed' || phase === 'cancelled';
}

// ---------------------------------------------------------------------------
// Memory reviews (part 7j): a pending review is a "Needs you" item at once.
// ---------------------------------------------------------------------------

function attentionLevelForMemoryReviewStatus(
  status: WorkboardMemoryReviewInput['status'],
): AttentionLevel {
  // A pending proposal is a human-decision review item; a decided one is idle.
  return status === 'pending' ? 'review' : 'idle';
}

/** Memory-review status → lane (part 7j). */
export function memoryReviewStatusToLane(status: WorkboardMemoryReviewInput['status']): WorkboardLane {
  return attentionLevelToLane(attentionLevelForMemoryReviewStatus(status));
}

function memoryReviewToCandidate(review: WorkboardMemoryReviewInput): Candidate {
  const terminal = review.status !== 'pending';
  return {
    relation: {
      kind: 'memory-review',
      id: review.id,
      rawStatus: review.status,
      phase: terminal ? 'completed' : 'pending',
      lane: memoryReviewStatusToLane(review.status),
      attentionLevel: attentionLevelForMemoryReviewStatus(review.status),
      updatedAt: review.decidedAt ?? review.createdAt,
      terminal,
    },
    title: review.title,
    workingDirectory: '',
  };
}

// ---------------------------------------------------------------------------
// Lane urgency (needs-you > working > waiting > done)
// ---------------------------------------------------------------------------

const LANE_URGENCY: Record<WorkboardLane, number> = {
  'needs-you': 0,
  working: 1,
  waiting: 2,
  done: 3,
};

/** The most urgent lane across a set of relations (needs-you wins). */
export function mostUrgentLane(lanes: readonly WorkboardLane[]): WorkboardLane {
  return lanes.reduce((best, lane) => (LANE_URGENCY[lane] < LANE_URGENCY[best] ? lane : best), 'done');
}

// ---------------------------------------------------------------------------
// Presentation helpers (also cover behavior migrated from the Fleet dashboard)
// ---------------------------------------------------------------------------

/** Compact relative time. `now` is injected so callers stay deterministic. */
export function relativeTime(ts: number, now: number): string {
  const diffSec = Math.floor((now - ts) / 1000);
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

/** Final path segment, tolerant of trailing separators and either slash style. */
export function basename(path: string): string {
  if (!path) return '';
  const trimmed = path.replace(/[/\\]+$/, '');
  const sep = trimmed.lastIndexOf('/') >= 0 ? '/' : '\\';
  const parts = trimmed.split(sep);
  return parts[parts.length - 1] ?? trimmed;
}

/** Humanize a raw source status for display while the raw value stays on the
 *  relation. `completed-needs-review` → `Completed needs review`, etc. */
export function statusLabel(rawStatus: string): string {
  const words = rawStatus.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function firstLine(text: string, maxChars = 120): string {
  const line = (text.split('\n')[0] ?? '').trim();
  return line.length > maxChars ? `${line.slice(0, maxChars - 1).trimEnd()}…` : line;
}

// ---------------------------------------------------------------------------
// Candidate mappers (one per domain)
// ---------------------------------------------------------------------------

interface Candidate {
  relation: WorkboardRelation;
  statusLabel?: string;
  title: string;
  workingDirectory: string;
  detail?: string;
  progress?: number;
  errorText?: string;
  outputSummary?: string;
  /** Backing instance id for transcript selection, when the record has one. */
  backingInstanceId?: string;
}

/** A session with a permission prompt open reads as waiting for permission, even while its turn is still running. */
export function instanceAttentionStatus(inst: Pick<WorkboardInstanceInput, 'status' | 'pendingApprovalCount'>): InstanceStatus {
  return (inst.pendingApprovalCount ?? 0) > 0 && attentionLevelForInstanceStatus(inst.status) !== 'blocked' ? 'waiting_for_permission' : inst.status;
}

function instanceToCandidate(inst: WorkboardInstanceInput): Candidate {
  const phase = instanceStatusToPhase(inst.status);
  const attention = (inst.pendingApprovalCount ?? 0) > 0 ? 'blocked' : attentionLevelForInstanceStatus(inst.status);
  return {
    relation: {
      kind: 'instance',
      id: inst.id,
      rawStatus: inst.status,
      phase,
      lane: attentionLevelToLane(attention),
      attentionLevel: attention,
      updatedAt: inst.lastActivity,
      terminal: isTerminalPhase(phase),
    },
    statusLabel: presentInstanceStatus(instanceAttentionStatus(inst)).label,
    title: inst.displayName,
    workingDirectory: inst.workingDirectory,
    detail: inst.currentActivity,
    backingInstanceId: inst.id,
  };
}

function loopToCandidate(loop: LoopRunSummaryPayload, pauses: WorkboardProjectionInput['pausedForYou']): Candidate {
  const reason = loop.status === 'paused' ? pauses?.get(loop.id) : undefined;
  // The person already signed it off, so it is done rather than waiting for them.
  const status = isAcceptedUnchecked(loop) ? 'completed' : loop.status;
  return {
    relation: {
      kind: 'loop-run',
      id: loop.id,
      rawStatus: loop.status,
      phase: loopStatusToPhase(loop.status),
      lane: reason ? 'needs-you' : loopStatusToLane(status, loop.endedAt),
      attentionLevel: reason ? 'blocked' : attentionLevelForLoopStatus(status, loop.endedAt),
      updatedAt: loop.endedAt ?? loop.startedAt,
      // A loop is terminal exactly when it has an end time — this correctly
      // treats a resumable `provider-limit` (endedAt null) as still live and a
      // terminal `provider-limit` (endedAt set) as within the retention window.
      terminal: loop.endedAt !== null,
    },
    statusLabel: reason ? LOOP_PAUSE_LABELS[reason] : isAcceptedUnchecked(loop) ? ACCEPTED_UNCHECKED_HEADLINE : loopStatusLabel(loop.status),
    title: firstLine(loop.initialPrompt) || 'Loop run',
    workingDirectory: loop.workspaceCwd,
    detail: loop.totalIterations > 0 ? `Round ${loop.totalIterations}` : undefined,
    // A loop's chatId identifies its owning conversation/instance.
    backingInstanceId: loop.chatId,
  };
}

function automationRunToCandidate(run: AutomationRun, automation: Automation | undefined): Candidate {
  const phase = automationRunStatusToPhase(run.status);
  const workingDirectory =
    run.configSnapshot?.action.workingDirectory ?? automation?.action.workingDirectory ?? '';
  const limitStopped = run.status === 'failed' && isProviderLimitRunError(run.error);
  return {
    relation: {
      kind: 'automation-run',
      id: run.id,
      rawStatus: run.status,
      phase,
      lane: automationRunToLane(run),
      attentionLevel: attentionLevelForAutomationRun(run),
      updatedAt: run.finishedAt ?? run.startedAt ?? run.updatedAt ?? run.createdAt,
      terminal: isTerminalPhase(phase),
    },
    ...(limitStopped ? { statusLabel: automationRunLabel(run) } : {}),
    title: run.configSnapshot?.name ?? automation?.name ?? 'Automation run',
    workingDirectory,
    errorText: limitStopped && run.error ? renderUserMessage(presentAutomationFailure(run.error)) : run.error ?? undefined,
    outputSummary: run.outputSummary ?? undefined,
    backingInstanceId: run.instanceId ?? undefined,
  };
}

function repoJobToCandidate(job: RepoJobRecord): Candidate {
  const phase = repoJobStatusToPhase(job.status);
  return {
    relation: {
      kind: 'repo-job',
      id: job.id,
      rawStatus: job.status,
      phase,
      lane: repoJobStatusToLane(job.status),
      attentionLevel: attentionLevelForRepoJobStatus(job.status),
      updatedAt: job.completedAt ?? job.startedAt ?? job.createdAt,
      terminal: isTerminalPhase(phase),
    },
    title: job.title ?? job.name,
    workingDirectory: job.workingDirectory,
    detail: job.progressMessage ?? undefined,
    progress: job.progress,
    errorText: job.error ?? undefined,
    outputSummary: job.result?.summary ?? undefined,
    backingInstanceId: job.instanceId ?? job.result?.instanceId ?? undefined,
  };
}

// ---------------------------------------------------------------------------
// Correlation
// ---------------------------------------------------------------------------

/**
 * Build one correlated `WorkboardItem` from a primary candidate and its already
 * resolved related relations. Lane = most urgent across all relations; the
 * update time is the newest relation time. Linkage IDs are collected across all
 * relations plus an explicit backing instance id for transcript selection.
 */
function buildItem(
  primary: Candidate,
  relatedRelations: readonly WorkboardRelation[],
  knownInstanceIds: ReadonlySet<string>,
): WorkboardItem {
  const relations = [primary.relation, ...relatedRelations];
  const lane = mostUrgentLane(relations.map((r) => r.lane));
  const attentionLevel = mostUrgentAttentionLevel(relations.map((r) => r.attentionLevel));
  const updatedAt = relations.reduce((max, r) => Math.max(max, r.updatedAt), 0);

  const item: WorkboardItem = {
    id: `${primary.relation.kind}:${primary.relation.id}`,
    primary: primary.relation,
    relations,
    lane,
    attentionLevel,
    title: primary.title,
    workspaceId: toWorkspaceId(primary.workingDirectory),
    workingDirectory: primary.workingDirectory,
    statusLabel: primary.statusLabel ?? statusLabel(primary.relation.rawStatus),
    detail: primary.detail,
    progress: primary.progress,
    errorText: primary.errorText,
    outputSummary: primary.outputSummary,
    updatedAt,
  };

  // Only treat the item as instance-linked when a real instance with that id
  // exists — a terminal loop whose instance is gone must not carry a dangling
  // instanceId (it would move `InstanceStore` selection to nothing on click).
  if (primary.backingInstanceId && knownInstanceIds.has(primary.backingInstanceId)) {
    item.instanceId = primary.backingInstanceId;
  }
  for (const relation of relations) {
    switch (relation.kind) {
      case 'instance':
        item.instanceId ??= relation.id;
        break;
      case 'loop-run':
        item.loopRunId ??= relation.id;
        break;
      case 'automation-run':
        item.automationRunId ??= relation.id;
        break;
      case 'repo-job':
        item.repoJobId ??= relation.id;
        break;
      case 'memory-review':
        item.memoryReviewId ??= relation.id;
        break;
      default:
        return assertNever(relation.kind);
    }
  }
  return item;
}

/** Deterministic tie-break so correlation output never depends on input order. */
function byIdAsc(a: { relation: WorkboardRelation }, b: { relation: WorkboardRelation }): number {
  return a.relation.id < b.relation.id ? -1 : a.relation.id > b.relation.id ? 1 : 0;
}

/**
 * Correlate every source record into `WorkboardItem`s using EXPLICIT IDs only.
 * Primary-source precedence: repo job > automation run > loop run > standalone
 * instance. A higher-precedence record consumes its linked lower records so they
 * do not also appear standalone. Records are never merged by title, path, time,
 * or prompt similarity.
 */
export function correlateWorkboard(input: Omit<WorkboardProjectionInput, 'now'>): WorkboardItem[] {
  const instances = new Map<string, Candidate>();
  for (const inst of input.instances) instances.set(inst.id, instanceToCandidate(inst));
  const knownInstanceIds = new Set(instances.keys());
  const loops = new Map<string, Candidate>();
  for (const loop of input.loopRuns) loops.set(loop.id, loopToCandidate(loop, input.pausedForYou));
  const automationsById = new Map(input.automations.map((a) => [a.id, a]));

  const consumedInstances = new Set<string>();
  const consumedLoops = new Set<string>();
  const items: WorkboardItem[] = [];

  const takeInstance = (instanceId: string | undefined): WorkboardRelation | undefined => {
    if (!instanceId) return undefined;
    const candidate = instances.get(instanceId);
    if (!candidate || consumedInstances.has(instanceId)) return undefined;
    consumedInstances.add(instanceId);
    return candidate.relation;
  };
  const takeLoop = (loopRunId: string | null | undefined): Candidate | undefined => {
    if (!loopRunId) return undefined;
    const candidate = loops.get(loopRunId);
    if (!candidate || consumedLoops.has(loopRunId)) return undefined;
    consumedLoops.add(loopRunId);
    return candidate;
  };

  // Tier 1 — repository jobs (highest precedence).
  const repoJobCandidates = input.repoJobs.map(repoJobToCandidate).sort(byIdAsc);
  for (const candidate of repoJobCandidates) {
    const related: WorkboardRelation[] = [];
    const instanceRelation = takeInstance(candidate.backingInstanceId);
    if (instanceRelation) related.push(instanceRelation);
    items.push(buildItem(candidate, related, knownInstanceIds));
  }

  // Tier 1b — memory reviews (part 7j). Standalone items: a pending review
  // must show in Needs You the moment it exists, and it consumes nothing.
  const memoryReviewCandidates = input.memoryReviews.map(memoryReviewToCandidate).sort(byIdAsc);
  for (const candidate of memoryReviewCandidates) {
    items.push(buildItem(candidate, [], knownInstanceIds));
  }

  // Tier 2 — automation runs. Consume linked loop + instance.
  const automationCandidates = input.automationRuns
    .map((run) => {
      const automation = automationsById.get(run.automationId);
      return { run, automation, candidate: automationRunToCandidate(run, automation) };
    })
    .sort((a, b) => byIdAsc(a.candidate, b.candidate));
  for (const { run, automation, candidate } of automationCandidates) {
    const related: WorkboardRelation[] = [];
    const loopCandidate = takeLoop(run.loopRunId);
    if (loopCandidate) related.push(loopCandidate.relation);
    // Prefer the run's explicit instance link, else the consumed loop's chat.
    const instanceRelation =
      takeInstance(run.instanceId ?? undefined) ?? takeInstance(loopCandidate?.backingInstanceId);
    if (instanceRelation) related.push(instanceRelation);
    if (!candidate.backingInstanceId && loopCandidate?.backingInstanceId) {
      candidate.backingInstanceId = loopCandidate.backingInstanceId;
    }
    const item = buildItem(candidate, related, knownInstanceIds);
    // Only link to jobs listed in Automations. Harness's resume timers belong to their sessions.
    if (automation && !automation.action.systemAction) item.automationId = automation.id;
    items.push(item);
  }

  // Tier 3 — loop runs not already consumed. Newest consumes the shared instance.
  const loopCandidates = [...loops.entries()]
    .filter(([id]) => !consumedLoops.has(id))
    .map(([, candidate]) => candidate)
    .sort((a, b) => b.relation.updatedAt - a.relation.updatedAt || byIdAsc(a, b));
  for (const candidate of loopCandidates) {
    if (consumedLoops.has(candidate.relation.id)) continue;
    consumedLoops.add(candidate.relation.id);
    const related: WorkboardRelation[] = [];
    const instanceRelation = takeInstance(candidate.backingInstanceId);
    if (instanceRelation) related.push(instanceRelation);
    items.push(buildItem(candidate, related, knownInstanceIds));
  }

  // Tier 4 — standalone instances not consumed above.
  const standaloneInstances = [...instances.values()]
    .filter((candidate) => !consumedInstances.has(candidate.relation.id))
    .sort(byIdAsc);
  for (const candidate of standaloneInstances) {
    items.push(buildItem(candidate, [], knownInstanceIds));
  }

  return items;
}

// ---------------------------------------------------------------------------
// Retention
// ---------------------------------------------------------------------------

/** Keep live/resumable items always; keep terminal items within the 24h window. */
function withinRetention(item: WorkboardItem, now: number): boolean {
  const isLive = item.relations.some((relation) => !relation.terminal);
  if (isLive) return true;
  return now - item.updatedAt <= WORKBOARD_RETENTION_WINDOW_MS;
}

// ---------------------------------------------------------------------------
// Public projection
// ---------------------------------------------------------------------------

/**
 * Pure projection: correlate every source record into items, then drop terminal
 * items whose effective end time is beyond the 24-hour retention window. Live or
 * resumable items are always retained regardless of age.
 */
export function projectWorkboard(input: WorkboardProjectionInput): WorkboardItem[] {
  return retainWorkboardItems(correlateWorkboard(input), input.now);
}

/** Apply the moving retention window without rebuilding unchanged source relations. */
export function retainWorkboardItems(items: readonly WorkboardItem[], now: number): WorkboardItem[] {
  return items.filter((item) => withinRetention(item, now));
}

/**
 * Group items into the four lanes with deterministic per-lane ordering:
 *  - Needs You / Working / Done: newest update first;
 *  - Waiting: oldest wait first.
 */
export function buildWorkboardLanes(items: readonly WorkboardItem[]): WorkboardLanes {
  const lanes: WorkboardLanes = { 'needs-you': [], working: [], waiting: [], done: [] };
  for (const item of items) lanes[item.lane].push(item);
  for (const lane of WORKBOARD_LANE_ORDER) {
    const ascending = lane === 'waiting';
    lanes[lane].sort((a, b) => {
      const delta = ascending ? a.updatedAt - b.updatedAt : b.updatedAt - a.updatedAt;
      if (delta !== 0) return delta;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  }
  return lanes;
}

/** Derive deduplicated, sorted workspace options from the visible items. */
export function deriveWorkspaceOptions(items: readonly WorkboardItem[]): WorkboardWorkspaceOption[] {
  const byId = new Map<string, WorkboardWorkspaceOption>();
  for (const item of items) {
    const id = item.workspaceId;
    if (byId.has(id)) {
      // Prefer a concrete path over a blank one if we see the same id twice.
      const existing = byId.get(id)!;
      if (!existing.workingDirectory && item.workingDirectory) {
        byId.set(id, workspaceOption(id, item.workingDirectory));
      }
      continue;
    }
    byId.set(id, workspaceOption(id, item.workingDirectory));
  }
  return [...byId.values()].sort((a, b) => {
    const byLabel = a.label.localeCompare(b.label);
    return byLabel !== 0 ? byLabel : a.workingDirectory.localeCompare(b.workingDirectory);
  });
}

function workspaceOption(id: string, workingDirectory: string): WorkboardWorkspaceOption {
  const label = id === NO_WORKSPACE_KEY ? 'No workspace' : basename(workingDirectory) || workingDirectory;
  return { id, label, workingDirectory };
}

/** Filter items to a workspace id, or return all when the sentinel `'all'` is used. */
export function filterItemsByWorkspace(
  items: readonly WorkboardItem[],
  workspaceId: string | 'all',
): WorkboardItem[] {
  if (workspaceId === 'all') return [...items];
  return items.filter((item) => item.workspaceId === workspaceId);
}
