/**
 * One `claude setup-token` run on the computer that holds the browser session, owned in memory.
 *
 * The command prints a one-year subscription token after the account is approved in a browser. This service starts it,
 * reads its output privately (`claude-setup-token-output.ts`), reports only a small view (state and the approval page
 * address), accepts the browser's code when the approval page shows one to be typed back, and hands a token that
 * appears to `deliver` exactly once. The token is never in a view, a log line, an error or a terminal stream, and the
 * command is stopped on every end: finished, failed, cancelled, expired or shut down.
 *
 * It does not decide who may mint or where the token goes: the worker's dispatcher checks policy and the encrypted
 * connection first, and `deliver` sends the token to the controller. One run at a time per account.
 */

import type { ClaudeTokenMintView } from '../../remote-node/claude-token-rpc';
import { ClaudeSetupTokenParser, type ClaudeSetupTokenEvent } from './claude-setup-token-output';

/** Long enough to approve in a browser and for a slow computer; short enough that a stuck command is not left open. */
export const CLAUDE_SETUP_TOKEN_LIFETIME_MS = 5 * 60_000;
const MAX_RUNS = 4;

export interface SetupTokenProcess {
  onData(listener: (text: string) => void): void;
  onExit(listener: () => void): void;
  write(text: string): void;
  kill(): void;
}

export interface ClaudeSetupTokenDependencies {
  /** Starts the command for this account's own home. Throws `executable_unavailable` when `claude` cannot be found. */
  spawn(profileId: string): SetupTokenProcess;
  /** Sends the token to the controller. Resolves only when the controller has accepted it. */
  deliver(mintId: string, token: string, signal: AbortSignal): Promise<void>;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => { clear(): void };
}

type State = ClaudeTokenMintView['state'];
type MintError = NonNullable<ClaudeTokenMintView['error']>;

interface Run {
  mintId: string;
  profileId: string;
  state: State;
  url?: string;
  error?: MintError;
  child?: SetupTokenProcess;
  parser: ClaudeSetupTokenParser;
  abort: AbortController;
  timer: { clear(): void };
}

const refused = () => new Error('claude_token_mint_refused');
const TERMINAL: readonly State[] = ['done', 'failed', 'cancelled', 'expired'];

export class ClaudeSetupTokenService {
  private readonly runs = new Map<string, Run>();
  private closed = false;

  constructor(private readonly deps: ClaudeSetupTokenDependencies) {}

  start(mintId: string, profileId: string): ClaudeTokenMintView {
    if (this.closed || this.runs.has(mintId)) throw refused();
    for (const run of this.runs.values()) {
      if (run.profileId === profileId && !TERMINAL.includes(run.state)) throw refused();
    }
    // Finished runs are kept only until the controller has read them, and not past a small cap.
    while (this.runs.size >= MAX_RUNS) {
      const finished = [...this.runs.values()].find((run) => TERMINAL.includes(run.state));
      if (!finished) throw refused();
      this.runs.delete(finished.mintId);
    }
    const setTimer = this.deps.setTimer ?? ((callback, ms) => { const timer = setTimeout(callback, ms); timer.unref(); return { clear: () => clearTimeout(timer) }; });
    const run: Run = {
      mintId, profileId, state: 'starting', parser: new ClaudeSetupTokenParser(), abort: new AbortController(),
      timer: setTimer(() => this.end(run, 'expired', 'operation_expired'), CLAUDE_SETUP_TOKEN_LIFETIME_MS),
    };
    this.runs.set(mintId, run);
    try {
      const child = this.deps.spawn(profileId);
      run.child = child;
      child.onData((text) => this.onOutput(run, text));
      child.onExit(() => this.exited(run));
    } catch (error) {
      this.end(run, 'failed', error instanceof Error && error.message === 'executable_unavailable' ? 'executable_unavailable' : 'process_failed');
    }
    return this.view(run);
  }

  read(mintId: string): ClaudeTokenMintView {
    return this.view(this.require(mintId));
  }

  /** The code the approval page showed, typed into the waiting command. Only while it is waiting for one. */
  code(mintId: string, code: string): ClaudeTokenMintView {
    const run = this.require(mintId);
    if (run.state !== 'awaiting_code' || !run.child) throw refused();
    // The code is spent by this one write; a second call finds the command no longer waiting.
    run.state = 'awaiting_approval';
    try { run.child.write(`${code}\r`); } catch { this.end(run, 'failed', 'process_failed'); }
    return this.view(run);
  }

  cancel(mintId: string): ClaudeTokenMintView {
    const run = this.require(mintId);
    if (!TERMINAL.includes(run.state)) this.end(run, 'cancelled');
    return this.view(run);
  }

  shutdown(): void {
    this.closed = true;
    for (const run of this.runs.values()) if (!TERMINAL.includes(run.state)) this.end(run, 'cancelled');
    this.runs.clear();
  }

  activeCount(): number {
    return [...this.runs.values()].filter((run) => !TERMINAL.includes(run.state)).length;
  }

  private onOutput(run: Run, text: string): void {
    if (TERMINAL.includes(run.state) || run.state === 'delivering') return;
    let events: ClaudeSetupTokenEvent[];
    try { events = run.parser.feed(text); } catch { this.end(run, 'failed', 'unsupported_output'); return; }
    for (const event of events) {
      if (event.kind === 'url') { run.url = event.url; run.state = 'awaiting_approval'; }
      else if (event.kind === 'awaiting_code') run.state = 'awaiting_code';
      else if (event.kind === 'output_limit') { this.end(run, 'failed', 'output_limit'); return; }
      else { void this.deliver(run, event.token); return; }
    }
  }

  private async deliver(run: Run, token: string): Promise<void> {
    run.state = 'delivering';
    delete run.url;
    try {
      await this.deps.deliver(run.mintId, token, run.abort.signal);
      if (run.state === 'delivering') this.end(run, 'done');
    } catch {
      if (run.state === 'delivering') this.end(run, 'failed', 'delivery_failed');
    } finally {
      token = '';
    }
  }

  private exited(run: Run): void {
    // The command ends by itself after printing the token; only an early end is a failure.
    if (!TERMINAL.includes(run.state) && run.state !== 'delivering') this.end(run, 'failed', 'process_failed');
  }

  private end(run: Run, state: State, error?: MintError): void {
    if (TERMINAL.includes(run.state)) return;
    run.state = state;
    if (error) run.error = error;
    delete run.url;
    run.timer.clear();
    run.parser.clear();
    run.abort.abort();
    try { run.child?.kill(); } catch { /* already gone */ }
  }

  private require(mintId: string): Run {
    const run = this.runs.get(mintId);
    if (!run) throw refused();
    return run;
  }

  private view(run: Run): ClaudeTokenMintView {
    return { mintId: run.mintId, state: run.state, ...(run.url ? { authorizeUrl: run.url } : {}), ...(run.error ? { error: run.error } : {}) };
  }
}
