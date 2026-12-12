import { describe, expect, it, vi } from 'vitest';
import { InstanceAsyncWorkRegistry } from './instance-async-work-registry';
import { bindInstanceAsyncWorkPublisher, bindSelfWakeupPublisher } from './instance-async-work-publisher';
import { SelfWakeupTracker } from './self-wakeup-tracker';

describe('bindInstanceAsyncWorkPublisher', () => {
  it('publishes background work as it starts and clears', () => {
    const registry = new InstanceAsyncWorkRegistry(() => 42);
    const queueInstanceUpdate = vi.fn();
    const unbind = bindInstanceAsyncWorkPublisher(registry, { queueInstanceUpdate });

    registry.observe('i1', { phase: 'started', workId: 'bg-1', kind: 'background-shell' });
    registry.observe('i1', { phase: 'snapshot', work: [] });
    unbind();
    registry.observe('i1', { phase: 'started', workId: 'bg-2', kind: 'background-shell' });

    expect(queueInstanceUpdate.mock.calls).toEqual([
      ['i1', { backgroundWork: { count: 1, since: 42 } }],
      ['i1', { backgroundWork: null }],
    ]);
  });
  it('publishes a Codex terminal snapshot and clears it on completion', () => {
    const registry = new InstanceAsyncWorkRegistry(() => 42);
    const queueInstanceUpdate = vi.fn();
    const unbind = bindInstanceAsyncWorkPublisher(registry, { queueInstanceUpdate });
    registry.observe('codex-session', {
      phase: 'snapshot', work: [{ workId: 'codex-term:1', kind: 'background-shell' }],
    });
    expect(queueInstanceUpdate).toHaveBeenLastCalledWith('codex-session', { backgroundWork: { count: 1, since: 42 } });
    registry.observe('codex-session', {
      phase: 'terminal', workId: 'codex-term:1', kind: 'background-shell', status: 'completed', detail: 'sleep 300',
    });
    expect(queueInstanceUpdate).toHaveBeenLastCalledWith('codex-session', { backgroundWork: null });
    unbind();
  });

  it('publishes Claude\'s pending wake-up and its clear', () => {
    const tracker = new SelfWakeupTracker({ load: () => ({}), save: () => undefined });
    const queueInstanceUpdate = vi.fn();
    const unbind = bindSelfWakeupPublisher(tracker, { queueInstanceUpdate });
    const now = Date.now();
    tracker.observe('i1', { kind: 'requested', toolUseId: 't1', requestedAt: now, delaySeconds: 60, dueAt: now + 60_000, reason: '' });
    tracker.observe('i1', { kind: 'stopped', toolUseId: 't2', requestedAt: now });
    unbind();
    tracker.observe('i1', { kind: 'requested', toolUseId: 't3', requestedAt: now, delaySeconds: 60, dueAt: now + 60_000, reason: '' });
    tracker.dispose();

    expect(queueInstanceUpdate.mock.calls).toEqual([
      ['i1', { wakeupDueAt: now + 60_000 }],
      ['i1', { wakeupDueAt: null }],
    ]);
  });
});
