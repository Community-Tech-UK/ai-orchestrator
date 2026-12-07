import { EventEmitter } from 'events';
import { beforeEach, describe, expect, it } from 'vitest';
import type { InstanceEventEnvelope, InstanceStatus } from '@contracts/types/instance-events';
import type { ProviderRuntimeEventEnvelope } from '@contracts/types/provider-runtime-events';
import {
  PlanQueueInstanceTracker,
  unreportedVerifierReason,
  type PlanQueueInstanceEventSource,
  type PlanQueueTurnOutcome,
  type TrackedInstanceSnapshot,
} from './plan-queue-instance-tracker';

/**
 * A recorded InstanceManager event stream. The fake only REPLAYS envelopes the
 * test scripts; it never derives an answer from its own state, so a tracker
 * bug cannot be hidden by the fake agreeing with it.
 */
type Recorded =
  | { channel: 'provider'; kind: 'output'; content: string; messageType?: string; messageId?: string; metadata?: Record<string, unknown> }
  | { channel: 'provider'; kind: 'complete' }
  | { channel: 'provider'; kind: 'error'; message: string; recoverable?: boolean; details?: Record<string, unknown> }
  | { channel: 'provider'; kind: 'exit'; code: number | null; signal: string | null }
  | { channel: 'status'; status: InstanceStatus; previousStatus?: InstanceStatus }
  | { channel: 'removed' };

class ReplaySource extends EventEmitter {
  snapshots = new Map<string, TrackedInstanceSnapshot>();
  private seq = 0;

  getInstance(instanceId: string): TrackedInstanceSnapshot | undefined {
    return this.snapshots.get(instanceId);
  }

  replay(instanceId: string, events: Recorded[]): void {
    for (const event of events) {
      this.seq += 1;
      if (event.channel === 'provider') {
        const { channel: _channel, ...rest } = event;
        const envelope = {
          eventId: `e${this.seq}`,
          seq: this.seq,
          timestamp: this.seq,
          provider: 'claude',
          instanceId,
          event: rest,
        } as unknown as ProviderRuntimeEventEnvelope;
        this.emit('provider:normalized-event', envelope);
      } else if (event.channel === 'status') {
        const envelope: InstanceEventEnvelope = {
          eventId: `e${this.seq}`,
          seq: this.seq,
          timestamp: this.seq,
          instanceId,
          event: { kind: 'status_changed', previousStatus: event.previousStatus ?? 'busy', status: event.status },
        };
        this.emit('instance:event', envelope);
      } else {
        this.emit('instance:removed', instanceId);
      }
    }
  }
}

let source: ReplaySource;
let outcomes: { instanceId: string; outcome: PlanQueueTurnOutcome }[];
let tracker: PlanQueueInstanceTracker;

beforeEach(() => {
  source = new ReplaySource();
  outcomes = [];
  tracker = new PlanQueueInstanceTracker(
    source as unknown as PlanQueueInstanceEventSource,
    (instanceId, outcome) => outcomes.push({ instanceId, outcome }),
  );
  tracker.attach();
  source.snapshots.set('w1', { id: 'w1', status: 'initializing', outputBuffer: [] });
});

const assistant = (content: string): Recorded => ({ channel: 'provider', kind: 'output', messageType: 'assistant', content });

describe('PlanQueueInstanceTracker', () => {
  it('waits through idle and complete while background work inhibits completion', () => {
    let busy = true;
    source = new ReplaySource();
    source.snapshots.set('w1', { id: 'w1', status: 'initializing', outputBuffer: [] });
    tracker = new PlanQueueInstanceTracker(source as unknown as PlanQueueInstanceEventSource,
      (instanceId, outcome) => outcomes.push({ instanceId, outcome }), { hasInhibitor: () => busy, on: () => undefined });
    tracker.attach();
    tracker.track('w1');
    source.replay('w1', [assistant('Waiting for checks.'), { channel: 'provider', kind: 'complete' }, { channel: 'status', status: 'idle' }]);
    expect(outcomes).toEqual([]);
    busy = false;
    source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Checks passed.'), { channel: 'status', status: 'idle' }]);
    expect(outcomes).toEqual([{ instanceId: 'w1', outcome: { kind: 'turn-complete', lastAssistantOutput: 'Checks passed.' } }]);
  });

  it('settles a held turn when the background work clears while the session is idle', async () => {
    let busy = true;
    const registry = Object.assign(new EventEmitter(), { hasInhibitor: () => busy });
    source = new ReplaySource();
    source.snapshots.set('w1', { id: 'w1', status: 'initializing', outputBuffer: [] });
    tracker = new PlanQueueInstanceTracker(source as unknown as PlanQueueInstanceEventSource,
      (instanceId, outcome) => outcomes.push({ instanceId, outcome }), registry);
    tracker.attach();
    tracker.track('w1');
    source.snapshots.set('w1', { id: 'w1', status: 'idle', outputBuffer: [] });
    source.replay('w1', [assistant('Waiting.'), { channel: 'status', status: 'idle' }]);
    expect(outcomes).toEqual([]);
    busy = false;
    registry.emit('work:inhibitor-cleared', { instanceId: 'w1' });
    await Promise.resolve();
    expect(outcomes).toEqual([{ instanceId: 'w1', outcome: { kind: 'turn-complete', lastAssistantOutput: 'Waiting.' } }]);
  });

  it('records status-only activity separately for each armed queue turn', () => {
    tracker.track('w1');
    source.replay('w1', [assistant('Checking progress.'), { channel: 'status', status: 'idle' }]);
    expect(tracker.getTurnActivity('w1')).toEqual({ toolCalls: 0, outputCharacters: 18, statusOnlyTurns: 1 });
    tracker.beginTurn('w1');
    source.emit('provider:normalized-event', { instanceId: 'w1', event: { kind: 'tool_use', toolUseId: 'read-1', toolName: 'Read' } });
    source.replay('w1', [assistant('Read the file.'), { channel: 'status', status: 'idle' }]);
    expect(tracker.getTurnActivity('w1')).toEqual({ toolCalls: 1, outputCharacters: 14, statusOnlyTurns: 0 });
  });
  it('counts tool calls that arrive as tool_use output messages, once per tool id (Claude and Codex emit no separate tool_use event)', () => {
    const toolOutput = (messageId: string, metadata: Record<string, unknown>): Recorded =>
      ({ channel: 'provider', kind: 'output', messageType: 'tool_use', content: 'Using tool: Bash', messageId, metadata });
    tracker.track('w1');
    source.replay('w1', [
      toolOutput('m1', { id: 'toolu_1', name: 'Bash' }),
      toolOutput('m2', { id: 'toolu_1', name: 'Bash' }),
      toolOutput('m3', { toolCallId: 'acp-1', name: 'read' }),
    ]);
    source.emit('provider:normalized-event', { instanceId: 'w1', event: { kind: 'tool_use', toolUseId: 'acp-1', toolName: 'read' } });
    source.replay('w1', [assistant('Done.'), { channel: 'status', status: 'idle' }]);
    expect(tracker.getTurnActivity('w1')).toEqual({ toolCalls: 2, outputCharacters: 5, statusOnlyTurns: 0 });
  });

  it('ignores the idle a fresh spawn settles into before any assistant output', () => {
    tracker.track('w1');
    source.replay('w1', [{ channel: 'status', status: 'idle', previousStatus: 'initializing' }]);
    expect(outcomes).toEqual([]);
  });

  it('reports one turn-complete for idle after assistant output, even when complete also fires', () => {
    tracker.track('w1');
    source.replay('w1', [
      { channel: 'status', status: 'busy' },
      assistant('Implemented the plan.'),
      { channel: 'provider', kind: 'complete' },
      { channel: 'status', status: 'idle' },
    ]);
    expect(outcomes).toEqual([
      { instanceId: 'w1', outcome: { kind: 'turn-complete', lastAssistantOutput: 'Implemented the plan.' } },
    ]);
  });

  describe('a turn Harness stopped on purpose', () => {
    const stop = {
      channel: 'provider', kind: 'error', recoverable: false, message: 'Stopped by Harness: this turn passed 300M tokens.',
      details: { stoppedByHarness: { reason: 'turn-token-ceiling', tokens: 301_000_000, thresholdTokens: 300_000_000 } },
    } as const;

    it('is one stopped-by-harness outcome, not a failure and not a completed turn', () => {
      tracker.track('w1');
      source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Working through the plan.'), stop, { channel: 'status', status: 'idle' }]);
      expect(outcomes).toEqual([
        { instanceId: 'w1', outcome: { kind: 'stopped-by-harness', notice: 'Stopped by Harness: this turn passed 300M tokens.' } },
      ]);
      expect(unreportedVerifierReason(outcomes[0].outcome)).toBe(stop.message);
    });

    it('is reported even when the stop arrives before any assistant output', () => {
      tracker.track('w1');
      source.replay('w1', [{ channel: 'status', status: 'busy' }, stop, { channel: 'status', status: 'idle' }]);
      expect(outcomes.map((entry) => entry.outcome.kind)).toEqual(['stopped-by-harness']);
    });

    it('ignores a repeat stop and anything that follows once the turn is settled', () => {
      tracker.track('w1');
      source.replay('w1', [stop, stop, { channel: 'provider', kind: 'error', message: 'later failure' }, { channel: 'provider', kind: 'exit', code: 1, signal: null }]);
      expect(outcomes.map((entry) => entry.outcome.kind)).toEqual(['stopped-by-harness']);
    });

    it('treats an ordinary unrecoverable error as a failure, as before', () => {
      tracker.track('w1');
      source.replay('w1', [{ channel: 'provider', kind: 'error', message: 'boom', details: { somethingElse: true } }]);
      expect(outcomes.map((entry) => entry.outcome)).toEqual([{ kind: 'failed', reason: 'boom' }]);
    });
  });

  it('stays quiet after a turn until beginTurn re-arms it, then needs fresh output', () => {
    tracker.track('w1');
    source.replay('w1', [assistant('Round one done.'), { channel: 'status', status: 'idle' }]);
    // James chats with the idle worker: not a queue round.
    source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Sure.'), { channel: 'status', status: 'idle' }]);
    expect(outcomes).toHaveLength(1);

    tracker.beginTurn('w1');
    source.replay('w1', [{ channel: 'status', status: 'idle' }]);
    expect(outcomes).toHaveLength(1);
    source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Fixed the findings.'), { channel: 'status', status: 'idle' }]);
    expect(outcomes.at(-1)).toEqual({
      instanceId: 'w1',
      outcome: { kind: 'turn-complete', lastAssistantOutput: 'Fixed the findings.' },
    });
  });

  it('classifies a clean turn that ends on a provider limit notice', () => {
    tracker.track('w1');
    source.replay('w1', [
      assistant("You've hit your session limit · resets 6:30pm (Europe/London)"),
      { channel: 'status', status: 'idle' },
    ]);
    expect(outcomes[0].outcome.kind).toBe('provider-limit');
  });

  it('classifies a Cursor turn refused for spent usage as a provider limit, not finished work', () => {
    tracker.track('w1');
    source.replay('w1', [assistant('\n\nUpgrade your plan to continue'), { channel: 'status', status: 'idle' }]);
    expect(outcomes[0].outcome).toEqual({ kind: 'provider-limit', notice: 'provider_limit: Upgrade your plan to continue' });
  });

  it('reports waiting_for_input as needs-input and re-arms when James answers in the session', () => {
    tracker.track('w1');
    source.replay('w1', [assistant('Which retention period?'), { channel: 'status', status: 'waiting_for_input' }]);
    expect(outcomes[0]).toEqual({
      instanceId: 'w1',
      outcome: { kind: 'needs-input', status: 'waiting_for_input', lastAssistantOutput: 'Which retention period?' },
    });
    source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Done with 30 days.'), { channel: 'status', status: 'idle' }]);
    expect(outcomes[1].outcome).toEqual({ kind: 'turn-complete', lastAssistantOutput: 'Done with 30 days.' });
  });

  it('does not treat shutdown termination as a worker failure', () => {
    tracker.track('w1');
    tracker.noteAppShutdown();
    source.replay('w1', [{ channel: 'status', status: 'terminated', previousStatus: 'busy' }]);
    expect(outcomes).toEqual([]);
    expect(tracker.isTracked('w1')).toBe(true);
  });

  it.each<Recorded>([
    { channel: 'provider', kind: 'error', message: 'Adapter stopped during shutdown' },
    { channel: 'provider', kind: 'error', message: 'shutdown error', recoverable: false },
    { channel: 'provider', kind: 'exit', code: null, signal: 'SIGTERM' },
    { channel: 'provider', kind: 'exit', code: 1, signal: null },
    { channel: 'removed' },
  ])('preserves tracked work during shutdown event %j', (event) => {
    tracker.track('w1');
    tracker.noteAppShutdown();
    source.replay('w1', [event]);

    expect(outcomes).toEqual([]);
    expect(tracker.isTracked('w1')).toBe(true);
  });

  it('does not start verification from a completion arriving during shutdown', () => {
    tracker.track('w1');
    source.replay('w1', [assistant('Partial work preserved.')]);
    tracker.noteAppShutdown();
    source.replay('w1', [{ channel: 'provider', kind: 'complete' }, { channel: 'status', status: 'idle' }]);

    expect(outcomes).toEqual([]);
    expect(tracker.isTracked('w1')).toBe(true);
  });

  it('fails on a non-zero exit mid-turn but not on the exit of an idle, hibernated worker', () => {
    tracker.track('w1');
    source.replay('w1', [assistant('Done.'), { channel: 'status', status: 'idle' }]);
    source.replay('w1', [
      { channel: 'status', status: 'hibernating' },
      { channel: 'provider', kind: 'exit', code: null, signal: 'SIGTERM' },
      { channel: 'status', status: 'hibernated' },
    ]);
    expect(outcomes.map((o) => o.outcome.kind)).toEqual(['turn-complete']);

    tracker.beginTurn('w1');
    source.replay('w1', [{ channel: 'status', status: 'busy' }, { channel: 'provider', kind: 'exit', code: 1, signal: null }]);
    expect(outcomes.at(-1)?.outcome).toEqual({ kind: 'failed', reason: 'instance exited with code 1' });
  });

  it('reports failure statuses and removal even after the turn settled, once', () => {
    tracker.track('w1');
    source.replay('w1', [assistant('Done.'), { channel: 'status', status: 'idle' }, { channel: 'removed' }, { channel: 'removed' }]);
    expect(outcomes.map((o) => o.outcome.kind)).toEqual(['turn-complete', 'failed']);
    expect(tracker.isTracked('w1')).toBe(false);
  });

  it('reconciles a turn that already finished before track() was called', () => {
    source.snapshots.set('w1', {
      id: 'w1',
      status: 'idle',
      outputBuffer: [{ type: 'user', content: 'go' }, { type: 'assistant', content: 'Finished before tracking.' }],
    });
    tracker.track('w1');
    expect(outcomes).toEqual([
      { instanceId: 'w1', outcome: { kind: 'turn-complete', lastAssistantOutput: 'Finished before tracking.' } },
    ]);
  });

  it('ignores untracked instances and recoverable errors', () => {
    source.replay('other', [assistant('x'), { channel: 'status', status: 'idle' }]);
    tracker.track('w1');
    source.replay('w1', [{ channel: 'provider', kind: 'error', message: 'transient', recoverable: true }]);
    expect(outcomes).toEqual([]);
  });
});
