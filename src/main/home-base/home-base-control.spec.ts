import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import type { MailCommandReply } from '../../shared/types/mail-watch.types';
import { MailRefusal } from '../mail-watch/mail-refusal';
import {
  homeBaseControlSocketPath,
  requestEmailWatch,
  requestHomeBaseCode,
  startHomeBaseControlServer,
  type HomeBaseControlServer,
} from './home-base-control';

const reply = { baseUrl: 'http://100.64.0.9:4879', pairingToken: 'abc123', expiresAt: 1_900_000_000_000 };

// Unix sockets have a short path limit, so the data folder sits directly under /tmp.
describe.skipIf(process.platform === 'win32')('asking Harness from its own command line', () => {
  let dataDir: string;
  let server: HomeBaseControlServer | null;

  const looked: MailCommandReply = { message: null, isPaused: false, connections: [], folders: [], rules: [], problems: [] };
  const emailWatch = vi.fn(async () => looked);
  /** Straight to the socket, as any program this person runs could. */
  const send = (...chunks: (string | Buffer)[]) => new Promise<string>((resolve, reject) => {
    const socket = net.connect(homeBaseControlSocketPath(dataDir)!);
    let buffer = '';
    socket.on('data', (chunk) => { buffer += chunk.toString(); });
    socket.on('close', () => resolve(buffer));
    socket.on('error', reject);
    void (async () => { for (const chunk of chunks) { socket.write(chunk); await new Promise((next) => setTimeout(next, 20)); } })();
  });

  beforeEach(() => {
    emailWatch.mockReset().mockResolvedValue(looked);
    dataDir = fs.mkdtempSync(path.join(os.platform() === 'darwin' ? '/tmp' : os.tmpdir(), 'hb-'));
    server = null;
  });

  afterEach(async () => {
    await server?.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('returns the code to the command that asked, over a file only the owner can open', async () => {
    server = await startHomeBaseControlServer({ dataDir, issueCode: () => reply, emailWatch });
    const socketPath = homeBaseControlSocketPath(dataDir)!;
    expect(fs.statSync(socketPath).mode & 0o777).toBe(0o600);
    await expect(requestHomeBaseCode(dataDir)).resolves.toEqual(reply);
  });

  it('passes on a plain refusal, for example when the setting is off', async () => {
    server = await startHomeBaseControlServer({
      dataDir,
      issueCode: () => { throw new Error('Pairing another Harness is off.'); }, emailWatch,
    });
    await expect(requestHomeBaseCode(dataDir)).rejects.toThrow('Pairing another Harness is off.');
  });

  it('says Harness is not running when nothing is listening', async () => {
    await expect(requestHomeBaseCode(dataDir)).rejects.toThrow(/not running/);
  });

  it('answers nothing but the one known request', async () => {
    server = await startHomeBaseControlServer({ dataDir, issueCode: () => reply, emailWatch });
    const response = await send(`${JSON.stringify({ method: 'something-else' })}\n`);
    expect(JSON.parse(response)).toEqual({ ok: false, error: 'That request was not understood.' });
    expect(response).not.toContain(reply.pairingToken);
  });

  it('passes an email-watching request on and brings the answer back', async () => {
    server = await startHomeBaseControlServer({ dataDir, issueCode: () => reply, emailWatch });
    await expect(requestEmailWatch(dataDir, { action: 'look' })).resolves.toEqual(looked);
    const message = { scopeRef: 'f1', from: 'a@b.test', subject: 'Café ☕ résumé' };
    await requestEmailWatch(dataDir, { action: 'try-message', message });
    expect(emailWatch.mock.calls).toEqual([[{ action: 'look' }], [{ action: 'try-message', message }]]);
    emailWatch.mockRejectedValueOnce(new MailRefusal('That folder is On.'));
    await expect(requestEmailWatch(dataDir, { action: 'look' })).rejects.toThrow('That folder is On.');
    // The pairing request still works beside it.
    await expect(requestHomeBaseCode(dataDir)).resolves.toEqual(reply);
  });

  it('keeps a character that arrives in two pieces', async () => {
    server = await startHomeBaseControlServer({ dataDir, issueCode: () => reply, emailWatch });
    const line = Buffer.from(`${JSON.stringify({ method: 'email-watch', command: { action: 'add-counting-job', name: 'Café' } })}\n`);
    const middle = line.indexOf('é') + 1;
    await send(line.subarray(0, middle), line.subarray(middle));
    expect(emailWatch).toHaveBeenCalledWith({ action: 'add-counting-job', name: 'Café' });
  });

  it('refuses a malformed or oversized request without passing it on', async () => {
    server = await startHomeBaseControlServer({ dataDir, issueCode: () => reply, emailWatch });
    const refused = { ok: false, error: 'That request was not understood.' };
    for (const request of [
      { method: 'email-watch' }, { method: 'email-watch', command: { action: 'drop-table' } }, { method: 'email-watch', command: { action: 'look', extra: 1 } },
      { method: 'email-watch', command: { action: 'set-folder-mode', scopeRef: 'f1', mode: 'everything' } }, { method: 'issue-operator-code', command: { action: 'look' } },
    ]) expect(JSON.parse(await send(`${JSON.stringify(request)}\n`))).toEqual(refused);
    expect(JSON.parse(await send('not json\n'))).toEqual(refused);
    expect(JSON.parse(await send('x'.repeat(70_000)))).toEqual({ ok: false, error: 'That request is too long.' });
    expect(JSON.parse(await send(`${'x'.repeat(70_000)}\n`))).toEqual({ ok: false, error: 'That request is too long.' });
    // Just over the limit, so that its end arrives in the same piece.
    const padded = `${JSON.stringify({ method: 'email-watch', command: { action: 'look' } })}${' '.repeat(64_000)}\n`;
    expect(JSON.parse(await send(padded))).toEqual({ ok: false, error: 'That request is too long.' });
    expect(emailWatch).not.toHaveBeenCalled();
    await expect(requestHomeBaseCode(dataDir)).resolves.toEqual(reply);
  });

  it('says Harness is not running to an email-watching request too', async () => {
    await expect(requestEmailWatch(dataDir, { action: 'look' })).rejects.toThrow(/not running/);
  });

  it('stops at once, even while an answer is still being worked out', async () => {
    const running = await startHomeBaseControlServer({ dataDir, issueCode: () => reply, emailWatch: () => new Promise(() => undefined) });
    const asked = expect(requestEmailWatch(dataDir, { action: 'look' })).rejects.toThrow('without a reply');
    await new Promise((resolve) => setTimeout(resolve, 50));
    await running!.close();
    await asked;
  });

  it('removes the socket file when it stops', async () => {
    const running = await startHomeBaseControlServer({ dataDir, issueCode: () => reply, emailWatch });
    await running!.close();
    expect(fs.existsSync(homeBaseControlSocketPath(dataDir)!)).toBe(false);
  });

  it('is unavailable when the data folder path is too long for a socket', async () => {
    const reasons: string[] = [];
    const longDir = path.join(dataDir, 'x'.repeat(120));
    expect(await startHomeBaseControlServer({ dataDir: longDir, issueCode: () => reply, emailWatch, onUnavailable: (reason) => reasons.push(reason) })).toBeNull();
    expect(reasons).toHaveLength(1);
  });
});
