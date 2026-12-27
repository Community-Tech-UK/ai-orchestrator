import { describe, expect, it, vi } from 'vitest';
import { PlanQueueGateRunner } from '../plan-queue-gate-receipts';
import { newPlanQueueItem } from '../plan-queue-state';
import { recordSessionStart } from '../plan-queue-timings';
import { recordQueuePlacement } from './queue-activity';

describe('queue location evidence', () => {
  it('separates a choice, a worker start and a reserved read-only session', () => {
    const item = newPlanQueueItem('job', 'run', 'plan', 1);
    const history = { recordEvent: vi.fn(), openUsageStretchAt: () => undefined };
    const host = { history, getItem: () => item, remote: {} };
    recordQueuePlacement(history as never, {} as never, item, { kind: 'there', computer: { nodeId: 'pc', label: 'Windows' } }, 'worker', 'chosen');
    item.remote = { nodeId: 'pc', label: 'Windows', branch: 'job', instanceId: 'worker', turnId: 'turn',
      turnStartCommit: 'start', lastExchangedCommit: 'start' };
    recordSessionStart(host as never, item.id, 'worker', 'worker', 'codex', null);
    recordSessionStart(host as never, item.id, 'checker', 'queue-readonly-job', 'claude', null);
    recordSessionStart(host as never, item.id, 'checker', 'local', 'claude', null);
    const events = history.recordEvent.mock.calls.map(([event]) => JSON.parse(event.detailHead));
    expect(events.map(event => [event.phase, event.where, event.label])).toEqual([
      ['chosen', 'computer', 'Windows'], ['started', 'computer', 'Windows'],
      ['reserved', undefined, undefined], ['started', 'here', undefined],
    ]);
  });

  it('does not confirm a denied check or replay a confirmation from cache', async () => {
    const onConfirmed = vi.fn();
    const runner = new PlanQueueGateRunner(async () => ({ exitCode: 0, output: '' }), () => 'tree');
    const input = { cwd: 'repo', head: 'head', commands: ['custom'], onConfirmed };
    await runner.run({ ...input, extraEnv: { AIO_QUEUE_CHECK_NODE: 'pc' } });
    expect(onConfirmed).not.toHaveBeenCalled();
    const local = { ...input, extraEnv: { AIO_REMOTE_CHECKS: 'off' } };
    await runner.run(local);
    await runner.run(local);
    expect(onConfirmed.mock.calls).toEqual([[null]]);
  });
});
