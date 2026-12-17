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
import { CLAUDE_API_ERROR_REPLY } from '../cli/adapters/claude-api-error-reply';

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
/** A reply Claude Code wrote itself to report a failed API call, as its adapter labels it (`claude-api-error-reply.ts`). */
const claudeError = (content: string): Recorded => ({ ...assistant(content), metadata: { [CLAUDE_API_ERROR_REPLY]: true } } as Recorded);
/** A turn's end is judged a tick after it is reported; let that tick (and any promise it waits on) pass. */
const tick = async (): Promise<void> => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };

describe('PlanQueueInstanceTracker', () => {
  it('waits through idle and complete while background work inhibits completion', async () => {
    let busy = true;
    source = new ReplaySource();
    source.snapshots.set('w1', { id: 'w1', status: 'initializing', outputBuffer: [] });
    tracker = new PlanQueueInstanceTracker(source as unknown as PlanQueueInstanceEventSource,
      (instanceId, outcome) => outcomes.push({ instanceId, outcome }), { hasInhibitor: () => busy, on: () => undefined });
    tracker.attach();
    tracker.track('w1', 'the task');
    source.replay('w1', [assistant('Waiting for checks.'), { channel: 'provider', kind: 'complete' }, { channel: 'status', status: 'idle' }]);
    await tick();
    expect(outcomes).toEqual([]);
    busy = false;
    source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Checks passed.'), { channel: 'status', status: 'idle' }]);
    await tick();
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
    tracker.track('w1', 'the task');
    source.snapshots.set('w1', { id: 'w1', status: 'idle', outputBuffer: [] });
    source.replay('w1', [assistant('Waiting.'), { channel: 'status', status: 'idle' }]);
    expect(outcomes).toEqual([]);
    busy = false;
    registry.emit('work:inhibitor-cleared', { instanceId: 'w1' });
    await tick();
    expect(outcomes).toEqual([{ instanceId: 'w1', outcome: { kind: 'turn-complete', lastAssistantOutput: 'Waiting.' } }]);
  });

  it('records status-only activity separately for each armed queue turn', () => {
    tracker.track('w1', 'the task');
    source.replay('w1', [assistant('Checking progress.'), { channel: 'status', status: 'idle' }]);
    expect(tracker.getTurnActivity('w1')).toEqual({ toolCalls: 0, outputCharacters: 18, statusOnlyTurns: 1 });
    tracker.beginTurn('w1', 'the task');
    source.emit('provider:normalized-event', { instanceId: 'w1', event: { kind: 'tool_use', toolUseId: 'read-1', toolName: 'Read' } });
    source.replay('w1', [assistant('Read the file.'), { channel: 'status', status: 'idle' }]);
    expect(tracker.getTurnActivity('w1')).toEqual({ toolCalls: 1, outputCharacters: 14, statusOnlyTurns: 0 });
  });
  it('calls a turn a connection failure when it said only that after its last tool call, and not when it answered first', async () => {
    const lost = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)";
    tracker.track('w1', 'the task');
    source.replay('w1', [claudeError(lost), { channel: 'status', status: 'idle' }]);
    expect(tracker.isConnectionFailureTurn('w1')).toBe(true);
    tracker.beginTurn('w1', 'the task');
    source.replay('w1', [assistant('Everything is done and the plan is updated.'), claudeError(lost), { channel: 'status', status: 'idle' }]);
    await tick();
    expect(outcomes.at(-1)?.outcome).toEqual({ kind: 'turn-complete', lastAssistantOutput: lost });
    expect(tracker.isConnectionFailureTurn('w1')).toBe(false);
    tracker.beginTurn('w1', 'the task');
    source.replay('w1', [claudeError(lost), claudeError(lost), { channel: 'status', status: 'idle' }]);
    expect(tracker.isConnectionFailureTurn('w1')).toBe(true);
  });

  // 17 December 2026: the wording alone decided, and both a real Claude message was missed and a worker's own words were
  // taken for one. Claude's label decides now, with the shared wordings as a second check.
  it.each([
    'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)',
    'API Error: Connection lost mid-response.',
    "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)",
  ])('calls a turn a connection failure when Claude labelled its own reply %s', (lost) => {
    tracker.track('w1', 'the task');
    source.replay('w1', [claudeError(lost), { channel: 'status', status: 'idle' }]);
    expect(tracker.isConnectionFailureTurn('w1')).toBe(true);
  });

  it.each([
    ['the worker wrote it, unlabelled', assistant('Error: connection reset. Regression tests pass.')],
    ['the worker wrote it, unlabelled', assistant('Error: connection reset swallowed by retry wrapper; rethrown.')],
    ['the worker wrote it, unlabelled', assistant("API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)")],
    ['the worker wrote it, unlabelled', assistant('API Error: Connection lost mid-response.')],
    ['the worker wrote it, unlabelled', assistant('Error: connection lost was the fixture label. All tests pass.')],
    ['Claude labelled it, but it is not a connection failure', claudeError('API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}')],
  ])('does not call a turn a connection failure when %s', (_why, reply) => {
    tracker.track('w1', 'the task');
    source.replay('w1', [reply, { channel: 'status', status: 'idle' }]);
    expect(tracker.isConnectionFailureTurn('w1')).toBe(false);
  });

  // LT-1385 (16 December 2026 live check): a worker part way through its commands lost the connection; its turn ended with
  // the error after a command, and the queue sent a reminder while still offline.
  it('calls a turn cut off by the connection after its commands a connection failure', () => {
    const lost = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)";
    const command = (messageId: string): Recorded => ({ channel: 'provider', kind: 'output', messageType: 'tool_use', content: 'Using tool: Bash', messageId });
    tracker.track('w1', 'the task');
    source.replay('w1', [assistant('Running the tests.'), command('t1'), assistant('Now the lint.'), command('t2'), claudeError(lost), { channel: 'status', status: 'idle' }]);
    expect(tracker.isConnectionFailureTurn('w1')).toBe(true);
    tracker.beginTurn('w1', 'the task');
    source.emit('provider:normalized-event', { instanceId: 'w1', event: { kind: 'tool_use', toolUseId: 'read-1', toolName: 'Read' } });
    source.replay('w1', [claudeError(lost), { channel: 'status', status: 'idle' }]);
    expect(tracker.isConnectionFailureTurn('w1')).toBe(true);
    // An answer after the last command finished the turn; so did a command after the error, which the model went on to run.
    tracker.beginTurn('w1', 'the task');
    source.replay('w1', [command('t3'), assistant('All done.'), claudeError(lost), { channel: 'status', status: 'idle' }]);
    expect(tracker.isConnectionFailureTurn('w1')).toBe(false);
    tracker.beginTurn('w1', 'the task');
    source.replay('w1', [claudeError(lost), command('t4'), assistant('Carried on.'), { channel: 'status', status: 'idle' }]);
    expect(tracker.isConnectionFailureTurn('w1')).toBe(false);
  });

  // Verifier round 5: a worker ran a command, then wrote about the network code it had changed, in words that open like an error.
  it('does not call a turn a connection failure when it ends on prose about a network error after a command', () => {
    tracker.track('w1', 'the task');
    source.emit('provider:normalized-event', { instanceId: 'w1', event: { kind: 'tool_use', toolUseId: 'edit-1', toolName: 'Edit' } });
    source.replay('w1', [assistant('Error: connection reset was being swallowed by the retry wrapper, now rethrown.'), { channel: 'status', status: 'idle' }]);
    expect(tracker.isConnectionFailureTurn('w1')).toBe(false);
  });

  // Verifier, 17 December 2026: a fix round's instruction lost the connection, and the resend found the first prompt instead,
  // because the queue's own inputs are recorded as `system` messages and the search looked only at `user` ones.
  describe('the input that started the turn', () => {
    const harnessInput = (content: string) => ({ type: 'system', content, metadata: { internalInput: { actor: 'harness', source: 'plan-queue' } } });

    it('is the prompt the queue sent, whatever the transcript holds', () => {
      source.snapshots.set('w1', { id: 'w1', status: 'idle', outputBuffer: [{ type: 'user', content: 'original implementation prompt' }] });
      tracker.track('w1', 'original implementation prompt');
      expect(tracker.turnPrompt('w1')).toBe('original implementation prompt');
      tracker.beginTurn('w1', 'latest fix-round prompt');
      expect(tracker.turnPrompt('w1')).toBe('latest fix-round prompt');
    });

    it('is read from the transcript for a session the queue re-attached, counting Harness\'s own inputs and not its notices', () => {
      source.snapshots.set('w1', { id: 'w1', status: 'busy', outputBuffer: [
        { type: 'user', content: 'original implementation prompt' },
        { type: 'assistant', content: 'Done.' },
        harnessInput('latest fix-round prompt'),
        { type: 'system', content: 'Context compacted.' },
        { type: 'assistant', content: 'Fixing it.' },
      ] });
      tracker.track('w1', null);
      expect(tracker.turnPrompt('w1')).toBe('latest fix-round prompt');
    });

    // Verifier round 2 (17 December 2026): a re-attached session was judged on its newest reply alone, so an answer before
    // the error, or an error from a turn before the newest input, made the queue send the turn again.
    describe('when the queue re-attaches to a session after a restart', () => {
      const lost = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)";
      const labelled = (content: string) => ({ type: 'assistant', content, metadata: { [CLAUDE_API_ERROR_REPLY]: true } });
      const reattach = async (outputBuffer: TrackedInstanceSnapshot['outputBuffer']) => {
        source.snapshots.set('w1', { id: 'w1', status: 'idle', outputBuffer });
        tracker.track('w1', null);
        await tick();
      };

      it('reads a turn that answered before the error as answered, as it was live', async () => {
        await reattach([harnessInput('latest fix-round prompt'), { type: 'assistant', content: 'Everything is done.' }, labelled(lost)]);
        expect(outcomes.at(-1)?.outcome).toEqual({ kind: 'turn-complete', lastAssistantOutput: lost });
        expect(tracker.isConnectionFailureTurn('w1')).toBe(false);
      });

      it('does not read an error from a turn before the newest input as this turn\'s', async () => {
        await reattach([{ type: 'user', content: 'the task' }, labelled(lost), harnessInput('reminder to report')]);
        expect(tracker.isConnectionFailureTurn('w1')).toBe(false);
      });

      it('reads a turn that said only the error after its input, and after its last command, as cut off', async () => {
        await reattach([{ type: 'user', content: 'the task' }, { type: 'assistant', content: 'Old answer.' }, harnessInput('reminder to report'),
          { type: 'assistant', content: 'Running the tests.' }, { type: 'tool_use', content: 'Using tool: Bash' }, labelled(lost)]);
        expect(outcomes.at(-1)?.outcome).toEqual({ kind: 'turn-complete', lastAssistantOutput: lost });
        expect(tracker.isConnectionFailureTurn('w1')).toBe(true);
        expect(tracker.turnPrompt('w1')).toBe('reminder to report');
      });
    });

    it('is James\'s answer when he answered a worker that stopped for input', async () => {
      tracker.track('w1', 'the task');
      source.replay('w1', [assistant('Which branch should I use?'), { channel: 'status', status: 'waiting_for_input' }]);
      await tick();
      expect(outcomes.at(-1)?.outcome.kind).toBe('needs-input');
      source.snapshots.set('w1', { id: 'w1', status: 'busy', outputBuffer: [{ type: 'user', content: 'the task' }, { type: 'user', content: 'Use main.' }] });
      source.replay('w1', [{ channel: 'status', status: 'busy', previousStatus: 'waiting_for_input' }]);
      expect(tracker.turnPrompt('w1')).toBe('Use main.');
    });
  });

  it('counts tool calls that arrive as tool_use output messages, once per tool id (Claude and Codex emit no separate tool_use event)', () => {
    const toolOutput = (messageId: string, metadata: Record<string, unknown>): Recorded =>
      ({ channel: 'provider', kind: 'output', messageType: 'tool_use', content: 'Using tool: Bash', messageId, metadata });
    tracker.track('w1', 'the task');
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
    tracker.track('w1', 'the task');
    source.replay('w1', [{ channel: 'status', status: 'idle', previousStatus: 'initializing' }]);
    expect(outcomes).toEqual([]);
  });

  it('reports one turn-complete for idle after assistant output, even when complete also fires', async () => {
    tracker.track('w1', 'the task');
    source.replay('w1', [
      { channel: 'status', status: 'busy' },
      assistant('Implemented the plan.'),
      { channel: 'provider', kind: 'complete' },
      { channel: 'status', status: 'idle' },
    ]);
    await tick();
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
      tracker.track('w1', 'the task');
      source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Working through the plan.'), stop, { channel: 'status', status: 'idle' }]);
      expect(outcomes).toEqual([
        { instanceId: 'w1', outcome: { kind: 'stopped-by-harness', notice: 'Stopped by Harness: this turn passed 300M tokens.' } },
      ]);
      expect(unreportedVerifierReason(outcomes[0].outcome)).toBe(stop.message);
    });

    it('is reported even when the stop arrives before any assistant output', () => {
      tracker.track('w1', 'the task');
      source.replay('w1', [{ channel: 'status', status: 'busy' }, stop, { channel: 'status', status: 'idle' }]);
      expect(outcomes.map((entry) => entry.outcome.kind)).toEqual(['stopped-by-harness']);
    });

    it('ignores a repeat stop and anything that follows once the turn is settled', () => {
      tracker.track('w1', 'the task');
      source.replay('w1', [stop, stop, { channel: 'provider', kind: 'error', message: 'later failure' }, { channel: 'provider', kind: 'exit', code: 1, signal: null }]);
      expect(outcomes.map((entry) => entry.outcome.kind)).toEqual(['stopped-by-harness']);
    });

    it('treats an ordinary unrecoverable error as a failure, once Harness has had its say', async () => {
      tracker.track('w1', 'the task');
      source.replay('w1', [{ channel: 'provider', kind: 'error', message: 'boom', details: { somethingElse: true } }]);
      await new Promise((resolve) => setImmediate(resolve));
      expect(outcomes.map((entry) => entry.outcome)).toEqual([{ kind: 'failed', reason: 'boom' }]);
    });
  });

  it('stays quiet after a turn until beginTurn re-arms it, then needs fresh output', async () => {
    tracker.track('w1', 'the task');
    source.replay('w1', [assistant('Round one done.'), { channel: 'status', status: 'idle' }]);
    await tick();
    // James chats with the idle worker: not a queue round.
    source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Sure.'), { channel: 'status', status: 'idle' }]);
    await tick();
    expect(outcomes).toHaveLength(1);

    tracker.beginTurn('w1', 'the task');
    source.replay('w1', [{ channel: 'status', status: 'idle' }]);
    await tick();
    expect(outcomes).toHaveLength(1);
    source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Fixed the findings.'), { channel: 'status', status: 'idle' }]);
    await tick();
    expect(outcomes.at(-1)).toEqual({
      instanceId: 'w1',
      outcome: { kind: 'turn-complete', lastAssistantOutput: 'Fixed the findings.' },
    });
  });

  it('classifies a clean turn that ends on a provider limit notice', async () => {
    tracker.track('w1', 'the task');
    source.replay('w1', [
      assistant("You've hit your session limit · resets 6:30pm (Europe/London)"),
      { channel: 'status', status: 'idle' },
    ]);
    await tick();
    expect(outcomes[0].outcome.kind).toBe('provider-limit');
  });

  it('classifies a Cursor turn refused for spent usage as a provider limit, not finished work', async () => {
    tracker.track('w1', 'the task');
    source.replay('w1', [assistant('\n\nUpgrade your plan to continue'), { channel: 'status', status: 'idle' }]);
    await tick();
    expect(outcomes[0].outcome).toEqual({ kind: 'provider-limit', notice: 'provider_limit: Upgrade your plan to continue', resumeAt: null });
  });

  describe('a turn Harness stopped on a usage limit (usage-overage stop)', () => {
    const parked = (instanceId = 'w1'): void => {
      source.emit('instance:provider-limit-parked', { instanceId, provider: 'claude', resumeAt: Date.UTC(2026, 11, 11, 22), autoResume: false, assumedReset: false });
    };

    it('is a provider limit when the park arrives mid-turn, even though the last text is ordinary', async () => {
      tracker.track('w1', 'the task');
      source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant("I'll read the plan and check what's already committed on the branch before continuing.")]);
      parked();
      expect(outcomes).toEqual([{ instanceId: 'w1', outcome: { kind: 'provider-limit', notice: 'provider_limit: claude usage limit reached; it is expected to reset at 2026-12-11T22:00:00.000Z', resumeAt: Date.UTC(2026, 11, 11, 22) } }]);
      source.replay('w1', [{ channel: 'status', status: 'idle' }]);
      await tick();
      expect(outcomes).toHaveLength(1);
    });

    it('is a provider limit when the interrupted turn goes idle before the park event, because the session is held', async () => {
      tracker.track('w1', 'the task');
      source.snapshots.set('w1', { id: 'w1', status: 'idle', outputBuffer: [], waitReason: { kind: 'quota-park', provider: 'claude', resumeAt: Date.UTC(2026, 11, 11, 22) } });
      source.replay('w1', [assistant('Reading the plan now.'), { channel: 'status', status: 'idle' }]);
      await tick();
      expect(outcomes.map((o) => o.outcome)).toEqual([expect.objectContaining({ kind: 'provider-limit', resumeAt: Date.UTC(2026, 11, 11, 22) })]);
      parked();
      expect(outcomes).toHaveLength(1);
    });

    // Verifier, third round of 15 December 2026: the adapter reports a turn's end (complete, then idle) before, in the same
    // task, Harness parks it on a limit read from the turn's own data (instance-communication.ts publishes `complete`, then
    // calls onProviderLimitTurn). The text is ordinary, so only the park says the turn stopped on a limit.
    it('is a provider limit when Harness parks the session straight after the turn reports its end with ordinary text', async () => {
      tracker.track('w1', 'the task');
      source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Ran the checks; all green.'), { channel: 'provider', kind: 'complete' }, { channel: 'status', status: 'idle' }]);
      source.snapshots.set('w1', { id: 'w1', status: 'idle', outputBuffer: [], waitReason: { kind: 'quota-park', provider: 'claude', resumeAt: Date.UTC(2026, 11, 11, 22) } });
      parked();
      await tick();
      expect(outcomes).toEqual([{ instanceId: 'w1', outcome: { kind: 'provider-limit', notice: 'provider_limit: claude usage limit reached; it is expected to reset at 2026-12-11T22:00:00.000Z', resumeAt: Date.UTC(2026, 11, 11, 22) } }]);
    });

    it('ignores a park for an instance the queue is not tracking, and a turn that already settled', async () => {
      parked('other');
      tracker.track('w1', 'the task');
      source.replay('w1', [assistant('Done.'), { channel: 'status', status: 'idle' }]);
      await tick();
      parked();
      expect(outcomes.map((o) => o.outcome.kind)).toEqual(['turn-complete']);
    });

    it('is a provider limit for the next turn when the park came between the idle and the re-arm (a failed account switch)', async () => {
      tracker.track('w1', 'the task');
      source.replay('w1', [assistant('Reading the plan now.'), { channel: 'status', status: 'idle' }]);
      await tick();
      expect(outcomes.map((o) => o.outcome.kind)).toEqual(['turn-complete']);
      // The switch failed after the idle: the park event finds the turn settled, then the queue re-arms to send its reminder.
      parked();
      source.snapshots.set('w1', { id: 'w1', status: 'idle', outputBuffer: [], waitReason: { kind: 'quota-park', provider: 'claude', resumeAt: Date.UTC(2026, 11, 11, 22) } });
      tracker.beginTurn('w1', 'the task');
      await tick();
      expect(outcomes.map((o) => o.outcome.kind)).toEqual(['turn-complete', 'provider-limit']);
    });

    it('re-arms quietly when the session is not held, and a park after the re-arm still settles the turn once', async () => {
      tracker.track('w1', 'the task');
      source.replay('w1', [assistant('Reading the plan now.'), { channel: 'status', status: 'idle' }]);
      await tick();
      source.snapshots.set('w1', { id: 'w1', status: 'idle', outputBuffer: [] });
      tracker.beginTurn('w1', 'the task');
      await tick();
      expect(outcomes.map((o) => o.outcome.kind)).toEqual(['turn-complete']);
      parked();
      parked();
      expect(outcomes.map((o) => o.outcome.kind)).toEqual(['turn-complete', 'provider-limit']);
    });

    it('leaves an ordinary turn alone when the session is waiting for some other reason', async () => {
      tracker.track('w1', 'the task');
      source.snapshots.set('w1', { id: 'w1', status: 'idle', outputBuffer: [], waitReason: { kind: 'backoff' } });
      source.replay('w1', [assistant('Done.'), { channel: 'status', status: 'idle' }]);
      await tick();
      expect(outcomes.map((o) => o.outcome.kind)).toEqual(['turn-complete']);
    });

    // Plan Queue limit-wait repair, 14 December 2026: an hour Harness guessed because no source knew the reset is a holding time, not a reset.
    it('gives no reset time for a hold Harness guessed, from the park event or from the held session', async () => {
      const guessed = { kind: 'provider-limit', notice: 'provider_limit: claude usage limit reached; no reset time is known', resumeAt: null };
      tracker.track('w1', 'the task');
      source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Reading the plan now.')]);
      source.emit('instance:provider-limit-parked', { instanceId: 'w1', provider: 'claude', resumeAt: Date.UTC(2026, 11, 11, 22), autoResume: false, assumedReset: true });
      source.snapshots.set('w1', { id: 'w1', status: 'idle', outputBuffer: [], waitReason: { kind: 'quota-park', provider: 'claude', resumeAt: Date.UTC(2026, 11, 11, 22), assumedReset: true } });
      tracker.beginTurn('w1', 'the task');
      await tick();
      expect(outcomes.map((o) => o.outcome)).toEqual([guessed, guessed]);
    });

    // Plan Queue limit-wait repair, 14 December 2026: a pre-send hold can take the first prompt before the queue starts watching, and that session never replies.
    it('is a provider limit when the session was already held, with no reply, before tracking attached', async () => {
      source.snapshots.set('w1', { id: 'w1', status: 'idle', outputBuffer: [{ type: 'user', content: 'go' }], waitReason: { kind: 'quota-park', provider: 'claude', resumeAt: Date.UTC(2026, 11, 11, 22) } });
      tracker.track('w1', 'the task');
      expect(outcomes).toEqual([]);
      await tick();
      expect(outcomes).toEqual([{ instanceId: 'w1', outcome: { kind: 'provider-limit', notice: 'provider_limit: claude usage limit reached; it is expected to reset at 2026-12-11T22:00:00.000Z', resumeAt: Date.UTC(2026, 11, 11, 22) } }]);
      parked();
      source.replay('w1', [{ channel: 'status', status: 'idle' }]);
      await tick();
      expect(outcomes).toHaveLength(1);
    });

    // Verifier round 1, 15 December 2026: a reviewer whose reminders were spent went idle while Harness was still trying to
    // move it to another account; the move failed and parked it after the idle, and the round was counted as a failed review.
    describe('when the turn ends while Harness is moving the session to another account', () => {
      let finishMove: (sentOn: boolean) => void;
      let failMove: (error: Error) => void;
      let moving: boolean;
      const held = { kind: 'quota-park', provider: 'claude', resumeAt: Date.UTC(2026, 11, 11, 22) } as const;

      beforeEach(() => {
        moving = true;
        const move = new Promise<boolean>((resolve, reject) => { finishMove = resolve; failMove = reject; });
        tracker = new PlanQueueInstanceTracker(source as unknown as PlanQueueInstanceEventSource,
          (instanceId, outcome) => outcomes.push({ instanceId, outcome }), undefined,
          { accountMoveSettled: () => (moving ? move : null) });
        tracker.attach();
      });

      it('is a provider limit when the move fails and Harness parks the session after the idle', async () => {
        tracker.track('w1', 'the task');
        source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Running the checks now.'), { channel: 'status', status: 'idle' }]);
        await tick();
        expect(outcomes).toEqual([]);
        source.snapshots.set('w1', { id: 'w1', status: 'idle', outputBuffer: [], waitReason: held });
        parked();
        moving = false;
        finishMove(false);
        await tick();
        expect(outcomes.map((o) => o.outcome)).toEqual([expect.objectContaining({ kind: 'provider-limit', resumeAt: held.resumeAt })]);
      });

      it('is a provider limit when the session is held by the time a failed move settles, even with no park event', async () => {
        tracker.track('w1', 'the task');
        source.replay('w1', [assistant('Running the checks now.'), { channel: 'status', status: 'idle' }]);
        await tick();
        source.snapshots.set('w1', { id: 'w1', status: 'idle', outputBuffer: [], waitReason: held });
        moving = false;
        finishMove(false);
        await tick();
        expect(outcomes.map((o) => o.outcome.kind)).toEqual(['provider-limit']);
      });

      it('is an ordinary turn when the move fails and nothing holds the session, or the move itself throws', async () => {
        tracker.track('w1', 'the task');
        source.replay('w1', [assistant('Done.'), { channel: 'status', status: 'idle' }]);
        await tick();
        moving = false;
        failMove(new Error('switch failed'));
        await tick();
        expect(outcomes.map((o) => o.outcome)).toEqual([{ kind: 'turn-complete', lastAssistantOutput: 'Done.' }]);
      });

      it('watches the turn the move sent on, and settles only when that turn ends', async () => {
        tracker.track('w1', 'the task');
        source.replay('w1', [assistant('Halfway through.'), { channel: 'status', status: 'idle' }]);
        await tick();
        moving = false;
        finishMove(true);
        await tick();
        expect(outcomes).toEqual([]);
        source.replay('w1', [{ channel: 'status', status: 'idle' }]);
        await tick();
        expect(outcomes).toEqual([]);
        source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Finished on the new account.'), { channel: 'status', status: 'idle' }]);
        await tick();
        expect(outcomes.map((o) => o.outcome)).toEqual([{ kind: 'turn-complete', lastAssistantOutput: 'Finished on the new account.' }]);
      });

      it('fails the turn when the move sent it on but resending it failed, so no worker or reviewer is left active', async () => {
        tracker.track('w1', 'the task');
        source.replay('w1', [assistant('Halfway through.'), { channel: 'status', status: 'idle' }]);
        await tick();
        moving = false;
        finishMove(true);
        await tick();
        source.emit('instance:account-resend-failed', 'w1');
        expect(outcomes.map((o) => o.outcome)).toEqual([{ kind: 'failed', reason: 'The job moved to another AI account but could not continue there' }]);
        source.replay('w1', [{ channel: 'status', status: 'idle' }]);
        await tick();
        expect(outcomes).toHaveLength(1);
      });

      it('fails the turn once when the resend fails before the move reports back', async () => {
        tracker.track('w1', 'the task');
        source.replay('w1', [assistant('Halfway through.'), { channel: 'status', status: 'idle' }]);
        await tick();
        source.emit('instance:account-resend-failed', 'w1');
        moving = false;
        finishMove(true);
        await tick();
        expect(outcomes.map((o) => o.outcome.kind)).toEqual(['failed']);
      });

      it('ignores a failed resend for a turn that already settled, or a session it does not track', async () => {
        tracker.track('w1', 'the task');
        moving = false;
        source.replay('w1', [assistant('Done.'), { channel: 'status', status: 'idle' }]);
        await tick();
        source.emit('instance:account-resend-failed', 'w1');
        source.emit('instance:account-resend-failed', 'other');
        expect(outcomes.map((o) => o.outcome.kind)).toEqual(['turn-complete']);
      });

      it('waits for a move Harness starts straight after the turn reports its end, and is a limit when that move fails', async () => {
        moving = false;
        tracker.track('w1', 'the task');
        source.replay('w1', [assistant('Ran the checks; all green.'), { channel: 'provider', kind: 'complete' }, { channel: 'status', status: 'idle' }]);
        moving = true;
        await tick();
        expect(outcomes).toEqual([]);
        source.snapshots.set('w1', { id: 'w1', status: 'idle', outputBuffer: [], waitReason: held });
        moving = false;
        finishMove(false);
        await tick();
        expect(outcomes.map((o) => o.outcome.kind)).toEqual(['provider-limit']);
      });

      it('reports one outcome when a second idle comes while the move is still under way', async () => {
        tracker.track('w1', 'the task');
        source.replay('w1', [assistant('Done.'), { channel: 'status', status: 'idle' }, { channel: 'provider', kind: 'complete' }, { channel: 'status', status: 'idle' }]);
        await tick();
        moving = false;
        finishMove(false);
        await tick();
        expect(outcomes.map((o) => o.outcome.kind)).toEqual(['turn-complete']);
      });
    });

    it('stays quiet when tracking attaches to a session that is not held', async () => {
      source.snapshots.set('w1', { id: 'w1', status: 'busy', outputBuffer: [{ type: 'user', content: 'go' }] });
      tracker.track('w1', 'the task');
      await Promise.resolve();
      expect(outcomes).toEqual([]);
    });
  });

  it('reports waiting_for_input as needs-input and re-arms when James answers in the session', async () => {
    tracker.track('w1', 'the task');
    source.replay('w1', [assistant('Which retention period?'), { channel: 'status', status: 'waiting_for_input' }]);
    expect(outcomes[0]).toEqual({
      instanceId: 'w1',
      outcome: { kind: 'needs-input', status: 'waiting_for_input', lastAssistantOutput: 'Which retention period?' },
    });
    source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Done with 30 days.'), { channel: 'status', status: 'idle' }]);
    await tick();
    expect(outcomes[1].outcome).toEqual({ kind: 'turn-complete', lastAssistantOutput: 'Done with 30 days.' });
  });

  it('does not treat shutdown termination as a worker failure', () => {
    tracker.track('w1', 'the task');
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
    tracker.track('w1', 'the task');
    tracker.noteAppShutdown();
    source.replay('w1', [event]);

    expect(outcomes).toEqual([]);
    expect(tracker.isTracked('w1')).toBe(true);
  });

  it('does not start verification from a completion arriving during shutdown', async () => {
    tracker.track('w1', 'the task');
    source.replay('w1', [assistant('Partial work preserved.')]);
    tracker.noteAppShutdown();
    source.replay('w1', [{ channel: 'provider', kind: 'complete' }, { channel: 'status', status: 'idle' }]);
    await tick();

    expect(outcomes).toEqual([]);
    expect(tracker.isTracked('w1')).toBe(true);
  });

  it('fails on a non-zero exit mid-turn but not on the exit of an idle, hibernated worker', async () => {
    tracker.track('w1', 'the task');
    source.replay('w1', [assistant('Done.'), { channel: 'status', status: 'idle' }]);
    await tick();
    source.replay('w1', [
      { channel: 'status', status: 'hibernating' },
      { channel: 'provider', kind: 'exit', code: null, signal: 'SIGTERM' },
      { channel: 'status', status: 'hibernated' },
    ]);
    expect(outcomes.map((o) => o.outcome.kind)).toEqual(['turn-complete']);

    tracker.beginTurn('w1', 'the task');
    source.replay('w1', [{ channel: 'status', status: 'busy' }, { channel: 'provider', kind: 'exit', code: 1, signal: null }]);
    expect(outcomes.at(-1)?.outcome).toEqual({ kind: 'failed', reason: 'instance exited with code 1' });
  });

  it('reports failure statuses and removal even after the turn settled, once', async () => {
    tracker.track('w1', 'the task');
    source.replay('w1', [assistant('Done.'), { channel: 'status', status: 'idle' }]);
    await tick();
    source.replay('w1', [{ channel: 'removed' }, { channel: 'removed' }]);
    expect(outcomes.map((o) => o.outcome.kind)).toEqual(['turn-complete', 'failed']);
    expect(tracker.isTracked('w1')).toBe(false);
  });

  it('reconciles a turn that already finished before track() was called', async () => {
    source.snapshots.set('w1', {
      id: 'w1',
      status: 'idle',
      outputBuffer: [{ type: 'user', content: 'go' }, { type: 'assistant', content: 'Finished before tracking.' }],
    });
    tracker.track('w1', 'the task');
    await tick();
    expect(outcomes).toEqual([
      { instanceId: 'w1', outcome: { kind: 'turn-complete', lastAssistantOutput: 'Finished before tracking.' } },
    ]);
  });

  it('ignores untracked instances and recoverable errors', async () => {
    source.replay('other', [assistant('x'), { channel: 'status', status: 'idle' }]);
    tracker.track('w1', 'the task');
    source.replay('w1', [{ channel: 'provider', kind: 'error', message: 'transient', recoverable: true }]);
    await tick();
    expect(outcomes).toEqual([]);
  });
});

// Verifier, 16 December 2026 (round 2): instance-adapter-error-handler.ts publishes a turn's error before, in the same
// task, it parks the session on the limit or starts moving it to another account, so the error alone must not fail it.
describe('a turn that fails on an error that may be a usage limit', () => {
  const limitError: Recorded = { channel: 'provider', kind: 'error', recoverable: false, message: "You've hit your session limit · resets 11pm" };
  const held = { kind: 'quota-park', provider: 'claude', resumeAt: Date.UTC(2026, 11, 16, 23) } as const;
  /** The limit handling runs in the error's own task; let that task, and what it waits on, finish. */
  const afterTask = async (): Promise<void> => { await new Promise((resolve) => setImmediate(resolve)); await tick(); };
  let move: { settled: Promise<boolean>; finish: (sentOn: boolean) => void } | null;

  beforeEach(() => {
    move = null;
    tracker = new PlanQueueInstanceTracker(source as unknown as PlanQueueInstanceEventSource,
      (instanceId, outcome) => outcomes.push({ instanceId, outcome }), undefined,
      { accountMoveSettled: () => move?.settled ?? null });
    tracker.attach();
  });
  const startMove = (): void => {
    let finish!: (sentOn: boolean) => void;
    const settled = new Promise<boolean>((resolve) => { finish = resolve; });
    move = { settled, finish };
  };

  it('is a provider limit when Harness parks the session straight after publishing the error', async () => {
    tracker.track('w1', 'the task');
    source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Reading the plan.'), limitError]);
    source.snapshots.set('w1', { id: 'w1', status: 'idle', outputBuffer: [], waitReason: held });
    source.emit('instance:provider-limit-parked', { instanceId: 'w1', provider: 'claude', resumeAt: held.resumeAt, autoResume: false, assumedReset: false });
    source.replay('w1', [{ channel: 'status', status: 'idle' }]);
    await afterTask();
    expect(outcomes.map((o) => o.outcome)).toEqual([expect.objectContaining({ kind: 'provider-limit', resumeAt: held.resumeAt })]);
  });

  it('is a provider limit when the session is held by then, with no park event', async () => {
    tracker.track('w1', 'the task');
    source.replay('w1', [{ channel: 'status', status: 'busy' }, limitError]);
    source.snapshots.set('w1', { id: 'w1', status: 'idle', outputBuffer: [], waitReason: held });
    await afterTask();
    expect(outcomes.map((o) => o.outcome.kind)).toEqual(['provider-limit']);
  });

  it('fails with the error itself when nothing took charge of the limit, whether or not the session errors first', async () => {
    tracker.track('w1', 'the task');
    source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Reading the plan.'), limitError, { channel: 'status', status: 'error' }]);
    await afterTask();
    tracker.beginTurn('w1', 'the task');
    source.replay('w1', [{ channel: 'status', status: 'busy' }, limitError]);
    await afterTask();
    expect(outcomes.map((o) => o.outcome)).toEqual([
      { kind: 'failed', reason: "You've hit your session limit · resets 11pm" },
      { kind: 'failed', reason: "You've hit your session limit · resets 11pm" },
    ]);
  });

  // 16 December 2026 (Plan Queue live check): the error shows no limit, only Harness's live usage reading does, so the park
  // arrives after the error. Neither order of the two events may fail the turn.
  describe('when the error shows no limit and only the usage reading refuses the account', () => {
    const plain: Recorded = { channel: 'provider', kind: 'error', recoverable: false, message: 'API Error: stream closed unexpectedly' };
    const park = (): void => { source.emit('instance:provider-limit-parked', { instanceId: 'w1', provider: 'claude', resumeAt: held.resumeAt, autoResume: false, assumedReset: false }); };

    it('is a provider limit when the park follows the error', async () => {
      tracker.track('w1', 'the task');
      source.replay('w1', [{ channel: 'status', status: 'busy' }, plain]);
      park();
      source.replay('w1', [{ channel: 'status', status: 'idle' }]);
      await afterTask();
      expect(outcomes.map((o) => o.outcome)).toEqual([expect.objectContaining({ kind: 'provider-limit', resumeAt: held.resumeAt })]);
    });

    it('is a provider limit when the park came before the error', async () => {
      tracker.track('w1', 'the task');
      source.replay('w1', [{ channel: 'status', status: 'busy' }]);
      park();
      source.replay('w1', [plain, { channel: 'status', status: 'idle' }]);
      await afterTask();
      expect(outcomes.map((o) => o.outcome)).toEqual([expect.objectContaining({ kind: 'provider-limit', resumeAt: held.resumeAt })]);
    });

    it('is still a failed turn when nothing parks the session', async () => {
      tracker.track('w1', 'the task');
      source.replay('w1', [{ channel: 'status', status: 'busy' }, plain]);
      await afterTask();
      expect(outcomes.map((o) => o.outcome)).toEqual([{ kind: 'failed', reason: 'API Error: stream closed unexpectedly' }]);
    });
  });

  it('is a provider limit when Harness starts a move that fails, and watches the turn a move sent on', async () => {
    tracker.track('w1', 'the task');
    source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Reading the plan.'), limitError]);
    startMove();
    source.replay('w1', [{ channel: 'status', status: 'idle' }]);
    await afterTask();
    expect(outcomes).toEqual([]);
    move!.finish(false);
    move = null;
    await tick();
    expect(outcomes.map((o) => o.outcome)).toEqual([{ kind: 'provider-limit', notice: "provider_limit: You've hit your session limit · resets 11pm", resumeAt: null }]);

    tracker.beginTurn('w1', 'the task');
    source.replay('w1', [{ channel: 'status', status: 'busy' }, limitError]);
    startMove();
    await afterTask();
    move!.finish(true);
    move = null;
    await tick();
    expect(outcomes).toHaveLength(1);
    source.replay('w1', [{ channel: 'status', status: 'busy' }, assistant('Finished on the new account.'), { channel: 'status', status: 'idle' }]);
    await tick();
    expect(outcomes.at(-1)?.outcome).toEqual({ kind: 'turn-complete', lastAssistantOutput: 'Finished on the new account.' });
  });
});
