import { describe, expect, it } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import type { WorkerNodeCapabilities } from '../../../shared/types/worker-node.types';
import { newPlanQueueItem } from '../plan-queue-state';
import { placeJob, type PlacementInput } from './plan-queue-remote-placement';
import { declaredQueueScope } from './queue-work-scope';
import { QueueWorkerPlaces } from './queue-worker-places';

function job(pc: number, mac: number, sustained = false): PlacementInput {
  const load: NonNullable<PlacementInput['load']> = {
    pair: ['pc', 'mac'],
    sample: node => ({ at: 20, intervalMs: 10_000, percent: node === 'pc' ? pc : mac, sustained }),
    started: () => false, localBusy: false,
  };
  return {
    item: { id: 'new' }, run: { kind: 'plans', workerProvider: 'claude', config: DEFAULT_PLAN_QUEUE_CONFIG.plans },
    projectKey: 'repo', jobsOn: () => 0, sessions: () => 0, useThisMac: false, load,
    computers: load.pair.map(nodeId => ({ nodeId, label: nodeId, paused: false, takesJobs: true, jobsAtOnce: 5,
      projects: { repo: { ok: true, checkedAt: 1, summary: '', problem: null } } })),
    nodes: { isConnected: () => true, capabilities: () => ({ queueJobs: 1, maxConcurrentInstances: 10,
      signIns: [{ provider: 'claude', profileId: 'legacy', state: 'signed-in' }] }) as WorkerNodeCapabilities },
  };
}

describe('two approved computers', () => {
  it.each([[40, 60, 'pc'], [95, 65, 'mac'], [60, 60, 'pc'], [65, 95, 'pc'], [70, 82, 'pc']] as const)(
    'chooses the quieter eligible computer at %i and %i', (pc, mac, nodeId) => {
      expect(placeJob(job(pc, mac))).toMatchObject({ kind: 'there', computer: { nodeId } });
    });
  it('requires both readings twice and respects a busy local worker', () => {
    const input = job(82, 80, true);
    expect(placeJob(job(82, 80)).kind).toBe('wait');
    expect(placeJob(input).kind).toBe('here');
    input.load!.localBusy = true;
    expect(placeJob(input).kind).toBe('wait');
  });
  it('never counts a pause, missing report, disconnect or missing permission as a busy machine', () => {
    const input = job(90, 90, true);
    input.computers[0].paused = true;
    expect(placeJob(input).kind).toBe('wait');
    input.computers[0].paused = false;
    input.nodes.isConnected = id => id === 'mac';
    expect(placeJob(input).kind).toBe('wait');
    input.nodes.isConnected = () => true;
    input.computers[0].takesJobs = false;
    expect(placeJob(input).kind).toBe('wait');
    input.computers[0].takesJobs = true;
    input.load!.sample = () => undefined;
    expect(placeJob(input).kind).toBe('wait');
  });
  it('waits for a fresh report after dispatch, a session, a project check or a job place', () => {
    const input = job(30, 90, true);
    input.load!.started = () => true;
    expect(placeJob(input).kind).toBe('wait');
    input.load!.started = () => false;
    input.sessions = () => 10;
    expect(placeJob(input).kind).toBe('wait');
    input.sessions = () => 0;
    input.jobsOn = () => 5;
    expect(placeJob(input).kind).toBe('wait');
    input.jobsOn = () => 0;
    input.computers[0].projects = {};
    expect(placeJob(input).kind).toBe('wait');
  });
  it('counts uncertain writers and failed saves but frees five checkpointed copies without deleting them', () => {
    const copies = Array.from({ length: 5 }, (_, i) => newPlanQueueItem(String(i), 'run', 'plan', 1, {
      state: 'awaiting-slot', checkpointCommit: 'saved', remote: { nodeId: 'mac', label: 'mac', branch: 'branch',
        lastExchangedCommit: 'saved', turnStartCommit: 'saved', turnId: null },
    }));
    const input = job(95, 65);
    const places = new QueueWorkerPlaces(copies, new Map());
    input.jobsOn = id => places.jobs(id);
    expect(places.jobs('mac')).toBe(0);
    expect(placeJob(input)).toMatchObject({ kind: 'there', computer: { nodeId: 'mac' } });
    copies[0].workerInstanceId = 'still-running';
    copies[1].remote!.turnId = 'collecting';
    copies[2].remote!.returned = false;
    copies[3].checkpointCommit = null;
    expect(new QueueWorkerPlaces(copies, new Map()).jobs('mac')).toBe(4);
  });
  it('restricts only the affected step and ignores a title, a routine mention and a fenced example', () => {
    const document = '# Worker transport\n## Step 1. Repair\nFix the worker link.\n## Step 2. Page\nShow computer names.\n~~~\nFix the worker link\n~~~';
    expect(declaredQueueScope(document, 1)).toBe('link');
    expect(declaredQueueScope(document, 2)).toBe('portable');
    expect(declaredQueueScope(document, 3)).toBe('unclear');
    for (const name of ['index.ts', 'service/windows-service-manager.ts', 'service/macos-service-manager.ts',
      'service/linux-service-manager.ts', 'cli/service-cli.ts', 'cli/install-agent-cli.ts', 'worker-supervisor.ts', 'service/config-migration.ts', 'worker-config.ts', 'discovery-client.ts', 'worker-coordinator-addresses.ts', 'coordinator-network-readiness.ts', 'worker-self-update.ts', 'reconnect-backoff.ts', 'cli/pair-cli.ts', 'worker-rpc-dispatcher.ts']) {
      expect(declaredQueueScope('Fix src/worker-agent/' + name)).toBe('link');
    }
    expect(declaredQueueScope('Fix src/worker-agent/cli/new-connection.ts')).toBe('unclear');
    expect(declaredQueueScope('Repair reconnect in src/worker-agent/unknown.ts')).toBe('unclear');
    expect(declaredQueueScope('Scope: worker transport')).toBe('unclear');
    expect(declaredQueueScope('Investigate pairing on the Windows worker.')).toBe('unclear');
    expect(declaredQueueScope('Fix the spelling of the Windows worker label.')).toBe('portable');
    expect(declaredQueueScope('Update the help page to show the test Mac.')).toBe('portable');
    expect(declaredQueueScope('Repair the Windows worker status icon.')).toBe('portable');
    expect(declaredQueueScope('Edit src/main/remote-node/worker-node-connection.ts')).toBe('link');
  });
  it('recognises abbreviated source paths and distinguishes unrelated connections across instructions', () => {
    expect(declaredQueueScope('Edit main/plan-queue/remote/queue-job-link.ts')).toBe('link');
    expect(declaredQueueScope('Edit ./main/plan-queue/remote/queue-job-link.ts')).toBe('link');
    expect(declaredQueueScope('Edit .\\main\\remote-node\\worker-node-connection.ts')).toBe('link');
    expect(declaredQueueScope('Fix disconnects in remote-node/connection-disconnect-lifecycle.ts')).toBe('link');
    expect(declaredQueueScope('Fix the connection in plan-queue/remote/queue-job-link.ts.')).toBe('link');
    expect(declaredQueueScope('Edit remote/queue-job-link.ts')).toBe('link');
    expect(declaredQueueScope('Fix the connection in connection-disconnect-lifecycle.ts.')).toBe('link');
    expect(declaredQueueScope('Repair the connection in worker-agent/router-reachability.ts.')).toBe('link');
    expect(declaredQueueScope('Fix the websocket handshake in worker-agent/local-network-address.ts.')).toBe('link');
    expect(declaredQueueScope('Fix disconnects in worker-agent/local-instance-manager.ts.')).toBe('link');
    expect(declaredQueueScope('Repair the connection in src/worker-agent/router-reachability.ts.')).toBe('unclear');
    expect(declaredQueueScope('Check worker-agent/worker-agent.ts')).toBe('link');
    expect(declaredQueueScope('Fix plan-queue-remote-* after a disconnect.')).toBe('link');
    expect(declaredQueueScope('Review workers.\nLeave out the mail connection.')).toBe('portable');
    expect(declaredQueueScope('Show the worker name.\nRead the Linear connection.')).toBe('portable');
    expect(declaredQueueScope('Show the worker name.\n\nFix the connection.')).toBe('unclear');
    expect(declaredQueueScope('Windows PC worker.\n`test the connection`')).toBe('unclear');
    expect(declaredQueueScope('Windows PC worker.\nCheck restart recovery, Pause and Resume.')).toBe('unclear');
    expect(declaredQueueScope('Worker model choice. Restart recovery must preserve the selection.')).toBe('portable');
    expect(declaredQueueScope('Review the worker.\nFix the Linear connection and the other connection.')).toBe('unclear');
  });
});
