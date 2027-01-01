/** Queue dispatch remains separate from run control and persistence. */
import type { PlanQueueLandingRetries } from './plan-queue-landing-retries';
import type { PlanQueueFlowHost } from './plan-queue-host';
import type { CheckPlacement, CheckRoom } from './plan-queue-checklist-turns';
import type { CheckWait } from './plan-queue-timings';
import type { PlanQueueDiscardedRefs } from './plan-queue-discard';
import type { PlanQueueItemFlow } from './plan-queue-item-flow';
import type { PlanQueueKeptFolders } from './plan-queue-kept-folders';
import type { PlanQueueRecoveryCopies } from './plan-queue-recovery-copies';
import type { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueTriage } from './plan-queue-triage';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import { hasProjectChecklist } from './plan-queue-gate-receipts';
import { workSourceForRun } from './plan-queue-work-sources';
import { logRunState } from './plan-queue-run-state-log';
import { stepHold } from './plan-queue-sections';
import { hasPendingLandingCleanup } from './plan-queue-item-landing';
import { releasedTicketPatch } from './plan-queue-ticket-answer';
import { isHeldForJames, isLandingWait, isTerminalItemState, itemHoldsWorkerSlot, itemHoldsWorktree, repairsFirst } from './plan-queue-state';
import { queueAdmission } from '../work-admission/queue-admission';
import { localReviewLimit } from './remote/queue-read-only-placement';
import { pathCompareKey } from '../util/path-helpers';

/** Asks where a checklist could run, whatever is running there now. */
const ANY_ROOM: CheckRoom = { hasRoom: () => true };

interface QueuePumpHost extends Pick<PlanQueueFlowHost, 'remote' | 'getRun' | 'getItem' | 'transition' | 'notifyParent' | 'resolveRunParent'> {
  store: PlanQueueStore;
  flow: Pick<PlanQueueItemFlow, 'startItem' | 'startVerification' | 'isWaitingForUsage' | 'isClaimed' | 'recheckLandingWait' | 'checklistTurns' | 'breaker' | 'finishLandingCleanup'> & Partial<Pick<PlanQueueItemFlow, 'computerPlacement' | 'hasSavedChecks' | 'nextChecks'>> & { keptFolders: Pick<PlanQueueKeptFolders, 'retryDue'>; discardedRefs: Pick<PlanQueueDiscardedRefs, 'sweepDue'>;
    recoveryCopies: Pick<PlanQueueRecoveryCopies, 'sweepDue'>;
    landingRetries: Pick<PlanQueueLandingRetries, 'retryDue'> };
  triage: Pick<PlanQueueTriage, 'isStopping' | 'maybeStart'> & Partial<Pick<PlanQueueTriage, 'hasActiveWork'>> | null;
  loadAverage(): number[];
  /** Most work folders the queue's active jobs may hold across every run; 0 means no limit. */
  queueFolderLimit(): number;
  followParent(run: PlanQueueRun): PlanQueueRun;
  isShuttingDown(): boolean;
  isControlling(id: string): boolean;
  finishRun(run: PlanQueueRun, status: 'completed'): void;
  logItemError(item: PlanQueueItem, error: unknown): void;
  announceRun(runId: string): void;
}

export async function pumpPlanQueue(host: QueuePumpHost): Promise<void> {
    const { store, loadAverage, flow } = host;
    // Oldest first, after the repairs.
    const runs = store.listActiveRuns().sort(repairsFirst);
    const initial = new Map(runs.map(run => [run.id, store.listItems(run.id)]));
    const all = [...initial.values()].flat();
    const places = host.remote?.places(all);
    const strict = host.remote?.strictPlacement();
    const [oneMinute = 0, fiveMinute = 0] = loadAverage();
    // Runs in one project folder share its largest effective check cap; each
    // run also keeps its own cap, so a smaller run is not starved by its peers.
    // Other folders have their own cap; Lightest/Light still use the machine count.
    // A checklist on another computer is counted against that computer's own limit instead, until its review starts here.
    const checkingHere = (item: PlanQueueItem): boolean => item.state === 'verifying' && !flow.checklistTurns.isElsewhere(item.id);
    const folderCaps = new Map<string, number>();
    const folderChecks = new Map<string, number>();
    for (const run of runs) {
      const folder = pathCompareKey(run.workspaceCwd);
      folderCaps.set(folder, Math.max(folderCaps.get(folder) ?? 0, queueAdmission(run.config, 0, 0).verificationSlots));
      folderChecks.set(folder, (folderChecks.get(folder) ?? 0) + initial.get(run.id)!.filter(checkingHere).length);
    }
    let verifying = all.filter((item) => item.state === 'verifying').length;
    // A fix waiting for a new computer keeps its active checkout. Resuming it consumes no second place.
    // Set-aside jobs and resting folders do not count. Resting includes a held job at
    // awaiting-slot, and a landing waiting for edits in a paused run. A held job that starts again keeps `heldAt` until
    // its session spawns, so from preparing or verifying on it counts.
    // Harness's own landing retries in ended runs are counted too, as this loop never visits those runs.
    const resting = (item: PlanQueueItem, run: PlanQueueRun): boolean =>
      item.state === 'awaiting-slot' && item.heldAt != null || run.status === 'paused' && isLandingWait(item);
    const kept = new Set(all.filter(item => item.state === 'queued' && item.worktreePath && !item.heldAt).map(item => item.id));
    let totalJobs = kept.size + runs.flatMap(run => initial.get(run.id)!.filter(item => itemHoldsWorktree(item.state) && !resting(item, run))).length
      + store.listAutomaticLandingsInEndedRuns().length;
    const folderLimit = host.queueFolderLimit();
    const folderFree = (): boolean => folderLimit <= 0 || totalJobs < folderLimit;
    store.waits.prune(new Set(all.filter(item => item.state === 'queued' || item.state === 'awaiting-slot').map(item => item.id)));
    const runChecks = new Map<string, number>();
    // The source's own reason a run may not start new work, asked once per run per pass, and only when a job could start:
    // asking can start a connection check or raise a notice. It is not the run's `holdReason`: the breaker never sees it,
    // so it starts no trial job for it and Resume cannot clear it.
    const sourceReasons = new Map<string, string | null>();
    const sourceHolds = (run: PlanQueueRun): boolean => {
      if (!sourceReasons.has(run.id)) {
        const reason = workSourceForRun(run).reasonToHold(run);
        sourceReasons.set(run.id, reason);
        // Read again: the pass may have waited since it read this run, and a pause in that time is already in the log.
        logRunState(store, host.getRun(run.id), reason != null);
      }
      return sourceReasons.get(run.id) != null;
    };
    /** This Mac's load is over the run's limit. It never holds back work that runs on another computer. */
    const overloadedFor = (run: PlanQueueRun): boolean => {
      const { maxLoadAverage } = queueAdmission(run.config, totalJobs, verifying);
      return oneMinute > maxLoadAverage || fiveMinute > maxLoadAverage;
    };
    /** Why this job's checks could not start even with a folder and a turn free: no computer or reviewer can take them. */
    const whyNowhereToCheck = (run: PlanQueueRun, item: PlanQueueItem, checklist: boolean): { why: CheckWait | null; elsewhere: boolean } => {
      // A saved result may need rerunning once the base, document and tree have been rechecked.
      // Choose the reviewer for admission, but keep the checklist limit until that check finishes.
      const review = !checklist || strict && flow.hasSavedChecks?.(item.id);
      const route = !review ? host.remote?.checkPlacement(item, run, strict ? flow.nextChecks?.(item, run) : undefined, ANY_ROOM) : undefined;
      const portableReview = strict && review && !host.remote!.mayReview(item, run) && host.remote!.mayStartReview(item, run, places);
      const elsewhere = route?.kind === 'there' || !!portableReview;
      if (route?.kind === 'wait') return { why: { routeWait: route.reason }, elsewhere };
      if (!elsewhere && overloadedFor(run)) return { why: 'computer-busy', elsewhere };
      return { why: strict && !elsewhere && !host.remote?.mayReview(item, run) ? 'other-checks' : null, elsewhere };
    };
    const whyNoCheck = (run: PlanQueueRun, item: PlanQueueItem, checklist: boolean): CheckWait | null => {
      if (sourceHolds(run) || !flow.breaker.canStart(run)) return 'run-on-hold';
      // A held job's kept folder starts counting again when its checks start.
      if (item.heldAt && !folderFree()) return 'no-free-folder';
      const folder = pathCompareKey(run.workspaceCwd);
      if ((folderChecks.get(folder) ?? 0) >= folderCaps.get(folder)!) return 'other-checks';
      const { why, elsewhere } = whyNowhereToCheck(run, item, checklist);
      if (why) return why;
      if (strict && !elsewhere && ((places?.reviews.size ?? 0) >= localReviewLimit(item, run)
        || runs.some(other => host.triage?.hasActiveWork?.(other.id)))) return 'other-checks';
      const policy = queueAdmission(run.config, totalJobs, verifying, elsewhere);
      return policy.whyNoCheck(runChecks.get(run.id) ?? 0);
    };
    /** The computer this checklist would run on now, or why none can take it yet. */
    const freeComputer = (run: PlanQueueRun, item: PlanQueueItem): CheckPlacement => {
      // Saved checks are only looked at again, which happens here.
      const route = strict && flow.hasSavedChecks?.(item.id) ? undefined
        : host.remote?.checkPlacement(item, run, strict ? flow.nextChecks?.(item, run) : undefined, flow.checklistTurns);
      if (route?.kind === 'wait' || route?.kind === 'there') return route;
      return flow.checklistTurns.hasRoom(item.id) ? route ?? { kind: 'default' } : { kind: 'wait', reason: 'Waiting for other checks to finish.', full: true };
    };
    // A pause gives up a job's place, and queued jobs would take every one that frees. So the last free place is kept for
    // a held job that needs only that and its turn. Worked out once a pass: starting its checks fills the last place.
    let heldJobWaits: boolean | undefined;
    const needsOnlyFolder = ({ id, runId }: PlanQueueItem): boolean => {
      const item = host.getItem(id);
      const run = host.getRun(runId);
      const items = initial.get(runId)!;
      if (item.state !== 'awaiting-slot' || item.heldAt == null || isHeldForJames(item) || run.status !== 'running'
        || host.isControlling(runId) || host.triage?.isStopping(runId) || items.some(hasPendingLandingCleanup)
        || sourceHolds(run) || !flow.breaker.canStart(run) || flow.isWaitingForUsage(id) || flow.isClaimed(id)
        || workSourceForRun(run).itemHold(item, items)) return false;
      const { why, elsewhere } = whyNowhereToCheck(run, item, run.config.verifierGates.length > 0);
      // A local check waits for triage in every run, and a triage session that could not be stopped waits for a person.
      if (strict && !elsewhere && runs.some(other => host.triage?.isStopping(other.id))) return false;
      // Counts of 0 leave out its turn: the workload level's own load limit still applies.
      return !why && !queueAdmission(run.config, 0, 0, elsewhere).whyNoCheck(0);
    };
    const lastPlaceKept = (): boolean => folderLimit > 0 && totalJobs === folderLimit - 1
      && (heldJobWaits ??= all.some(item => item.state === 'awaiting-slot' && item.heldAt != null && needsOnlyFolder(item)));
    const explainedRuns = new Set<string>();
    let checksBlocked = false;
    const explain = (item: PlanQueueItem, why: CheckWait): void => { if (store.waits.explain(item.id, why)) explainedRuns.add(item.runId); };
    const noCheckYet = (item: PlanQueueItem, why: CheckWait): void => {
      // A resting job has given up its place. A held run must not stop other runs.
      if (item.heldAt == null && why !== 'run-on-hold') checksBlocked = true;
      store.waits.blocked(item.id);
      explain(item, why);
    };
    const pausedChecks = new Map<string, PlanQueueItem>();
    const startCheck = (item: PlanQueueItem, run: PlanQueueRun, turn?: CheckPlacement): void => {
      flow.breaker.started(run, item.id);
      store.waits.started(item, 'check');
      verifying += 1;
      places?.reviews.add(item.id);
      if (item.heldAt) totalJobs += 1;
      if (turn?.kind !== 'there') {
        runChecks.set(run.id, (runChecks.get(run.id) ?? 0) + 1);
        const folder = pathCompareKey(run.workspaceCwd);
        folderChecks.set(folder, (folderChecks.get(folder) ?? 0) + 1);
      }
      // A shared checklist takes one turn. Each resumed member still takes a folder, synchronously with its claim.
      const resume = (member: PlanQueueItem): boolean => {
        const listed = pausedChecks.get(member.id);
        if (!listed || listed.updatedAt !== member.updatedAt || listed.heldAt !== member.heldAt || member.question
          || run.holdReason || host.isShuttingDown() || !folderFree()) return false;
        const owner = host.getRun(member.runId);
        if (owner.holdReason || !needsOnlyFolder(member)) return false;
        // The group has already found that the member may run on the leader's computer.
        if (!queueAdmission(owner.config, totalJobs, verifying, turn?.kind === 'there').canStartWorker(0)) return false;
        totalJobs += 1;
        return true;
      };
      try { void flow.startVerification(item, resume, turn).catch((error: unknown) => host.logItemError(item, error)); }
      catch (error) { host.logItemError(item, error); }
    };
    const checklists: { item: PlanQueueItem; run: PlanQueueRun; needsMac: boolean }[] = [];
    // Give connection repairs first use of the shared worker place, and finishing reviews first use of the review place.
    const ordinary: (() => void)[] = [];
    const triage: (() => void)[] = [];
    const stillRunning = (run: PlanQueueRun) => {
      if (host.isShuttingDown() || host.isControlling(run.id) || host.triage?.isStopping(run.id)) return false;
      const current = host.getRun(run.id);
      return current.status === 'running' && current.holdReason === run.holdReason;
    };
    for (const snapshot of runs) {
      await workSourceForRun(snapshot).reconcileWaiting(host, snapshot);
      await host.remote?.learnProject(snapshot);
      if (host.isShuttingDown()) return;
      if (host.isControlling(snapshot.id) || host.triage?.isStopping(snapshot.id)) continue;
      const run = host.followParent(host.getRun(snapshot.id));
      if (run.status !== 'running' && run.status !== 'paused') continue;
      host.resolveRunParent(run);
      // Before the pending-cleanup skip below, so a waiting landing is never stranded behind another item's cleanup.
      const listed = store.listItems(run.id);
      const landings = run.status === 'running' ? listed.filter(isLandingWait) : [];
      for (const waiting of landings) {
        await flow.recheckLandingWait(waiting.id).catch((error: unknown) => host.logItemError(waiting, error));
      }
      const refresh = strict && run.status === 'running' && !sourceHolds(run) && flow.breaker.canStart(run)
        && queueAdmission(run.config, totalJobs, verifying, true).canStartTriage();
      if (refresh) {
        await host.remote!.refreshProject(run);
        if (host.isShuttingDown() || host.isControlling(run.id) || host.getRun(run.id).status !== 'running') continue;
      }
      // Only an await above let another turn change the rows since we looked for waiting landings.
      const items = landings.length || refresh ? store.listItems(run.id) : listed;
      // Nothing in a paused run is waiting for a slot, so a wait after the pause is timed from then (shown and recorded).
      // Before the cleanup skip below, which would otherwise keep the old clock through the whole pause.
      if (run.status === 'paused') for (const item of items) if (item.state === 'queued' || item.state === 'awaiting-slot') store.waits.paused(item.id);
      // A job held for James to choose waits for his Resume; nothing here starts it.
      // A ticket whose text changed, or that cannot be read, is held by its own question until James answers it (the source's `itemHold`).
      const source = workSourceForRun(run);
      // A job held by a question that lost it (a shutdown between the hold and the saving of the question) gets it back here.
      // And a question that was answered but not taken off the job (a shutdown between the two) is taken off here.
      const holdOf = (item: PlanQueueItem) => {
        const itemHold = source.itemHold(item, items);
        // Read again and save with no await between, so a change made since the list was read is not written over.
        const question = itemHold?.question;
        const fresh = question || item.question?.jamesOnly ? host.getItem(item.id) : null;
        if (fresh && question && !fresh.question) { store.upsertItem({ ...fresh, question, updatedAt: Date.now() }); host.announceRun(fresh.runId); }
        else if (fresh && !question && fresh.question?.jamesOnly) { store.upsertItem({ ...fresh, ...releasedTicketPatch(fresh), updatedAt: Date.now() }); host.announceRun(fresh.runId); }
        return itemHold;
      };
      const awaitingChecks = items.filter(item => item.state === 'awaiting-slot' && !isHeldForJames(item) && !holdOf(item));
      const cleanups = items.filter(hasPendingLandingCleanup);
      if (cleanups.length) {
        // Nothing new starts until this is done, and only a pass can retry it: a run reopened with such a row would otherwise never move.
        if (run.status === 'running') for (const item of cleanups) void flow.finishLandingCleanup(item.id);
        for (const item of awaitingChecks) explain(item, run.status === 'running' ? 'tidying-up' : 'run-on-hold');
        continue;
      }
      if (run.status === 'running') {
        const policy = queueAdmission(run.config, totalJobs, verifying);
        const overloaded = overloadedFor(run);
        const startTriage = () => {
          if (strict && !stillRunning(run) || sourceHolds(run) || !flow.breaker.canStart(run)
            || !queueAdmission(run.config, totalJobs, verifying, true).canStartTriage()) return;
          const localFree = !overloaded && !places?.reviews.size && !runs.some(other => host.triage?.hasActiveWork?.(other.id))
            && queueAdmission(run.config, totalJobs, verifying).canStartTriage();
          const candidates = strict ? store.listItems(run.id).filter(item => item.state === 'discovered' && (host.remote!.mayReview(item, run)
            ? localFree : host.remote!.mayStartReview(item, run, places))) : items;
          if (strict ? candidates.length : policy.canStartTriage()) {
            if (candidates.some(item => item.state === 'discovered')) flow.breaker.started(run, null);
            host.triage?.maybeStart(run, candidates);
          }
        };
        if (!strict) startTriage();
        else if (items.some(item => item.state === 'discovered')) triage.push(startTriage);
        // A job that runs on another computer is counted against that computer's own limit, not this run's worker slots,
        // and does not wait for this Mac's spare load. It still holds a folder here (the folder limit above).
        // A waiting landing keeps its folder (counted in totalJobs and the app-wide limit) but not its worker slot.
        let inFlight = items.filter(item => strict ? places?.local.has(item.id) : itemHoldsWorkerSlot(item) && !item.remote).length;
        const startWorker = (item: PlanQueueItem, waitForChecks: boolean) => {
          // The run hold is the reason to show, so the folder note is written only when nothing else stops this job,
          // and a folder note left from before the hold started is taken off once a folder is free again.
          const runHeld = sourceHolds(run) || !flow.breaker.canStart(run);
          const ownsFolder = kept.has(item.id);
          const placeKept = lastPlaceKept();
          const room = ownsFolder || folderFree() && !placeKept && !waitForChecks;
          const activeOthers = ownsFolder ? totalJobs - 1 : totalJobs;
          const checksNote = 'Waiting for checks on existing jobs to start before opening another work folder.';
          const folderNote = waitForChecks && folderFree() && !placeKept ? checksNote
            : `Waiting for a free work folder (${placeKept ? folderLimit : totalJobs} in use)`;
          const fresh = host.getItem(item.id);
          if (fresh.state === 'queued') {
            // Starting the worker clears the note (`startItem`).
            if (!room && !runHeld && fresh.detail !== folderNote && (!fresh.detail || fresh.detail.startsWith('Waiting for '))) {
              store.upsertItem({ ...fresh, detail: folderNote, updatedAt: Date.now() }); explainedRuns.add(fresh.runId);
            } else if (room && (fresh.detail === checksNote || runHeld && fresh.detail?.startsWith('Waiting for a free work folder'))) {
              store.upsertItem({ ...fresh, detail: null, updatedAt: Date.now() }); explainedRuns.add(fresh.runId);
            }
          }
          if (!room || runHeld || !queueAdmission(run.config, activeOthers, verifying, true).canStartWorker(0)) { store.waits.blocked(item.id); return; }
          const placement = flow.computerPlacement?.(item, run, places);
          const elsewhere = placement?.kind === 'there';
          const computerWait = placement?.kind === 'wait' ? placement.reason : null;
          // This Mac's load doesn't matter to a job waiting for another computer: it shows that reason below.
          if (overloaded && !elsewhere && !computerWait) return;
          // This Mac is switched off for jobs and every computer that could take this one is busy, paused or away: hold it, with the reason.
          if (computerWait) {
            const waiting = host.getItem(item.id);
            if (waiting.state === 'queued' && waiting.detail !== computerWait && (!waiting.detail || waiting.detail.startsWith('Waiting for '))) {
              store.upsertItem({ ...waiting, detail: computerWait, updatedAt: Date.now() }); explainedRuns.add(waiting.runId);
            }
            store.waits.blocked(item.id);
            return;
          }
          if (!elsewhere && !queueAdmission(run.config, activeOthers, verifying).canStartWorker(inFlight)) { store.waits.blocked(item.id); return; }
          flow.breaker.started(run, item.id);
          store.waits.started(item, 'worker');
          if (!elsewhere) inFlight += 1;
          if (!ownsFolder) totalJobs += 1;
          void flow.startItem(item, places).catch((error: unknown) => host.logItemError(item, error));
        };
        for (const item of items.filter((candidate) => candidate.state === 'queued' && !isHeldForJames(candidate) && !flow.isWaitingForUsage(candidate.id))) {
          // Waiting for a blocker, or held by a question. A job whose blocker stopped can never start: set it aside so the run can finish.
          const itemHold = holdOf(item);
          if (itemHold?.setAside) { host.transition(item, 'parked', { heldAt: null, parkReason: 'needs-james', detail: itemHold.note }); continue; }
          if (itemHold) continue;
          // A step job waits for the step before it to land. If that one was skipped or discarded, there is nothing to build on.
          // Before `startWorker` asks for a computer: most waiting jobs are later steps (LT-1482).
          const hold = stepHold(items, item);
          if (hold?.leftOut) { host.transition(item, 'skipped', { detail: `Left out because Step ${hold.waitingFor} was ${hold.leftOut}.` }); continue; }
          if (hold) continue;
          if (!strict || host.remote!.isConnectionRepair(item, run)) startWorker(item, false);
          else ordinary.push(() => {
            if (!stillRunning(run)) return;
            const current = host.getItem(item.id);
            if (current.state !== 'queued' || current.updatedAt !== item.updatedAt || isHeldForJames(current)
              || flow.isWaitingForUsage(current.id)) return;
            startWorker(current, checksBlocked && !verifying);
          });
        }
        runChecks.set(run.id, items.filter(checkingHere).length);
        const needsMac = !strict && hasProjectChecklist(run.workspaceCwd, run.config.verifierGates);
        for (const item of awaitingChecks) {
          if (flow.isWaitingForUsage(item.id)) { explain(item, 'trying-later'); continue; }
          if (flow.isClaimed(item.id)) { explain(item, 'checked-together'); continue; }
          // Checklists are chosen across every run below. Runs are visited in a fixed order, so a busy early run would otherwise always win.
          if (run.config.verifierGates.length) {
            checklists.push({ item, run, needsMac });
            if (run.kind === 'plans' && item.heldAt != null && item.detail === 'Paused') pausedChecks.set(item.id, item);
            continue;
          }
          const why = whyNoCheck(run, item, false);
          if (why) noCheckYet(item, why); else startCheck(item, run);
        }
      } else for (const item of awaitingChecks) explain(item, 'run-on-hold');
      // A run with no items at all is also finished.
      if (store.listItems(run.id).every((item) => isTerminalItemState(item.state))) {
        host.finishRun(host.getRun(run.id), 'completed');
      }
    }
    // One whose only test computer is a test Mac goes first: Harness's, repairs included, can use the PC, and would keep the Mac's one
    // place for as long as any had waited longer. Then repairs, then the job that has waited longest.
    // Earlier passes of this loop awaited, so judge each as it is now.
    const waited = ({ item }: { item: PlanQueueItem }): number => store.waits.inLineSince(item);
    for (const { item: listed, run } of checklists.sort((a, b) => Number(b.needsMac) - Number(a.needsMac) || repairsFirst(a.run, b.run) || waited(a) - waited(b) || a.item.id.localeCompare(b.item.id))) {
      const item = host.getItem(listed.id);
      if (host.isShuttingDown() || item.state !== 'awaiting-slot' || host.getRun(run.id).status !== 'running' || flow.isClaimed(item.id)
        || isHeldForJames(item) || flow.isWaitingForUsage(item.id) || host.isControlling(run.id) || host.triage?.isStopping(run.id)) continue;
      const why = whyNoCheck(host.getRun(run.id), item, true);
      if (why) { noCheckYet(item, why); continue; }
      const turn = freeComputer(host.getRun(run.id), item);
      if (turn.kind === 'wait') noCheckYet(item, turn.full ? 'other-checks' : { routeWait: turn.reason });
      // The other computers are full, so this Mac was chosen, and only now does its load matter.
      else if (turn.kind === 'here' && (overloadedFor(run) || queueAdmission(run.config, 0, 0).whyNoCheck(0) === 'computer-busy')) noCheckYet(item, 'computer-busy');
      else startCheck(item, host.getRun(run.id), turn);
    }
    // Only the 80% option defers ordinary workers. All checklists have now had a chance to start.
    for (const start of ordinary) start();
    for (const start of triage) start();
    for (const runId of explainedRuns) host.announceRun(runId);
    // Across every run, ended ones included: a parked attempt's folder outlives its run.
    if (!host.isShuttingDown()) {
      flow.keptFolders.retryDue(store.listItemsWithKeptFolders());
      flow.discardedRefs.sweepDue(() => store.listFoldersWithDiscardedItems());
      flow.recoveryCopies.sweepDue(() => store.listDocumentFolders());
      void flow.landingRetries.retryDue();
    }
  }
