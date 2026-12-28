import { ownTestMachines } from '../../../shared/utils/computers-order';
import { readTestMachines } from '../../computers/test-machine-file';
import { getRemoteNodeRosterService } from '../../remote-node/remote-node-roster-service';
import { findThisRepository } from '../plan-queue-default-gates';
import { canRouteQueueChecks, hasProjectChecklist, isProjectChecklist, usesHarnessTests } from '../plan-queue-gate-receipts';
import type { ChecklistComputer, CheckPlacement, CheckRoom } from '../plan-queue-checklist-turns';
import type { PlanQueueRemoteDeps } from './plan-queue-remote-turns';
import type { PlanQueueItem, PlanQueueRun } from '../plan-queue.types';
import type { QueueScope, QueueWorkScope } from './queue-work-scope';

export function pairedTestMachines() {
  const roster = getRemoteNodeRosterService().list();
  const machines = ownTestMachines(roster, readTestMachines());
  return new Map([...machines].map(([node, machine]) => [node.id, machine]));
}

const FULL_TESTS = 'npm run test:quiet';
const UNREADABLE: CheckPlacement = { kind: 'wait', reason: 'Waiting for the computer settings to be readable.' };
const NONE_ALLOWED: CheckPlacement = { kind: 'wait', reason: 'Waiting for a computer allowed to run these checks. Check Tests and Pause in Settings, Computers.' };
const COMPUTERS_FULL: CheckPlacement = { kind: 'wait', reason: 'Waiting for other checks to finish.', full: true };
const COMPUTERS_RESTING: CheckPlacement = { kind: 'wait', reason: 'Waiting for a test computer that was just full or not working. Harness tries it again within 5 minutes.' };

/**
 * The switches on the Computers page: the full suite and another project's checklist need Tests, everything else needs
 * Checks. The one project listed also needs a Mac: `needsMac` in scripts/remote-checks/projects.js says why.
 */
function takes(machine: { paused: boolean; testRuns: boolean; checks: boolean; platform: string }, commands: readonly string[]): boolean {
  if (isProjectChecklist(commands)) return !machine.paused && machine.testRuns && machine.platform === 'darwin';
  return !machine.paused && (machine.testRuns || !commands.includes(FULL_TESTS))
    && (machine.checks || commands.every(command => command === FULL_TESTS));
}

/**
 * Without the 80% option: the first test machine in the saved order with room for a checklist it can run. When none of
 * them can be named, the scripts choose as they always have, and the checklist counts as running here. Another project's
 * has no such scripts, so it runs here only while this Mac is in use.
 */
function chooseInOrder(deps: PlanQueueRemoteDeps, commands: readonly string[], turns: CheckRoom, itemId: string): CheckPlacement {
  try {
    const machines = deps.queueChecksElsewhere?.() ? [...deps.testMachines?.().values() ?? []].filter(machine => takes(machine, commands)) : [];
    if (!machines.length) return isProjectChecklist(commands) && !deps.useThisMac() ? NONE_ALLOWED : { kind: 'default' };
    const free = machines.find(machine => turns.hasRoom(itemId, machine));
    if (free) return { kind: 'there', nodeName: free.nodeName! };
    if (deps.useThisMac() && turns.hasRoom(itemId)) return { kind: 'here' };
    return machines.every(machine => turns.isResting?.(machine.nodeName!)) ? COMPUTERS_RESTING : COMPUTERS_FULL;
  } catch { return UNREADABLE; }
}

/**
 * Queue permission does not grant test permission. Only explicit, unique test-machine links qualify. `hasRoom` is given
 * when a checklist is about to start, and leaves out the computers that are running as many as they take.
 */
export function chooseChecks(deps: PlanQueueRemoteDeps, scope: QueueScope, commands: readonly string[],
  hasRoom: (computer?: ChecklistComputer) => boolean = () => true): CheckPlacement {
  try {
    const pair = deps.loadPair?.();
    if (!pair) return { kind: 'default' };
    if (scope === 'unclear') return { kind: 'wait', reason: 'Waiting for the job’s work scope to be clear.' };
    const portable = scope === 'portable';
    let full = false;
    if (portable && commands.length && canRouteQueueChecks(commands)) {
      const tests = deps.testMachines?.();
      let best: { nodeName: string; percent: number } | undefined;
      for (const computer of deps.computers().list()) {
        const id = computer.nodeId;
        if (!pair.includes(id) || computer.paused || !deps.nodes.isConnected(id)) continue;
        const machine = tests?.get(id);
        if (!machine?.nodeName || !takes(machine, commands)) continue;
        if (!hasRoom(machine)) { full = true; continue; }
        const sample = deps.processor?.(id);
        if (sample && sample.percent < 80 && (!best || sample.percent < best.percent)) best = { nodeName: machine.nodeName, percent: sample.percent };
      }
      if (best) return { kind: 'there', nodeName: best.nodeName };
    }
    if ((!portable || bothBusy(deps)) && deps.useThisMac()) return hasRoom() ? { kind: 'here' } : COMPUTERS_FULL;
    if (full) return COMPUTERS_FULL;
    return NONE_ALLOWED;
  } catch { return UNREADABLE; }
}

export function bothBusy(deps: PlanQueueRemoteDeps): boolean {
  const pair = deps.loadPair?.();
  if (!pair || new Set(pair).size !== 2) return false;
  const computers = deps.computers().list();
  return pair.every(id => computers.some(c => c.nodeId === id && c.takesJobs && !c.paused)
    && deps.nodes.isConnected(id) && deps.processor?.(id)?.sustained);
}

/** Which computer a job's checks go to. */
export class QueueCheckPlacement {
  private readonly harness = new Set<string>();

  constructor(private readonly deps: PlanQueueRemoteDeps, private readonly scope: QueueWorkScope) {}

  isHarness(root: string): boolean { return this.harness.has(root); }

  /**
   * Only Harness's own checks and the whole checklists in PROJECT_CHECKLISTS may run elsewhere, and only its history
   * proves a folder is Harness. A folder with Harness's test command is asked again until it does, since one failed
   * look must not keep its checks here until a restart.
   */
  async learnProject(run: PlanQueueRun): Promise<void> {
    const root = run.workspaceCwd;
    if (this.harness.has(root) || !usesHarnessTests(root)) return;
    if (await findThisRepository([root])) this.harness.add(root);
  }

  choose(item: PlanQueueItem, run: PlanQueueRun, commands: readonly string[], strict: boolean, turns?: CheckRoom): CheckPlacement {
    const known = this.harness.has(run.workspaceCwd);
    if (!strict) {
      // A job that changes the test command itself has to run its own.
      const harness = known && canRouteQueueChecks(commands) && (!item.worktreePath || usesHarnessTests(item.worktreePath));
      return turns && (harness || hasProjectChecklist(run.workspaceCwd, commands))
        ? chooseInOrder(this.deps, commands, turns, item.id) : { kind: 'default' };
    }
    try {
      return chooseChecks(this.deps, this.scope.forJob(item, run), known ? commands : [],
        turns && (computer => turns.hasRoom(item.id, computer)));
    } catch { return { kind: 'wait', reason: 'Waiting for the original job and its computer restrictions.' }; }
  }
}
