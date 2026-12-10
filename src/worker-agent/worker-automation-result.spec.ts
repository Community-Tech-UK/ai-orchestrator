import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTOMATION_RESULT_SUBCOMMAND, sendAutomationResult, WorkerAutomationResultRelay } from './worker-automation-result';

const relays: WorkerAutomationResultRelay[] = [];
afterEach(async () => { await Promise.all(relays.splice(0).map((relay) => relay.stop())); });

function relay(sendRequest = vi.fn(async () => ({ recorded: true }))) {
  const created = new WorkerAutomationResultRelay(sendRequest);
  relays.push(created);
  return { relay: created, sendRequest };
}

function serverOf(configs: string[] | undefined): { command: string; args: string[]; env: Record<string, string> } {
  const parsed = JSON.parse(configs!.at(-1)!) as { mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }> };
  return parsed.mcpServers['orchestrator']!;
}

describe('WorkerAutomationResultRelay (LT-1237)', () => {
  it('leaves any session that is not a scheduled job\'s own exactly as the controller sent it', async () => {
    const { relay: subject } = relay();
    expect(await subject.mcpConfigWith({ instanceId: 'w1', sessionKind: 'chat', owningInstanceId: 'inst-1' })).toBeUndefined();
    expect(await subject.mcpConfigWith({ instanceId: 'w1', sessionKind: 'child', mcpConfig: ['{}'] })).toEqual(['{}']);
    // An older controller sends no owning instance, so there is nobody to record for.
    expect(await subject.mcpConfigWith({ instanceId: 'w1', sessionKind: 'automation' })).toBeUndefined();
  });

  it('gives a scheduled job\'s session an orchestrator tool server that is this worker\'s own program', async () => {
    const { relay: subject } = relay();
    const configs = await subject.mcpConfigWith({ instanceId: 'w1', sessionKind: 'automation', owningInstanceId: 'inst-1', mcpConfig: ['{"mcpServers":{}}'] });
    expect(configs).toHaveLength(2);
    const server = serverOf(configs);
    expect(server.command).toBe(process.execPath);
    expect(server.args.at(-1)).toBe(AUTOMATION_RESULT_SUBCOMMAND);
    expect(server.env['AIO_WORKER_AUTOMATION_RESULT_SOCKET']).toBe(subject.socketPath);
    expect(server.env['AIO_WORKER_AUTOMATION_RESULT_TOKEN']).toMatch(/^[0-9a-f]{48}$/);
  });

  it('forwards a result to the controller for the owning instance and returns its answer', async () => {
    const { relay: subject, sendRequest } = relay();
    const server = serverOf(await subject.mcpConfigWith({ instanceId: 'w1', sessionKind: 'automation', owningInstanceId: 'inst-1' }));

    await expect(sendAutomationResult(subject.socketPath, server.env['AIO_WORKER_AUTOMATION_RESULT_TOKEN']!, { outcome: 'no_change', notify: false }))
      .resolves.toEqual({ recorded: true });
    expect(sendRequest).toHaveBeenCalledWith('automation.result', { owningInstanceId: 'inst-1', result: { outcome: 'no_change', notify: false } }, 15_000);
  });

  it('passes the controller\'s refusal back to the session', async () => {
    const { relay: subject } = relay(vi.fn(async () => { throw new Error('RPC error -32603: This scheduled run has already ended'); }));
    const server = serverOf(await subject.mcpConfigWith({ instanceId: 'w1', sessionKind: 'automation', owningInstanceId: 'inst-1' }));

    await expect(sendAutomationResult(subject.socketPath, server.env['AIO_WORKER_AUTOMATION_RESULT_TOKEN']!, { outcome: 'done', notify: true }))
      .rejects.toThrow('This scheduled run has already ended');
  });

  it('refuses a token once its session has gone, and one it never issued', async () => {
    const { relay: subject, sendRequest } = relay();
    const token = serverOf(await subject.mcpConfigWith({ instanceId: 'w1', sessionKind: 'automation', owningInstanceId: 'inst-1' }))
      .env['AIO_WORKER_AUTOMATION_RESULT_TOKEN']!;
    subject.release('w1');

    await expect(sendAutomationResult(subject.socketPath, token, { outcome: 'no_change', notify: false })).rejects.toThrow('can no longer report');
    await expect(sendAutomationResult(subject.socketPath, 'f'.repeat(48), { outcome: 'no_change', notify: false })).rejects.toThrow('can no longer report');
    expect(sendRequest).not.toHaveBeenCalled();
  });

  it('starts one tool socket for scheduled sessions that arrive together', async () => {
    const { relay: subject } = relay();
    const [first, second] = await Promise.all([
      subject.mcpConfigWith({ instanceId: 'w1', sessionKind: 'automation', owningInstanceId: 'inst-1' }),
      subject.mcpConfigWith({ instanceId: 'w2', sessionKind: 'automation', owningInstanceId: 'inst-2' }),
    ]);
    for (const configs of [first, second]) {
      await expect(sendAutomationResult(subject.socketPath, serverOf(configs).env['AIO_WORKER_AUTOMATION_RESULT_TOKEN']!, { outcome: 'no_change', notify: false }))
        .resolves.toEqual({ recorded: true });
    }
  });

  it('leaves no socket listening when the worker stops while the socket is still starting', async () => {
    const { relay: subject } = relay();
    const pending = subject.mcpConfigWith({ instanceId: 'w1', sessionKind: 'automation', owningInstanceId: 'inst-1' });
    await subject.stop();

    await expect(pending).rejects.toThrow('shutting down');
    await expect(sendAutomationResult(subject.socketPath, 'f'.repeat(48), { outcome: 'no_change', notify: false })).rejects.toThrow();
  });

  it('keeps its socket path short enough for a Unix socket', () => {
    expect(relay().relay.socketPath.length).toBeLessThan(100);
  });

  it('gives a respawned session a fresh token and retires the old one', async () => {
    const { relay: subject } = relay();
    const first = serverOf(await subject.mcpConfigWith({ instanceId: 'w1', sessionKind: 'automation', owningInstanceId: 'inst-1' })).env['AIO_WORKER_AUTOMATION_RESULT_TOKEN']!;
    const second = serverOf(await subject.mcpConfigWith({ instanceId: 'w1', sessionKind: 'automation', owningInstanceId: 'inst-1' })).env['AIO_WORKER_AUTOMATION_RESULT_TOKEN']!;
    expect(second).not.toBe(first);
    await expect(sendAutomationResult(subject.socketPath, first, { outcome: 'no_change', notify: false })).rejects.toThrow('can no longer report');
    await expect(sendAutomationResult(subject.socketPath, second, { outcome: 'no_change', notify: false })).resolves.toEqual({ recorded: true });
  });
});
