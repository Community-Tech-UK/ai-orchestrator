import type { MachineSessionReason, TrialKeySource } from '../../../shared/utils/machine-session';
import type { CodexTrialArm } from './codex/codex-thread-policy';
import type { SessionKind } from '../../../shared/types/session-kind.types';
/**
 * Shared types for the CLI adapter factory.
 *
 * Extracted from adapter-factory.ts to keep the factory module focused on
 * adapter construction. `UnifiedSpawnOptions` is re-exported from
 * adapter-factory.ts for backward compatibility with existing import sites.
 */

import type { ResolvedAccountRoute } from '../../../shared/types/provider-account.types';
import type { ClaudeCliAdapter } from './claude-cli-adapter';
import type { CodexCliAdapter } from './codex-cli-adapter';
import type { AntigravityCliAdapter } from './antigravity-cli-adapter';
import type { OllamaCliAdapter } from './ollama-cli-adapter';
import type { OpenAICompatibleChatAdapter } from './openai-compatible-chat-adapter';
import type { AcpCliAdapter } from './acp-cli-adapter';
import type { RemoteCliAdapter } from './remote-cli-adapter';
import type { RemoteLocalModelAdapter } from './remote-local-model-adapter';
import type { InstanceLaunchMode } from '../../../shared/types/instance.types';
import type { BrowserGatewayMcpConfigOptions } from '../../browser-gateway/browser-mcp-config';
import type { ComputerUseMcpConfigOptions } from '../../desktop-gateway/desktop-mcp-config';
import type { ChromeDevtoolsMcpConfigOptions } from '../../browser-gateway/chrome-devtools-mcp-config';
import type { MobileMcpConfigOptions } from '../../browser-gateway/mobile-mcp-config';
import type { AcpMcpServerConfig } from '../../../shared/types/cli.types';
import type { NodePlacementPrefs } from '../../../shared/types/worker-node.types';
import type { ModelRuntimeTarget } from '../../../shared/types/local-model-runtime.types';
import type { ResolvedCopilotAccountRoute } from '../../../shared/types/copilot-account.types';

/**
 * Unified spawn options that work across all adapters
 */
export interface UnifiedSpawnOptions {
  /** Trusted in-process ceiling, refused on unsupported transports. */
  automationAuthority?: Readonly<import('../../../shared/types/automation.types').AutomationExecutionAuthority>;
  /** In-process worker receipt sink; never serialize callbacks to remote workers. */
  onCodexEphemeralUsage?: (receipt: import('../../../shared/types/codex-ephemeral-usage.types').CodexEphemeralUsage) => void;
  /** Runtime-owned job/request ID. Never infer this from an experiment grouping key. */
  jobId?: string;
  sessionKind?: SessionKind;
  /** The queue marks a worker or checker on a plan over about 100 KB; it skips the 272K machine-work window cap. */
  planQueueLargeDocument?: boolean;
  trialKey?: string;
  trialKeySource?: TrialKeySource;
  trialArm?: CodexTrialArm;
  /** Remote Codex only: the helper-agent level the controller resolved, applied by a worker that has no settings store. */
  codexHelperLevel?: 'off' | 'economy' | 'full';
  /** Remote Codex only: the controller resolved that this plan-queue checker runs without the skills catalog; a worker has no settings or trial arm to decide it. */
  codexOmitSkillCatalog?: true;
  /** Plan-queue role of the session (`worker`, `verifier`, `triage`), when it has one. */
  queueRole?: string;
  machineSession?: MachineSessionReason;
  contextCeilingTokens?: number;
  /** Claude only: read-only built-in tools, dontAsk permissions, never auto-approve. */
  readOnlyReview?: boolean;
  /** Claude only, with `readOnlyReview`: a session an email started. It may read, and use its own email matches. */
  mailTriage?: boolean;
  /** Claude `readOnlyReview` only: folders outside the working directory the reviewer may read as well. */
  readOnlyReviewDirs?: string[];
  /**
   * Claude only: a plain text completion. No tools at all, no MCP servers, none of the user's settings files,
   * hooks or slash commands, and nothing added to the system prompt. For one-shot calls that read untrusted
   * text and must not be able to act on it (the session watcher's judge).
   */
  plainCompletion?: boolean;
  /** A Plan Queue session on a worker node: the node builds the push guard for its own copy of the repository. */
  queuePushGuard?: boolean;
  /** A Linear run session on a worker node (Claude only): the node removes Linear's tools from it, as this computer does for a local one. */
  linearRun?: boolean;
  /** Run without persisting provider session/thread state (provider-specific). */
  ephemeral?: boolean;
  sessionId?: string;
  workingDirectory?: string;
  systemPrompt?: string;
  /** Explicit composer-owned variant for stateless Google turns after first success.
   * Absence repeats the raw prompt; an empty string removes advisory-only content. */
  systemPromptAfterFirstTurn?: string;
  /** How `systemPrompt` combines with the CLI's own default system prompt.
   *  'append' (default) keeps the CLI's tool/safety guidance and adds ours on
   *  top — matches the documented "prepend/overlay" contract of agent profiles
   *  and the orchestration prompt. 'replace' passes it as the ENTIRE system
   *  prompt (Claude `--system-prompt`) — only for minimal one-shot spawns
   *  (e.g. title generation) where inheriting the full default prompt is waste. */
  systemPromptMode?: 'append' | 'replace';
  model?: string;
  yoloMode?: boolean;
  /**
   * ACP concurrency-slot priority. `'overflow'` lets loop/automation children
   * take reserved extra slots after interactive chats and warm-start have
   * filled the per-provider cap. Interactive and warm-start stay `'normal'`.
   */
  concurrencyPriority?: 'normal' | 'overflow';
  launchMode?: InstanceLaunchMode;
  timeout?: number;
  /** Agentic-turn backstop for a print-mode run (Claude CLI `--max-turns`).
   *  Bounds runaway sessions; omit for unbounded (the CLI default). */
  maxTurns?: number;
  /** Claude only; spend backstop for fresh print-mode sessions. */
  maxBudgetUsd?: number;
  /** Successful command output preview; CLI 2.1.261+ only. Zero uses the CLI default. */
  bashOutputMaxChars?: number;
  /** Claude only; fresh print-mode one-shots only. Never resume or fork. */
  noSessionPersistence?: boolean;
  env?: Record<string, string>;
  /**
   * WS-C7 — derive the merged spawn environment from `getSafeEnv()` instead
   * of the unfiltered pass-through (see `mergeSpawnEnv` in
   * adapter-spawn-helpers.ts). No host API keys, tokens, or other secrets
   * reach the child process; the provider CLI must authenticate through its
   * own stored credentials instead. Set for every provider by
   * `createCliAdapter` when the spawning instance is registered as a
   * contained-execution-profile instance (contained-execution-scoping.ts) —
   * production callers should not set this directly.
   */
  filterEnv?: boolean;
  allowedTools?: string[];
  disallowedTools?: string[];
  resume?: boolean;  // Resume an existing session (requires sessionId)
  /** True only when Harness retains the full transcript; allows ACP no-replay resume. */
  transcriptKnown?: boolean;
  /** Main-process durable transcript barrier. Never serialize this callback to a worker. */
  beforeProviderPrompt?: () => Promise<void>;
  /** Extra workspace roots passed through ACP, with ordinary tool permissions unchanged. */
  additionalDirectories?: string[];
  forkSession?: boolean; // Fork a resumed session into a new session ID (Claude CLI)
  mcpConfig?: string[];  // MCP server config file paths or inline JSON strings
  /** ACP-native MCP server configs supplied by the caller. */
  mcpServers?: AcpMcpServerConfig[];
  /** Browser Gateway bridge options used to build provider-specific MCP config. */
  browserGatewayMcp?: BrowserGatewayMcpConfigOptions;
  /**
   * Desktop/Harness Computer Use bridge options used to build provider-specific
   * MCP config. Parallel to {@link browserGatewayMcp}: when set, providers that
   * consume a settings file (e.g. Antigravity) get a `computer-use` MCP server, and
   * the computer-use system prompt guidance is injected.
   */
  computerUseMcp?: ComputerUseMcpConfigOptions;
  /**
   * chrome-devtools attach options. When set, each provider gets a
   * `chrome-devtools` MCP server configured with `--browserUrl` pointing at a
   * managed profile's CDP endpoint (see chrome-devtools-mcp-config).
   */
  chromeDevtoolsMcp?: ChromeDevtoolsMcpConfigOptions;
  /**
   * mobile-mcp attach options. Worker spawns set this after acquiring an
   * advisory Android device lease.
   */
  mobileMcp?: MobileMcpConfigOptions & { maestro?: boolean };
  /** Enable Chrome extension integration (Claude CLI only).
   *  Defaults to false; managed browser access is exposed through Browser Gateway MCP. */
  chrome?: boolean;
  /** JSON Schema object for structured output (Codex app-server mode). */
  outputSchema?: Record<string, unknown>;
  /** Reasoning effort level for the model. Claude also accepts session-only max/workflow. */
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra' | 'workflow';
  /** WS14 — Claude `--fallback-model` override (settings default applies when unset). */
  fallbackModel?: string;
  /** WS14 — serialized JSON Schema for Claude `--json-schema` structured one-shot output. */
  jsonSchema?: string;
  /** Fast mode: faster output at some capability cost. Claude → `fastMode`
   *  settings key (Opus-only); Codex → `priority` service tier. Ignored by
   *  providers that don't support it. */
  fastMode?: boolean;
  /** Enable the resident-session interrupt path for Claude.
   *  When true, uses `control_request{interrupt}` instead of SIGINT.
   *  Defaults to true (resident-session interrupt path). */
  residentClaude?: boolean;
  /** Claude in-turn permission cards. Explicit opt-in; machine work is excluded by spawn policy. */
  livePermissionPrompts?: boolean;
  /** Minimal mode (Claude CLI only): skip hooks, LSP, plugins for faster startup.
   *  Requires explicit API key — OAuth/keychain auth is skipped. Defaults to false. */
  bare?: boolean;
  /** Display name for this session (Claude CLI only). Shown in /resume picker. */
  name?: string;
  /** Improve prompt-cache hit rates by moving per-machine system prompt sections
   *  into the first user message (Claude CLI only). Defaults to true for orchestrated spawns. */
  excludeDynamicSystemPromptSections?: boolean;
  /** Path to a PreToolUse hook script for defer-based permission approval (Claude CLI only).
   *  When set, the adapter injects hook configuration via --settings to intercept dangerous
   *  tools and return `defer`, pausing execution for user approval. */
  permissionHookPath?: string;
  /** Optional RTK rewrite integration (Claude CLI only in v1).
   *  When set with `enabled: true` and a resolved `binaryPath`, the spawned CLI gets
   *  ORCHESTRATOR_RTK_ENABLED=1 / ORCHESTRATOR_RTK_PATH in its env so the
   *  combined rtk-defer-hook.mjs can call `rtk rewrite` on Bash tool input.
   *  See bigchange_rtk_integration.md. */
  rtk?: {
    enabled: boolean;
    binaryPath?: string;
    yoloHookPath?: string;
  };
  /** Instance ID, used by ACP-backed adapters (Copilot, Cursor) to tag
   *  permission requests routed through `PermissionRegistry`. When omitted,
   *  the factory generates a synthetic ephemeral ID so the registry's
   *  auto-timeout still fires on unresponded `session/request_permission`
   *  RPCs (otherwise the ACP turn would hang indefinitely). */
  instanceId?: string;
  /** Child ID for nested / subagent instances (ACP permission context). */
  childId?: string;
  /** Forwarded to remote workers so spawn-time tool injection can honor routing intent. */
  nodePlacement?: NodePlacementPrefs;
  /** Optional explicit runtime target selected from the unified model picker. */
  modelRuntimeTarget?: ModelRuntimeTarget;
  /**
   * The GitHub Copilot account profile this spawn resolved to.
   *
   * Safe metadata only — a profile ID, a routing reason, and the expected
   * identity. No filesystem path and no credential: every execution node
   * derives the profile home itself from the validated ID (see
   * `copilot-account-home-resolver.ts`).
   *
   * Required for `cliType === 'copilot'`. Resolution needs git and filesystem
   * I/O and the adapter factory is synchronous, so the factory only *enforces*
   * presence — `attachCopilotRoute()` (instance/lifecycle/copilot-route-preflight)
   * is what populates it, ahead of every spawn path.
   */
  copilotAccountRoute?: ResolvedCopilotAccountRoute;
  /**
   * The Claude or Codex account profile this spawn resolved to (provider
   * account pools). Same contract as `copilotAccountRoute`: safe metadata
   * only, populated by `attachAccountRoute()` ahead of every spawn path; the
   * synchronous factory only enforces its presence once a pool has more than
   * the legacy profile, and derives the profile home itself.
   */
  accountRoute?: ResolvedAccountRoute;
  /** Direct Ollama server endpoint for REST-only ollama spawns (scaffolding
   *  local-first: localhost or a connected worker node's address). Defaults
   *  to localhost:11434 when omitted. */
  ollamaEndpoint?: { host: string; port: number };
}

/**
 * Adapter type union - the concrete adapter types
 */
export type CliAdapter =
  | ClaudeCliAdapter
  | CodexCliAdapter
  | AntigravityCliAdapter
  | OllamaCliAdapter
  | OpenAICompatibleChatAdapter
  | AcpCliAdapter
  | RemoteCliAdapter
  | RemoteLocalModelAdapter;
