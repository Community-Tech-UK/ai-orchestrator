import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  homeBaseControlSocketPath,
  requestHomeBaseCode,
  startHomeBaseControlServer,
  type HomeBaseControlServer,
} from './home-base-control';

const reply = { baseUrl: 'http://100.64.0.9:4879', pairingToken: 'abc123', expiresAt: 1_900_000_000_000 };

// Unix sockets have a short path limit, so the data folder sits directly under /tmp.
describe.skipIf(process.platform === 'win32')('asking Harness for a pairing code from its own command line', () => {
  let dataDir: string;
  let server: HomeBaseControlServer | null;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.platform() === 'darwin' ? '/tmp' : os.tmpdir(), 'hb-'));
    server = null;
  });

  afterEach(async () => {
    await server?.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('returns the code to the command that asked, over a file only the owner can open', async () => {
    server = await startHomeBaseControlServer({ dataDir, issueCode: () => reply });
    const socketPath = homeBaseControlSocketPath(dataDir)!;
    expect(fs.statSync(socketPath).mode & 0o777).toBe(0o600);
    await expect(requestHomeBaseCode(dataDir)).resolves.toEqual(reply);
  });

  it('passes on a plain refusal, for example when the setting is off', async () => {
    server = await startHomeBaseControlServer({
      dataDir,
      issueCode: () => { throw new Error('Pairing another Harness is off.'); },
    });
    await expect(requestHomeBaseCode(dataDir)).rejects.toThrow('Pairing another Harness is off.');
  });

  it('says Harness is not running when nothing is listening', async () => {
    await expect(requestHomeBaseCode(dataDir)).rejects.toThrow(/not running/);
  });

  it('answers nothing but the one known request', async () => {
    server = await startHomeBaseControlServer({ dataDir, issueCode: () => reply });
    const net = await import('node:net');
    const response = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(homeBaseControlSocketPath(dataDir)!);
      let buffer = '';
      socket.on('data', (chunk) => { buffer += chunk.toString(); });
      socket.on('end', () => resolve(buffer));
      socket.on('error', reject);
      socket.write(`${JSON.stringify({ method: 'something-else' })}\n`);
    });
    expect(JSON.parse(response)).toEqual({ ok: false, error: 'That request was not understood.' });
    expect(response).not.toContain(reply.pairingToken);
  });

  it('removes the socket file when it stops', async () => {
    const running = await startHomeBaseControlServer({ dataDir, issueCode: () => reply });
    await running!.close();
    expect(fs.existsSync(homeBaseControlSocketPath(dataDir)!)).toBe(false);
  });

  it('is unavailable when the data folder path is too long for a socket', async () => {
    const reasons: string[] = [];
    const longDir = path.join(dataDir, 'x'.repeat(120));
    expect(await startHomeBaseControlServer({ dataDir: longDir, issueCode: () => reply, onUnavailable: (reason) => reasons.push(reason) })).toBeNull();
    expect(reasons).toHaveLength(1);
  });
});
