import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestQueueReadOnly } from './queue-read-only';

const mocks = vi.hoisted(() => ({ node: vi.fn(), send: vi.fn() }));
vi.mock('../../remote-node/worker-node-registry', () => ({ getWorkerNodeRegistry: () => ({ getNode: mocks.node }) }));
vi.mock('../../remote-node/service-rpc-client', () => ({ sendServiceRpc: mocks.send }));
const args = { nodeId: 'pc', role: 'live' as const, input: 'example', binding: 'item', profileId: 'legacy' };
afterEach(() => vi.resetAllMocks());

describe('read-only responses', () => {
  it('rejects unadvertised versions and stale or altered replies', async () => {
    mocks.node.mockReturnValue({ status: 'connected', capabilities: { queueJobs: 1 } });
    await expect(requestQueueReadOnly(args)).rejects.toThrow();
    expect(mocks.send).not.toHaveBeenCalled();
    mocks.node.mockReturnValue({ status: 'connected', capabilities: { queueJobs: 1, queueReadOnly: 1 } });
    let reply: Record<string, unknown> = {};
    mocks.send.mockImplementationOnce(async (_node, _method, { input: _input, ...receipt }) => {
      reply = { ...receipt, output: 'ok' };
      return reply;
    });
    expect(await requestQueueReadOnly(args)).toEqual('ok');
    mocks.send.mockResolvedValueOnce(reply);
    await expect(requestQueueReadOnly(args)).rejects.toThrow();
    for (const altered of [{ role: 'review' }, { profileId: 'other' }, { binding: 'another' }, { nodeId: 'mac' }]) {
      mocks.send.mockImplementationOnce(async (_node, _method, { requestId }) => ({ ...reply, requestId, ...altered }));
      await expect(requestQueueReadOnly(args)).rejects.toThrow();
    }
  });
});
