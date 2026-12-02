import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { z } from 'zod';

/**
 * A local-only way to ask the running Harness for a one-time pairing code from its own command line, so a home
 * base can be set up over SSH with nobody clicking in its window.
 *
 * The channel is a Unix socket in the Harness data folder with owner-only permissions. Connecting needs write
 * access to that file, so only the person who runs this Harness can ask, and that person can already read every
 * paired device's token from the same folder. The reply goes only to the connecting command-line process: it is
 * never logged and never sent anywhere else. The code is single-use and short-lived.
 */

const SOCKET_FILE = 'home-base-control.sock';
/** macOS limits a Unix socket path to 104 bytes including the terminator. */
const MAX_SOCKET_PATH_BYTES = 100;
const REQUEST_TIMEOUT_MS = 10_000;

export const HomeBaseCodeReplySchema = z.object({
  baseUrl: z.string(),
  pairingToken: z.string(),
  expiresAt: z.number(),
});
export type HomeBaseCodeReply = z.infer<typeof HomeBaseCodeReplySchema>;

const ControlRequestSchema = z.object({ method: z.literal('issue-operator-code') }).strict();
const ControlResponseSchema = z.union([
  z.object({ ok: z.literal(true), result: HomeBaseCodeReplySchema }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);

/** Null where the feature is unavailable: Windows (named pipes do not give owner-only access) or a path too long. */
export function homeBaseControlSocketPath(dataDir: string): string | null {
  if (process.platform === 'win32') return null;
  const socketPath = path.join(dataDir, SOCKET_FILE);
  return Buffer.byteLength(socketPath, 'utf-8') <= MAX_SOCKET_PATH_BYTES ? socketPath : null;
}

export interface HomeBaseControlServer {
  close(): Promise<void>;
}

/** Starts listening. Returns null (after calling `onUnavailable`) when this computer cannot offer the channel. */
export async function startHomeBaseControlServer(options: {
  dataDir: string;
  issueCode: () => HomeBaseCodeReply;
  onUnavailable?: (reason: string) => void;
}): Promise<HomeBaseControlServer | null> {
  const socketPath = homeBaseControlSocketPath(options.dataDir);
  if (!socketPath) {
    options.onUnavailable?.('This computer cannot offer the command-line pairing channel.');
    return null;
  }
  // Harness runs once per data folder, so a leftover file is from a run that did not shut down cleanly.
  fs.rmSync(socketPath, { force: true });
  const server = net.createServer((socket) => {
    let buffer = '';
    socket.setTimeout(REQUEST_TIMEOUT_MS, () => socket.destroy());
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf-8');
      if (buffer.length > 1_000) { socket.destroy(); return; }
      const newline = buffer.indexOf('\n');
      if (newline === -1) return;
      socket.removeAllListeners('data');
      socket.end(`${JSON.stringify(answer(buffer.slice(0, newline), options.issueCode))}\n`);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      server.off('error', reject);
      resolve();
    });
  });
  fs.chmodSync(socketPath, 0o600);
  return {
    close: () => new Promise<void>((resolve) => {
      server.close(() => {
        fs.rmSync(socketPath, { force: true });
        resolve();
      });
    }),
  };
}

function answer(line: string, issueCode: () => HomeBaseCodeReply): z.infer<typeof ControlResponseSchema> {
  try {
    ControlRequestSchema.parse(JSON.parse(line));
    return { ok: true, result: issueCode() };
  } catch (error) {
    return { ok: false, error: error instanceof z.ZodError || error instanceof SyntaxError
      ? 'That request was not understood.'
      : error instanceof Error ? error.message : 'The request failed.' };
  }
}

/** Command-line side: ask the running Harness in `dataDir` for a one-time operator pairing code. */
export function requestHomeBaseCode(dataDir: string): Promise<HomeBaseCodeReply> {
  const socketPath = homeBaseControlSocketPath(dataDir);
  if (!socketPath) return Promise.reject(new Error('This computer cannot offer the command-line pairing channel.'));
  return new Promise<HomeBaseCodeReply>((resolve, reject) => {
    const socket = net.connect(socketPath);
    let buffer = '';
    let settled = false;
    const finish = (error: Error | null, result?: HomeBaseCodeReply): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error); else resolve(result as HomeBaseCodeReply);
    };
    socket.setTimeout(REQUEST_TIMEOUT_MS, () => finish(new Error('Harness did not answer in time.')));
    socket.once('connect', () => socket.write(`${JSON.stringify({ method: 'issue-operator-code' })}\n`));
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf-8');
      const newline = buffer.indexOf('\n');
      if (newline === -1) return;
      try {
        const reply = ControlResponseSchema.parse(JSON.parse(buffer.slice(0, newline)));
        if (reply.ok) finish(null, reply.result); else finish(new Error(reply.error));
      } catch {
        finish(new Error('Harness sent a reply that could not be read.'));
      }
    });
    socket.once('error', (error: NodeJS.ErrnoException) => finish(new Error(
      error.code === 'ENOENT' || error.code === 'ECONNREFUSED'
        ? 'Harness is not running here, or it has not finished starting. Open Harness and try again.'
        : error.code === 'EACCES' || error.code === 'EPERM'
          ? 'This user cannot reach that Harness. Run the command as the user who runs Harness.'
          : `Could not reach Harness: ${error.message}`,
    )));
    socket.once('close', () => finish(new Error('Harness closed the connection without a reply.')));
  });
}
