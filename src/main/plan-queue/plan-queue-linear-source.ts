/**
 * The Linear work source: a `tickets` run's items are Linear tickets, and an item's source reference is
 * `linear:<Linear issue id>`.
 *
 * It answers the whole `QueueWorkSource` port. What a ticket is called comes from the ticket table (the identifier and
 * the title James approved); Linear is read only by `discover`, which builds the preview list in code from fixed fields
 * (`linear/linear-discovery.ts`), and by the check before each session (`plan-queue-ticket-guard.ts`), which compares
 * the ticket with what James approved and never feeds a prompt. A ticket has no documents, so there is nothing to close, no
 * parked note to write (Linear comments are the write-back step's), and every document question answers "none".
 *
 * Importing the Linear folder is allowed for this file and listed on purpose in `linear-not-agent-reachable.spec.ts`:
 * the work source runs inside the app for the queue, and nothing that an agent can call reaches it by that route.
 */
import type { PlanQueueSourceKind } from '@contracts/schemas/plan-queue';
import { getLinearConnectionService } from './linear/linear-connection-singleton';
import type { DiscoveryResult } from './linear/linear-discovery';
import {
  LINEAR_DISCOVERY_CALL_LIMIT,
  readDiscoveryForFolder,
  type LinearTicketReaderDependencies,
} from './linear/linear-ticket-reader';
import { realLinearTicketReaderDependencies } from './linear/linear-ticket-reader-singleton';
import { readLiveTicket } from './linear/linear-ticket-live-read';
import { LinearCallCounter } from './linear/linear-tickets';
import { getPlanQueueLinearTicketStore } from './plan-queue-linear-ticket-store-singleton';
import type { LinearTicketNames, OpenTicketAskKind } from './plan-queue-linear-ticket-store';
import { buildStepUpInstruction } from './plan-queue-prompts';
import { createTicketGuard, type LiveTicketRead, type TicketGuard } from './plan-queue-ticket-guard';
import { PlanQueueTicketHeld } from './plan-queue-ticket-ask';
import { getTicketRetention, type TicketRetention } from './plan-queue-ticket-retention';
import { buildTicketBrief } from './plan-queue-ticket-brief';
import {
  buildTicketCheckerPrompt, buildTicketFixPrompt, buildTicketResumePrompt, buildTicketStepUpPrompt, buildTicketWorkerPrompt,
} from './plan-queue-ticket-prompts';
import {
  approvedTicketOf, ticketContentHash, ticketPin, ticketPromptContext, ticketReviewFingerprint, type TicketRoundDeps,
} from './plan-queue-ticket-round';
import type { PlanQueueItem } from './plan-queue.types';
import type { QueueWorkerPrompts, QueueWorkSource, WorkCandidate, WorkerPromptBase, WorkItemRef } from './plan-queue-work-source';

export const LINEAR_REF_PREFIX = 'linear:';

/** The most characters of a title in a session name. */
const DISPLAY_TITLE_CHARS = 100;
/** A title reduced to letters, digits and hyphens is cut to this many characters for a branch and for a commit subject. */
const BRANCH_TITLE_CHARS = 40;
const COMMIT_TITLE_CHARS = 60;
/** A brief longer than this would make a session compact over and over, as a plan of this size does (`isLargeQueueDocument`). */
const LARGE_BRIEF_CHARS = 100_000;

export interface LinearWorkSourceDependencies {
  /** The preview rows for a folder. Throws `LinearDiscoveryFailure` and returns nothing when it cannot. */
  discover(folder: string): Promise<DiscoveryResult>;
  /** Why Linear work may not start now (the connection's own sentence), or null. */
  connectionReason(): string | null;
  connectionNeedsJames(): boolean;
  /** What a ticket is called, by its Linear id. */
  namesFor(linearId: string): LinearTicketNames | undefined;
  /** The ticket table, which every worker turn and check is built from. Nothing a round does reads Linear. */
  ticketRound: TicketRoundDeps;
  /** The check before every session, and what holds a job the pump must not start. */
  ticketGuard: TicketGuard;
  /** How long ticket text is kept; a Resume names its job here. */
  retention: Pick<TicketRetention, 'holdForResume'>;
}

/** Letters, digits and hyphens only, cut to `max` characters with no hyphen at either end. */
export function reduceTitle(title: string, max: number): string {
  return title.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+/, '').slice(0, max).replace(/-+$/, '');
}

export function linearIdOfRef(sourceRef: string): string {
  return sourceRef.startsWith(LINEAR_REF_PREFIX) ? sourceRef.slice(LINEAR_REF_PREFIX.length) : sourceRef;
}

export function createLinearWorkSource(deps: LinearWorkSourceDependencies): QueueWorkSource {
  /** The identifier and approved title for an item; before its ticket row exists, only the reduced reference. */
  const names = (item: WorkItemRef): { identifier: string; title: string } => {
    const id = linearIdOfRef(item.sourceRef);
    const found = deps.namesFor(id);
    return found ? { identifier: found.identifier, title: found.approvedTitle } : { identifier: reduceTitle(id, BRANCH_TITLE_CHARS), title: '' };
  };
  const displayName = (item: WorkItemRef): string => {
    const { identifier, title } = names(item);
    const shown = title.replace(/\s+/g, ' ').trim().slice(0, DISPLAY_TITLE_CHARS);
    return shown ? `${identifier} ${shown}` : identifier;
  };

  const context = (item: PlanQueueItem, repoRoot: string, worktreePath: string | null) => ticketPromptContext(deps.ticketRound, { item, repoRoot, worktreePath });
  const workerContext = async (base: WorkerPromptBase) => ({ ...await context(base.item, base.repoRoot, base.worktreePath || null), reviewAdvice: base.reviewAdvice });
  const workerPrompts: QueueWorkerPrompts = {
    first: async base => buildTicketWorkerPrompt(await workerContext(base)),
    resume: async (base, reason) => buildTicketResumePrompt(await workerContext(base), reason),
    stepUp: async (base, failedRounds, findings) => buildTicketStepUpPrompt(await workerContext(base), failedRounds, findings),
    // A ticket has no planning files to move, so the note is not used.
    fix: async (run, item, round, maxRounds, findings) => buildTicketFixPrompt(await context(item, run.workspaceCwd, item.worktreePath), round, maxRounds, findings),
  };

  return {
    kind: 'linear' satisfies PlanQueueSourceKind,

    async discover(repoRoot) {
      const { rows } = await deps.discover(repoRoot);
      return rows.filter((row) => row.canTick).map((row): WorkCandidate => ({ ref: `${LINEAR_REF_PREFIX}${row.id}`, readiness: 'candidate', reason: null }));
    },
    // A reference is not a path: whatever the triage agent reported is the reference.
    resolveRef: (_run, reported) => reported,
    awaitsPlan: () => false,
    stepJobs: () => null,
    leftOutNote: () => null,
    rememberedOutcome: () => ({ kind: 'none', detail: '' }),
    reconcileWaiting: async () => undefined,
    missingNote: async () => null,
    // The connection's own sentence: fixed words, so a run's reason can carry it. This is the caller pq-e1 built it for.
    reasonToHold: () => deps.connectionReason(),
    holdNeedsJames: () => deps.connectionNeedsJames(),
    itemHold: (item, runItems) => deps.ticketGuard.itemHold(item, runItems),
    assertReadyForSession: (item, run) => deps.ticketGuard.check(item, run),
    async beginResume(item, run) {
      const release = deps.retention.holdForResume(item.id);
      // A ticket whose text was cleared cannot build a brief: it is read again and James is asked, which the check does.
      if (deps.ticketRound.record(item.id)?.approvedText !== null) return release;
      try {
        await deps.ticketGuard.check(item, run);
      } catch (error) {
        // A question is now open and holds the job once it is back in the queue. Anything else leaves the job set aside.
        if (error instanceof PlanQueueTicketHeld && error.askKind !== null) return release;
        release();
        throw error instanceof PlanQueueTicketHeld ? new Error(`${error.identifier} could not be read in Linear, so it was not resumed. Try Resume again soon.`) : error;
      }
      return release;
    },

    // What the checker reviews, and what counts as progress, is the text James approved.
    reviewFingerprint: async item => ticketReviewFingerprint(deps.ticketRound, item.id),
    contentHash: async item => ticketContentHash(deps.ticketRound, item.id),
    readPin: async (item, recordedAt) => ticketPin(deps.ticketRound, item.id, recordedAt),
    isLarge: (item) => {
      const ticket = approvedTicketOf(deps.ticketRound, item.id);
      return ticket !== undefined && buildTicketBrief(ticket).length > LARGE_BRIEF_CHARS;
    },
    trimAtCheckpoint: async () => undefined,
    workerPrompts,
    stepUpInstruction: (failedRounds, findings) => buildStepUpInstruction(failedRounds, findings, 'ticket'),
    async checkerPrompt({ run, item, baseBranch, receipts, diffStat, earlierRounds, reviewAdvice }) {
      const ctx = await context(item, run.workspaceCwd, item.worktreePath);
      // The checker did not start before the change: only a worker is told the ticket changed since it started.
      return buildTicketCheckerPrompt({ ...ctx, changedSinceStart: false, baseBranch, gates: run.config.verifierGates, receipts, earlierRounds, diffStat, reviewAdvice });
    },

    // A ticket has no steps and no plan to mark.
    landingProblem: async () => null,
    noteOpenLanding: async () => [],
    // The identifier only: the Set aside agent is a session, and ticket text goes only where James has approved it.
    setAsideView: async (item) => ({ document: names(item).identifier, documentState: 'open' }),
    rowTitle: displayName,

    appendParkNote: async () => null,
    removeParkNote: async () => undefined,

    // The same check as before a session: a change found at landing holds the landing and asks James.
    assertUnchangedSince: (item, _reviewed, run) => deps.ticketGuard.check(item, run),
    prepareClose: async () => ({ mode: 'commit', documents: [] }),
    finishClose: async () => [],

    overlapResolver: () => ({ prepare: async () => ({ ok: true, finish: async () => [], undo: async () => undefined }) }),
    resolveSyncConflict: async () => false,
    rootEditWouldMerge: async () => false,
    recoverLandingMerge: async () => ({ ok: true, mergedPaths: [] }),
    recoverInterruptedMerges: async () => undefined,

    displayName,
    branchSlug: (item) => {
      const { identifier, title } = names(item);
      const reduced = reduceTitle(title, BRANCH_TITLE_CHARS);
      return reduced ? `${identifier}-${reduced}` : identifier;
    },
    fullName: displayName,
    checkpointTrailer: (item) => `Ticket: ${names(item).identifier}`,
    commitSubject: (item) => {
      const { identifier, title } = names(item);
      const reduced = reduceTitle(title, COMMIT_TITLE_CHARS);
      return `Ticket: ${identifier}${reduced ? ` ${reduced}` : ''}`;
    },
  };
}

/** Tests stand in for Linear's answer here; a test that sets it must clear it again. */
let readForTesting: ((identifier: string) => Promise<LiveTicketRead>) | null = null;
export function _setLinearTicketReadForTesting(read: ((identifier: string) => Promise<LiveTicketRead>) | null): void {
  readForTesting = read;
}

/**
 * The spare-time service's handler for a spare-time run whose ticket changed, went or lost its text (see
 * `onSpareTimeChange` in `plan-queue-ticket-guard.ts`). The service sets it when it starts and clears it when it stops.
 * Until it is set, the guard still refuses such a run and opens nothing.
 */
let spareTimeChange: ((itemId: string, kind: OpenTicketAskKind) => void) | null = null;
export function setSpareTimeChangeHandler(handler: ((itemId: string, kind: OpenTicketAskKind) => void) | null): void {
  spareTimeChange = handler;
}

function newTicketGuard(): TicketGuard {
  return createTicketGuard({
    onSpareTimeChange: (itemId, kind) => spareTimeChange?.(itemId, kind),
    table: getPlanQueueLinearTicketStore,
    read: (identifier) => (readForTesting ?? ((id) => readLiveTicket(id)))(identifier),
    connectionReason: () => getLinearConnectionService().reasonToHold(),
    noteReadFailure: () => getLinearConnectionService().noteCallFailure(),
    now: Date.now,
  });
}
let ticketGuard = newTicketGuard();
/** A test starts with no job waiting to be tried again after an unreadable ticket. */
export function _resetLinearTicketGuardForTesting(): void {
  ticketGuard = newTicketGuard();
}

/** The source wired to the real connection, settings and ticket table. */
export const linearWorkSource: QueueWorkSource = createLinearWorkSource({
  discover: (folder) => {
    const deps: LinearTicketReaderDependencies = realLinearTicketReaderDependencies();
    return readDiscoveryForFolder(folder, new LinearCallCounter(LINEAR_DISCOVERY_CALL_LIMIT), deps);
  },
  connectionReason: () => getLinearConnectionService().reasonToHold(),
  connectionNeedsJames: () => getLinearConnectionService().needsJames(),
  namesFor: (linearId) => getPlanQueueLinearTicketStore()?.findNames(linearId),
  ticketRound: { record: (itemId) => getPlanQueueLinearTicketStore()?.get(itemId) },
  ticketGuard: { check: (item, run) => ticketGuard.check(item, run), itemHold: (item, runItems) => ticketGuard.itemHold(item, runItems) },
  retention: { holdForResume: (itemId) => getTicketRetention().holdForResume(itemId) },
});
