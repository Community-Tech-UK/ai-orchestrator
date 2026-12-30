/**
 * The Set aside agent: one ordinary session per project folder, started from
 * the Plan Queue page or told by James to take the list over, that acts on its own recommendations for every job and
 * leaves James only the decisions too big to make for him. Which jobs it acts on,
 * and what happens after its reply ends, is up to plan-queue-set-aside-follow-up.ts.
 *
 * `clear` needs no judgement: it re-reads git for every job and removes only those
 * proved to add nothing to the base branch, except the last job waiting for an
 * unfinished repair. The agent also retries merges, resumes, merges without checks
 * and discards by hand, and may fix faults outside the jobs, Harness bugs included.
 * Discard keeps what a job held (plan-queue-discard.ts). See
 * plan-queue-control-authority.ts for what it may do on the control path.
 */

import { execFile } from 'child_process';
import * as path from 'path';
import { promisify } from 'util';
import type { PlanQueueControlPayload, PlanQueueSetAsideArgs } from '@contracts/schemas/plan-queue';
import { AUTOMATION_FAILURE_STATUSES } from '../../shared/types/instance-status-policy';
import { planQueueIsDiscarded } from '../../shared/utils/plan-queue-discarded';
import { SET_ASIDE_FOLDER_METADATA, SET_ASIDE_TICKET_FREE_METADATA, setAsideFolderOf } from '../../shared/utils/plan-queue-set-aside-agent';
import { canRunLinearTickets, isLinearRunSession } from '../../shared/utils/linear-run-session';
import { getLogger } from '../logging/logger';
import { gitExec } from '../workspace/git/git-exec';
import { hermeticGitEnv } from '../workspace/git/git-env';
import { setAsideAgentBrief } from './plan-queue-set-aside-brief';
import { workSourceFor } from './plan-queue-work-sources';
import { openOrigin, type CapabilityLink } from './plan-queue-capability-links';
import { onlyMergeLeft, type PlanQueueCapabilityStore } from './plan-queue-capability-store';
import type { PlanQueueInstancePort } from './plan-queue-host';
import { needsAgent, type SetAsideJobFacts } from './plan-queue-set-aside-progress';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

const logger = getLogger('PlanQueueSetAside');
const execFileAsync = promisify(execFile);

const PAGE_SIZE = 40;
const SAMPLE_FILES = 8;
const DETAIL_CHARS = 400;
/** Ids listed under `unhandled`; a longer list is worked through a page at a time. */
const MAX_UNHANDLED = 200;
/** Ended repairs of a job that are still listed, newest first. Open ones are always listed. */
const MAX_ENDED_REPAIRS = 5;
/** One `clear` call stops here and reports `more`, so a tool call never outlives its client's timeout. */
const CLEAR_BUDGET_MS = 25_000;
const TICKET_JOBS_NOTE = 'Jobs made from Linear tickets are left out, because this session has Linear\'s tools. James can press Sort out on the Plan Queue page to have an agent without them deal with those.';
const DOCUMENT_FILE = /^(docs|documents)\/|\.md$/i;

/** `unknown` covers every git failure, so a failed read can never count as "nothing here". */
export type SetAsideHolding = 'nothing' | 'nothing-new' | 'documents-only' | 'new-code' | 'unknown';

export interface SetAsideInspection {
  holding: SetAsideHolding;
  /** Null when there is no branch to merge or git could not say. */
  mergesCleanly: boolean | null;
  /** What the branch would add to the base; everything it changed when it clashes. */
  files: string[];
}

const UNKNOWN: SetAsideInspection = { holding: 'unknown', mergesCleanly: null, files: [] };

/** The tree a merge of the branch into the base would produce; null when they clash. */
async function mergedTree(folder: string, base: string, branch: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', ['merge-tree', '--write-tree', '--no-messages', base, branch], {
      cwd: folder, env: hermeticGitEnv(process.env, folder), encoding: 'utf-8', maxBuffer: 10 * 1024 * 1024, timeout: 30_000,
    });
    return stdout.split('\n')[0].trim();
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return null;
    throw error;
  }
}

function listFiles(output: string): string[] {
  return output.split('\n').filter(Boolean);
}

/** Read-only: what a parked item's branch still holds that its base branch does not. */
export async function inspectSetAsideWork(
  item: Pick<PlanQueueItem, 'branchName' | 'worktreePath' | 'checkpointCommit'>,
  run: Pick<PlanQueueRun, 'workspaceCwd' | 'config'>,
): Promise<SetAsideInspection> {
  if (item.worktreePath) return UNKNOWN;
  if (!item.branchName && !item.checkpointCommit) return { holding: 'nothing', mergesCleanly: null, files: [] };
  const folder = run.workspaceCwd;
  const base = run.config.baseBranch;
  if (!base) return UNKNOWN;
  try {
    // for-each-ref fails on a broken repository and prints nothing for a missing branch; a failed read must not pass as missing.
    const branchTip = item.branchName ? await gitExec(['for-each-ref', '--format=%(objectname)', `refs/heads/${item.branchName}`], folder) : '';
    // With the branch gone, the last checkpoint can be the only copy. Landings are squashed, so only
    // the merged result, not ancestry, proves its changes are on the base.
    const work = branchTip || item.checkpointCommit;
    if (!work) return { holding: 'nothing', mergesCleanly: null, files: [] };
    const tree = await mergedTree(folder, base, work);
    if (tree === await gitExec(['rev-parse', `${base}^{tree}`], folder)) return { holding: 'nothing-new', mergesCleanly: true, files: [] };
    const files = listFiles(tree === null
      ? await gitExec(['diff', '--name-only', await gitExec(['merge-base', base, work], folder), work], folder)
      : await gitExec(['diff', '--name-only', base, tree], folder));
    return { holding: files.every((file) => DOCUMENT_FILE.test(file)) ? 'documents-only' : 'new-code', mergesCleanly: tree !== null, files };
  } catch (error) {
    logger.warn('Could not inspect a set-aside job', { branch: item.branchName, checkpoint: item.checkpointCommit, error: String(error) });
    return UNKNOWN;
  }
}

/** The newest of these attempts at each document, or at each step of one. */
function latestAttempts(items: readonly PlanQueueItem[]): Set<string> {
  const newest = new Map<string, PlanQueueItem>();
  for (const item of items) {
    const key = `${item.sourceRef}#${item.section ?? ''}`, other = newest.get(key);
    if (!other || item.createdAt > other.createdAt) newest.set(key, item);
  }
  return new Set([...newest.values()].map((item) => item.id));
}

interface TicketWorkRun { kind: PlanQueueRun['kind']; config: { linear?: unknown } }

/**
 * Whether a run's details may include a Linear ticket's text: a run of tickets, a run holding a ticket job, or a
 * repair run made from a run of tickets, which copies its `linear` setting (`plan-queue-capability-launch.ts`).
 */
export function runMayCarryTicketText(run: TicketWorkRun, items: readonly Pick<PlanQueueItem, 'sourceKind'>[]): boolean {
  return run.kind === 'tickets' || run.config.linear !== undefined || items.some((item) => item.sourceKind === 'linear');
}

export interface PlanQueueSetAsideDeps {
  store: {
    listParkedInFolder(folder: string): { item: PlanQueueItem; landedLater: boolean }[];
    documentInPlay(item: Pick<PlanQueueItem, 'sourceRef' | 'id' | 'section'>): boolean;
    capabilities: Pick<PlanQueueCapabilityStore, 'forOrigin' | 'origins'>;
    linksOf(itemId: string): readonly CapabilityLink[];
  };
  instances: Pick<PlanQueueInstancePort, 'createInstance' | 'getInstance' | 'getAllInstances'>;
  getRun(runId: string): PlanQueueRun;
  getItem(itemId: string): PlanQueueItem;
  /** Does nothing once `allowed` turns false during its waits. */
  discard(itemId: string, actor: string, allowed: () => boolean): Promise<void>;
  /** True when discarding the job would cancel a capability repair whose own job has not finished. */
  lastCheckOfUnfinishedRepair(itemId: string): boolean;
  /** The `defaultCli` setting when it names a provider; null for 'auto'. */
  defaultProvider(): string | null;
  /** The folder whose list this session is sorting out. Throws, with the reason, for any other session. */
  folderFor(instanceId: string): string;
  /** The jobs on the list this session is sorting out, and whether it may act only on them. Throws once its right to act has ended. */
  followed(instanceId: string): { facts: SetAsideJobFacts[] | null; limited: boolean };
  /** A session that took the list over is acting on one of the list's jobs. */
  sortsOut(instanceId: string, item: PlanQueueItem): boolean;
  noteRead(instanceId: string, jobs: readonly SetAsideJobFacts[]): void;
  noteCleared(instanceId: string, itemId: string, held: 'nothing' | 'nothing-new'): void;
  /** Throws once James has stopped the follow-up this session acts for, or moved the list from it since the call began. */
  assertActive(instanceId: string, since: number): void;
  /** James cancelled the job's run after the press the session is following. */
  stoppedByJames(instanceId: string, item: PlanQueueItem): boolean;
  /** Harness's own source folder, if Harness can find it; the agent may fix Harness bugs there. */
  harnessSource?: () => Promise<string | undefined>;
  /** Runs bulk changes with one page update per run instead of one per save. */
  quietly<T>(work: () => Promise<T>): Promise<T>;
  now(): number;
}

/** Every repair a job is linked to: open ones first, with what moves each one on. */
function repairRows(links: readonly CapabilityLink[]) {
  const ended = links.filter((link) => !link.open).reverse().slice(0, MAX_ENDED_REPAIRS);
  return [...links.filter((link) => link.open), ...ended].map(({ repair, role, open, job, nextAction, corrective, origins }) => ({
    ofThisJob: role === 'repair-job', state: repair.state, nextAction, jobWaits: role === 'origin' && open, plan: repair.planPath,
    repository: repair.gap.repairRepository ?? repair.repository, job: repair.repairItemId, jobIs: job?.activity ?? null,
    checks: [...new Set(origins.map((origin) => origin.check))].slice(0, 10), needs: (repair.prerequisite?.gap ?? repair.gap).requiredAction.slice(0, DETAIL_CHARS),
    correctiveRun: corrective?.runId ?? null, detail: repair.detail.slice(0, DETAIL_CHARS),
  }));
}

export class PlanQueueSetAsideAgents {
  /** Per agent session: jobs `clear` has already kept, so a repeat call moves on to the rest. */
  private readonly sessions = new Map<string, Set<string>>();

  constructor(private readonly deps: PlanQueueSetAsideDeps) {}

  /** The folder this session may sort out; undefined for every other session. */
  folderOf(instanceId: string): string | undefined {
    return setAsideFolderOf(this.deps.instances.getInstance(instanceId)?.metadata);
  }

  /**
   * False when a Linear ticket's text would reach a session that has Linear's tools. A Set aside agent never has them; a
   * session of James's own that took a list over does.
   */
  mayHandle(instanceId: string, items: readonly PlanQueueItem[]): boolean {
    return isLinearRunSession(this.deps.instances.getInstance(instanceId)?.metadata) || !items.some((item) => this.fromTicket(item));
  }

  /** The folder's agent that is working now, so two never work one list. Every live session counts, a revived one included. */
  working(folder: string): string | null {
    return this.deps.instances.getAllInstances().find(({ id }) => this.folderOf(id) === folder && this.isWorking(id))?.id ?? null;
  }

  /** Called before a message names these jobs to the agent. */
  handing(instanceId: string, items: readonly PlanQueueItem[]): void {
    if (items.some((item) => this.fromTicket(item))) this.clearTicketFreeMark(instanceId);
  }

  /**
   * Stops the agent counting as ticket-free, for good. Called before a Linear ticket's text can reach it: it must come
   * first, or the agent could read the ticket and then start a session on another computer (`mayHoldLinearTicketText`).
   * No-op for any other session, and for an agent that is not ticket-free.
   */
  clearTicketFreeMark(callerInstanceId: string): void {
    const instance = this.deps.instances.getInstance(callerInstanceId);
    if (!instance?.metadata || this.folderOf(callerInstanceId) === undefined) return;
    const { [SET_ASIDE_TICKET_FREE_METADATA]: _removed, ...rest } = instance.metadata;
    instance.metadata = rest;
  }

  /**
   * A run that now belongs to `run.parentInstanceId`: when the run may carry ticket text, its owner stops being
   * ticket-free before anything from the run reaches it. Covers every ownership change, the runs Sort out adopts
   * for a repair (`authoriseSetAsideRepairs`) included. No-op for any other owner.
   */
  ownerChanged(run: TicketWorkRun & Pick<PlanQueueRun, 'parentInstanceId'>, items: readonly Pick<PlanQueueItem, 'sourceKind'>[]): void {
    if (runMayCarryTicketText(run, items)) this.clearTicketFreeMark(run.parentInstanceId);
  }

  /**
   * A job's details may hold a Linear ticket's text when its item or its run says so (an older item may carry only one
   * signal), and when its run is a repair made from a run of tickets.
   */
  private fromTicket(item: Pick<PlanQueueItem, 'sourceKind' | 'runId'>): boolean {
    return runMayCarryTicketText(this.deps.getRun(item.runId), [item]);
  }

  /** Starts a fresh agent for these jobs; `note` is added to its instructions. The caller makes sure no other is working. */
  async launch(folder: string, items: readonly PlanQueueItem[], note = ''): Promise<string> {
    const harnessSource = await this.deps.harnessSource?.();
    // The agent works through whatever is set aside in the folder, Linear tickets included, and a ticket can be set
    // aside after it starts. So its folder marker makes it a Linear run session (`isLinearRunSession`), and it runs on
    // a provider Linear's tools can be taken away from. With no ticket job in the folder it has seen no ticket text yet,
    // so it is recorded as ticket-free and may start sessions on other computers until `clearTicketFreeMark`.
    const ticketFree = !items.some((item) => this.fromTicket(item));
    const preferred = this.deps.defaultProvider();
    const { id } = await this.deps.instances.createInstance({
      workingDirectory: folder,
      displayName: `Sort out set-aside work: ${path.basename(folder)}`,
      initialPrompt: setAsideAgentBrief(folder, items.length, harnessSource) + note,
      provider: preferred && canRunLinearTickets(preferred) ? preferred : 'claude',
      metadata: { [SET_ASIDE_FOLDER_METADATA]: folder, ...(ticketFree ? { [SET_ASIDE_TICKET_FREE_METADATA]: true } : {}) },
    });
    this.kept(id);
    logger.info('Started the Set aside agent', { folder, jobs: items.length, instanceId: id });
    return id;
  }

  /**
   * One page of what is left, with the facts the agent decides from. While the agent follows a press, `offset` is a job's
   * place in what the press covered, which never changes, so no page skips a job when others leave the list.
   */
  async review(callerInstanceId: string, { offset = 0, item_ids: wanted }: PlanQueueSetAsideArgs) {
    const folder = this.deps.folderFor(callerInstanceId);
    const { facts: followed, limited } = this.deps.followed(callerInstanceId);
    const facts = new Map(followed?.map((entry) => [entry.member.itemId, entry]));
    const listed = (followed ?? []).flatMap(({ item, member, landedLater }) => item?.state === 'parked' && !item.discardedAt ? [{ item, landedLater, place: member.position }] : []);
    // In its reply to James the session may act on every job of the project, so it sees them all, with the list's linked jobs from elsewhere last.
    const found = limited ? listed : ((here) => [...here, ...listed.filter(({ item }) => !here.some((job) => job.item.id === item.id))].map((job, place) => ({ ...job, place })))(this.jobs(folder));
    const jobs = found.filter(({ item }) => this.mayHandle(callerInstanceId, [item])), withheld = found.length - jobs.length;
    const latest = latestAttempts(jobs.map(({ item }) => item));
    const rest = wanted ? jobs.filter(({ item }) => wanted.includes(item.id)) : jobs.filter(({ place }) => place >= offset);
    const page = rest.slice(0, PAGE_SIZE);
    const last = page.length === rest.length;
    if (page.some(({ item }) => this.fromTicket(item))) this.clearTicketFreeMark(callerInstanceId);
    this.deps.noteRead(callerInstanceId, page.flatMap(({ item }) => facts.get(item.id) ?? []));
    const unhandled = (followed ?? []).filter(needsAgent).map(({ member }) => member.itemId);
    return {
      folder,
      total: jobs.length,
      ...(withheld ? { ticketJobsLeftOut: withheld, note: TICKET_JOBS_NOTE } : {}),
      nextOffset: last ? null : page.at(-1)!.place + 1,
      ...(followed && last ? { unhandled: unhandled.slice(0, MAX_UNHANDLED), unhandledTotal: unhandled.length } : {}),
      jobs: await Promise.all(page.map(async ({ item, landedLater }) => {
        const work = await inspectSetAsideWork(item, this.deps.getRun(item.runId));
        const repair = this.repairOf(item);
        return {
          itemId: item.id,
          runId: item.runId,
          ...(await workSourceFor(item.sourceKind).setAsideView(item, folder)),
          attempt: latest.has(item.id) ? 'latest' : 'earlier',
          landedLater,
          reason: item.parkReason,
          checker: item.verdict?.verdict ?? null,
          findings: (item.verdict?.findings ?? []).slice(0, 3).map((finding) => finding.summary),
          detail: (item.detail ?? '').slice(0, DETAIL_CHARS),
          branch: item.branchName,
          holding: work.holding,
          mergesCleanly: work.mergesCleanly,
          changedFiles: work.files.length,
          sampleFiles: work.files.slice(0, SAMPLE_FILES),
          setAsideAt: new Date(item.updatedAt).toISOString(),
          repair: repair ? {
            state: repair.state, plan: repair.planPath, repository: repair.gap.repairRepository ?? repair.repository,
            jobWaits: this.waitsOn(item, repair.id), job: repair.repairItemId, detail: repair.detail.slice(0, DETAIL_CHARS),
          } : null,
          repairs: repairRows(facts.get(item.id)?.links ?? this.deps.store.linksOf(item.id)),
        };
      })),
    };
  }

  private isActive(callerInstanceId: string, since: number): boolean {
    try { this.deps.assertActive(callerInstanceId, since); return true; }
    catch { return false; }
  }

  /**
   * Discard every job proved to hold nothing, once nothing is left to do for it. A document still open with no other
   * attempt was never built, so its job stays for the agent to restart: on 25 December 2026 a live check saw one press
   * throw such jobs away. Anything else, including a failed git read, stays too. So does an empty job
   * that is the last one waiting for an unfinished repair: on 2 December 2026 clearing one cancelled its repair, whose
   * own job held unmerged code and could then be neither restarted nor checked. Such a job is judged again on every call.
   */
  clear(callerInstanceId: string) {
    const folder = this.deps.folderFor(callerInstanceId);
    const kept = this.kept(callerInstanceId);
    const since = this.deps.now(), deadline = since + CLEAR_BUDGET_MS;
    return this.deps.quietly(async () => {
      let cleared = 0;
      const failed: string[] = [];
      let more = false;
      const listedJobs = (): { item: PlanQueueItem; landedLater: boolean }[] => {
        const { facts, limited } = this.deps.followed(callerInstanceId);
        const all = limited ? facts!.flatMap(({ item, run, landedLater }) => item?.state === 'parked' && !item.discardedAt && run?.workspaceCwd === folder ? [{ item, landedLater }] : []) : this.jobs(folder);
        return all.filter(({ item }) => this.mayHandle(callerInstanceId, [item]));
      };
      const jobs = listedJobs(), latest = latestAttempts(jobs.map(({ item }) => item));
      for (const { item: listed, landedLater } of jobs) {
        if (kept.has(listed.id)) continue;
        if (this.deps.now() >= deadline) { more = true; break; }
        // James can act on a job during the loop, so judge it as it is now.
        const item = this.deps.getItem(listed.id);
        if (item.state !== 'parked' || this.deps.stoppedByJames(callerInstanceId, item)) continue;
        const { holding } = await inspectSetAsideWork(item, this.deps.getRun(item.runId));
        if (holding !== 'nothing' && holding !== 'nothing-new') { kept.add(item.id); continue; }
        if (!landedLater && latest.has(item.id) && !this.deps.store.documentInPlay(item)
          && (await workSourceFor(item.sourceKind).setAsideView(item, folder)).documentState === 'open') { kept.add(item.id); continue; }
        if (this.deps.lastCheckOfUnfinishedRepair(item.id)) continue;
        // James can stop the follow-up, or move the list, while git is being read; this throws once he has.
        this.deps.assertActive(callerInstanceId, since);
        try {
          await this.deps.discard(item.id, `the Set aside agent (session ${callerInstanceId})`, () => this.isActive(callerInstanceId, since));
          if (!planQueueIsDiscarded(this.deps.getItem(item.id))) continue;
          this.deps.noteCleared(callerInstanceId, item.id, holding);
          cleared += 1;
        } catch (error) {
          kept.add(item.id);
          // The failure names the job, which for a ticket includes its title.
          if (this.fromTicket(item)) this.clearTicketFreeMark(callerInstanceId);
          failed.push(`${workSourceFor(item.sourceKind).fullName(item)}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return { cleared, left: listedJobs().length, more, failed };
    });
  }

  /**
   * Refuses before anything changes when another attempt at the document is running. No-op for other callers.
   * An older attempt may be merged over a newer merged one: it can hold work the newer one lacks (the OpenCode 2
   * question fix was only on such a branch), and the brief has the agent compare the two with git first.
   */
  checkRestart(callerInstanceId: string | undefined, action: PlanQueueControlPayload['action'], item: PlanQueueItem): void {
    // Applies on runs the agent started or adopted too: there it skips the owner's typed-message check, not this one.
    if (callerInstanceId === undefined || (this.folderOf(callerInstanceId) === undefined && !this.deps.sortsOut(callerInstanceId, item))) return;
    if (action !== 'resume-item' && action !== 'retry-landing' && action !== 'land-anyway') return;
    // For a session that took the list over, that is James's own instruction, with its own rules.
    if (action === 'land-anyway' && this.folderOf(callerInstanceId) === undefined) return;
    if (item.state !== 'parked') throw new Error('Only a set-aside job can be retried, resumed or merged');
    if (this.deps.store.documentInPlay(item)) throw new Error('Another attempt at this document is in progress');
  }

  private isWorking(instanceId: string): boolean {
    const status = this.deps.instances.getInstance(instanceId)?.status;
    return status !== undefined && status !== 'idle' && status !== 'ready' && status !== 'hibernated' && status !== 'superseded' && !AUTOMATION_FAILURE_STATUSES.has(status);
  }

  /** The newest repair the job still waits on, else the newest it ever waited on (one cancelled with its run, say). */
  private repairOf(item: PlanQueueItem) {
    const linked = this.deps.store.capabilities.forOrigin(item.id).sort((a, b) => b.createdAt - a.createdAt);
    return linked.find(repair => this.waitsOn(item, repair.id)) ?? linked[0];
  }

  private waitsOn(item: PlanQueueItem, repairId: string): boolean {
    return this.deps.store.capabilities.origins(repairId).some(origin => origin.itemId === item.id && openOrigin(origin) && !onlyMergeLeft(origin, item));
  }

  private jobs(folder: string) {
    return this.deps.store.listParkedInFolder(folder).filter(({ item }) => !planQueueIsDiscarded(item));
  }

  private kept(instanceId: string): Set<string> {
    const existing = this.sessions.get(instanceId);
    if (existing) return existing;
    const created = new Set<string>();
    this.sessions.set(instanceId, created);
    return created;
  }
}
