/**
 * Where a worker's minted Claude token is received. A mint registers here before it asks a worker to start; the
 * worker's private `deliver` request is matched to it by node and mint id, accepted exactly once, and only while the
 * encrypted connection it arrived on is still current. The token is passed straight to `accept` and kept nowhere here.
 */

const refused = () => new Error('claude_token_delivery_refused');

export interface ClaudeTokenMintRegistration {
  nodeId: string;
  mintId: string;
  expiresAt: number;
  /** Receives the token. Called at most once. */
  accept(token: string): void;
  /** The controller's own checks (the mint is still wanted, the worker's connection is still encrypted). */
  isCurrent(): boolean;
}

interface Entry { registration: ClaudeTokenMintRegistration; consumed: boolean; timer: ReturnType<typeof setTimeout> }

export class ClaudeTokenMintRegistry {
  private readonly entries = new Map<string, Entry>();
  private closed = false;

  register(registration: ClaudeTokenMintRegistration): () => void {
    const remaining = registration.expiresAt - Date.now();
    if (this.closed || this.entries.size >= 16 || remaining <= 0 || remaining > 600_000 || this.entries.has(registration.mintId)) throw refused();
    const timer = setTimeout(() => this.entries.delete(registration.mintId), remaining);
    timer.unref();
    this.entries.set(registration.mintId, { registration, consumed: false, timer });
    return () => this.drop(registration.mintId);
  }

  /** The private delivery. Resolves only when the token was accepted over a still-encrypted connection. */
  receive(nodeId: string, payload: { mintId: string; token: string }, incomingTransport: (() => boolean) | null): { delivered: true } {
    const entry = this.entries.get(payload.mintId);
    if (!entry || entry.consumed || entry.registration.nodeId !== nodeId || Date.now() >= entry.registration.expiresAt) throw refused();
    // Burned before anything else runs: a failed or ambiguous delivery cannot be retried into a second token.
    entry.consumed = true;
    try {
      if (!affirmative(entry.registration.isCurrent) || !affirmative(incomingTransport)) throw refused();
      entry.registration.accept(payload.token);
      return { delivered: true };
    } finally {
      payload.token = '';
      this.drop(payload.mintId);
    }
  }

  invalidateNode(nodeId: string): void {
    for (const [mintId, entry] of this.entries) if (entry.registration.nodeId === nodeId) this.drop(mintId);
  }

  shutdown(): void {
    this.closed = true;
    for (const mintId of [...this.entries.keys()]) this.drop(mintId);
  }

  private drop(mintId: string): void {
    const entry = this.entries.get(mintId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.entries.delete(mintId);
  }
}

function affirmative(check: (() => boolean) | null): boolean {
  try { return check?.() === true; } catch { return false; }
}
