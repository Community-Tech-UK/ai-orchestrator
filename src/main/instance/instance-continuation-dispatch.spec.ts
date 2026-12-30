import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

import { InstanceContinuationDispatch } from './instance-continuation-dispatch';
import type { ContinuationInstance } from './instance-continuation-dispatch';
import { CONTINUATION_DISPATCH_POLICY, type ContinuationTrigger } from './turn-ending-continuation-policy';

describe('InstanceContinuationDispatch crash recovery', () => {
  it('reserves a cutoff continuation while a fresh-replay wait reason is still set', async () => {
    const instance: ContinuationInstance = {
      status: 'idle',
      requestCount: 1,
      parentId: null,
      launchMode: 'orchestrated',
      provider: 'claude',
      waitReason: { kind: 'respawning', strategy: 'fresh-replay', startedAt: 1 },
    };
    const sendInput = vi.fn(async (
      _instanceId: string,
      _message: string,
      _attachments: undefined,
      options?: { beforeProviderDispatch?: () => void },
    ) => {
      options?.beforeProviderDispatch?.();
    });
    const dispatch = new InstanceContinuationDispatch(
      { hasInhibitor: () => false } as never,
      {
        getInstance: () => instance,
        waitForInstanceSettled: async () => instance,
        sendInput,
      },
    );
    dispatch.start();

    const reservation = dispatch.reserve({
      instanceId: 'inst-1',
      trigger: 'cutoff',
      requestCount: 1,
      prompt: 'Continue the interrupted turn.',
      internalSource: 'crash-turn-continuation',
    });

    expect(reservation).toBeDefined();
    expect(instance.waitReason).toEqual({ kind: 'respawning', strategy: 'fresh-replay', startedAt: 1 });
    await expect(dispatch.dispatch(reservation!, { settle: false })).resolves.toBe(true);
    expect(sendInput).toHaveBeenCalledOnce();
  });
});

describe('InstanceContinuationDispatch after an interrupt', () => {
  it('holds every automatic prompt except an email the session is still waiting for', () => {
    const instance: ContinuationInstance = {
      status: 'idle', requestCount: 1, parentId: null, launchMode: 'orchestrated', provider: 'claude',
    };
    const events = new EventEmitter();
    const dispatch = new InstanceContinuationDispatch({ hasInhibitor: () => false } as never, {
      getInstance: () => instance,
      waitForInstanceSettled: async () => instance,
      sendInput: vi.fn(async () => undefined),
      on: (event: string, listener: (...args: never[]) => void) => events.on(event, listener as never),
      off: (event: string, listener: (...args: never[]) => void) => events.off(event, listener as never),
    } as never);
    dispatch.start();
    const request = (trigger: ContinuationTrigger) => ({
      instanceId: 'inst-1', trigger, requestCount: 1, prompt: 'Continue.', internalSource: 'crash-turn-continuation' as const,
    });
    const triggers = Object.keys(CONTINUATION_DISPATCH_POLICY) as ContinuationTrigger[];
    const allowed = () => triggers.filter((trigger) => dispatch.canRequest(request(trigger)));
    const before = allowed();
    expect(before.length).toBeGreaterThan(1);

    // A prompt already queued is still revoked, whichever kind it is.
    const queued = dispatch.reserve(request('mail-match'));
    events.emit('instance:interrupt-requested', { instanceId: 'inst-1' });
    expect(queued?.abortController.signal.aborted).toBe(true);
    expect(allowed()).toEqual(['mail-match']);

    events.emit('instance:input-started', { instanceId: 'inst-1', autoContinuation: false });
    expect(allowed()).toEqual(before);
    dispatch.stop();
  });
});
