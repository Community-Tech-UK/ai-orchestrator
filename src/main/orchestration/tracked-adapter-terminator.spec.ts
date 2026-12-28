import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createLoopStopGuard, createTrackedAdapterTerminator, stopAdapterAtSpawn } from './tracked-adapter-terminator';

describe('createTrackedAdapterTerminator', () => {
  it('shares one teardown between concurrent graceful callers', async () => {
    const terminate = vi.fn(async () => undefined);
    const stop = createTrackedAdapterTerminator(terminate);
    const adapter = {};
    await Promise.all([stop(adapter, false), stop(adapter, true), stop(adapter, false)]);
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  it('runs again once the earlier teardown has settled', async () => {
    const terminate = vi.fn(async () => undefined);
    const stop = createTrackedAdapterTerminator(terminate);
    const adapter = {};
    await stop(adapter, false);
    await stop(adapter, false);
    expect(terminate).toHaveBeenCalledTimes(2);
  });

  it('does not let a slow graceful teardown swallow a later forced one', async () => {
    let release!: () => void;
    const terminate = vi.fn((_a: unknown, graceful: boolean) =>
      graceful ? new Promise<void>((r) => { release = r; }) : Promise.resolve());
    const stop = createTrackedAdapterTerminator(terminate);
    const adapter = {};
    const graceful = stop(adapter, true);
    await stop(adapter, false);
    expect(terminate).toHaveBeenCalledWith(adapter, false);
    release();
    await graceful;
  });

  it('chains a fresh pass after an in-flight teardown when asked', async () => {
    let release!: () => void;
    const terminate = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((r) => { release = r; }))
      .mockResolvedValue(undefined);
    const stop = createTrackedAdapterTerminator(terminate);
    const adapter = {};
    const first = stop(adapter, false);
    const own = stop(adapter, false, true);
    await Promise.resolve();
    expect(terminate).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, own]);
    expect(terminate).toHaveBeenCalledTimes(2);
  });

  it('stops waiting for a teardown that never settles and runs its own pass', async () => {
    const terminate = vi.fn()
      .mockImplementationOnce(() => new Promise<void>(() => undefined))
      .mockResolvedValue(undefined);
    const stop = createTrackedAdapterTerminator(terminate, 20);
    const adapter = {};
    void stop(adapter, true);
    await stop(adapter, false, true);
    expect(terminate).toHaveBeenCalledTimes(2);
    expect(terminate).toHaveBeenLastCalledWith(adapter, false);
  });
});

describe('stopAdapterAtSpawn', () => {
  it('stops the child after a spawn announced when it must stop, and only then', async () => {
    const adapter = new EventEmitter();
    const stop = vi.fn(async () => undefined);
    let must = false;
    const unsubscribe = stopAdapterAtSpawn(adapter, () => must, stop);
    adapter.emit('spawned', 1);
    await Promise.resolve();
    expect(stop).not.toHaveBeenCalled();
    must = true;
    adapter.emit('spawned', 2);
    expect(stop).not.toHaveBeenCalled(); // deferred: the adapter has not stored the child yet
    await Promise.resolve();
    expect(stop).toHaveBeenCalledTimes(1);
    unsubscribe();
    adapter.emit('spawned', 3);
    await Promise.resolve();
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe('createLoopStopGuard with a stop signal', () => {
  it('stops an owned adapter the moment the signal aborts, and no longer once unwatched', () => {
    const caller = new AbortController();
    const guard = createLoopStopGuard({ stopSignal: caller.signal });
    const stop = vi.fn(async () => undefined);
    const watched = guard.watch(new EventEmitter(), true, stop);
    expect(stop).not.toHaveBeenCalled();
    caller.abort();
    expect(stop).toHaveBeenCalledTimes(1);
    expect((watched.translate(new Error('child killed')) as Error).message).toBe('instance-interrupted');
    expect(guard.signal.aborted).toBe(true);
    expect(() => guard.throwIfEnded()).toThrow('instance-interrupted');

    const later = new AbortController();
    const unwatched = createLoopStopGuard({ stopSignal: later.signal });
    const laterStop = vi.fn(async () => undefined);
    unwatched.watch(new EventEmitter(), true, laterStop).unwatch();
    later.abort();
    expect(laterStop).not.toHaveBeenCalled();
  });

  it('does not hold a borrowed turn cut off by cancelling its loop against the provider', () => {
    let ended = false;
    const guard = createLoopStopGuard({ loopEnded: () => ended });
    const borrowed = guard.watch(new EventEmitter(), false, vi.fn(async () => undefined));
    const error = new Error('real failure');
    expect(borrowed.translate(error)).toBe(error);
    expect(guard.signal.aborted).toBe(false);
    ended = true;
    expect((borrowed.translate(new Error('cut off')) as Error).message).toBe('instance-interrupted');
    expect(guard.signal.aborted).toBe(true);
  });

  it('stops at once when the signal had already aborted, and never stops a borrowed adapter', () => {
    const caller = new AbortController();
    caller.abort();
    const guard = createLoopStopGuard({ stopSignal: caller.signal });
    const ownedStop = vi.fn(async () => undefined);
    guard.watch(new EventEmitter(), true, ownedStop);
    expect(ownedStop).toHaveBeenCalledTimes(1);
    const borrowedStop = vi.fn(async () => undefined);
    const borrowed = guard.watch(new EventEmitter(), false, borrowedStop);
    expect(borrowedStop).not.toHaveBeenCalled();
    const error = new Error('real failure');
    expect(borrowed.translate(error)).toBe(error);
  });
});
