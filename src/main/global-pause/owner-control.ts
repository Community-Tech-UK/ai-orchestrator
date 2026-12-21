import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { z } from 'zod';
import type { GlobalPauseState } from '@contracts/schemas/global-pause';
import type { GlobalPauseService } from './global-pause-service';
import type { SafeRestartService } from './safe-restart';
import { pauseAlreadyInPlace, pauseCanResume } from './pause-state-rules';

/**
 * James's own command line for pause and restart (`aio-mcp pause ...` run outside a Harness session: a plain
 * terminal, SSH, or another tool), for when the window is dead or he is not at it.
 *
 * The channel is a Unix socket in the Harness data folder with owner-only permissions, like the home base pairing
 * socket. It is a separate socket because that one hands out pairing codes and answers at once, while restart and
 * resume here may wait for James to answer a dialog.
 *
 * Every Harness session runs as James's macOS user, so an agent can open this socket too: file permissions cannot
 * tell them apart. So this splits by risk (option 2 in the 10 Dec 2026 plan, the recommendation James asked to have
 * implemented on 11 Dec 2026). Status, pause for restart and
 * reload window are allowed freely: pausing stops work and keeps notes, and nothing restarts. Restart and resume go
 * ahead only when "Let agents restart Harness when it is safe" is on, or when James clicks Allow in a dialog on the
 * Mac. Replies never contain notes or session identities.
 */

const SOCKET_FILE = 'owner-control.sock';
/** macOS limits a Unix socket path to 104 bytes including the terminator. */
const MAX_SOCKET_PATH_BYTES = 100;
/** How long a quick request may take. */
const QUICK_TIMEOUT_MS = 10_000;
/** Restart and resume may wait for James to answer the dialog on the Mac. */
export const CONFIRMATION_TIMEOUT_MS = 60_000;
const CONFIRMED_TIMEOUT_MS = CONFIRMATION_TIMEOUT_MS + 15_000;

export const OWNER_CONTROL_METHODS = ['status', 'pause-for-restart', 'restart', 'resume', 'reload-window'] as const;
export type OwnerControlMethod = typeof OWNER_CONTROL_METHODS[number];

const RequestSchema = z.object({ method: z.enum(OWNER_CONTROL_METHODS) }).strict();
export const OwnerControlReplySchema = z.object({
  phase: z.enum(['none', 'holding', 'collecting', 'ready', 'resuming']),
  since: z.number().nullable(),
  reason: z.string().nullable(),
  message: z.string(),
}).strict();
export type OwnerControlReply = z.infer<typeof OwnerControlReplySchema>;
const ResponseSchema = z.union([
  z.object({ ok: z.literal(true), result: OwnerControlReplySchema }).strict(),
  z.object({ ok: z.literal(false), error: z.string() }).strict(),
]);

/** Null where the channel is unavailable: Windows (named pipes do not give owner-only access) or a path too long. */
export function ownerControlSocketPath(dataDir: string, platform: NodeJS.Platform = process.platform): string | null {
  if (platform === 'win32') return null;
  const socketPath = path.join(dataDir, SOCKET_FILE);
  return Buffer.byteLength(socketPath, 'utf-8') <= MAX_SOCKET_PATH_BYTES ? socketPath : null;
}

function timeoutFor(method: OwnerControlMethod): number {
  return method === 'restart' || method === 'resume' ? CONFIRMED_TIMEOUT_MS : QUICK_TIMEOUT_MS;
}

export interface OwnerControlDeps {
  pause: Pick<GlobalPauseService, 'getState' | 'pauseForRestart' | 'resume'>;
  restart: Pick<SafeRestartService, 'request'>;
  reloadWindow(reason: string): Promise<void>;
  /** "Let agents restart Harness when it is safe". When on, restart and resume need no dialog. */
  agentRestartAllowed(): boolean;
  /** Asks James on the Mac. Resolves false when he says no or does not answer within the time limit. */
  confirmOnMac(action: 'restart' | 'resume', state: GlobalPauseState): Promise<boolean>;
  log(message: string, details: Record<string, unknown>): void;
}

/**
 * Returns the request handler. It throws a plain-English refusal the command line prints as it is. Only one Allow
 * question is on the Mac at a time, so a looping caller cannot stack dialogs that each steal focus.
 */
export function createOwnerControlHandler(deps: OwnerControlDeps): (method: OwnerControlMethod) => Promise<OwnerControlReply> {
  let asking = false;
  const confirmOnMac = async (action: 'restart' | 'resume', state: GlobalPauseState): Promise<boolean> => {
    if (asking) throw new Error('A question is already waiting on the Mac. Answer it first.');
    asking = true;
    try { return await deps.confirmOnMac(action, state); } finally { asking = false; }
  };
  return (method) => handleOwnerControl(method, { ...deps, confirmOnMac });
}

async function handleOwnerControl(method: OwnerControlMethod, deps: OwnerControlDeps): Promise<OwnerControlReply> {
  const reply = (message: string): OwnerControlReply => {
    // Strip notes and identities: phase, time and reason only.
    const { phase, since, reason } = deps.pause.getState();
    return { phase, since, reason, message };
  };
  const allowed = async (action: 'restart' | 'resume'): Promise<void> => {
    if (deps.agentRestartAllowed()) return;
    if (!await deps.confirmOnMac(action, deps.pause.getState())) {
      throw new Error(`Not allowed: Allow was not clicked on the Mac (the question closes after ${CONFIRMATION_TIMEOUT_MS / 1000} seconds). `
        + 'Click Allow when the dialog appears, or turn on "Let agents restart Harness when it is safe" in Settings to skip the question.');
    }
  };
  deps.log('Owner command-line request', { method });
  const pauseState = deps.pause.getState();
  const phase = pauseState.phase;

  switch (method) {
    case 'status':
      return reply(phase === 'none' ? 'Nothing is paused.' : phase === 'holding' ? 'New work is being held.'
        : phase === 'collecting' ? (pauseState.collectionFailed ? 'The pause stopped partway. Pause again or resume.' : 'Pausing for a restart.') : phase === 'ready' ? 'Paused and safe to restart.' : 'Resuming.');

    case 'pause-for-restart':
      if (pauseAlreadyInPlace(pauseState)) throw new Error(`Harness is already paused (${phase}).`);
      deps.pause.pauseForRestart({ withNotes: true })
        .catch((error: unknown) => deps.log('Pause for restart from the command line did not finish', { error: String(error) }));
      return reply('Pausing every session and queue run. Run "aio-mcp pause status" to see when it is safe to restart.');

    case 'reload-window':
      await deps.reloadWindow('owner-cli:reload-window');
      return reply('The window was reloaded.');

    case 'restart': {
      if (phase !== 'none' && phase !== 'ready') {
        throw new Error(`Harness is already paused (${phase}), so a restart was not started. Resume or release that pause first.`);
      }
      await allowed('restart');
      const accepted = deps.restart.request({ kind: 'owner', via: 'cli' },
        (reason) => deps.log('Restart from the command line was called off', { reason }));
      return reply(accepted.message);
    }

    case 'resume': {
      if (!pauseCanResume(deps.pause.getState())) throw new Error('Nothing is waiting to be resumed.');
      await allowed('resume');
      // The question can stay open a while; something else may have resumed or discarded the pause meanwhile.
      if (!pauseCanResume(deps.pause.getState())) throw new Error('Nothing is waiting to be resumed any more.');
      deps.pause.resume().catch((error: unknown) => deps.log('Resume from the command line did not finish', { error: String(error) }));
      return reply('Resuming every paused session and queue run.');
    }
  }
}

export interface OwnerControlServer {
  close(): Promise<void>;
}

/** Starts listening. Returns null (after calling `onUnavailable`) when this computer cannot offer the channel. */
export async function startOwnerControlServer(options: {
  dataDir: string;
  handle(method: OwnerControlMethod): Promise<OwnerControlReply>;
  onUnavailable?(reason: string): void;
  /** How long a connection may stay silent before it is dropped. Tests shorten it. */
  idleTimeoutMs?: number;
}): Promise<OwnerControlServer | null> {
  const socketPath = ownerControlSocketPath(options.dataDir);
  if (!socketPath) {
    options.onUnavailable?.('This computer cannot offer the command-line pause channel.');
    return null;
  }
  // Harness runs once per data folder, so a leftover file is from a run that did not shut down cleanly.
  fs.rmSync(socketPath, { force: true });
  const server = net.createServer((socket) => {
    let buffer = '';
    socket.setTimeout(options.idleTimeoutMs ?? QUICK_TIMEOUT_MS, () => socket.destroy());
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf-8');
      if (buffer.length > 1_000) { socket.destroy(); return; }
      const newline = buffer.indexOf('\n');
      if (newline === -1) return;
      socket.removeAllListeners('data');
      void answer(buffer.slice(0, newline), options.handle, (method) => socket.setTimeout(timeoutFor(method)))
        .then((response) => { if (!socket.destroyed) socket.end(`${JSON.stringify(response)}\n`); });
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

async function answer(
  line: string,
  handle: (method: OwnerControlMethod) => Promise<OwnerControlReply>,
  onMethod: (method: OwnerControlMethod) => void,
): Promise<z.infer<typeof ResponseSchema>> {
  let method: OwnerControlMethod;
  try {
    method = RequestSchema.parse(JSON.parse(line)).method;
  } catch {
    return { ok: false, error: 'That request was not understood.' };
  }
  onMethod(method);
  try {
    return { ok: true, result: OwnerControlReplySchema.parse(await handle(method)) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'The request failed.' };
  }
}

/** Command-line side: send one request to the running Harness in `dataDir`. */
export function requestOwnerControl(dataDir: string, method: OwnerControlMethod): Promise<OwnerControlReply> {
  const socketPath = ownerControlSocketPath(dataDir);
  if (!socketPath) return Promise.reject(new Error('This computer cannot offer the command-line pause channel.'));
  return new Promise<OwnerControlReply>((resolve, reject) => {
    const socket = net.connect(socketPath);
    let buffer = '';
    let settled = false;
    const finish = (error: Error | null, result?: OwnerControlReply): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error); else resolve(result as OwnerControlReply);
    };
    socket.setTimeout(timeoutFor(method), () => finish(new Error('Harness did not answer in time.')));
    socket.once('connect', () => socket.write(`${JSON.stringify({ method })}\n`));
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf-8');
      const newline = buffer.indexOf('\n');
      if (newline === -1) return;
      try {
        const reply = ResponseSchema.parse(JSON.parse(buffer.slice(0, newline)));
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
