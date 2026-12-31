import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { MailCommandSchema, type MailCommand } from '@contracts/schemas/mail-watch';
import { z } from 'zod';
import type { MailCommandReply } from '../../shared/types/mail-watch.types';

/**
 * A local-only way to ask the running Harness from its own command line, so a home base can be set up over SSH with
 * nobody clicking in its window. It answers two requests: a one-time pairing code, and email watching.
 *
 * The channel is a Unix socket in the Harness data folder with owner-only permissions. Connecting needs write
 * access to that file, so only the person who runs this Harness can ask, and that person can already read every
 * paired device's token from the same folder. The reply goes only to the connecting command-line process: it is
 * never logged and never sent anywhere else. The code is single-use and short-lived. Any program that person runs can
 * ask, so what email watching allows is decided by the handler in Harness and not by the command-line program.
 */

const SOCKET_FILE = 'home-base-control.sock';
/** macOS limits a Unix socket path to 104 bytes including the terminator. */
const MAX_SOCKET_PATH_BYTES = 100;
const REQUEST_TIMEOUT_MS = 10_000;
/** Longer than a hung local mail server can hold up an answer about email: two calls of 40 seconds, made once. */
const EMAIL_WATCH_TIMEOUT_MS = 90_000;
/** Room for the longest email rule. */
const MAX_REQUEST_LENGTH = 64_000;

export const HomeBaseCodeReplySchema = z.object({
  baseUrl: z.string(),
  pairingToken: z.string(),
  expiresAt: z.number(),
});
export type HomeBaseCodeReply = z.infer<typeof HomeBaseCodeReplySchema>;

const ControlRequestSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('issue-operator-code') }).strict(),
  z.object({ method: z.literal('email-watch'), command: MailCommandSchema }).strict(),
]);
type ControlRequest = z.infer<typeof ControlRequestSchema>;
const ControlResponseSchema = z.union([
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);
type ControlResponse = z.infer<typeof ControlResponseSchema>;

/** Null where the feature is unavailable: Windows (named pipes do not give owner-only access) or a path too long. */
export function homeBaseControlSocketPath(dataDir: string): string | null {
  if (process.platform === 'win32') return null;
  const socketPath = path.join(dataDir, SOCKET_FILE);
  return Buffer.byteLength(socketPath, 'utf-8') <= MAX_SOCKET_PATH_BYTES ? socketPath : null;
}

export const NO_COMMANDS_HERE = 'Harness can\'t take commands on this computer this way. Use its own window.';

export interface HomeBaseControlServer {
  close(): Promise<void>;
}

interface ControlHandlers {
  issueCode: () => HomeBaseCodeReply;
  emailWatch: (command: MailCommand) => Promise<MailCommandReply>;
}

/** Starts listening. Returns null (after calling `onUnavailable`) when this computer cannot offer the channel. */
export async function startHomeBaseControlServer(options: ControlHandlers & {
  dataDir: string;
  onUnavailable?: (reason: string) => void;
}): Promise<HomeBaseControlServer | null> {
  const socketPath = homeBaseControlSocketPath(options.dataDir);
  if (!socketPath) {
    options.onUnavailable?.('This computer cannot offer the command-line pairing channel.');
    return null;
  }
  // Harness runs once per data folder, so a leftover file is from a run that did not shut down cleanly.
  fs.rmSync(socketPath, { force: true });
  const open = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    open.add(socket);
    let buffer = '';
    const reply = (response: ControlResponse): void => { socket.end(`${JSON.stringify(response)}\n`); };
    // Keeps a character that arrives in two pieces whole.
    socket.setEncoding('utf-8');
    socket.setTimeout(REQUEST_TIMEOUT_MS, () => socket.destroy());
    socket.on('close', () => open.delete(socket));
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      buffer += String(chunk);
      const newline = buffer.indexOf('\n');
      const tooLong = (newline === -1 ? buffer.length : newline) > MAX_REQUEST_LENGTH;
      if (newline === -1 && !tooLong) return;
      socket.removeAllListeners('data');
      // Whatever else is sent is read and dropped, so that the reply can still arrive.
      socket.resume();
      if (tooLong) {
        reply({ ok: false, error: 'That request is too long.' });
        return;
      }
      socket.setTimeout(EMAIL_WATCH_TIMEOUT_MS);
      void answer(buffer.slice(0, newline), options).then(reply);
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
      for (const socket of open) socket.destroy();
    }),
  };
}

async function answer(line: string, handlers: ControlHandlers): Promise<ControlResponse> {
  try {
    const request = ControlRequestSchema.parse(JSON.parse(line));
    return { ok: true, result: request.method === 'email-watch' ? await handlers.emailWatch(request.command) : handlers.issueCode() };
  } catch (error) {
    return { ok: false, error: error instanceof z.ZodError || error instanceof SyntaxError
      ? 'That request was not understood.'
      : error instanceof Error ? error.message : 'The request failed.' };
  }
}

/** Command-line side: ask the running Harness in `dataDir` for a one-time operator pairing code. */
export async function requestHomeBaseCode(dataDir: string): Promise<HomeBaseCodeReply> {
  return HomeBaseCodeReplySchema.parse(await ask(dataDir, { method: 'issue-operator-code' }, REQUEST_TIMEOUT_MS, 'Harness did not answer in time.'));
}

/** Command-line side: ask the running Harness in `dataDir` about email watching, or for a change it allows. */
export async function requestEmailWatch(dataDir: string, command: MailCommand): Promise<MailCommandReply> {
  return await ask(dataDir, { method: 'email-watch', command }, EMAIL_WATCH_TIMEOUT_MS,
    'Harness did not answer in time. A change may still have been made, so list the folders and rules before trying again.') as MailCommandReply;
}

function ask(dataDir: string, request: ControlRequest, timeoutMs: number, late: string): Promise<unknown> {
  const socketPath = homeBaseControlSocketPath(dataDir);
  if (!socketPath) return Promise.reject(new Error(NO_COMMANDS_HERE));
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    let buffer = '';
    let settled = false;
    const finish = (error: Error | null, result?: unknown): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error); else resolve(result);
    };
    socket.setEncoding('utf-8');
    socket.setTimeout(timeoutMs, () => finish(new Error(late)));
    socket.once('connect', () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on('data', (chunk) => {
      buffer += String(chunk);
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
    socket.once('close', () => finish(new Error('Harness closed the connection without a reply. It may still have done what was asked.')));
  });
}
