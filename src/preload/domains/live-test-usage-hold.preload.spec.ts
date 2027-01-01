import { describe, expect, it, vi } from 'vitest';
import type { IpcRenderer } from 'electron';
import { LiveTestUsageHoldPayloadSchema } from '../../../packages/contracts/src/schemas/quota.schemas';
import { IPC_CHANNELS } from '../generated/channels';
import { createLiveTestUsageHoldDomain } from './live-test-usage-hold.preload';

describe('live-test usage hold preload domain', () => {
  const withAuth = (payload: Record<string, unknown> = {}) => ({ ...payload, ipcAuthToken: 'token' });

  it('sends every action to its own channel, and every payload it sends passes the handler schema', async () => {
    const invoke = vi.fn().mockResolvedValue({ success: true });
    const domain = createLiveTestUsageHoldDomain({ invoke } as unknown as IpcRenderer, IPC_CHANNELS, withAuth);
    const holdId = '00000000-0000-4000-8000-000000000000';

    await domain.liveTestUsageHold({ action: 'arm', instanceId: 'inst-1', timeoutMs: 5000 });
    for (const action of ['status', 'release', 'cancel'] as const) await domain.liveTestUsageHold({ action, holdId });

    expect(IPC_CHANNELS.LIVE_TEST_USAGE_HOLD).toBe('instance:live-test-usage-hold');
    expect(invoke).toHaveBeenCalledTimes(4);
    for (const [channel, payload] of invoke.mock.calls) {
      expect(channel).toBe(IPC_CHANNELS.LIVE_TEST_USAGE_HOLD);
      expect(LiveTestUsageHoldPayloadSchema.safeParse(payload).success).toBe(true);
    }
    expect(Object.keys(domain)).toEqual(['liveTestUsageHold']);
  });
});
