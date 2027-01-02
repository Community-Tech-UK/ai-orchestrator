/** Validate and create a run without yielding between document ownership checks and item writes. */
import { realpathSync } from 'node:fs';
import type { PlanQueueKind, PlanQueueRouting, PlanQueueRunConfig } from '@contracts/schemas/plan-queue';
import type { PlanQueueCoordinatorDeps } from './plan-queue-coordinator';
import type { StartRunInput, StartRunResult } from './plan-queue-start.types';
import { getLogger } from '../logging/logger';
import { AUTOMATION_PROVIDER_IDS } from '../../shared/types/automation-provider.types';
import { isProviderExcludedFromAutomation } from '../providers/automation-provider-exclusions';
import { preflightPlanQueueRun } from './plan-queue-run-preflight';
import { assertRunReady } from './plan-queue-run-readiness';
import { claimDocumentsAndCreateItems } from './plan-queue-run-start';
import { settleLandedSteps } from './plan-queue-sections';
import { workSourceForRun } from './plan-queue-work-sources';
import { selectNightlyFiles } from './plan-queue-nightly-input';
import { defaultRunConfigFor } from './plan-queue-default-gates';
import { resolveRunGates, savedChecklistFor } from './plan-queue-folder-checklists';
import { isExactPlanQueueSelection } from './plan-queue-discovery-paths';
import { withRecordedSpellings } from './plan-queue-file-identity';
import { currentBranch, repositoryRoot } from './plan-queue-git';
import { assertRoutingInstalled, resolveRunRouting, type PlanQueuePin, type PlanQueueRoutingOverride, type ResolvedRunRouting } from './plan-queue-routing';
import type { PlanQueueInstanceRecord } from './plan-queue-host';
import type { PlanQueueRun } from './plan-queue.types';
import type { WorkCandidate } from './plan-queue-work-source';
import { assertLinearRunSessionRouting, providersWithoutLinearRun } from './plan-queue-linear-providers';
import { isLinearRunSession } from '../../shared/utils/linear-run-session';
import { isHarnessRun } from '../../shared/utils/harness-started-run';
import type { VerifierSelectInput, VerifierSelection } from './plan-queue-verifier-select';

const logger = getLogger('PlanQueueCoordinator');
export type RunCreateHost = Pick<PlanQueueCoordinatorDeps, 'store' | 'instances' | 'routing'>
  & Required<Pick<PlanQueueCoordinatorDeps, 'folderChecklists' | 'thisRepositoryRootCommit' | 'now' | 'newId'>> & {
    isQueueInstance(instanceId: string): boolean;
    selectVerifier(input: VerifierSelectInput): Promise<VerifierSelection>;
    applyRelaxation(run: PlanQueueRun): void;
  };

/** Both `plan_queue_start` and the page's ordinary Start reach `createPlanQueueRun`, so this one sentence covers both. */
export const LINEAR_RUN_NOT_HERE_MESSAGE = 'A Linear run starts on the Plan Queue page, or with `aio-mcp plan-queue start-tickets <ticket>`, not here.';
export const GOAL_RUN_NOT_HERE_MESSAGE = 'A goal is started with /goal, not from here.';

/**
 * The repository a run works in and the session starting it, checked the way every start checks them. A pinned run
 * (spare time) has no starting session: its pin names the worker. A run Harness starts has none either.
 */
export interface StartingPlace {
  parent?: PlanQueueInstanceRecord;
  startFolder: string;
  repoRoot: string;
  baseBranch: string;
}

/** The repository a folder is in and the branch it is on: the branch the run lands its work on. */
export async function locateFolder(
  startFolder: string,
  afterRepositoryRoot: (repoRoot: string) => Promise<void> = async () => undefined,
): Promise<Omit<StartingPlace, 'parent'>> {
  const repoRoot = await repositoryRoot(startFolder);
  await afterRepositoryRoot(repoRoot);
  const baseBranch = await currentBranch(repoRoot);
  if (!baseBranch) throw new Error(`${repoRoot} is not on a branch; the queue lands work on the checked-out branch`);
  return { startFolder, repoRoot, baseBranch };
}

export async function locateRun(
  input: { parentInstanceId: string; workspaceCwd?: string },
  host: RunCreateHost,
  afterRepositoryRoot: (repoRoot: string) => Promise<void> = async () => undefined,
): Promise<StartingPlace & { parent: PlanQueueInstanceRecord }> {
  const parent = host.instances.getInstance(input.parentInstanceId);
  if (!parent) throw new Error(`Parent session not found: ${input.parentInstanceId}`);
  if (host.isQueueInstance(input.parentInstanceId)) {
    throw new Error('A Plan Queue worker, verifier or triage session cannot start another queue run');
  }
  return { parent, ...await locateFolder(input.workspaceCwd ?? parent.workingDirectory ?? process.cwd(), afterRepositoryRoot) };
}

/** A session's run takes its place from that session. One Harness starts has no session, so its folder is all there is. */
async function locateStart(
  input: StartRunInput,
  host: RunCreateHost,
  afterRepositoryRoot: (repoRoot: string) => Promise<void>,
): Promise<StartingPlace> {
  if (!isHarnessRun(input)) return locateRun(input, host, afterRepositoryRoot);
  if (!input.workspaceCwd) throw new Error('A run Harness starts needs the folder to work in (workspaceCwd)');
  return locateFolder(input.workspaceCwd, afterRepositoryRoot);
}

/**
 * The run's candidates: what its pattern finds, or one exact look-up for each named file, in the order named and without
 * repeats. A named file that finds nothing, or is not spelled as it is on disk, is reported back rather than dropped silently.
 */
async function discoverForRun(
  input: StartRunInput,
  repoRoot: string,
  glob: string | undefined,
): Promise<{ discovered: WorkCandidate[]; notFound?: string[] }> {
  const { kind, documents } = input;
  const source = workSourceForRun({ kind });
  if (!documents) return { discovered: await source.discover(repoRoot, { kind, glob }) };
  const found = new Map<string, WorkCandidate>();
  const notFound: string[] = [];
  for (const document of new Set(documents)) {
    const [match] = await source.discover(repoRoot, { kind, file: document });
    if (match) found.set(match.ref, match);
    else notFound.push(document);
  }
  return { discovered: [...found.values()], notFound };
}

export interface PreparedRunConfig {
  config: PlanQueueRunConfig;
  routing: PlanQueueRouting;
  setAside: ResolvedRunRouting['setAside'];
  accountNotes: string[];
  checklistSetAside: boolean;
}

/**
 * A run's routing, checks and config: fixed now, validated now, so a choice the queue cannot honour refuses the run. A Linear
 * run passes `checkRouting` (the providers its teams allow, checked before anything is installed or tried) and
 * `excludedProviders` (left out when a checker is chosen), and its own entries in `extra`. A spare-time run passes `pinned`
 * and has no starting session in `place`.
 */
export async function prepareRunConfig(
  place: StartingPlace,
  input: { kind: PlanQueueKind; glob?: string; config?: Partial<PlanQueueRunConfig>; routing?: PlanQueueRoutingOverride },
  host: RunCreateHost,
  options: {
    startingProviderExclusions: string[];
    extra?: Partial<PlanQueueRunConfig>;
    checkRouting?: (routing: PlanQueueRouting) => void;
    excludedProviders?: readonly string[];
    pinned?: PlanQueuePin;
  },
): Promise<PreparedRunConfig> {
  const { parent, startFolder, repoRoot, baseBranch } = place;
  const { routing, setAside, accountNotes } = resolveRunRouting(parent, {
    ...input.routing, relaxExclusions: input.config?.relaxSettings === true, workspaceCwd: repoRoot, ...(options.pinned ? { pinned: options.pinned } : {}) }, host.routing);
  options.checkRouting?.(routing);
  await assertRoutingInstalled(routing, host.routing ?? {});
  await preflightPlanQueueRun({ routing, workspaceCwd: repoRoot, workerProvider: options.pinned?.provider ?? parent?.provider ?? 'claude', workerModel: parent?.currentModel ?? null,
    ...(options.excludedProviders ? { excludedProviders: options.excludedProviders } : {}),
    selectVerifier: selection => host.selectVerifier(selection) });
  const glob = input.glob ?? input.config?.glob;
  const defaults = await defaultRunConfigFor(repoRoot, input.kind, host.thisRepositoryRootCommit);
  const { callerGatesSetAside, ...gates } = resolveRunGates(defaults, input.config, savedChecklistFor(host.folderChecklists(), repoRoot, startFolder));
  const config: PlanQueueRunConfig = { ...defaults, ...input.config, ...gates, glob, baseBranch, routing, startingProviderExclusions: options.startingProviderExclusions, ...options.extra,
    ...(parent ? { startingSessionRoute: { provider: parent.provider, currentModel: parent.currentModel, accountProfileId: parent.accountProfileId, copilotAccountProfileId: parent.copilotAccountProfileId } } : {}) };
  await assertRunReady(repoRoot, [...config.verifierGates, ...config.postMergeGate]);
  return { config, routing, setAside, accountNotes, checklistSetAside: callerGatesSetAside };
}

/** The providers automatic choice leaves out for a run started now: the ones James's settings exclude from automation. */
export function currentProviderExclusions(host: Pick<RunCreateHost, 'routing'>): string[] {
  return AUTOMATION_PROVIDER_IDS.filter(host.routing?.isProviderExcluded ?? isProviderExcludedFromAutomation);
}

export async function createPlanQueueRun(input: StartRunInput, host: RunCreateHost): Promise<Omit<StartRunResult, 'run'> & { run: PlanQueueRun }> {
  // First, before anything is read: a Linear run is made by its own function (Step 11), never from these arguments.
  if (input.kind === 'tickets' || input.config?.linear !== undefined) throw new Error(LINEAR_RUN_NOT_HERE_MESSAGE);
  if (input.kind === 'goals') throw new Error(GOAL_RUN_NOT_HERE_MESSAGE);
  if (input.config?.capabilityRepairId !== undefined || input.config?.capabilityRepairAccountRules !== undefined
    || input.config?.startingProviderExclusions !== undefined || input.config?.capabilityRepairExcludedProviders !== undefined
    || input.config?.linearRunSession !== undefined || input.config?.capabilityRepairLinearTeams !== undefined
    || input.config?.capabilityRepairItemIds !== undefined || input.config?.correctsRepairId !== undefined) {
    throw new Error('Repair identity and inherited account restrictions are assigned only by the coordinator.');
  }
  if (input.documents && (input.glob ?? input.config?.glob) !== undefined) {
    throw new Error('Give a Plan Queue run either named files (documents) or a pattern (glob), not both.');
  }
  const startingProviderExclusions = currentProviderExclusions(host);
  const repair: { repository?: string } = {};
  const place = await locateStart(input, host, async (repoRoot) => {
    if (input.config?.capabilityRepairRepository === undefined) return;
    repair.repository = realpathSync(await repositoryRoot(input.config.capabilityRepairRepository));
    if (repair.repository !== realpathSync(repoRoot)) {
      throw new Error('Automatic capability repairs are restricted to this run’s repository. Cross-project repairs require an owner handoff.');
    }
  });
  const { repoRoot, parent } = place;
  const glob = input.glob ?? input.config?.glob;
  // A run a Linear run session starts is part of that session's work: its sessions lose Linear too
  // (`linear-run-session.ts`), so its routing is held to `LINEAR_RUN_PROVIDERS` from the start.
  const linearParent = isLinearRunSession(parent?.metadata) ? parent : undefined;
  const { config, routing, setAside, accountNotes, checklistSetAside } = await prepareRunConfig(place, input, host, {
    startingProviderExclusions,
    extra: { ...(repair.repository === undefined ? {} : { capabilityRepairRepository: repair.repository }), ...(linearParent ? { linearRunSession: true } : {}),
      ...(input.correctsRepairId ? { correctsRepairId: input.correctsRepairId } : {}) },
    ...(linearParent ? {
      checkRouting: (routing: PlanQueueRouting) => assertLinearRunSessionRouting(routing, linearParent),
      excludedProviders: providersWithoutLinearRun(),
    } : {}),
  });
  const { discovered: found, notFound } = await discoverForRun(input, repoRoot, glob);
  const discovered = isHarnessRun(input) ? withRecordedSpellings(found, host.store.listDocumentPaths()) : found;
  // A nightly run (one with an end time) leaves out the files nothing could be run in; they are not claimed.
  const { kept: documents, leftOut } = config.scheduledWindow
    ? await selectNightlyFiles(host.store, repoRoot, discovered, host.now())
    : { kept: discovered, leftOut: undefined };
  // Old landing records get their text code and tick before any step is claimed; the claiming block below has no awaits.
  if (input.kind === 'plans') {
    for (const document of documents) {
      // A plan that cannot be settled now is read as it stands: its steps with no code yet count as not landed.
      try { await settleLandedSteps(host.store, document); }
      catch (error) { logger.warn('Landed steps could not be settled', { document: document.ref, error: error instanceof Error ? error.message : String(error) }); }
    }
  }
  input.recheck?.();
  // No await from here until the items are written: reading the owned set and
  // claiming documents is atomic on the main thread, so two concurrent starts
  // cannot both claim one document.
  const now = host.now();
  const run: PlanQueueRun = {
    id: host.newId(),
    parentInstanceId: input.parentInstanceId,
    parentHistoryThreadId: parent?.historyThreadId?.trim() || null,
    kind: input.kind,
    workspaceCwd: repoRoot,
    status: 'running',
    config,
    relaxation: null,
    workerProvider: routing.workers[0]?.provider ?? null,
    workerModel: routing.workers[0]?.model ?? null,
    startedAt: now,
    endedAt: null,
  };
  host.store.upsertRun(run);
  if (config.relaxSettings) host.applyRelaxation(run);
  const excluded = claimDocumentsAndCreateItems({ store: host.store, memory: host.store.history, now: host.now, newId: host.newId },
    run, documents, input.documents ? { queueDirectly: true, keepLeftOutNotes: true } : { queueDirectly: isExactPlanQueueSelection(glob) });
  const items = host.store.listItems(run.id);
  logger.info('Plan queue run started', { runId: run.id, kind: run.kind, items: items.length, excluded: excluded.length });
  return { run, excluded, routingSetAside: setAside, accountNotes, checklistSetAside, ...(leftOut ? { leftOut } : {}), ...(notFound ? { notFound } : {}) };
}
