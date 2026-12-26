import { describe, expect, it, vi } from 'vitest';
import type { VerificationRequest } from '../../shared/types/verification.types';
import { RunCancels, UnfinishedRuns, VerificationCancelledError, agentCallStop, stopAdapterOnAbort } from './multi-verify-run-guards';

const request = (id: string) => ({ id }) as VerificationRequest;

describe('RunCancels', () => {
  it('aborts only the cancelled run, and keeps it aborted', () => {
    const cancels = new RunCancels();
    const cancelled = request('verify-a');
    const other = request('verify-b');
    const signal = cancels.signal(cancelled);
    expect(() => cancels.throwIfCancelled(cancelled)).not.toThrow();

    cancels.cancel(cancelled);
    expect(signal.aborted).toBe(true);
    expect(cancels.signal(cancelled)).toBe(signal);
    expect(() => cancels.throwIfCancelled(cancelled)).toThrow(VerificationCancelledError);
    expect(cancels.signal(other).aborted).toBe(false);
  });
});

describe('stopAdapterOnAbort', () => {
  it('starts the stop the moment the signal aborts, and not after it stopped listening', () => {
    const first = new AbortController();
    const stop = vi.fn();
    stopAdapterOnAbort(first.signal, stop, vi.fn());
    first.abort();
    expect(stop).toHaveBeenCalledTimes(1);

    const second = new AbortController();
    const laterStop = vi.fn();
    stopAdapterOnAbort(second.signal, laterStop, vi.fn())();
    second.abort();
    expect(laterStop).not.toHaveBeenCalled();
  });

  it('reports a stop that throws or rejects instead of letting it escape', async () => {
    const onError = vi.fn();
    const throwing = new AbortController();
    stopAdapterOnAbort(throwing.signal, () => { throw new Error('sync failure'); }, onError);
    throwing.abort();
    const rejecting = new AbortController();
    stopAdapterOnAbort(rejecting.signal, async () => { throw new Error('async failure'); }, onError);
    rejecting.abort();

    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(2));
    expect(onError.mock.calls.map(([error]) => (error as Error).message).sort()).toEqual(['async failure', 'sync failure']);
  });
});

describe('UnfinishedRuns', () => {
  it('keeps a run and its request until every piece of its work has finished, each counted once', () => {
    const runs = new UnfinishedRuns();
    const run = request('verify-a');
    const runDone = runs.begin(run);
    const callDone = runs.begin(run);
    runDone();
    runDone();
    expect(runs.get('verify-a')).toBe(run);
    callDone();
    expect(runs.has('verify-a')).toBe(false);
    expect(runs.get('verify-a')).toBeUndefined();
  });
});

describe('agentCallStop', () => {
  it('stops one call when it is given up on, and every call when its run stops', () => {
    const run = new AbortController();
    const first = agentCallStop(run.signal);
    const second = agentCallStop(run.signal);
    first.giveUp();
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    run.abort();
    expect(second.signal.aborted).toBe(true);
  });
});
