import type { SessionKind } from '../../../shared/types/session-kind.types';
import type { MachineSessionReason } from '../../../shared/utils/machine-session';
import type { TrialKeySource } from '../../../shared/utils/machine-session';
import type { ClaudeModelUsageSnapshot } from '../../../shared/types/provider-model-usage.types';
/**
 * Types for the Claude CLI Adapter.
 * Extracted from claude-cli-adapter.ts to keep that file under its line-count ceiling.
 * All symbols remain importable from `claude-cli-adapter.ts` via re-exports there.
 */

import type {
  OutputMessage,
  ContextUsage,
  InstanceStatus,
} from '../../../shared/types/instance.types';

/**
 * Shape of a content block inside raw CLI NDJSON assistant/user messages.
 * The typed CliStreamMessage union is minimal — the actual CLI emits richer payloads.
 */
export interface RawContentBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  content?: string | RawContentBlock[];
  is_error?: boolean;
  thinking?: string;
  tool_use_id?: string;
  [key: string]: unknown;
}

/** Raw assistant/user message payload from Claude CLI NDJSON stream */
export interface RawCliPayload {
  type: string;
  subtype?: string;
  /** `command_lifecycle`: the `uuid` Harness put on the user message, and where it is (`queued`, `started`, `completed`). */
  command_uuid?: string;
  state?: string;
  timestamp?: number;
  message?: {
    /**
     * Provider call identity (`msg_…`). One model call can arrive as several
     * assistant stream frames (thinking / text / tool_use) that share this id
     * and the same call usage; per-call accounting keys on it so a call is
     * charged once, not once per frame.
     */
    id?: string;
    content?: RawContentBlock[];
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
    };
    model?: string;
    role?: string;
  };
  tool?: {
    id?: string;
    name?: string;
    input?: Record<string, unknown>;
  };
  content?: string;
  is_error?: boolean;
  modelUsage?: ClaudeModelUsageSnapshot;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    total_tokens?: number;
  };
  total_cost_usd?: number;
  session_id?: string;
  error?: string | { code: string; message: string };
  /** Claude marks synthetic API failures that arrive in an assistant envelope. This is the saved transcript's spelling. */
  isApiErrorMessage?: boolean;
  /** The same mark as its live stream spells it (`claude-api-error-reply.ts`). */
  is_api_error_message?: boolean;
  prompt?: string;
  metadata?: Record<string, unknown>;
  tool_use_id?: string;
  parent_tool_use_id?: string;
  tool_name?: string;
  elapsed_time_seconds?: number;
  heartbeat?: boolean;
  /** Present on result messages — indicates why the turn ended. */
  stop_reason?: string;
  terminal_reason?: string;
  num_turns?: number;
  errors?: string[];
  /**
   * Present on result messages that ended on an API error. A plan usage limit
   * arrives as `subtype: 'success'` with `is_error: true` and status 429, so
   * branch on this field, never on `subtype`.
   */
  api_error_status?: number;
  /** Result text; on a plan limit this is the "You've hit your … limit" notice. */
  result?: string;
  /** Present when stop_reason is 'tool_deferred' — the deferred tool details. */
  deferred_tool_use?: {
    id: string;
    name: string;
    input: Record<string, unknown>;
  };
}

/**
 * Represents a tool use that was deferred by a PreToolUse hook.
 * The CLI paused execution and exited; the orchestrator must surface
 * an approval dialog and resume the session with the user's decision.
 */
export interface DeferredToolUse {
  toolName: string;
  toolInput: Record<string, unknown>;
  toolUseId: string;
  sessionId: string;
  deferredAt: number;
}

export type ClaudeCliReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type UnifiedReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra' | 'workflow';

/**
 * Claude CLI specific spawn options
 */
export interface ClaudeCliSpawnOptions {
  /** The named account this session runs under, so its one-year token (when switched over) can be handed in. */
  accountProfileId?: string;
  /** A live-test stand-in account's executable, already checked: started instead of `claude`, never looked up again. */
  standInCommand?: string;
  sessionKind?: SessionKind;
  machineSession?: MachineSessionReason;
  trialKey?: string;
  trialKeySource?: TrialKeySource;
  contextCeilingTokens?: number;
  bashOutputMaxChars?: number;
  readOnlyReview?: boolean;
  mailTriage?: boolean;
  readOnlyReviewDirs?: string[];
  /** A plain text completion: no tools, MCP servers, settings files, hooks or prompt additions. */
  plainCompletion?: boolean;
  sessionId?: string;
  workingDirectory?: string;
  model?: string;
  maxTokens?: number;
  /** Agentic-turn backstop passed as `--max-turns`. When the bound is hit the
   *  CLI ends the run with a max-turns result instead of looping further;
   *  callers (e.g. Loop Mode degraded-iteration retry) handle the truncation. */
  maxTurns?: number;
  /** Claude only; spend backstop for fresh print-mode sessions. */
  maxBudgetUsd?: number;
  /** Claude only; fresh print-mode one-shots only. Never resume or fork. */
  noSessionPersistence?: boolean;
  timeout?: number;
  env?: Record<string, string>;
  /** Variables removed from the child env after the ambient merge (account pools). */
  envRemove?: readonly string[];
  yoloMode?: boolean;
  resume?: boolean;
  forkSession?: boolean; // When resuming, create a new session ID instead of reusing
  allowedTools?: string[];
  disallowedTools?: string[];
  systemPrompt?: string;
  /** 'append' (default) → `--append-system-prompt` (keeps Claude Code's default
   *  system prompt: tool guidance, safety, todo machinery); 'replace' →
   *  `--system-prompt` (ours becomes the entire system prompt — minimal
   *  one-shot spawns only). */
  systemPromptMode?: 'append' | 'replace';
  mcpConfig?: string[];  // MCP server config file paths or inline JSON strings
  /** Enable Claude in Chrome extension integration (--chrome flag).
   *  This exposes legacy raw browser automation and must be explicitly requested. */
  chrome?: boolean;
  /** Beta headers for API requests (API key users only).
   *  e.g. ['context-1m-2025-08-07'] to enable 1M context on eligible models. */
  betas?: string[];
  /** Cross-provider reasoning effort. Claude CLI supports low, medium, high, xhigh, max, and workflow via ultracode settings. */
  reasoningEffort?: UnifiedReasoningEffort;
  /** Fast mode: emit `fastMode: true` into the --settings overlay. Opus-only;
   *  requires a paid subscription/credits. The CLI surfaces a "fast mode
   *  unavailable" notice when it can't honor it. Defaults to false. */
  fastMode?: boolean;
  /** WS14 — `--fallback-model`: the CLI automatically retries with this model
   *  when the primary is overloaded. Omitted when unset or equal to `model`. */
  fallbackModel?: string;
  /** `--debug`: Claude Code writes its own debug log to
   *  `<config dir>/debug/<session-id>.txt` without touching stdout. Defaults
   *  from AppSettings.claudeCliDebugLogging when unset. */
  debugLogging?: boolean;
  /** WS14 — serialized JSON Schema for `--json-schema` structured output on
   *  one-shot utility spawns (review verdicts). Inline JSON is materialized to
   *  a temp file for Windows-arg safety, like `--settings`. */
  jsonSchema?: string;
  /**
   * Enable the resident-session interrupt path.
   *
   * When true, the adapter sends `control_request{interrupt}` to stdin instead
   * of SIGINT, keeping the Claude CLI process alive across turns and allowing
   * mid-turn steer messages to be delivered without a respawn cycle.
   *
   * Defaults to true (resident-session interrupt path) for normal instances.
   * Pass a value explicitly in tests or when calling the adapter directly.
   */
  residentClaude?: boolean;
  livePermissionPrompts?: boolean;
  instanceId?: string;
  /** Minimal mode (--bare): skips hooks, LSP, plugins, auto-memory, CLAUDE.md
   *  auto-discovery, and keychain reads for faster startup (~14% faster).
   *  Requires explicit ANTHROPIC_API_KEY or apiKeyHelper — OAuth/keychain auth
   *  is skipped. Defaults to false to preserve existing auth flows. */
  bare?: boolean;
  /** Display name for this session (--name / -n). Shown in /resume and terminal
   *  title. If unset the CLI auto-generates a name from the first message. */
  name?: string;
  /** Move per-machine dynamic sections out of the system prompt into the first
   *  user message to improve cross-user prompt-cache hit rates.
   *  Only effective with the default system prompt (ignored with --system-prompt). */
  excludeDynamicSystemPromptSections?: boolean;
  /** Path to a PreToolUse hook script for defer-based permission approval.
   *  Set only for sessions that ask for approval (never in yolo mode, where
   *  `getPermissionHookPath(true)` returns undefined). When set, the adapter
   *  generates a settings overlay and passes it via --settings. The hook
   *  intercepts dangerous tools (Bash, etc.) and returns `defer` to pause
   *  execution, allowing the orchestrator to surface approval UI. With RTK on,
   *  this is the combined RTK + defer script (rtk-defer-hook.mjs). */
  permissionHookPath?: string;
  /** RTK rewrite integration. When `enabled` is true and `binaryPath` resolves,
   *  the spawned CLI receives ORCHESTRATOR_RTK_ENABLED=1 and ORCHESTRATOR_RTK_PATH
   *  in its env. Auto-approve (yolo) sessions carry no `permissionHookPath`; their
   *  Bash hook is `yoloHookPath` (the same rtk-defer-hook.mjs script), installed by
   *  `resolveBashHookCommand` and run with ORCHESTRATOR_RTK_REWRITE_ONLY=1, so it
   *  applies RTK's rewrite but never asks and never denies. The hook only
   *  calls `rtk rewrite` on Bash tool input; any output saving is RTK's, is not
   *  guaranteed, and is measured by the RTK trial (`npm run audit:rtk-trial`)
   *  rather than assumed. See bigchange_rtk_integration.md. */
  rtk?: {
    enabled: boolean;
    binaryPath?: string;
    yoloHookPath?: string;
  };
}

export function asUnknownRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

export function isRawCliPayload(value: unknown): value is RawCliPayload {
  return typeof asUnknownRecord(value)?.['type'] === 'string';
}

export function toRawCliPayload(value: unknown, fallbackType = 'unknown'): RawCliPayload {
  if (isRawCliPayload(value)) {
    return value;
  }
  const record = asUnknownRecord(value);
  const type = record?.['type'];
  return { type: typeof type === 'string' ? type : fallbackType };
}

/**
 * Input required event payload - for permission prompts and other input requests
 */
export interface InputRequiredPayload {
  id: string;
  prompt: string;
  timestamp: number;
  metadata?: Record<string, unknown>;
}

export function mergeInputRequiredMetadata(
  message: { metadata?: Record<string, unknown> },
  extras: Record<string, unknown>,
): Record<string, unknown> {
  const incoming = message.metadata && typeof message.metadata === 'object'
    ? message.metadata
    : {};
  return { ...incoming, ...extras };
}

/**
 * Events emitted by ClaudeCliAdapter (backward compatible)
 */
export interface ClaudeCliAdapterEvents {
  output: (message: OutputMessage) => void;
  status: (status: InstanceStatus) => void;
  context: (usage: ContextUsage) => void;
  error: (error: Error) => void;
  exit: (code: number | null, signal: string | null) => void;
  spawned: (pid: number) => void;
  input_required: (payload: InputRequiredPayload) => void;
}
