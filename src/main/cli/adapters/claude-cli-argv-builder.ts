import { HARNESS_ALLOWED_TOOLS } from './harness-tool-allowlist';
import { claudePermissionHooks, type CommandHookEntry } from './claude-permission-hooks';
import { MAIL_TRIAGE_ALLOWED_TOOLS, MAIL_TRIAGE_CLAUDE_TOOLS } from '../../mail-watch/mail-triage-tools';
import { CLAUDE_READ_ONLY_REVIEW_TOOLS, MACHINE_SESSION_DISABLED_PLUGINS } from './claude-machine-session-policy';
/**
 * Claude CLI argv construction — extracted from `ClaudeCliAdapter.buildArgs()`
 * (originally ~215 lines inline) so this self-contained "spawnOptions ->
 * process argv" translation is independently testable, matching the pattern
 * used for `context-usage-restore.ts` and
 * `instance-communication-recent-respawn-retry.ts`.
 *
 * No behaviour change from the pre-extraction inline version: every branch,
 * ordering, and log line is preserved verbatim, just re-expressed against an
 * explicit input object instead of adapter `this` state. Callers that already
 * know a value (native-resume eligibility, permission-hook eligibility, the
 * detected CLI version) pass it in precomputed — this module does not
 * duplicate that decision logic.
 */

import { claudeOutputCapSettings, resolveClaudeBashOutputMaxChars } from './claude-output-caps';
import { nativeSessionIdInUse } from './claude-transcript-registry';
import { resolveBashHookCommand } from '../hooks/hook-path-resolver';
import { CLAUDE_SUBAGENT_WAITING_RULE_ROLLOUT, materializeSubagentWaitingRuleFile, resolveClaudeSubagentPromptArgs } from './claude-subagent-policy';
import { DEFAULT_DISALLOWED_TOOLS } from './host-cli-tool-policy';
import { buildPreCompactOverlay, preCompactRoleFor } from './claude-precompact-overlay';
import { EXCLUDE_DYNAMIC_SECTIONS_FLAG, EXCLUDE_DYNAMIC_MIN_VERSION, isVersionAtLeast, resolveClaudeCliVersion } from './claude-cli-feature-probes';
import { getLogger } from '../../logging/logger';
import type {
  ClaudeCliReasoningEffort,
  ClaudeCliSpawnOptions,
  UnifiedReasoningEffort,
} from './claude-cli-adapter.types';

const logger = getLogger('ClaudeCliAdapter');
let unknownVersionLogged = false;

/** Minimum Claude CLI version that supports the `defer` permission decision.
 *  VALIDATED: defer works in CLI 2.1.98. Conservative estimate for first release.
 *  Canonical source — `claude-cli-adapter.ts` re-exports this for its own
 *  `shouldUsePermissionHook()` and for external callers/tests. */
export const DEFER_MIN_VERSION = '2.1.90';

/** Maps the unified reasoning-effort vocabulary onto the Claude CLI's `--effort` values. */
export function mapClaudeReasoningEffort(
  reasoningEffort: UnifiedReasoningEffort | undefined
): ClaudeCliReasoningEffort | undefined {
  switch (reasoningEffort) {
    case 'none':
    case 'minimal':
    case 'low':
      return 'low';
    case 'medium':
      return 'medium';
    case 'high':
      return 'high';
    case 'xhigh':
      return 'xhigh';
    case 'max':
      return 'max';
    default:
      return undefined;
  }
}

/** The subset of spawn options `buildClaudeSettingsOverlay` reads. */
export type ClaudeSettingsOverlaySpawnOptions = Pick<
  ClaudeCliSpawnOptions,
  'reasoningEffort' | 'fastMode' | 'permissionHookPath' | 'machineSession'
  | 'bashOutputMaxChars' | 'yoloMode' | 'rtk'
>;

export function buildClaudeSettingsOverlay(
  spawnOptions: ClaudeSettingsOverlaySpawnOptions,
  permissionHookEnabled: boolean,
  cliVersion: string | null = null,
): string | undefined {
  const settings: {
    bashOutputMaxChars?: number;
    enabledPlugins?: Record<string, boolean>;
    ultracode?: true;
    fastMode?: true;
    precomputeCompactionEnabled?: false;
    hooks?: {
      PreCompact?: { hooks: { type: 'command'; command: string; timeout: number }[] }[];
      PreToolUse?: CommandHookEntry[];
      PermissionRequest?: CommandHookEntry[];
    };
  } = {};

  if (spawnOptions.machineSession) settings.enabledPlugins = Object.fromEntries(MACHINE_SESSION_DISABLED_PLUGINS.map(id => [id, false]));
  Object.assign(settings, buildPreCompactOverlay(spawnOptions.machineSession));

  if (spawnOptions.reasoningEffort === 'workflow') {
    settings.ultracode = true;
  }

  // Fast mode (Opus-only, paid-tier): the CLI reads the `fastMode` settings
  // key. Slash-command toggling (`/fast`) is unavailable in print mode (it
  // would reach the model as plain text), so the settings overlay is the only
  // programmatic surface. If the account can't honor it the CLI emits a "fast
  // mode unavailable" notice on the output stream (auto-reverted by lifecycle).
  if (spawnOptions.fastMode) {
    settings.fastMode = true;
  }

  Object.assign(settings, claudeOutputCapSettings(
    resolveClaudeBashOutputMaxChars(spawnOptions.bashOutputMaxChars), cliVersion,
  ));
  const hookCommand = resolveBashHookCommand({
    yoloMode: spawnOptions.yoloMode,
    permissionHookPath: permissionHookEnabled ? spawnOptions.permissionHookPath : undefined,
    rtk: spawnOptions.rtk,
  });
  const permissionHooks = claudePermissionHooks(hookCommand, spawnOptions);
  if (permissionHooks) settings.hooks = { ...settings.hooks, ...permissionHooks };

  return Object.keys(settings).length > 0 ? JSON.stringify(settings) : undefined;
}

/**
 * What a `--settings` overlay holds, with no values that could carry text:
 * the top-level key names, the hook event names (with how many entries each has),
 * and the settings whose value is a number or a true/false switch. Hook command
 * lines, plugin ids and every other string value are left out.
 */
export function summarizeClaudeSettingsOverlay(overlay: string | undefined): {
  topLevelKeys: string[];
  hookEvents: Record<string, number>;
  numericSettings: Record<string, number>;
  switches: Record<string, boolean>;
} {
  const summary = { topLevelKeys: [] as string[], hookEvents: {} as Record<string, number>,
    numericSettings: {} as Record<string, number>, switches: {} as Record<string, boolean> };
  if (!overlay) return summary;
  const parsed = JSON.parse(overlay) as Record<string, unknown>;
  summary.topLevelKeys = Object.keys(parsed);
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === 'number') summary.numericSettings[key] = value;
    else if (typeof value === 'boolean') summary.switches[key] = value;
    else if (key === 'hooks' && value && typeof value === 'object') {
      for (const [event, entries] of Object.entries(value)) summary.hookEvents[event] = Array.isArray(entries) ? entries.length : 0;
    }
  }
  return summary;
}

/**
 * The only settings a plain completion gets: no file may be read. With no tools, Claude still puts the content of
 * a file named with `@` in the text into the prompt; a Read deny rule stops that (CLI 2.1.358, 24 Dec 2026), as
 * `CLAUDE_CODE_DISABLE_ATTACHMENTS` in the hygiene env does on CLIs that know it.
 */
const PLAIN_COMPLETION_SETTINGS = JSON.stringify({ permissions: { deny: ['Read(//**)'] } });

export interface BuildClaudeCliArgsInput {
  spawnOptions: ClaudeCliSpawnOptions;
  sessionId: string | null;
  /** Whether THIS CLI binary accepts `--exclude-dynamic-system-prompt-sections`. */
  excludeDynamicSectionsSupported: boolean | null;
  /** Detected CLI version, or null if not yet probed. */
  cliVersion: string | null;
  disallowedToolsOverride: readonly string[] | null;
  /** Precomputed by the adapter (`shouldUseNativeResume()`) — depends on transcript lookup. */
  shouldUseNativeResume: boolean;
  /** Precomputed by the adapter (`shouldUsePermissionHook()`) — depends on CLI version gating. */
  shouldUsePermissionHook: boolean;
  /** Precomputed by the adapter; absent means off for existing direct callers. */
  livePermissionPrompts?: boolean;
  /**
   * Materializes inline JSON to a private file on Windows, and always for MCP
   * configs when forceFile is true. Injected so this module stays free of the
   * adapter's temp-file lifecycle state.
   */
  materializeInlineJsonArg: (value: string, forceFile?: boolean) => string;
  /** Explicit test/probe seam. Production leaves the fork-cache gate closed. */
  subagentWaitingRuleOptIn?: boolean;
}

export function buildClaudeCliArgs(input: BuildClaudeCliArgsInput): string[] {
  const { spawnOptions, sessionId, materializeInlineJsonArg } = input;
  const cliVersion = resolveClaudeCliVersion(input.cliVersion);
  const includeSystemPrompt = !!spawnOptions.systemPrompt;
  const args = [
    '--print',
    '--output-format',
    'stream-json',
    '--input-format',
    'stream-json',
    '--verbose'
  ];

  // Bare mode — skip hooks, LSP, plugins, auto-memory for faster startup (~14%).
  // Requires explicit ANTHROPIC_API_KEY; OAuth/keychain auth is skipped.
  if (spawnOptions.bare) {
    args.push('--bare');
  }

  // Session display name — makes /resume and debugging easier
  if (spawnOptions.name) {
    args.push('--name', spawnOptions.name);
  }

  // Move per-machine dynamic sections from system prompt to first user message
  // for better cross-instance prompt cache hit rates. Only pass the flag to a CLI
  // that actually supports it (detected from --help in primeCliVersion); an older
  // CLI — e.g. on a remote worker node — rejects the unknown option and the spawn
  // fails. Strict `=== true`: omit when support is unconfirmed (safe — just loses
  // the optimization). Live-verified against a Windows worker (2026-06-03).
  if (spawnOptions.excludeDynamicSystemPromptSections
      && input.excludeDynamicSectionsSupported === true
      && isVersionAtLeast(cliVersion, EXCLUDE_DYNAMIC_MIN_VERSION)) {
    args.push(EXCLUDE_DYNAMIC_SECTIONS_FLAG);
  }

  if (spawnOptions.excludeDynamicSystemPromptSections && !cliVersion && !unknownVersionLogged) {
    unknownVersionLogged = true;
    logger.info('Claude CLI version unknown; skipping prompt-cache optimization');
  }

  const plain = spawnOptions.plainCompletion === true;
  const permissionHookEnabled = !plain && !spawnOptions.readOnlyReview && !spawnOptions.yoloMode && input.shouldUsePermissionHook;

  // YOLO mode - auto-approve all permissions
  if (plain) {
    // A text completion and nothing else: it reads untrusted text, so it gets no tools, no MCP servers, no file
    // reads and none of the user's settings, hooks or commands. The tool, MCP, settings, browser, backup-model and
    // debug-log options are ignored.
    // Nor does it leave a saved session behind: the text it was shown belongs to another session.
    args.push('--permission-mode', 'dontAsk', '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands',
      '--no-session-persistence');
  } else if (spawnOptions.mailTriage) {
    // Someone outside set this session going, so it can read files and its own email matches and nothing else. None of
    // the user's settings, hooks, commands or connectors are loaded, because any of them could allow more.
    args.push('--permission-mode', 'dontAsk', '--tools', MAIL_TRIAGE_CLAUDE_TOOLS.join(','), '--allowedTools', MAIL_TRIAGE_ALLOWED_TOOLS.join(','),
      '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands');
  } else if (spawnOptions.readOnlyReview) {
    // Claude refuses to read outside its working directory unless the folder is named here.
    args.push(...(spawnOptions.readOnlyReviewDirs ?? []).flatMap(dir => ['--add-dir', dir]),
      '--permission-mode', 'dontAsk', '--tools', CLAUDE_READ_ONLY_REVIEW_TOOLS.join(','));
  } else if (spawnOptions.yoloMode) {
    logger.warn('YOLO mode enabled for Claude CLI instance', {
      sessionId,
      model: spawnOptions.model
    });
    args.push('--dangerously-skip-permissions');
  } else {
    // Use acceptEdits mode to auto-approve file operations (Read, Write, Edit, etc.)
    // while still requiring approval for potentially dangerous operations like Bash
    logger.debug('NON-YOLO mode: using --permission-mode acceptEdits');
    args.push('--permission-mode', 'acceptEdits');
    if (input.livePermissionPrompts === true && input.shouldUsePermissionHook
      && spawnOptions.residentClaude === true && !spawnOptions.machineSession) args.push('--permission-prompt-tool', 'stdio');

    // Layer defer hook on top for tools that acceptEdits doesn't auto-approve.
    // The hook intercepts matched tools (Bash, etc.) and returns `defer` to pause
    // execution, allowing the orchestrator to surface approval UI.
    // VALIDATED: --permission-mode and PreToolUse hooks work simultaneously.
    if (!permissionHookEnabled && spawnOptions.permissionHookPath && input.cliVersion) {
      logger.info('Skipping defer permission hook for unsupported Claude CLI version', {
        version: input.cliVersion,
        minimumVersion: DEFER_MIN_VERSION,
        sessionId,
      });
    }

    const allowed = [...new Set([...(spawnOptions.allowedTools ?? []), ...HARNESS_ALLOWED_TOOLS])];
    args.push('--allowedTools', allowed.join(','));
  }

  const settingsOverlay = plain ? PLAIN_COMPLETION_SETTINGS : buildClaudeSettingsOverlay(spawnOptions, permissionHookEnabled, cliVersion);
  if (settingsOverlay) {
    args.push('--settings', materializeInlineJsonArg(settingsOverlay));
  }
  // The spawned command line cannot be read from inside a hardened session, so record the
  // overlay's shape here (names and numbers only) for a test to read from the app log.
  logger.debug('claude settings overlay', {
    sessionId,
    role: spawnOptions.machineSession ?? null,
    preCompactRole: preCompactRoleFor(spawnOptions.machineSession) ?? null,
    overlayPresent: settingsOverlay !== undefined,
    ...summarizeClaudeSettingsOverlay(settingsOverlay),
  });

  if (input.shouldUseNativeResume) {
    args.push('--resume', sessionId!);
    // Fork session creates a new session ID while preserving conversation history
    if (spawnOptions.forkSession) {
      args.push('--fork-session');
    }
  } else if (sessionId) {
    // B7: resume was requested but the transcript is missing for this cwd/id —
    // start a fresh session under the same id rather than failing on --resume.
    // Upstream replay re-seeds conversation context.
    if (spawnOptions.resume) {
      logger.info('Skipping --resume: no transcript for session under current cwd', {
        sessionId,
        cwd: spawnOptions.workingDirectory,
      });
    }
    // Reusing the id is only safe while the CLI has never minted it. When it
    // has (a transcript we can't resume from under this cwd), passing it is a
    // guaranteed exit-1; let the CLI assign a fresh id instead — the adapter
    // adopts the authoritative one from the init message either way.
    if (nativeSessionIdInUse(sessionId)) {
      logger.info('Skipping --session-id: id already in use by an unreachable transcript', {
        sessionId,
        cwd: spawnOptions.workingDirectory,
      });
    } else {
      args.push('--session-id', sessionId);
    }
  }

  if (spawnOptions.model) {
    args.push('--model', spawnOptions.model);
  }

  // WS14: automatic overload fallback. Never pass a fallback equal to the
  // primary — the CLI rejects that pairing. A plain completion names one model and
  // runs on that or fails: its caller has measured that model and no other.
  if (!plain && spawnOptions.fallbackModel && spawnOptions.fallbackModel !== spawnOptions.model) {
    args.push('--fallback-model', spawnOptions.fallbackModel);
  }

  // WS14: structured output for one-shot utility calls (review verdicts).
  if (spawnOptions.jsonSchema) {
    args.push('--json-schema', materializeInlineJsonArg(spawnOptions.jsonSchema));
  }

  const mappedReasoningEffort = mapClaudeReasoningEffort(spawnOptions.reasoningEffort);
  if (mappedReasoningEffort) {
    args.push('--effort', mappedReasoningEffort);
  }

  if (spawnOptions.maxTokens) {
    args.push('--max-tokens', spawnOptions.maxTokens.toString());
  }

  // Agentic-turn backstop. Bounds runaway sessions (outer caps bound
  // iterations/wall-clock, not turns within a single print-mode run).
  if (spawnOptions.maxTurns && spawnOptions.maxTurns > 0) {
    args.push('--max-turns', spawnOptions.maxTurns.toString());
  }

  if (!input.shouldUseNativeResume && typeof spawnOptions.maxBudgetUsd === 'number'
    && Number.isFinite(spawnOptions.maxBudgetUsd) && spawnOptions.maxBudgetUsd > 0) {
    args.push('--max-budget-usd', String(spawnOptions.maxBudgetUsd));
  }

  if (spawnOptions.noSessionPersistence === true) {
    if (input.shouldUseNativeResume || spawnOptions.resume || spawnOptions.forkSession) {
      logger.warn('Ignoring --no-session-persistence for a resumed or forked Claude session');
    } else {
      args.push('--no-session-persistence');
    }
  }

  // Only add user-specified allowedTools if in YOLO mode (already handled above for non-YOLO)
  if (
    !plain && !spawnOptions.readOnlyReview && spawnOptions.yoloMode &&
    spawnOptions.allowedTools &&
    spawnOptions.allowedTools.length > 0
  ) {
    args.push('--allowedTools', spawnOptions.allowedTools.join(','));
  }

  // Always apply the default print-mode denials, merged with any caller-supplied
  // denylist and deduped. Enforced here — the single chokepoint every process launch
  // (cold, warm-start, resume, replay, continuity-recovery) passes through — so the
  // guarantee holds even for spawn paths that don't wire `disallowedTools` (e.g. a
  // consumed warm-start adapter whose spawnOptions only carry the working directory).
  const disallowedTools = Array.from(
    new Set<string>([
      ...DEFAULT_DISALLOWED_TOOLS,
      // A queue session that schedules its own wake-up ends its turn without a verdict; checks run in the foreground.
      ...(spawnOptions.machineSession === 'plan-queue' ? ['ScheduleWakeup'] : []),
      ...(spawnOptions.disallowedTools ?? []),
      // D2 (#6): transient per-send override (loop cap wrap-up tools-disable).
      ...(input.disallowedToolsOverride ?? []),
    ]),
  );
  if (disallowedTools.length > 0) {
    args.push('--disallowedTools', disallowedTools.join(','));
  }

  // The overlay rides on every spawn, resumes included. The CLI's own record of the
  // appended prompt does not survive compaction (LT-1183): a resumed session that
  // was compacted, or compacts later, otherwise runs without it. The same text sent
  // again records no second copy.
  // Default is APPEND: `--system-prompt` REPLACES Claude Code's entire default
  // system prompt (tool guidance, safety, todo machinery) and also disables
  // --exclude-dynamic-system-prompt-sections. Our orchestration prompt and
  // agent profiles are written as overlays (agent.types.ts documents
  // systemPrompt as "to prepend"), so they must ride on top of the default,
  // not supplant it. Only explicit systemPromptMode: 'replace' (minimal
  // one-shot spawns like title generation) uses the replacing flag.
  if (includeSystemPrompt) {
    const flag = spawnOptions.systemPromptMode === 'replace'
      ? '--system-prompt'
      : '--append-system-prompt';
    args.push(flag, spawnOptions.systemPrompt!);
  }

  const waitingRuleEnabled = input.subagentWaitingRuleOptIn ?? CLAUDE_SUBAGENT_WAITING_RULE_ROLLOUT;
  if (!plain && waitingRuleEnabled && isVersionAtLeast(cliVersion, '2.1.261')) {
    const ruleFile = materializeSubagentWaitingRuleFile();
    if (ruleFile) args.push(...resolveClaudeSubagentPromptArgs(cliVersion, ruleFile, waitingRuleEnabled));
  }

  // MCP server configurations may contain decrypted workspace secrets. Keep
  // all inline JSON out of process argv on every platform.
  if (!plain && spawnOptions.mcpConfig && spawnOptions.mcpConfig.length > 0) {
    args.push(
      '--mcp-config',
      ...spawnOptions.mcpConfig.map((entry) => materializeInlineJsonArg(entry, true)),
    );
  }

  // Beta headers (API key users only) — e.g. context-1m-2025-08-07
  if (spawnOptions.betas && spawnOptions.betas.length > 0) {
    args.push('--betas', ...spawnOptions.betas);
  }

  if (!plain && spawnOptions.chrome === true) {
    args.push('--chrome');
  }

  // Claude Code's own debug log, written to <config dir>/debug/<session-id>.txt.
  // Plain `--debug` keeps stdout clean (verified against 2.1.288 in stream-json
  // mode); never `--debug-to-stderr`, which would mix into the stderr we parse.
  // Not on a plain completion: the text it is shown belongs to another session and is not written to disk.
  if (!plain && spawnOptions.debugLogging === true) {
    args.push('--debug');
  }

  logger.debug('buildArgs complete', {
    readOnlyReview: spawnOptions.readOnlyReview ?? false,
    plainCompletion: plain,
    yoloMode: spawnOptions.yoloMode,
    argCount: args.length,
    resume: spawnOptions.resume ?? false,
    forkSession: spawnOptions.forkSession ?? false,
    model: spawnOptions.model,
    reasoningEffort: spawnOptions.reasoningEffort ?? null,
    mappedReasoningEffort: mappedReasoningEffort ?? null,
    hasSystemPrompt: includeSystemPrompt,
    allowedToolsCount: spawnOptions.allowedTools?.length ?? 0,
    disallowedToolsCount: spawnOptions.disallowedTools?.length ?? 0,
    mcpConfigCount: spawnOptions.mcpConfig?.length ?? 0,
    betasCount: spawnOptions.betas?.length ?? 0,
    chrome: spawnOptions.chrome ?? 'unset',
    debugLogging: spawnOptions.debugLogging ?? false,
    bare: spawnOptions.bare ?? false,
    name: spawnOptions.name ?? null,
    excludeDynamicSystemPromptSections: spawnOptions.excludeDynamicSystemPromptSections ?? false,
    hasPermissionHook: input.shouldUsePermissionHook,
    hookPathConfigured: Boolean(spawnOptions.permissionHookPath),
    cliVersion: input.cliVersion ?? null,
  });

  return args;
}
