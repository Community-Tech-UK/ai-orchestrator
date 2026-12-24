/** Queue dispatch remains separate from run control and persistence. */
import type { PlanQueueLandingRetries } from './plan-queue-landing-retries';
import type { PlanQueueFlowHost } from './plan-queue-host';
import type { PlanQueueCheckWait } from '@contracts/schemas/plan-queue';
import type { PlanQueueDiscardedRefs } from './plan-queue-discard';
import type { PlanQueueItemFlow } from './plan-queue-item-flow';
import type { PlanQueueKeptFolders } from './plan-queue-kept-folders';
import type { PlanQueueRecoveryCopies } from './plan-queue-recovery-copies';
import type { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueTriage } from './plan-queue-triage';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import { workSourceForRun } from './plan-queue-work-sources';
import { stepHold } from './plan-queue-sections';
import { hasPendingLandingCleanup } from './plan-queue-item-landing';
import { releasedTicketPatch } from './plan-queue-ticket-answer';
import { isHeldForJames, isLandingWait, isTerminalItemState, itemHoldsWorkerSlot, itemHoldsWorktree } from './plan-queue-state';
import { queueAdmission } from '../work-admission/queue-admission';
import { pathCompareKey } from '../util/path-helpers';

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
    const runs = store.listActiveRuns();
    const initial = new Map(runs.map(run => [run.id, store.listItems(run.id)]));
    const all = [...initial.values()].flat();
    const places = host.remote?.places(all);
    const strict = host.remote?.strictPlacement();
    const [oneMinute = 0, fiveMinute = 0] = loadAverage();
    // Runs in one project folder share its largest effective check cap; each
    // run also keeps its own cap, so a smaller run is not starved by its peers.
    // Other folders have their own cap; Lightest/Light still use the machine count.
    const folderCaps = new Map<string, number>();
    const folderChecks = new Map<string, number>();
    for (const run of runs) {
      const folder = pathCompareKey(run.workspaceCwd);
      folderCaps.set(folder, Math.max(folderCaps.get(folder) ?? 0, queueAdmission(run.config, 0, 0).verificationSlots));
      folderChecks.set(folder, (folderChecks.get(folder) ?? 0) + initial.get(run.id)!.filter(item => item.state === 'verifying').length);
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
    // The source's own reason a run may not start new work, asked once per run per pass. It is not the run's `holdReason`:
    // the breaker never sees it, so it starts no trial job for it and Resume cannot clear it.
    const sourceReasons = new Map<string, string | null>();
    const sourceHolds = (run: PlanQueueRun): boolean => {
      if (!sourceReasons.has(run.id)) sourceReasons.set(run.id, workSourceForRun(run).reasonToHold(run));
      return sourceReasons.get(run.id) != null;
    };
    const whyNoCheck = (run: PlanQueueRun, item: PlanQueueItem, checklist: boolean): PlanQueueCheckWait | null => {
      if (sourceHolds(run) || !flow.breaker.canStart(run)) return 'run-on-hold';
      // A held job's kept folder starts counting again when its checks start.
      if (item.heldAt && !folderFree()) return 'no-free-folder';
      const folder = pathCompareKey(run.workspaceCwd);
      if ((folderChecks.get(folder) ?? 0) >= folderCaps.get(folder)!) return 'other-checks';
      // A saved result may need rerunning once the base, document and tree have been rechecked.
      // Choose the reviewer for admission, but keep the checklist limit until that check finishes.
      const review = !checklist || strict && flow.hasSavedChecks?.(item.id);
      const route = !review ? host.remote?.checkPlacement(item, run, strict ? flow.nextChecks?.(item, run) : undefined) : undefined;
      const portableReview = strict && review && !host.remote!.mayReview(item, run) && host.remote!.mayStartReview(item, run, places);
      const elsewhere = route?.kind === 'there' || portableReview;
      const policy = queueAdmission(run.config, totalJobs, verifying, elsewhere);
      if (route?.kind === 'wait' || !elsewhere && (oneMinute > policy.maxLoadAverage || fiveMinute > policy.maxLoadAverage)) return 'computer-busy';
      if (strict && !elsewhere && (places?.reviews.size || runs.some(other => host.triage?.hasActiveWork?.(other.id)) || !host.remote?.mayReview(item, run))) return 'other-checks';
      return policy.whyNoCheck(runChecks.get(run.id) ?? 0) ?? (checklist ? policy.whyNoChecklist(flow.checklistTurns.size) : null);
    };
    const explainedRuns = new Set<string>();
    const explain = (item: PlanQueueItem, why: PlanQueueCheckWait): void => { if (store.waits.explain(item.id, why)) explainedRuns.add(item.runId); };
    const noCheckYet = (item: PlanQueueItem, why: PlanQueueCheckWait): void => { store.waits.blocked(item.id); explain(item, why); };
    const startCheck = (item: PlanQueueItem, run: PlanQueueRun): void => {
      flow.breaker.started(run, item.id);
      store.waits.started(item, 'check');
      verifying += 1;
      places?.reviews.add(item.id);
      if (item.heldAt) totalJobs += 1;
      runChecks.set(run.id, (runChecks.get(run.id) ?? 0) + 1);
      const folder = pathCompareKey(run.workspaceCwd);
      folderChecks.set(folder, (folderChecks.get(folder) ?? 0) + 1);
      try { void flow.startVerification(item).catch((error: unknown) => host.logItemError(item, error)); }
      catch (error) { host.logItemError(item, error); }
    };
    const checklists: { item: PlanQueueItem; run: PlanQueueRun }[] = [];
    // Give repairs first use of the shared worker place, and finishing reviews first use of the review place.
    const ordinary: (() => void)[] = [];
    const triage: (() => void)[] = [];
    const stillRunning = (run: PlanQueueRun) => {
      if (host.isShuttingDown() || host.isControlling(run.id) || host.triage?.isStopping(run.id)) return false;
      const current = host.getRun(run.id);
      return current.status === 'running' && current.holdReason === run.holdReason;
    };
    for (const snapshot of runs) {
      await workSourceForRun(snapshot).reconcileWaiting(host, snapshot);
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
        const overloaded = oneMinute > policy.maxLoadAverage || fiveMinute > policy.maxLoadAverage;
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
        const startWorker = (item: PlanQueueItem) => {
          // The run hold is the reason to show, so the folder note is written only when nothing else stops this job,
          // and a folder note left from before the hold started is taken off once a folder is free again.
          const runHeld = sourceHolds(run) || !flow.breaker.canStart(run);
          const ownsFolder = kept.has(item.id);
          const room = ownsFolder || folderFree();
          const activeOthers = ownsFolder ? totalJobs - 1 : totalJobs;
          const folderNote = `Waiting for a free work folder (${totalJobs} in use)`;
          const fresh = host.getItem(item.id);
          if (fresh.state === 'queued') {
            // Starting the worker clears the note (`startItem`).
            if (!room && !runHeld && fresh.detail !== folderNote && (!fresh.detail || fresh.detail.startsWith('Waiting for '))) {
              store.upsertItem({ ...fresh, detail: folderNote, updatedAt: Date.now() }); explainedRuns.add(fresh.runId);
            } else if (room && runHeld && fresh.detail?.startsWith('Waiting for a free work folder')) {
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
          const hold = stepHold(items, item);
          if (hold?.leftOut) { host.transition(item, 'skipped', { detail: `Left out because Step ${hold.waitingFor} was ${hold.leftOut}.` }); continue; }
          if (hold) continue;
          if (!strict || host.remote!.isConnectionRepair(item, run)) startWorker(item);
          else ordinary.push(() => {
            if (!stillRunning(run)) return;
            const current = host.getItem(item.id);
            if (current.state !== 'queued' || current.updatedAt !== item.updatedAt || isHeldForJames(current)
              || flow.isWaitingForUsage(current.id)) return;
            startWorker(current);
          });
        }
        if (!overloaded || strict) {
          runChecks.set(run.id, items.filter((item) => item.state === 'verifying').length);
          for (const item of awaitingChecks) {
            if (flow.isWaitingForUsage(item.id)) { explain(item, 'trying-later'); continue; }
            if (flow.isClaimed(item.id)) { explain(item, 'checked-together'); continue; }
            // Checklists are chosen across every run below. Runs are visited oldest first, so a busy old run would otherwise always win.
            if (run.config.verifierGates.length) { checklists.push({ item, run }); continue; }
            const why = whyNoCheck(run, item, false);
            if (why) noCheckYet(item, why); else startCheck(item, run);
          }
        } else for (const item of awaitingChecks) explain(item, 'computer-busy');
      } else for (const item of awaitingChecks) explain(item, 'run-on-hold');
      // A run with no items at all is also finished.
      if (store.listItems(run.id).every((item) => isTerminalItemState(item.state))) {
        host.finishRun(host.getRun(run.id), 'completed');
      }
    }
    for (const start of ordinary) start();
    // The job that has waited longest goes first. Earlier passes of this loop awaited, so judge each as it is now.
    const waited = ({ item }: { item: PlanQueueItem }): number => store.waits.waitingSince(item.id) ?? item.updatedAt;
    for (const { item: listed, run } of checklists.sort((a, b) => waited(a) - waited(b) || a.item.id.localeCompare(b.item.id))) {
      const item = host.getItem(listed.id);
      if (host.isShuttingDown() || item.state !== 'awaiting-slot' || host.getRun(run.id).status !== 'running' || flow.isClaimed(item.id)
        || host.isControlling(run.id) || host.triage?.isStopping(run.id)) continue;
      const why = whyNoCheck(host.getRun(run.id), item, true);
      if (why) noCheckYet(item, why); else startCheck(item, host.getRun(run.id));
    }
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
