import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { TestBrowserCdp, type TestBrowserCdpEvent } from './worker-test-browser-cdp';

function pipe(commandTimeoutMs?: number) {
  const fromBrowser = new PassThrough();
  const toBrowser = new PassThrough();
  const written: string[] = [];
  toBrowser.on('data', (chunk: Buffer) => written.push(chunk.toString('utf8')));
  const cdp = new TestBrowserCdp(fromBrowser, toBrowser, commandTimeoutMs);
  const lastCommand = () => JSON.parse(written.join('').split('\0').filter(Boolean).at(-1)!) as { id: number; method: string; params: unknown; sessionId?: string };
  return { cdp, fromBrowser, toBrowser, written, lastCommand };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('TestBrowserCdp', () => {
  it('writes a NUL-ended command and resolves with the matching result', async () => {
    const { cdp, fromBrowser, written, lastCommand } = pipe();
    const result = cdp.send<{ ok: boolean }>('Target.getTargets', { a: 1 }, 'session-1');
    await tick();
    expect(written.join('').endsWith('\0')).toBe(true);
    const sent = lastCommand();
    expect(sent).toMatchObject({ method: 'Target.getTargets', params: { a: 1 }, sessionId: 'session-1' });
    fromBrowser.write(`${JSON.stringify({ id: sent.id, result: { ok: true } })}\0`);
    await expect(result).resolves.toEqual({ ok: true });
  });

  it('reassembles a message split across chunks and several messages in one chunk', async () => {
    const { cdp, fromBrowser, lastCommand } = pipe();
    const events: TestBrowserCdpEvent[] = [];
    cdp.onEvent((event) => events.push(event));
    const first = cdp.send('A');
    await tick();
    const id = lastCommand().id;
    const reply = JSON.stringify({ id, result: { v: 'é' } });
    const bytes = Buffer.from(`${reply}\0`);
    fromBrowser.write(bytes.subarray(0, 12));
    fromBrowser.write(bytes.subarray(12));
    await expect(first).resolves.toEqual({ v: 'é' });
    fromBrowser.write(`${JSON.stringify({ method: 'E.one', params: { n: 1 }, sessionId: 's' })}\0${JSON.stringify({ method: 'E.two', params: {} })}\0`);
    await tick();
    expect(events).toEqual([{ method: 'E.one', params: { n: 1 }, sessionId: 's' }, { method: 'E.two', params: {} }]);
  });

  it('rejects with the browser error and ignores junk and unknown ids', async () => {
    const { cdp, fromBrowser, lastCommand } = pipe();
    const result = cdp.send('Bad');
    await tick();
    fromBrowser.write('not json\0');
    fromBrowser.write(`${JSON.stringify({ id: 9999, result: {} })}\0`);
    fromBrowser.write(`${JSON.stringify({ id: lastCommand().id, error: { message: 'nope' } })}\0`);
    await expect(result).rejects.toThrow('test_browser_command_failed:nope');
  });

  it('times out a command that is never answered', async () => {
    const { cdp } = pipe(10);
    await expect(cdp.send('Slow')).rejects.toThrow('test_browser_command_timeout:Slow');
  });

  it('stops listening for events once unsubscribed', async () => {
    const { cdp, fromBrowser } = pipe();
    const seen: string[] = [];
    const off = cdp.onEvent((event) => seen.push(event.method));
    fromBrowser.write(`${JSON.stringify({ method: 'One', params: {} })}\0`);
    await tick();
    off();
    fromBrowser.write(`${JSON.stringify({ method: 'Two', params: {} })}\0`);
    await tick();
    expect(seen).toEqual(['One']);
  });

  it('rejects waiting commands and refuses new ones once closed, including when the browser ends the pipe', async () => {
    const { cdp, fromBrowser } = pipe();
    const waiting = cdp.send('Waiting');
    await tick();
    fromBrowser.end();
    await expect(waiting).rejects.toThrow('test_browser_pipe_closed');
    expect(cdp.isClosed).toBe(true);
    await expect(cdp.send('After')).rejects.toThrow('test_browser_pipe_closed');
  });

  it('closes quietly when writing to the browser fails', async () => {
    const { cdp, toBrowser } = pipe();
    toBrowser.destroy(new Error('EPIPE'));
    await tick();
    expect(cdp.isClosed).toBe(true);
  });

  it('numbers its commands apart from the shared-tab client that reads the same pipe, so replies never cross', async () => {
    const { cdp, fromBrowser, lastCommand } = pipe(50);
    const waiting = cdp.send('Target.getTargets');
    await tick();
    expect(lastCommand().id).toBeGreaterThan(1_000);
    // A reply to the other client's first command (id 1) is not ours.
    fromBrowser.write(`${JSON.stringify({ id: 1, result: { not: 'ours' } })}\0`);
    await expect(waiting).rejects.toThrow('test_browser_command_timeout:Target.getTargets');
  });
});
