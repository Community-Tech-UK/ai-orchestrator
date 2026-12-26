import { Injectable, computed, inject, signal } from '@angular/core';
import type {
  PlanQueueSetAsideDocument,
  PlanQueueSetAsideGroup,
  PlanQueueSetAsideJob,
  PlanQueueSetAsideProgress,
  PlanQueueSetAsideProject,
  PlanQueueSetAsideStartResult,
} from '@contracts/schemas/plan-queue';
import { presentError } from '../../../../shared/present-error';
import { PlanQueueIpcService } from '../services/ipc/plan-queue-ipc.service';
import { addSetAsideCounts, SET_ASIDE_STATUS } from '../../../../shared/utils/plan-queue-set-aside-status';

const failureText = (error: unknown): string => presentError(error).rawDetail || 'Harness did not answer.';

/** One followed project: the last good progress, and what is wrong with it if it could not be read since. */
export interface PlanQueueFollowedProject {
  readonly folder: string;
  readonly progress: PlanQueueSetAsideProgress | null;
  readonly problem: string | null;
}

/** One followed job, with the document it is counted under. */
export interface PlanQueueFollowedJob {
  readonly folder: string;
  readonly job: PlanQueueSetAsideJob;
  readonly document: PlanQueueSetAsideDocument | null;
  /** The group its document is counted in; its own for a repair or other linked job. */
  readonly group: PlanQueueSetAsideGroup;
}

/**
 * The followed set-aside work on the Plan Queue page: what a press of Go with your recommendations covered and how each
 * job stands. The main process works all of it out; this keeps the newest snapshot per project, so a late reply can
 * never undo a newer one, and keeps the last good one when a read fails.
 */
@Injectable({ providedIn: 'root' })
export class PlanQueueSetAsideStore {
  private readonly ipc = inject(PlanQueueIpcService);
  private readonly projectsSignal = signal<ReadonlyMap<string, PlanQueueFollowedProject>>(new Map());
  private readonly loadErrorSignal = signal<string | null>(null);
  private readonly actionErrorSignal = signal<string | null>(null);
  private readonly startingSignal = signal<ReadonlySet<string>>(new Set());
  private readonly startingAllSignal = signal(false);
  private readonly lastStartSignal = signal<readonly PlanQueueSetAsideStartResult[]>([]);
  private wired = false;

  readonly projects = computed(() => [...this.projectsSignal().values()].sort((a, b) => a.folder.localeCompare(b.folder)));
  /** Why the page may be out of date, until a load works again. */
  readonly loadError = this.loadErrorSignal.asReadonly();
  /** Why the last press, stop, Check again or reopened session did not happen. */
  readonly actionError = this.actionErrorSignal.asReadonly();
  readonly startingFolders = this.startingSignal.asReadonly();
  readonly startingAll = this.startingAllSignal.asReadonly();
  /** What the last press did, one entry per project, until the project's work has ended or a failed one has started after all. */
  readonly lastStart = computed(() => this.lastStartSignal().filter((result) => {
    const progress = this.projectsSignal().get(result.workspaceCwd)?.progress;
    if (!progress) return true;
    if (result.outcome === 'failed') return !(progress.state === 'open' && progress.agent.instanceId !== null && progress.agent.problem === null);
    return result.outcome === 'empty' || progress.state === 'open';
  }));

  /**
   * The projects the overall figures are about: every open one and any that ended while those were open, or the last
   * piece of work when nothing is open. Older reports stay under their own project.
   */
  readonly current = computed<PlanQueueSetAsideProgress[]>(() => {
    const all = this.projects().flatMap(({ progress }) => progress ?? []);
    if (!all.length) return [];
    const open = all.filter((progress) => progress.state === 'open').map((progress) => progress.startedAt);
    const from = open.length ? Math.min(...open) : Math.max(...all.map((progress) => progress.startedAt));
    return all.filter((progress) => progress.endedAt === null || progress.endedAt >= from);
  });
  /** Documents by group, across those projects. */
  readonly counts = computed(() => addSetAsideCounts(this.current().map((progress) => progress.counts)));

  /** Every followed job by its id. A job two projects follow is shown under the one whose list it was on. */
  readonly jobs = computed<ReadonlyMap<string, PlanQueueFollowedJob>>(() => {
    const jobs = new Map<string, PlanQueueFollowedJob>();
    for (const { folder, progress } of this.projects()) {
      if (!progress) continue;
      const documents = new Map(progress.documents.flatMap((document) => document.itemIds.map((itemId) => [itemId, document] as const)));
      for (const job of progress.jobs) {
        const document = documents.get(job.itemId) ?? null;
        if (jobs.has(job.itemId) && !document) continue;
        jobs.set(job.itemId, { folder, job, document, group: document?.group ?? SET_ASIDE_STATUS[job.status].group });
      }
    }
    return jobs;
  });

  /** Listens before anything is loaded, so a change during the first load is not missed. */
  ensureWired(): void {
    if (this.wired) return;
    this.wired = true;
    this.ipc.onSetAsideChanged((project) => this.apply([project]));
  }

  async load(): Promise<void> {
    this.ensureWired();
    try {
      const res = await this.ipc.setAsideList();
      if (!res.success || !res.data) { this.loadErrorSignal.set(failureText(res.error)); return; }
      this.loadErrorSignal.set(null);
      this.apply(res.data.projects);
    } catch (error) { this.loadErrorSignal.set(failureText(error)); }
  }

  /** One request for the whole press: with no folder, the main process decides which projects have set-aside work. */
  async start(folder?: string): Promise<void> {
    if (this.startingAllSignal() || (folder !== undefined && this.startingSignal().has(folder))) return;
    if (folder === undefined) this.startingAllSignal.set(true);
    else this.startingSignal.update((old) => new Set(old).add(folder));
    this.lastStartSignal.set([]);
    try {
      await this.act(async () => {
        const res = await this.ipc.startSetAsideAgent(folder);
        if (res.success && res.data) this.lastStartSignal.set(res.data.projects);
        return res;
      });
    } finally {
      if (folder === undefined) this.startingAllSignal.set(false);
      else this.startingSignal.update((old) => { const next = new Set(old); next.delete(folder); return next; });
    }
  }

  async stop(folder: string): Promise<void> {
    this.lastStartSignal.set([]);
    await this.act(() => this.ipc.setAsideStop(folder));
  }

  async checkAgain(folder: string, itemId?: string): Promise<void> {
    this.lastStartSignal.set([]);
    await this.act(() => this.ipc.setAsideCheckAgain({ workspaceCwd: folder, ...(itemId === undefined ? {} : { itemId }) }));
  }

  /** The Set aside tab was opened: what earlier presses did is old news. */
  async opened(): Promise<void> {
    this.lastStartSignal.set([]);
    this.actionErrorSignal.set(null);
    await this.load();
  }

  /** Something James asked for on the Set aside tab did not happen; shown until he next presses something there or opens it again. */
  reportFailure(message: string | null): void { this.actionErrorSignal.set(message); }

  /** Reads the projects again afterwards, so the page is right even if a change message went missing. */
  private async act(send: () => Promise<{ success: boolean; error?: { message: string } }>): Promise<void> {
    this.actionErrorSignal.set(null);
    try {
      const res = await send();
      if (!res.success) this.actionErrorSignal.set(failureText(res.error));
    } catch (error) { this.actionErrorSignal.set(failureText(error)); }
    await this.load();
  }

  private apply(projects: readonly PlanQueueSetAsideProject[]): void {
    this.projectsSignal.update((old) => {
      const next = new Map(old);
      for (const project of projects) {
        const folder = project.ok ? project.progress.workspaceCwd : project.workspaceCwd, known = next.get(folder);
        if (!project.ok) next.set(folder, { folder, progress: known?.progress ?? null, problem: project.message });
        else if (!known?.progress || project.progress.revision > known.progress.revision) next.set(folder, { folder, progress: project.progress, problem: null });
        // A delayed older snapshot changes nothing, and must not hide a later failure to read.
        else if (known.problem && project.progress.revision === known.progress.revision) next.set(folder, { ...known, problem: null });
      }
      return next;
    });
  }
}
