import { ownTestMachines } from '../../../shared/utils/computers-order';
import { readTestMachines } from '../../computers/test-machine-file';
import { getRemoteNodeRosterService } from '../../remote-node/remote-node-roster-service';
import { canRouteQueueChecks } from '../plan-queue-gate-receipts';
import type { PlanQueueRemoteDeps } from './plan-queue-remote-turns';
import type { QueueScope } from './queue-work-scope';

export type CheckPlacement = { kind: 'default' } | { kind: 'here' } | { kind: 'there'; nodeName: string } | { kind: 'wait'; reason: string };

export function pairedTestMachines() {
  const roster = getRemoteNodeRosterService().list();
  const machines = ownTestMachines(roster, readTestMachines());
  return new Map([...machines].map(([node, machine]) => [node.id, machine]));
}

/** Queue permission does not grant test permission. Only explicit, unique test-machine links qualify. */
export function chooseChecks(deps: PlanQueueRemoteDeps, scope: QueueScope, commands: readonly string[]): CheckPlacement {
  try {
    const pair = deps.loadPair?.();
    if (!pair) return { kind: 'default' };
    if (scope === 'unclear') return { kind: 'wait', reason: 'Waiting for the job’s work scope to be clear.' };
    const portable = scope === 'portable';
    if (portable && commands.length && canRouteQueueChecks(commands)) {
      const tests = deps.testMachines?.();
      let best: { nodeName: string; percent: number } | undefined;
      for (const computer of deps.computers().list()) {
        const id = computer.nodeId;
        if (!pair.includes(id) || computer.paused || !deps.nodes.isConnected(id)) continue;
        const machine = tests?.get(id);
        if (!machine?.nodeName || machine.paused) continue;
        if (commands.includes('npm run test:quiet') && (!machine.testRuns || machine.platform !== 'darwin')) continue;
        if (!machine.checks && commands.some(command => command !== 'npm run test:quiet')) continue;
        const sample = deps.processor?.(id);
        if (sample && sample.percent < 80 && (!best || sample.percent < best.percent)) best = { nodeName: machine.nodeName, percent: sample.percent };
      }
      if (best) return { kind: 'there', nodeName: best.nodeName };
    }
    if ((!portable || bothBusy(deps)) && deps.useThisMac()) return { kind: 'here' };
    return { kind: 'wait', reason: 'Waiting for a computer allowed to run these checks. Check Tests and Pause in Settings, Computers.' };
  } catch { return { kind: 'wait', reason: 'Waiting for the computer settings to be readable.' }; }
}

export function bothBusy(deps: PlanQueueRemoteDeps): boolean {
  const pair = deps.loadPair?.();
  if (!pair || new Set(pair).size !== 2) return false;
  const computers = deps.computers().list();
  return pair.every(id => computers.some(c => c.nodeId === id && c.takesJobs && !c.paused)
    && deps.nodes.isConnected(id) && deps.processor?.(id)?.sustained);
}
