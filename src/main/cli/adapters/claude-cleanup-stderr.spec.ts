import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClaudeCliAdapter } from './claude-cli-adapter';

const HOOK_CANCELLED = 'SessionEnd hook [node "${CLAUDE_PLUGIN_ROOT}/scripts/session-lifecycle-hook.mjs" SessionEnd] failed: Hook cancelled\n';
const init = { type: 'system', subtype: 'init', session_id: 'session-example' };
const answer = { type: 'assistant', message: { content: [{ type: 'text', text: 'The finished review' }] } };
const success = { type: 'result', subtype: 'success', is_error: false, result: 'The finished review' };
const failed = { type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Claude could not finish' };
const line = (frame: unknown) => `${JSON.stringify(frame)}\n`;
const tick = () => new Promise<void>(resolve => { setImmediate(resolve); });

/** A one-off run whose process the test drives by hand. */
async function startRun() {
  const proc = Object.assign(new EventEmitter(), { pid: 4242, killed: false, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
  const adapter = new ClaudeCliAdapter({ model: 'opus', timeout: 3000 });
  vi.spyOn(adapter as unknown as { spawnProcess(args: string[]): ChildProcess }, 'spawnProcess').mockReturnValue(proc as unknown as ChildProcess);
  const errors: string[] = [];
  adapter.on('error', (error: Error) => errors.push(error.message));
  adapter.on('output', (message: { type: string; content: string }) => { if (message.type === 'error') errors.push(message.content); });
  const outcome = adapter.sendMessage({ role: 'user', content: 'Review this' }).then(response => response.content, (error: Error) => error);
  await vi.waitFor(() => expect(proc.listenerCount('close')).toBeGreaterThan(0));
  return { proc, errors, outcome };
}

describe('what Claude prints on stderr while it cleans up', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('does not throw away an answer that had already arrived', async () => {
    const { proc, errors, outcome } = await startRun();
    proc.stdout.write(line(answer) + line(success));
    await tick();
    proc.stderr.write(HOOK_CANCELLED);
    await tick();
    proc.emit('close', 0, null);

    expect(await outcome).toBe('The finished review');
    expect(errors).toEqual([]);
  });

  it('does not hide a result that was itself a failure', async () => {
    const { proc, outcome } = await startRun();
    proc.stdout.write(line(answer) + line(failed));
    await tick();
    proc.stderr.write(HOOK_CANCELLED);
    await tick();
    proc.emit('close', 1, null);

    expect(await outcome).toBeInstanceOf(Error);
    expect(String(await outcome)).not.toContain('SessionEnd');
  });

  it('is still a failure when Claude had gone on to another turn after its first result', async () => {
    const { proc, outcome } = await startRun();
    proc.stdout.write(line(init) + line(answer) + line(success));
    await tick();
    // Background work ended, so Claude started another turn by itself and crashed in it.
    proc.stdout.write(line(init) + line(answer));
    await tick();
    proc.stderr.write('FATAL ERROR: JavaScript heap out of memory\n');
    await tick();
    proc.emit('close', 134, null);

    expect(await outcome).toMatchObject({ message: 'FATAL ERROR: JavaScript heap out of memory' });
  });

  it('is still a failure when no result had arrived', async () => {
    const { proc, errors, outcome } = await startRun();
    proc.stdout.write(line(answer));
    await tick();
    proc.stderr.write('Error: connection failed\n');
    await tick();
    proc.emit('close', 1, null);

    expect(await outcome).toMatchObject({ message: 'Error: connection failed' });
    expect(errors).toContain('Error: connection failed');
  });
});
