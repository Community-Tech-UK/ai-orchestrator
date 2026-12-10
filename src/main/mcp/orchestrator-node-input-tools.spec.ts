import { describe, expect, it, vi } from 'vitest';
import {
  SEND_NODE_INPUT_MAX_MESSAGE_CHARS,
  createNodeInputToolDefinitions,
  type SendNodeInputFn,
} from './orchestrator-node-input-tools';

function tool(context: Parameters<typeof createNodeInputToolDefinitions>[0]) {
  const found = createNodeInputToolDefinitions(context).find((t) => t.name === 'send_node_input');
  if (!found) throw new Error('send_node_input missing');
  return found;
}

describe('send_node_input tool', () => {
  it('passes the calling session to the injected sender as the owner to check', async () => {
    const send = vi.fn<SendNodeInputFn>(async ({ instanceId }) => ({ instanceId, status: 'busy', started: true }));
    const result = await tool({ instanceId: 'caller-1', sendNodeInput: send })
      .handler({ instanceId: 'child-1', message: 'second prompt' });
    expect(send).toHaveBeenCalledWith({ instanceId: 'child-1', message: 'second prompt', callerInstanceId: 'caller-1' });
    expect(result).toEqual({ instanceId: 'child-1', status: 'busy', started: true });
  });

  it('refuses when there is no calling session', async () => {
    const send = vi.fn<SendNodeInputFn>();
    await expect(tool({ instanceId: null, sendNodeInput: send }).handler({ instanceId: 'c', message: 'm' }))
      .rejects.toThrow(/calling session/);
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses when no sender is wired', async () => {
    await expect(tool({ instanceId: 'caller-1' }).handler({ instanceId: 'c', message: 'm' })).rejects.toThrow(/unavailable/);
  });

  it.each([
    [{ instanceId: '', message: 'm' }],
    [{ instanceId: 'c', message: '' }],
    [{ instanceId: 'c', message: 'x'.repeat(SEND_NODE_INPUT_MAX_MESSAGE_CHARS + 1) }],
    [{ instanceId: 'c', message: 'm', callerInstanceId: 'forged' }],
    [{ message: 'm' }],
  ])('rejects invalid args before reaching the sender (%#)', async (args) => {
    const send = vi.fn<SendNodeInputFn>();
    await expect(tool({ instanceId: 'caller-1', sendNodeInput: send }).handler(args)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
});
