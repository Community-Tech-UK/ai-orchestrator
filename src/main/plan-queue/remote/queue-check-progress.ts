import { gitExec } from '../../workspace/git/git-exec';
import { readProvisionedPaths } from '../plan-queue-worktree';
import { workSourceFor } from '../plan-queue-work-sources';
import { canRouteQueueChecks, type GateInput, type PlanQueueGateReceipt, type PlanQueueGateRunner } from '../plan-queue-gate-receipts';
import type { ChecklistTurns } from '../plan-queue-checklist-turns';
import type { PlanQueueFlowHost } from '../plan-queue-host';
import type { PlanQueueItem, PlanQueueRun } from '../plan-queue.types';

/** Builds, the full suite and project-specific commands each need different permissions. */
function firstBatch(commands: string[]): string[] {
  const kind = (command: string) => command === 'npm run test:quiet' ? 'suite' : canRouteQueueChecks([command]) ? 'build' : 'project';
  const end = commands.findIndex(command => kind(command) !== kind(commands[0]!));
  return end < 0 ? commands : commands.slice(0, end);
}

export async function cleanCheckFolder(cwd: string): Promise<boolean> {
  const provisioned = await readProvisionedPaths(cwd);
  return !await gitExec(['status', '--porcelain', '--untracked-files=all', '--', '.',
    ...provisioned.map(file => ':(exclude,literal)' + file)], cwd);
}

interface Progress { key: string; receipts: PlanQueueGateReceipt[] }

/** A partial checklist never goes to a reviewer or a combined checkout. */
export class QueueCheckProgress {
  private readonly waiting = new Map<string, Progress>();

  forget(id: string): void { this.waiting.delete(id); }

  next(item: PlanQueueItem, run: PlanQueueRun): string[] {
    const commands = run.config.verifierGates;
    const count = this.waiting.get(item.id)?.receipts.length ?? 0;
    return firstBatch(count && count < commands.length ? commands.slice(count) : commands);
  }

  split(host: PlanQueueFlowHost, item: PlanQueueItem, run: PlanQueueRun): boolean {
    if (!host.remote?.strictPlacement()) return false;
    if (this.waiting.has(item.id)) return true;
    const first = firstBatch(run.config.verifierGates);
    if (first.length === run.config.verifierGates.length) return false;
    const whole = host.remote.checkPlacement(item, run);
    const start = host.remote.checkPlacement(item, run, first);
    return whole.kind === 'wait' || whole.kind !== start.kind
      || whole.kind === 'there' && start.kind === 'there' && whole.nodeName !== start.nodeName;
  }

  async run(host: PlanQueueFlowHost, gates: PlanQueueGateRunner, item: PlanQueueItem, run: PlanQueueRun, input: GateInput, turns: ChecklistTurns) {
    const key = JSON.stringify([input.cwd, input.head, input.baseSha, input.commands, input.documentKey, item.round]);
    const old = this.waiting.get(item.id);
    const progress: Progress = old?.key === key ? old : { key, receipts: [] };
    if (this.waiting.size >= 100) this.waiting.delete(this.waiting.keys().next().value!);
    this.waiting.set(item.id, progress);
    let announced = false;
    while (progress.receipts.length < input.commands.length) {
      input.signal?.throwIfAborted();
      if (progress.receipts.length && (await gitExec(['rev-parse', 'HEAD'], input.cwd) !== input.head
        || !await cleanCheckFolder(input.cwd)
        || await gitExec(['rev-parse', 'refs/heads/' + run.config.baseBranch], run.workspaceCwd) !== input.baseSha
        || JSON.stringify(await workSourceFor(item.sourceKind).reviewFingerprint(item)) !== input.documentKey)) {
        this.forget(item.id);
        return { kind: 'wait' as const, detail: 'The work changed. Waiting for fresh checks.' };
      }
      const current = host.getRun(run.id);
      if (current.status !== 'running' || current.holdReason || JSON.stringify(current.config) !== JSON.stringify(run.config)) {
        return { kind: 'wait' as const, detail: 'Waiting for the current checklist.' };
      }
      const offset = progress.receipts.length;
      const commands = firstBatch(input.commands.slice(offset));
      const route = host.remote!.checkPlacement(host.getItem(item.id), current, commands, turns);
      if (route.kind === 'wait') return { kind: 'wait' as const, detail: route.reason };
      if (route.kind === 'default' || !host.checksAdmitted(current, route.kind === 'there')) {
        return { kind: 'wait' as const, detail: 'Checks are paused or the computer is busy.' };
      }
      turns.take(item.id, route);
      const node = route.kind === 'there' ? route.nodeName : '';
      host.remote!.checking.set(item.id, node);
      host.save({ ...host.getItem(item.id), detail: 'Checks assigned to ' + (node || 'this Mac') + '.' });
      const part = await gates.run({ ...input, commands, documentKey: JSON.stringify([key, offset]),
        extraEnv: node ? { AIO_QUEUE_CHECK_NODE: node } : { AIO_REMOTE_CHECKS: 'off' },
        onExecution: () => { if (!announced) input.onExecution?.(); announced = true; } });
      input.signal?.throwIfAborted();
      if (part.some(r => r.notRun || r.timedOut)) return [...progress.receipts, ...part];
      if (part.length !== commands.length || part.some((r, i) => r.command !== commands[i] || r.head !== input.head || r.checkGroup)) {
        throw new Error('The check results do not match the requested commands.');
      }
      progress.receipts.push(...part);
    }
    this.forget(item.id);
    return progress.receipts;
  }
}
