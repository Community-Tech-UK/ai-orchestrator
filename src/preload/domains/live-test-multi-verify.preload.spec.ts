import { describe, expect, it, vi } from 'vitest';
import type { IpcRenderer } from 'electron';
import { LiveTestMultiVerifyPayloadSchema } from '../../../packages/contracts/src/schemas/orchestration.schemas';
import { IPC_CHANNELS } from '../generated/channels';
import { createLiveTestMultiVerifyDomain } from './live-test-multi-verify.preload';

describe('live-test multi-verify preload domain', () => {
  const withAuth = (payload: Record<string, unknown> = {}) => ({ ...payload, ipcAuthToken: 'token' });

  it('sends every action to the live-test channel, and every payload it sends passes the handler schema', async () => {
    const invoke = vi.fn().mockResolvedValue({ success: true });
    const domain = createLiveTestMultiVerifyDomain({ invoke } as unknown as IpcRenderer, IPC_CHANNELS, withAuth);

    await domain.liveTestMultiVerify({ action: 'start', instanceId: 'inst-1', prompt: 'p', agents: 2, timeoutMs: 5000 });
    await domain.liveTestMultiVerify({ action: 'result', verificationId: 'verify-1' });
    await domain.liveTestMultiVerify({ action: 'cancel', verificationId: 'verify-1' });

    expect(IPC_CHANNELS.LIVE_TEST_MULTI_VERIFY).toBe('orchestration:live-test-multi-verify');
    expect(invoke).toHaveBeenCalledTimes(3);
    for (const [channel, payload] of invoke.mock.calls) {
      expect(channel).toBe(IPC_CHANNELS.LIVE_TEST_MULTI_VERIFY);
      expect(LiveTestMultiVerifyPayloadSchema.safeParse(payload).success).toBe(true);
    }
  });

  it('is not a route to the production verify channels', async () => {
    const invoke = vi.fn().mockResolvedValue({ success: true });
    const domain = createLiveTestMultiVerifyDomain({ invoke } as unknown as IpcRenderer, IPC_CHANNELS, withAuth);
    await domain.liveTestMultiVerify({ action: 'result', verificationId: 'v' });
    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain(IPC_CHANNELS.VERIFY_START);
    expect(Object.keys(domain)).toEqual(['liveTestMultiVerify']);
  });
});
