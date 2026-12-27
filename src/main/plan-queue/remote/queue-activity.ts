import type { QueueJobComputer } from '../../../shared/types/plan-queue-computers.types';
import type { QueueActivity } from '../../../shared/types/plan-queue-computers-page.types';
import type { PlanQueueHistoryStore } from '../plan-queue-history-store';
import type { PlanQueueItem } from '../plan-queue.types';
import { recordTiming, TIMING_REASONS } from '../plan-queue-timings';
import type { Placement } from './plan-queue-remote-placement';
import type { PlanQueueRemoteDeps } from './plan-queue-remote-turns';

/** Active work only. A retained checkout waiting for review is separate from a running worker. */
export function queueActivity(deps: PlanQueueRemoteDeps, items: PlanQueueItem[], reserved: ReadonlyMap<string, string>,
  reading: ReadonlyMap<string, { node: string }>, checking: ReadonlyMap<string, string>): QueueActivity[] {
  const pair = deps.loadPair?.();
  if (!pair) return [];
  const tests = checking.size ? deps.testMachines?.() : undefined;
  const now = (deps.now ?? Date.now)();
  return [...pair, null].map(nodeId => {
    const sample = nodeId && deps.processor?.(nodeId);
    const row: QueueActivity = { nodeId, workers: 0, starting: 0, reviews: 0, checks: 0, awaiting: 0,
      ...(sample ? { percent: Math.round(sample.percent), ageSeconds: Math.floor((now - sample.at) / 1000) } : {}) };
    for (const item of items) {
      const owner = reserved.get(item.id) ?? item.remote?.nodeId;
      if ((owner || null) === nodeId) {
        if (item.state === 'preparing' || item.remote?.launchPending) row.starting++;
        else if (item.state === 'awaiting-slot') row.awaiting++;
        else if (item.workerInstanceId && (item.state === 'working' || item.state === 'fixing')) row.workers++;
      }
      if (item.state === 'verifying' && item.verifierInstanceId) {
        const reviewer = item.verifierInstanceId.startsWith('queue-readonly-') ? reading.get('review:' + item.id)?.node : null;
        if (reviewer === nodeId) row.reviews++;
      }
    }
    for (const [key, { node }] of reading) if (key.startsWith('triage:') && node === nodeId) row.reviews++;
    for (const machine of checking.values()) if (nodeId ? tests?.get(nodeId)?.nodeName === machine : !machine) row.checks++;
    return row;
  });
}

export function recordQueuePlacement(history: PlanQueueHistoryStore, deps: PlanQueueRemoteDeps,
  item: PlanQueueItem, placement: Placement, role: string, phase: 'chosen' | 'confirmed'): void {
  const label = placement.kind === 'there' ? placement.computer.label : undefined;
  const work = role === 'live' ? 'live check' : role === 'worker' ? 'job' : role;
  const note = placement.kind === 'there'
    ? phase === 'confirmed' ? `${label} returned the result.` : `${label} was chosen for this ${work}.`
    : placement.reason ?? 'This Mac was chosen for this job.';
  let pair: [string, string] | null | undefined;
  let computers: QueueJobComputer[] | undefined;
  try { pair = deps.loadPair?.(); if (pair) computers = deps.computers().list(); }
  catch { pair = null; }
  if (!pair && placement.kind === 'here' && !placement.reason) return;
  const readings = pair?.map(node => deps.processor?.(node));
  const limits = pair?.map(node => computers?.find(c => c.nodeId === node)?.jobsAtOnce);
  const now = (deps.now ?? Date.now)();
  recordTiming(history, item, TIMING_REASONS.placement, {
    where: label ? 'computer' : placement.kind, label, note, role, phase: placement.kind === 'wait' ? 'waiting' : phase,
    firstLimit: limits?.[0], secondLimit: limits?.[1],
    firstPercent: readings?.[0]?.percent, secondPercent: readings?.[1]?.percent,
    firstAgeMs: readings?.[0] && now - readings[0].at, secondAgeMs: readings?.[1] && now - readings[1].at,
  });
}
