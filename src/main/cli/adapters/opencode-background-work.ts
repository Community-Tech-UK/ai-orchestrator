import { DEFAULT_ACTIVE_TOOL_TIMEOUT_MS } from './acp-prompt-timeout-policy';

/**
 * LT-1221: OpenCode 2 starts a sub-agent in the background and ends the parent's `session/prompt`
 * with `end_turn` while it still works. Each finished sub-agent then starts an unprompted parent
 * turn (its "background result"), and nothing marks the end of that turn. Neither the child's own
 * updates nor a stop reason reach the client after the prompt returned (captured on 2.4.5), so the
 * session has to be kept busy from what was seen before and the late turns that follow.
 *
 * - A launch is a parent tool result whose metadata says `status: "running"` with a `sessionID`.
 * - A launched child is still working when its prompt ends if it had an open tool call, or had shown
 *   no activity yet. A child that had finished by then had its result folded into that same turn
 *   (captured: no late turn followed), so it is not waited for.
 * - Each late parent turn answers one waiting child. Once none is waiting, the session returns to
 *   idle after the last late update goes quiet.
 * - A turn with no sign of an answer (a merged result) cannot hold the session for ever: it releases
 *   after the provider-work inactivity lease, and Stop releases it at once.
 */
export interface OpenCodeBackgroundWorkTiming {
  /** Silence after the last late update, with no child waiting and no tool open, that ends the hold. */
  quietMs: number;
  /** A late update this soon after another belongs to the same turn, however many messages it has. */
  sameTurnMs: number;
  /** Silence that releases a hold which is still waiting for a child. */
  leaseMs: number;
}

export const OPENCODE_BACKGROUND_WORK_TIMING: OpenCodeBackgroundWorkTiming = {
  quietMs: 5_000, sameTurnMs: 3_000, leaseMs: DEFAULT_ACTIVE_TOOL_TIMEOUT_MS,
};

export interface OpenCodeBackgroundWorkHooks {
  /** Late activity began while the session was idle. */
  onBusy: () => void;
  /** The hold ended by itself; the session is idle again. */
  onSettled: () => void;
}

interface ChildState { openTools: Set<string>; active: boolean }

const MAX_TRACKED = 128;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The session id of a background child a task tool result reports as running. */
export function backgroundChildSessionId(rawOutput: unknown): string | undefined {
  const metadata = record(rawOutput) ? rawOutput['metadata'] : undefined;
  if (!record(metadata) || metadata['status'] !== 'running') return undefined;
  const id = metadata['sessionID'];
  return typeof id === 'string' && id ? id : undefined;
}

/** A reasoning chunk shares its message's id plus a `:reasoning:n` suffix. */
function messageBase(messageId: string): string {
  const at = messageId.indexOf(':');
  return at < 0 ? messageId : messageId.slice(0, at);
}

const isOpen = (status: unknown): boolean => status === 'pending' || status === 'in_progress';

export class OpenCodeBackgroundWork {
  private readonly children = new Map<string, ChildState>();
  private readonly seenMessages = new Set<string>();
  private readonly openParentTools = new Set<string>();
  private holding = false;
  private waiting = 0;
  private carried = 0;
  private lastLateAt: number | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly hooks: OpenCodeBackgroundWorkHooks,
    private readonly timing: OpenCodeBackgroundWorkTiming = OPENCODE_BACKGROUND_WORK_TIMING,
    private readonly now: () => number = Date.now,
  ) {}

  isHolding(): boolean { return this.holding; }

  /** A prompt is starting; it owns the status until it ends. */
  promptStarted(): void {
    this.carried = this.holding ? this.waiting : 0;
    this.release();
    this.children.clear();
    this.openParentTools.clear();
    this.lastLateAt = undefined;
  }

  /** The prompt returned. True when background work keeps the session busy, so no idle may be sent. */
  promptEnded(): boolean {
    let waiting = this.carried;
    this.carried = 0;
    for (const child of this.children.values()) if (child.active || child.openTools.size > 0) waiting++;
    this.children.clear();
    this.openParentTools.clear();
    this.lastLateAt = undefined;
    if (waiting === 0) return false;
    this.holding = true;
    this.waiting = waiting;
    this.arm();
    return true;
  }

  /** A parent session update. `promptInFlight` is false for anything that arrives between prompts. */
  observeParent(update: Record<string, unknown>, promptInFlight: boolean): void {
    const kind = update['sessionUpdate'];
    if (kind === 'tool_call' || kind === 'tool_call_update') this.observeParentTool(update, promptInFlight);
    const messageId = typeof update['messageId'] === 'string' ? messageBase(update['messageId']) : undefined;
    const isText = kind === 'agent_message_chunk' || kind === 'agent_thought_chunk';
    if (promptInFlight) {
      if (messageId && isText) this.remember(messageId);
      return;
    }
    if (!isText && kind !== 'tool_call' && kind !== 'tool_call_update') return;
    const fresh = messageId !== undefined && !this.seenMessages.has(messageId);
    if (messageId) this.remember(messageId);
    if (!this.holding) {
      // Output nobody asked for, from a message not seen before: keep the session busy while it lasts.
      if (fresh) { this.holding = true; this.waiting = 0; this.lastLateAt = this.now(); this.hooks.onBusy(); this.arm(); }
      return;
    }
    const now = this.now();
    // The first late update after the prompt, or one after a pause, starts a new answer.
    if (fresh && this.waiting > 0 && this.openParentTools.size === 0
      && (this.lastLateAt === undefined || now - this.lastLateAt >= this.timing.sameTurnMs)) this.waiting--;
    this.lastLateAt = now;
    this.arm();
  }

  /** An update from a child session. */
  observeChild(childId: string, update: Record<string, unknown>): void {
    const child = this.children.get(childId);
    if (!child) return;
    child.active = false;
    const id = update['toolCallId'];
    if (typeof id !== 'string') return;
    if (update['sessionUpdate'] === 'tool_call' || update['sessionUpdate'] === 'tool_call_update') {
      if (isOpen(update['status'])) child.openTools.add(id); else child.openTools.delete(id);
    }
  }

  /** Stop, termination or a failed turn: forget everything without reporting idle. */
  cancel(): void {
    this.release();
    this.carried = 0;
    this.children.clear();
    this.openParentTools.clear();
    this.lastLateAt = undefined;
  }

  private observeParentTool(update: Record<string, unknown>, promptInFlight: boolean): void {
    const id = update['toolCallId'];
    if (typeof id !== 'string') return;
    const status = update['status'];
    if (isOpen(status)) this.openParentTools.add(id);
    else if (status !== undefined) this.openParentTools.delete(id);
    const launched = update['sessionUpdate'] === 'tool_call_update' && status === 'completed'
      ? backgroundChildSessionId(update['rawOutput']) : undefined;
    if (!launched) return;
    if (promptInFlight) {
      if (this.children.size < MAX_TRACKED) this.children.set(launched, { openTools: new Set(), active: true });
    } else if (this.holding) {
      this.waiting++;
    } else {
      // A turn nobody prompted launched another child.
      this.holding = true;
      this.waiting = 1;
      this.lastLateAt = this.now();
      this.hooks.onBusy();
    }
  }

  private remember(messageId: string): void {
    if (this.seenMessages.size >= 512) this.seenMessages.clear();
    this.seenMessages.add(messageId);
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    const quiet = this.waiting === 0 && this.openParentTools.size === 0;
    this.timer = setTimeout(() => this.settle(), quiet ? this.timing.quietMs : this.timing.leaseMs);
    this.timer.unref?.();
  }

  private settle(): void {
    if (!this.holding) return;
    this.release();
    this.hooks.onSettled();
  }

  private release(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.holding = false;
    this.waiting = 0;
  }
}
