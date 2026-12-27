/** Pure placement. The optional processor policy belongs to Plan Queue alone. */
import type { QueueProcessorSample } from '../../remote-node/queue-processor-samples';
import { providerName } from '../../../shared/display-names';
import type { QueueJobComputer } from '../../../shared/types/plan-queue-computers.types';
import type { WorkerNodeCapabilities } from '../../../shared/types/worker-node.types';
import { isUsableSignIn } from '../../remote-node/node-eligibility';
import { QUEUE_JOBS_PROTOCOL } from '../../remote-node/queue-job-rpc-schemas';
import type { PlanQueueItem, PlanQueueRun } from '../plan-queue.types';
import type { RemoteComputer } from './queue-job-remote';

/** What placement needs to know about the live connection to each computer. */
export interface QueueJobNodeView {
  isConnected(nodeId: string): boolean;
  capabilities(nodeId: string): WorkerNodeCapabilities | undefined;
}

export interface PlacementInput {
  run: Pick<PlanQueueRun, 'kind' | 'workerProvider' | 'config'>;
  item: Pick<PlanQueueItem, 'id'>;
  computers: readonly QueueJobComputer[];
  nodes: QueueJobNodeView;
  /** Jobs now holding a place on this computer (the caller counts them). */
  jobsOn(nodeId: string): number;
  /** Includes starts still in preparation, without counting a running session twice. */
  sessions(nodeId: string): number;
  /** The key this project's check result is stored under. */
  projectKey: string;
  /**
   * The Computers page's "Use this Mac when the others are busy or away". Off means a job some other computer could take
   * waits for one instead of running here. Absent reads as on, as the file does.
   */
  useThisMac?: boolean;
  /** Prefer the quieter worker without changing eligibility or local backup rules. */
  balance?: {
    sample(nodeId: string): QueueProcessorSample | undefined;
    started(nodeId: string, at: number): boolean;
    reserved?: string;
  };
  load?: {
    pair: readonly [string, string];
    sample(nodeId: string): QueueProcessorSample | undefined;
    started(nodeId: string, at: number): boolean;
    localBusy: boolean;
    /** A retained copy stays with its computer until a proven handoff. */
    retained?: string;
    /** This role still needs the coordinator's controls. */
    requiresCoordinator?: string;
  };
}

export type Placement =
  | { kind: 'there'; computer: RemoteComputer }
  /** `reason` is null when running here is by design or nothing takes jobs, which needs no note. */
  | { kind: 'here'; reason: string | null }
  /** This Mac is switched off for jobs and a computer that could take this one is busy, paused or away: the job holds. */
  | { kind: 'wait'; reason: string };

/** The AI tools a job on another computer can use. Their names come from `providerName`. */
const REMOTE_TOOLS: ReadonlySet<string> = new Set(['claude', 'codex']);

/** Why a computer can't take the job, and whether it might later: `soon` is true for busy, paused or away, false for a missing tool, sign-in or check. */
export interface Refusal { text: string; soon: boolean }

/** Why this computer can't take the job, in words, or null when it can. */
export function refusalFor(computer: QueueJobComputer, input: PlacementInput): string | null {
  return refusalDetail(computer, input)?.text ?? null;
}

/**
 * Lasting problems come first, from whatever is known even while the computer is paused or away, so a computer that
 * could never take the job doesn't make it wait. An away computer's report is usually gone, and then only "away" is known.
 */
function refusalDetail(computer: QueueJobComputer, input: PlacementInput): Refusal | null {
  const capabilities = input.nodes.capabilities(computer.nodeId);
  const lasting = lastingProblem(computer, input, capabilities);
  if (lasting) return { text: lasting, soon: false };
  if (computer.paused) return { text: `${computer.label} is paused`, soon: true };
  if (!input.nodes.isConnected(computer.nodeId)) return { text: `${computer.label} is away`, soon: true };
  if (input.jobsOn(computer.nodeId) >= computer.jobsAtOnce) {
    return { text: `${computer.label} already has ${computer.jobsAtOnce} job${computer.jobsAtOnce === 1 ? '' : 's'} (its limit)`, soon: true };
  }
  if (!capabilities?.maxConcurrentInstances || input.sessions(computer.nodeId) >= capabilities.maxConcurrentInstances) {
    return { text: `${computer.label} has no free session`, soon: true };
  }
  return null;
}

function lastingProblem(computer: QueueJobComputer, input: PlacementInput, capabilities: WorkerNodeCapabilities | undefined): string | null {
  const provider = input.run.workerProvider ?? undefined;
  const named = provider && provider !== 'auto' ? provider : null;
  if (named && !REMOTE_TOOLS.has(named)) return `${computer.label} only runs Claude and Codex jobs, and this one uses ${named}`;
  const reported = capabilities !== undefined || input.nodes.isConnected(computer.nodeId);
  if (reported) {
    if (capabilities?.queueJobs !== QUEUE_JOBS_PROTOCOL) return `${computer.label} needs the newer Harness before it can take jobs`;
    const signIn = signInProblem(computer, capabilities, named);
    if (signIn) return signIn;
  }
  const check = computer.projects[input.projectKey];
  if (!check) return `${computer.label} hasn't been checked for this project yet`;
  if (!check.ok && input.load) return `${computer.label} needs a passing project check`;
  if (!check.ok) return `${computer.label} failed the check for this project${check.problem ? ` (${check.problem})` : ''}`;
  return null;
}

function signInProblem(computer: QueueJobComputer, capabilities: WorkerNodeCapabilities, named: string | null): string | null {
  if (!capabilities.signIns) return `${computer.label} hasn't reported its sign-ins yet`;
  const signedIn = capabilities.signIns.filter(entry => isUsableSignIn(entry.state) && (!named || entry.provider === named));
  if (signedIn.length) return null;
  return named
    ? `${computer.label} isn't signed in to ${providerName(named)}`
    : `${computer.label} isn't signed in to Claude or Codex`;
}

/**
 * With this Mac switched off for jobs, a job waits when some computer set to take jobs is only busy, paused or away,
 * and runs here, with the reason on its timeline, only when no computer could take it at all (nothing set to take jobs,
 * a tool not signed in, a project not checked). The same words say which.
 */
export function placeJob(input: PlacementInput): Placement {
  if (input.run.kind === 'tickets' || input.run.config.linearRunSession || input.run.config.capabilityRepairLinearTeams?.length) {
    return { kind: 'here', reason: 'This job needs the ticket permissions on this Mac.' };
  }
  if (input.run.config.keepOnThisMac) return { kind: 'here', reason: null };
  if (input.load) return placeByLoad(input, input.load);
  if (input.run.kind !== 'plans') return { kind: 'here', reason: null };
  const switchedOff = input.useThisMac === false;
  const taking = input.computers.filter(computer => computer.takesJobs);
  if (!taking.length) {
    return { kind: 'here', reason: switchedOff ? 'This job runs on this Mac because no other computer is set to take Plan Queue jobs.' : null };
  }
  const refusals: Refusal[] = [];
  const ready: QueueJobComputer[] = [];
  for (const computer of taking) {
    const refusal = refusalDetail(computer, input);
    if (refusal) refusals.push(refusal);
    else ready.push(computer);
  }
  if (ready.length) {
    const { nodeId, label } = quieterWorker(ready, input);
    return { kind: 'there', computer: { nodeId, label } };
  }
  const reasons = refusals.map(refusal => refusal.text).join(', and ');
  if (switchedOff && refusals.some(refusal => refusal.soon)) {
    return { kind: 'wait', reason: `Waiting for a computer: ${reasons}. This Mac is switched off for jobs.` };
  }
  return { kind: 'here', reason: `This job runs on this Mac because ${reasons}.` };
}


/** Keep an eligible reservation during preparation. Between reports spread new
 * starts by the fraction of places taken. A tie keeps the saved order. */
function quieterWorker(ready: QueueJobComputer[], input: PlacementInput): QueueJobComputer {
  const balance = input.balance;
  if (!balance || ready.length === 1) return ready[0];
  const reserved = ready.find(c => c.nodeId === balance.reserved);
  if (reserved) return reserved;
  const candidates = ready.map(computer => {
    const id = computer.nodeId;
    const sample = balance.sample(id);
    return { computer, percent: sample?.percent, started: !!sample && balance.started(id, sample.at),
      occupied: input.jobsOn(id) / computer.jobsAtOnce };
  });
  const fresh = candidates.filter(c => c.percent !== undefined && !c.started);
  if (fresh.length) return fresh.reduce((a, b) => b.percent! < a.percent! ? b : a).computer;
  return candidates.reduce((a, b) => b.occupied < a.occupied ? b : a).computer;
}

/** A busy job list is never evidence of processor use. Compare each approved machine separately. */
function placeByLoad(input: PlacementInput, load: NonNullable<PlacementInput['load']>): Placement {
  const approved = input.computers.filter(c => c.takesJobs && load.pair.includes(c.nodeId));
  const reasons: string[] = [];
  const hot = new Set<string>();
  let best: { computer: RemoteComputer; percent: number } | undefined;
  for (const computer of approved) {
    const { nodeId, label } = computer;
    if (computer.paused || !input.nodes.isConnected(nodeId)) {
      reasons.push(label + (computer.paused ? ' is paused' : ' is away'));
      continue;
    }
    const sample = load.sample(nodeId);
    if (!sample) { reasons.push(label + ' needs a fresh processor reading'); continue; }
    if (sample.percent >= 80) {
      const setup = !load.requiresCoordinator && lastingProblem(computer, input, input.nodes.capabilities(nodeId));
      if (setup) { reasons.push(setup); continue; }
      if (sample.sustained) hot.add(nodeId);
      reasons.push(label + (sample.sustained ? ' is at or above 80%' : ' needs another reading at or above 80%'));
      continue;
    }
    if (load.requiresCoordinator) { reasons.push(load.requiresCoordinator); continue; }
    if (load.retained && nodeId !== load.retained) { reasons.push(label + ' does not hold this copy'); continue; }
    const refused = refusalFor(computer, input);
    if (refused) { reasons.push(refused); continue; }
    if (load.started(nodeId, sample.at)) { reasons.push(label + ' has just started a job'); continue; }
    // Strict comparison preserves the saved order on a tie.
    if (!best || sample.percent < best.percent) best = { computer: { nodeId, label }, percent: sample.percent };
  }
  if (best) return { kind: 'there', computer: best.computer };
  if (hot.size === 2) {
    if (load.retained) return { kind: 'wait', reason: 'Waiting for the computer holding this job to have room again.' };
    if (load.localBusy) return { kind: 'wait', reason: 'Waiting for the current job on this Mac to finish.' };
    return { kind: 'here', reason: 'Both other computers reached 80% twice in a row.' };
  }
  if (approved.length < 2) reasons.push('check Plan Queue jobs for both computers in Settings');
  return { kind: 'wait', reason: 'Waiting for a computer. ' + [...new Set(reasons)].join('. ') + '.' };
}
