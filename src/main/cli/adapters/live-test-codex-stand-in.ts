/**
 * Live-test app only: a stand-in model provider for a disposable Codex session.
 *
 * A real Codex retry cannot be provoked on demand, so a session made by the live-test handler talks to
 * a loopback server of this module instead of OpenAI. The server answers the Responses API: the first
 * `dropStreams` requests send `response.created` and then drop the connection (Codex retries natively
 * and its app-server reports `willRetry`), later requests stream a short assistant reply.
 *
 * A session may also be started with `refuseFirstSend`: its first typed send is turned away once, by the Codex
 * adapter, before the message is admitted or dispatched. That is a refusal before acceptance, so the renderer replays
 * the same message and the retry reaches the stand-in's server and is accepted natively.
 *
 * Every spawn path (first start, respawn, wake) reaches the adapter factory with only a working
 * directory, so the folder is what marks a session as a stand-in session (same shape as
 * `live-test-question-fixtures.ts`). The folder is only ever added here by the live-test handler. In
 * memory only: after a restart a restored session is an ordinary one, and its server is gone.
 *
 * The stand-in carries no credential: no account route, no linked `auth.json`, ambient provider keys
 * stripped. It sends nothing off this computer and never keeps a request body.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { isHarnessLiveTest } from '../../app/live-test-context';
import { CODEX_STRIPPED_AUTH_ENV_VARS } from './adapter-spawn-helpers';
import type { CliType } from '../cli-detection';
import type { ExecutionLocation } from '../../../shared/types/worker-node.types';

/** More than this at once is a leak, not a test. */
export const MAX_LIVE_TEST_CODEX_STAND_INS = 2;
/** Codex's own default is 5 stream retries; up to 5 drops recover, more make it stop retrying. */
export const MAX_LIVE_TEST_CODEX_DROPS = 10;
export const DEFAULT_LIVE_TEST_CODEX_DROPS = 1;
const STREAM_MAX_RETRIES = 5;
const STREAM_IDLE_TIMEOUT_MS = 10_000;
const PROVIDER_ID = 'harness_livetest';
const REPLY_TEXT = 'Stand-in reply from the live-test provider.';
/** A directory that never exists, so the prepared Codex home links no `auth.json`. */
const NO_SIGN_IN_DIR = '.no-sign-in';

export interface LiveTestCodexStandInStatus {
  port: number;
  requests: number;
  dropped: number;
  completed: number;
}

/** What the factory applies to a stand-in session's Codex spawn. */
export interface LiveTestCodexStandInSpawn {
  authSourceDir: string;
  envRemove: readonly string[];
  configOverrides: readonly string[];
}

export class LiveTestCodexStandInServer {
  private readonly server: Server;
  private requests = 0;
  private dropped = 0;
  private completed = 0;

  private constructor(private readonly dropStreams: number) {
    this.server = createServer((req, res) => this.handle(req, res));
    // Never keeps the app alive on its own.
    this.server.unref();
  }

  static async start(dropStreams: number): Promise<LiveTestCodexStandInServer> {
    const stand = new LiveTestCodexStandInServer(dropStreams);
    await new Promise<void>((resolveListen, rejectListen) => {
      stand.server.once('error', rejectListen);
      stand.server.listen(0, '127.0.0.1', () => {
        stand.server.off('error', rejectListen);
        resolveListen();
      });
    });
    return stand;
  }

  get port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  status(): LiveTestCodexStandInStatus {
    return { port: this.port, requests: this.requests, dropped: this.dropped, completed: this.completed };
  }

  /** Closes the listener and every open connection, including a stream cut mid-answer. */
  async close(): Promise<void> {
    if (!this.server.listening) return;
    await new Promise<void>((resolveClose) => {
      this.server.close(() => resolveClose());
      this.server.closeAllConnections();
    });
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    // The request body is never read into memory or kept; it only has to be drained.
    req.resume();
    if (req.method !== 'POST' || req.url?.split('?')[0] !== '/v1/responses') {
      res.writeHead(404).end();
      return;
    }
    req.on('end', () => this.answer(res));
  }

  private answer(res: ServerResponse): void {
    const n = ++this.requests;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const response = { id: `resp_${n}`, object: 'response', status: 'in_progress', output: [] as unknown[] };
    send(res, 'response.created', { response });
    if (this.dropped < this.dropStreams) {
      this.dropped++;
      // Cut after the opening event, before any completion: Codex sees a disconnected stream and retries.
      setTimeout(() => res.destroy(), 50);
      return;
    }
    const message = { type: 'message', id: `msg_${n}`, role: 'assistant', content: [{ type: 'output_text', text: REPLY_TEXT }] };
    send(res, 'response.output_item.done', { item: message });
    send(res, 'response.completed', {
      response: { ...response, status: 'completed', output: [message], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
    });
    this.completed++;
    res.end();
  }
}

function send(res: ServerResponse, type: string, data: Record<string, unknown>): void {
  res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
}

interface Claim {
  port: number;
  /** A refusal still to give: one typed send is turned away before Codex sees it. */
  refusalArmed: boolean;
  sendAttempts: number;
  refused: number;
}

const claimed = new Map<string, Claim>();

/** Counts only: never a message, its text or its identity. */
export interface LiveTestCodexStandInSendStatus {
  refusalArmed: boolean;
  /** Typed sends that reached the adapter, including the refused one and its retry. */
  sendAttempts: number;
  refused: number;
}

/** What a typed send that the stand-in refuses throws: Codex's own not-ready refusal, which Harness knows is safe to replay. */
export const LIVE_TEST_CODEX_STAND_IN_REFUSAL = 'Live-test stand-in refusal: Codex app-server runtime is not ready';

/** Returns false when the limit is reached; the caller must not create the session. */
export function claimLiveTestCodexStandInFolder(folder: string, port: number, options?: { refuseFirstSend?: boolean }): boolean {
  const key = resolve(folder);
  if (claimed.has(key)) return true;
  if (claimed.size >= MAX_LIVE_TEST_CODEX_STAND_INS) return false;
  claimed.set(key, { port, refusalArmed: options?.refuseFirstSend === true, sendAttempts: 0, refused: 0 });
  return true;
}

/**
 * Called by the Codex adapter at the start of every send. For a stand-in session with a refusal armed, the first
 * typed send throws before the adapter admits or dispatches anything, so the message is known not accepted; the
 * armed refusal is spent, so the retry and every later send take the ordinary path. Harness-authored input
 * (`internalSource`) never spends it. A no-op for any other session and always outside a live-test app.
 */
export function noteLiveTestCodexStandInSend(folder: string | undefined, internalSource: string | undefined): void {
  if (!isLiveTestCodexStandInFolder(folder) || internalSource) return;
  const claim = claimed.get(resolve(folder as string))!;
  claim.sendAttempts++;
  if (!claim.refusalArmed) return;
  claim.refusalArmed = false;
  claim.refused++;
  throw new Error(LIVE_TEST_CODEX_STAND_IN_REFUSAL);
}

export function liveTestCodexStandInSendStatus(folder: string): LiveTestCodexStandInSendStatus | null {
  const claim = claimed.get(resolve(folder));
  return claim ? { refusalArmed: claim.refusalArmed, sendAttempts: claim.sendAttempts, refused: claim.refused } : null;
}

export function releaseLiveTestCodexStandInFolder(folder: string): void {
  claimed.delete(resolve(folder));
}

/** False outside a live-test app, whatever was claimed. */
export function isLiveTestCodexStandInFolder(folder: string | undefined): boolean {
  return isHarnessLiveTest() && folder !== undefined && claimed.has(resolve(folder));
}

/** A stand-in folder with another provider or a remote placement is refused rather than started as a real session. */
export function assertLiveTestCodexStandInPlacement(
  cliType: CliType,
  folder: string | undefined,
  executionLocation?: ExecutionLocation,
): void {
  if (isLiveTestCodexStandInFolder(folder) && (cliType !== 'codex' || executionLocation?.type === 'remote')) {
    throw new Error('A live-test Codex stand-in session runs locally as a Codex session.');
  }
}

/**
 * The Codex spawn settings for a stand-in folder, or null for any other session and always outside a
 * live-test app. Retries are Codex's own: no request-level retry, so a dropped stream is what it counts.
 */
export function liveTestCodexStandInSpawn(folder: string | undefined): LiveTestCodexStandInSpawn | null {
  if (!isLiveTestCodexStandInFolder(folder)) return null;
  const port = claimed.get(resolve(folder as string))!.port;
  const provider = `{name="Live-test stand-in",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",`
    + `requires_openai_auth=false,request_max_retries=0,stream_max_retries=${STREAM_MAX_RETRIES},stream_idle_timeout_ms=${STREAM_IDLE_TIMEOUT_MS}}`;
  return {
    authSourceDir: join(resolve(folder as string), NO_SIGN_IN_DIR),
    envRemove: CODEX_STRIPPED_AUTH_ENV_VARS,
    configOverrides: [`model_provider="${PROVIDER_ID}"`, `model_providers.${PROVIDER_ID}=${provider}`, 'model="live-test-stand-in"'],
  };
}

export function _resetLiveTestCodexStandInFoldersForTesting(): void {
  claimed.clear();
}
