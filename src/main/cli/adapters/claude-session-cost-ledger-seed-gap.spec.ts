import { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }));
// The transcript holds the running dollar total and no per-model figures; it advances after the first turn.
const transcript = vi.hoisted(() => ({ totalCostUSD: 10 }));
vi.mock('./claude-transcript-registry', () => ({
  nativeTranscriptExists: () => true,
  nativeSessionIdInUse: () => false,
  readLastClaudeCostState: () => ({ totalCostUSD: transcript.totalCostUSD }),
}));
import { ClaudeCliAdapter } from './claude-cli-adapter';
import { CliAdapterWorkerProxy } from '../spawn-worker/cli-adapter-worker-proxy';
import type { CliSpawnGatewayPort } from '../spawn-worker/cli-spawn-worker-gateway';

function child(pid: number): ChildProcess {
  return Object.assign(new EventEmitter(), { pid, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(), exitCode: null }) as unknown as ChildProcess;
}
const runningTotals = { main: { inputTokens: 4_000_000, outputTokens: 90_000, cacheReadInputTokens: 900_000_000, costUSD: 9.5 } };

afterEach(() => { vi.restoreAllMocks(); transcript.totalCostUSD = 10; });

describe('Claude adapter dollar-only seed', () => {
  it('a resumed turn with a dollar-only seed books the dollar difference and no per-model running total', async () => {
    const adapter = new ClaudeCliAdapter({ sessionId: 'seed-gap', resume: true, workingDirectory: '/tmp/aio-seed-gap-test' });
    const spawn = vi.spyOn(adapter as unknown as { spawnProcess(args: string[]): ChildProcess }, 'spawnProcess');
    const first = child(20001); const second = child(20002);
    spawn.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const emitResult = (process: ChildProcess, total: number, models: unknown) => process.stdout?.emit('data', Buffer.from(JSON.stringify({
      type: 'result', result: 'ok', total_cost_usd: total, usage: { input_tokens: 10, output_tokens: 5 }, modelUsage: models }) + '\n'));

    const turn1 = adapter.sendMessage({ role: 'user', content: 'one' });
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    emitResult(first, 10.5, runningTotals);
    transcript.totalCostUSD = 10.5;
    first.emit('close', 0);
    const response1 = await turn1;
    expect(response1.usage?.cost).toBeCloseTo(0.5);
    expect(response1.usage?.byModel).toBeUndefined();

    const turn2 = adapter.sendMessage({ role: 'user', content: 'two' });
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(2));
    emitResult(second, 10.75, { main: { ...runningTotals.main, inputTokens: 4_000_100, costUSD: 9.75 } });
    second.emit('close', 0);
    const response2 = await turn2;
    expect(response2.usage?.cost).toBeCloseTo(0.25);
    expect(response2.usage?.byModel).toEqual([{ model: 'main', inputTokens: 100, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.25 }]);
  });
});

describe('worker proxy dollar-only seed', () => {
  it('a resumed turn with a dollar-only seed books the dollar difference and no per-model running total', async () => {
    let handler: Parameters<CliSpawnGatewayPort['registerInstance']>[1] | undefined;
    const gateway: CliSpawnGatewayPort = {
      registerInstance: (_id, next) => { handler = next; },
      unregisterInstance: () => { handler = undefined; },
      spawnInstance: async () => { handler?.spawned?.(123); return { pid: 123 }; },
      writeStdin: async () => undefined,
      sendSignal: vi.fn(),
      terminate: vi.fn(async () => { handler?.exited?.(null, 'SIGKILL'); }),
    };
    const proxy = new CliAdapterWorkerProxy({ cliType: 'claude', instanceId: 'seed-gap', gateway,
      options: { workingDirectory: '/tmp', model: 'haiku', sessionId: 'parent', resume: true } });
    const complete = vi.fn();
    proxy.on('complete', complete);
    await proxy.spawn();
    await proxy.sendInput('next');
    handler?.stdout?.(`${JSON.stringify({ type: 'result', total_cost_usd: 10.5, usage: { input_tokens: 10, output_tokens: 1 }, modelUsage: runningTotals })}\n`);
    expect(complete.mock.calls[0]?.[0].usage.cost).toBeCloseTo(0.5);
    expect(complete.mock.calls[0]?.[0].usage.byModel).toBeUndefined();
  });
});
