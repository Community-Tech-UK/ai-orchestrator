/**
 * CLI Adapter Factory - Creates appropriate CLI adapters based on provider type
 *
 * Centralizes adapter instantiation to support multiple CLI providers:
 * - Claude Code CLI
 * - OpenAI Codex CLI
 * - Google Gemini CLI
 * - Ollama (future)
 *
 * Spawn-option types live in adapter-factory.types.ts; env/MCP-config spawn
 * helpers live in adapter-spawn-helpers.ts. Both are re-exported here so
 * existing import sites keep working.
 */

import { homedir } from 'os';
import { ClaudeCliAdapter, ClaudeCliSpawnOptions } from './claude-cli-adapter';
import { CodexCliAdapter, CodexCliConfig } from './codex-cli-adapter';
import { GeminiCliAdapter, GeminiCliConfig } from './gemini-cli-adapter';
import { AntigravityCliAdapter, AntigravityCliConfig } from './antigravity-cli-adapter';
import { OllamaCliAdapter } from './ollama-cli-adapter';
import { OpenAICompatibleChatAdapter, type OpenAICompatibleChatConfig } from './openai-compatible-chat-adapter';
import { AcpCliAdapter } from './acp-cli-adapter';
import { resolveAcpStallWarningMs } from './acp-prompt-timeout-policy';
import { RemoteCliAdapter } from './remote-cli-adapter';
import { RemoteLocalModelAdapter } from './remote-local-model-adapter';
import { CliDetectionService, CliType } from '../cli-detection';
import { getDefaultCopilotCliLaunch } from '../copilot-cli-launch';
import type { CliType as SettingsCliType } from '../../../shared/types/settings.types';
import type { ExecutionLocation } from '../../../shared/types/worker-node.types';
import { getWorkerNodeConnectionServer } from '../../remote-node/worker-node-connection';
import { getWorkerNodeRegistry } from '../../remote-node/worker-node-registry';
import { remoteClaudeSpawnPolicyFor } from './remote-claude-spawn-policy';
import { assertRemoteQueuePushGuardSupported } from './remote-queue-push-guard';
import { assertRemoteLinearRunSupported } from './remote-linear-run';
import { getLogger } from '../../logging/logger';
import { codexSandboxMode, configureHardenedAdapter } from './hardened-adapter-config';
import { createLiveTestQuestionAdapter } from './live-test-question-adapter';
import { assertLiveTestCodexStandInPlacement, liveTestCodexStandInSpawn } from './live-test-codex-stand-in';
import { hardenedModeUnsupportedMessage, isHardenedModeSupported } from '../../../shared/hardened-mode-support';
import { providerToolName } from '../../../shared/display-names';
import { isInstanceHardened } from '../../instance/lifecycle/hardened-mode-scoping';
import { isInstanceSignalFenceDisabled } from '../../instance/lifecycle/signal-fence-scoping';
import { BaseCliAdapter } from './base-cli-adapter';
import { isInstanceContainedExecution } from '../../instance/lifecycle/contained-execution-scoping';
import { isInstanceLinearRun } from '../../instance/lifecycle/linear-run-session-scoping';
import { canRunLinearTickets, linearRunProviderRefusal } from '../../../shared/utils/linear-run-session';
import { claudeLinearDenyRules } from './claude-linear-denials';
import { assertNoProjectLinearServers, CODEX_APPS_OFF_OVERRIDE } from './codex/codex-linear-servers';
import { getPermissionRegistry } from '../../orchestration/permission-registry';
import { getProviderConcurrencyLimiter } from '../provider-concurrency-limiter';
import {
  filterProvidersForAutomation,
  isProviderExcludedFromAutomation,
} from '../../providers/automation-provider-exclusions';
import {
  buildBrowserGatewayAcpMcpServers,
  buildBrowserGatewayCodexConfigToml,
} from '../../browser-gateway/browser-mcp-config';
import {
  buildChromeDevtoolsAcpMcpServers,
  buildChromeDevtoolsCodexConfigToml,
} from '../../browser-gateway/chrome-devtools-mcp-config';
import {
  buildMobileMcpAcpMcpServers,
  buildMobileMcpCodexConfigToml,
} from '../../browser-gateway/mobile-mcp-config';
import type { UnifiedSpawnOptions, CliAdapter } from './adapter-factory.types';
import { isLegacyAccountProfileId } from '../../../shared/types/provider-account.types';
import { CURSOR_KEY_ACCOUNT_ID } from '../../../shared/types/provider-key.types';
import { COPILOT_LEGACY_PROFILE_ID } from '../../../shared/types/copilot-account.types';
import { resolveCopilotProfileHome } from './copilot/copilot-account-home-resolver';
import { CopilotAcpAdapter } from './copilot/copilot-acp-adapter';
import { prepareCopilotSpawn } from './copilot/copilot-session-sync-args';
import { assertCopilotLinearAccount, withCopilotLinearServersClosed } from './copilot/copilot-linear-run';
import { getCopilotAccountRoutingService } from '../../providers/copilot/copilot-account-routing-service';
import {
  assertRoutableCopilotLaunchShape,
  requireCopilotAccountRoute,
} from './copilot/copilot-adapter-guards';
import {
  requireAccountRoute,
  resolveClaudeAccountSpawnEnv,
  resolveCodexAccountSpawnConfig,
} from './account-pool/account-adapter-guards';
import {
  buildInlineMcpServersCodexConfigToml,
  buildStaticMcpServersCodexConfigToml,
} from './static-mcp-codex-config';
import {
  buildAcpPermissionContext,
  buildClaudeMcpConfig,
  cursorUnattendedArgs,
  buildCopilotAdditionalMcpConfig,
  buildCopilotSpawnEnv,
  buildInlineMcpServersAcpMcpServers,
  COPILOT_STRIPPED_AUTH_ENV_VARS,
  extendEnvWithRtk,
  mergeSpawnEnv,
  toCodexReasoningEffort,
  withBrowserGatewayProvider,
  withBrowserGatewaySystemPrompt,
  writeGeminiBrowserGatewaySettings,
} from './adapter-spawn-helpers';
import { createGrokAdapter } from './grok-adapter-factory';
import { createOpenCodeAdapter } from './opencode-adapter-factory';
import { resolveContextCeilingTokens } from './context-ceiling';
import { resolveClaudeBashOutputMaxChars } from './claude-output-caps';
import { createPrivateCliJsonConfig } from './private-cli-json-config';
import { applyClaudeTaskToolsEnv } from './claude-env-pack';

const logger = getLogger('AdapterFactory');
const INTERACTIVE_RUNTIME_UNAVAILABLE =
  'Interactive Claude launch mode requires the terminal runtime, which is not available in this build. Switch to Orchestrated to start a managed Harness session.';

// Re-export the spawn-option types so existing `import { UnifiedSpawnOptions,
// CliAdapter } from './adapter-factory'` sites keep resolving.
export type { UnifiedSpawnOptions, CliAdapter } from './adapter-factory.types';
export { createGrokAdapter } from './grok-adapter-factory';
export { createOpenCodeAdapter } from './opencode-adapter-factory';

/**
 * Maps settings CliType to detection CliType
 */
export function mapSettingsToDetectionType(settingsType: SettingsCliType | CliType): CliType | 'auto' {
  switch (settingsType) {
    case 'claude':
      return 'claude';
    case 'codex':
      return 'codex';
    case 'openai':
      return 'codex';
    case 'gemini':
      return 'gemini';
    case 'antigravity':
      return 'antigravity';
    case 'copilot':
      return 'copilot';
    case 'cursor':
      return 'cursor';
    case 'grok':
      return 'grok';
    case 'opencode':
      return 'opencode';
    case 'ollama':
      return 'ollama';
    case 'auto':
      return 'auto';
    default:
      return 'auto';
  }
}

/**
 * Resolves the CLI type to use based on settings and availability
 */
export async function resolveCliType(
  requestedType?: SettingsCliType | CliType,
  defaultType: SettingsCliType = 'auto'
): Promise<CliType> {
  const detection = CliDetectionService.getInstance();
  logger.debug('resolveCliType called', { requestedType, defaultType });
  let result = await detection.detectAll();
  const isAvailable = (cliType: CliType): boolean =>
    result.available.some((cli) => cli.name === cliType);

  // If explicitly requested (not 'auto'), try to use it
  if (requestedType && requestedType !== 'auto') {
    const cliType = mapSettingsToDetectionType(requestedType);
    logger.debug('Mapped requested type to CLI type', { requestedType, cliType });
    if (cliType !== 'auto') {
      // Verify it's available
      const availableClis = result.available.map(c => c.name);
      logger.debug('Available CLIs', { clis: availableClis });
      const cliIsAvailable = isAvailable(cliType);
      logger.debug('Checking availability', { cliType, isAvailable: cliIsAvailable });
      if (cliIsAvailable) {
        return cliType;
      }
      // A cached scan can be stale (it expires after 60s). Never veto an
      // explicit request from cache alone: force one re-scan, then decide.
      result = await detection.detectAll(true);
      if (isAvailable(cliType)) {
        return cliType;
      }
      logger.warn('Requested CLI not available, falling back to auto', { requestedType, cliType });
    }
  }

  // Auto-detect: use default setting or find first available
  if (defaultType !== 'auto') {
    const cliType = mapSettingsToDetectionType(defaultType);
    if (cliType !== 'auto') {
      if (isAvailable(cliType)) {
        return cliType;
      }
    }
  }

  // Fall back to first available CLI. Providers the operator barred from
  // automatic selection are dropped here only — an explicitly requested CLI or
  // an explicit `defaultCli` (both handled above) is a human choice and stands.
  const priority = filterProvidersForAutomation<CliType>(
    ['claude', 'codex', 'antigravity', 'copilot', 'cursor', 'grok', 'opencode', 'ollama'],
    'resolveCliType',
  );
  logger.debug('Falling back to auto-detect', { priority });

  for (const cli of priority) {
    if (result.available.some((c) => c.name === cli)) {
      logger.info('Auto-selected CLI', { cli });
      return cli;
    }
  }

  // Default to Claude if nothing is detected (will fail gracefully later) —
  // UNLESS the operator barred Claude itself from automatic selection. This
  // catch-all is still automatic selection (an explicit request or an
  // explicit `defaultCli` already returned above), so silently defaulting to
  // an excluded provider here would be exactly the bypass this policy exists
  // to close, and — unlike the priority loop above — Claude can genuinely be
  // installed and available at this point, so the "will fail gracefully
  // later" reasoning no longer holds.
  if (isProviderExcludedFromAutomation('claude')) {
    logger.warn('No CLI detected and default (claude) is excluded from automatic selection');
    throw new Error(
      'No CLI provider could be resolved automatically: every available provider is excluded from automatic selection (providersExcludedFromAutomation), and the default fallback provider (claude) is itself excluded.',
    );
  }
  logger.warn('No CLI detected, defaulting to claude');
  return 'claude';
}

/**
 * Creates a Claude CLI adapter
 */
export function createClaudeAdapter(options: UnifiedSpawnOptions): ClaudeCliAdapter {
  if (options.launchMode === 'interactive') {
    throw new Error(INTERACTIVE_RUNTIME_UNAVAILABLE);
  }
  const accountEnv = resolveClaudeAccountSpawnEnv(options);
  const env = { ...options.env, ...accountEnv.env };
  applyClaudeTaskToolsEnv(env, options.instanceId);
  // Linear ticket sessions: every Linear server is denied (`claude-linear-denials.ts`), on every spawn and respawn.
  const linearRun = isInstanceLinearRun(options.instanceId);
  const claudeOptions: ClaudeCliSpawnOptions = {
    ...(options.accountRoute && options.accountRoute.provider === 'claude' && !isLegacyAccountProfileId(options.accountRoute.profileId)
      ? { accountProfileId: options.accountRoute.profileId } : {}),
    sessionKind: options.sessionKind,
    bashOutputMaxChars: options.bashOutputMaxChars ?? resolveClaudeBashOutputMaxChars(),
    systemPromptMode: options.systemPromptMode,
    machineSession: options.machineSession,
    contextCeilingTokens: options.contextCeilingTokens ?? resolveContextCeilingTokens(Boolean(options.machineSession)),
    readOnlyReview: options.readOnlyReview,
    plainCompletion: options.plainCompletion,
    sessionId: options.sessionId,
    workingDirectory: options.workingDirectory,
    systemPrompt: options.systemPrompt,
    model: options.model,
    timeout: options.timeout,
    maxTurns: options.maxTurns,
    maxBudgetUsd: options.maxBudgetUsd,
    noSessionPersistence: options.noSessionPersistence,
    yoloMode: options.yoloMode,
    allowedTools: options.allowedTools,
    disallowedTools: linearRun
      ? [...(options.disallowedTools ?? []), ...claudeLinearDenyRules({
        // The profile folder the child will read: the route's, or the ambient one unless the route strips it.
        configDir: accountEnv.envRemove.includes('CLAUDE_CONFIG_DIR')
          ? undefined
          : env['CLAUDE_CONFIG_DIR'] ?? process.env['CLAUDE_CONFIG_DIR'],
        homeDir: homedir(),
        workingDirectory: options.workingDirectory,
      })]
      : options.disallowedTools,
    resume: options.resume,
    forkSession: options.forkSession,
    mcpConfig: buildClaudeMcpConfig(options, accountEnv),
    reasoningEffort: options.reasoningEffort,
    fastMode: options.fastMode,
    fallbackModel: options.fallbackModel,
    jsonSchema: options.jsonSchema,
    residentClaude: options.residentClaude,
    livePermissionPrompts: options.livePermissionPrompts,
    instanceId: options.instanceId,
    bare: options.bare,
    name: options.name,
    // Default prompt-section exclusion to true for orchestrated instances —
    // they share similar prompts and benefit from cross-instance cache hits.
    excludeDynamicSystemPromptSections: options.excludeDynamicSystemPromptSections ?? true,
    chrome: options.chrome,
    permissionHookPath: options.permissionHookPath,
    trialKey: options.trialKey, trialKeySource: options.trialKeySource,
    env,
    ...(accountEnv.envRemove.length > 0 ? { envRemove: accountEnv.envRemove } : {}),
    rtk: options.rtk,
  };
  return new ClaudeCliAdapter(claudeOptions);
}

/**
 * Creates a Codex CLI adapter
 */
export function createCodexAdapter(options: UnifiedSpawnOptions): CodexCliAdapter {
  const account = liveTestCodexStandInSpawn(options.workingDirectory) ?? resolveCodexAccountSpawnConfig(options);
  const linearRun = isInstanceLinearRun(options.instanceId);
  if (linearRun) assertNoProjectLinearServers(options.workingDirectory ?? process.cwd());
  const codexTomlBlocks = [
    options.browserGatewayMcp
      ? buildBrowserGatewayCodexConfigToml(
          withBrowserGatewayProvider(options.browserGatewayMcp, 'codex'),
        )
      : null,
    options.chromeDevtoolsMcp
      ? buildChromeDevtoolsCodexConfigToml(options.chromeDevtoolsMcp)
      : null,
    options.mobileMcp
      ? buildMobileMcpCodexConfigToml(options.mobileMcp)
      : null,
    buildInlineMcpServersCodexConfigToml(options.mcpConfig),
    // Static, user-managed servers from config/mcp-servers.json (lsp, imap, …).
    // Claude/Copilot get these via --mcp-config; Codex needs them as TOML.
    buildStaticMcpServersCodexConfigToml(options.mcpConfig),
  ].filter((block): block is string => Boolean(block));
  const mcpServersConfigToml = codexTomlBlocks.length > 0
    ? codexTomlBlocks.join('\n\n')
    : null;
  const codexEnv = mergeSpawnEnv(options);
  extendEnvWithRtk(codexEnv, options.rtk);
  const codexConfig: CodexCliConfig = {
    instanceId: options.instanceId, jobId: options.jobId,
    onEphemeralUsage: options.onCodexEphemeralUsage,
    sessionKind: options.sessionKind, trialKey: options.trialKey,
    trialKeySource: options.trialKeySource, trialArm: options.trialArm, helperLevel: options.codexHelperLevel, omitSkillCatalog: options.codexOmitSkillCatalog, queueRole: options.queueRole, planQueueLargeDocument: options.planQueueLargeDocument,
    // Harness owns its own session/history surface. Codex threads
    // created here should not leak into the standalone Codex desktop app
    // unless a caller explicitly opts out.
    ephemeral: options.ephemeral ?? true,
    sessionId: options.sessionId, harnessInstanceId: options.instanceId,
    resume: options.resume,
    workingDir: options.workingDirectory,
    model: options.model,
    systemPrompt: options.systemPrompt,
    approvalMode: options.yoloMode ? 'full-auto' : 'suggest',
    sandboxMode: codexSandboxMode(options),
    timeout: options.timeout,
    outputSchema: options.outputSchema,
    reasoningEffort: toCodexReasoningEffort(options.reasoningEffort),
    fastMode: options.fastMode,
    rtkEnabled: Boolean(options.rtk?.enabled && options.rtk.binaryPath),
    ...(options.browserGatewayMcp?.instanceId ? { browserGatewayInstanceId: options.browserGatewayMcp.instanceId } : {}),
    ...(Object.keys(codexEnv).length > 0 ? { env: codexEnv } : {}),
    ...(mcpServersConfigToml ? { mcpServersConfigToml } : {}),
    ...(account.authSourceDir ? { authSourceDir: account.authSourceDir } : {}),
    ...(account.envRemove.length > 0 ? { envRemove: account.envRemove } : {}),
    ...(account.configOverrides.length > 0 || linearRun
      ? { configOverrides: [...account.configOverrides, ...(linearRun ? [CODEX_APPS_OFF_OVERRIDE] : [])] }
      : {}),
    ...(linearRun ? { dropLinearServers: true } : {}),
  };
  return new CodexCliAdapter(codexConfig);
}

/**
 * Creates a Gemini CLI adapter
 */
export function createGeminiAdapter(options: UnifiedSpawnOptions): GeminiCliAdapter {
  const browserGatewaySettingsPath = writeGeminiBrowserGatewaySettings(options);
  const env = mergeSpawnEnv(options);
  if (browserGatewaySettingsPath) {
    env['GEMINI_CLI_SYSTEM_SETTINGS_PATH'] = browserGatewaySettingsPath;
  }
  extendEnvWithRtk(env, options.rtk);
  const geminiConfig: GeminiCliConfig = {
    workingDir: options.workingDirectory,
    systemPrompt: options.systemPrompt,
    systemPromptAfterFirstTurn: options.systemPromptAfterFirstTurn,
    model: options.model,
    // Default yolo on: Gemini runs one-shot non-interactively here, so without
    // --yolo it strips tools needing approval (run_shell_command, write_file, etc.)
    // from the registry. The orchestrator is the approval layer for child instances.
    yoloMode: options.yoloMode ?? true,
    timeout: options.timeout,
    rtkEnabled: Boolean(options.rtk?.enabled && options.rtk.binaryPath),
    ...(Object.keys(env).length > 0 ? { env } : {}),
    ...(browserGatewaySettingsPath ? { browserGatewaySettingsPath } : {}),
  };
  return new GeminiCliAdapter(geminiConfig);
}

/**
 * Creates an Antigravity CLI adapter (spawns the `agy` binary).
 *
 * Successor to createGeminiAdapter. agy has no Gemini-style browser-gateway
 * settings path, so this is a simpler env merge. `timeout` is a hard limit on
 * one turn; sessions leave it unset so a long turn runs while it makes progress.
 */
export function createAntigravityAdapter(options: UnifiedSpawnOptions): AntigravityCliAdapter {
  const env = mergeSpawnEnv(options);
  extendEnvWithRtk(env, options.rtk);
  const antigravityConfig: AntigravityCliConfig = {
    workingDir: options.workingDirectory,
    systemPromptAfterFirstTurn: options.systemPromptAfterFirstTurn,
    model: options.model,
    // Default auto-approve on: agy runs one-shot non-interactively here, so
    // without --dangerously-skip-permissions it would block on tool-permission
    // prompts. The orchestrator is the approval layer for managed instances.
    yoloMode: options.yoloMode ?? true,
    systemPrompt: options.systemPrompt,
    timeout: options.timeout,
    rtkEnabled: Boolean(options.rtk?.enabled && options.rtk.binaryPath),
    ...(Object.keys(env).length > 0 ? { env } : {}),
  };
  return new AntigravityCliAdapter(antigravityConfig);
}

/**
 * Creates a Copilot CLI adapter.
 * Uses the standalone `copilot` binary when available, otherwise falls back
 * to the GitHub CLI wrapper (`gh copilot`) which can bootstrap Copilot itself.
 *
 * NOTE: The ACP adapter layer holds `options.model` in its config but does not
 * forward it to the subprocess. Copilot honors `--model` even in `--acp` mode,
 * so we must inject the flag here at spawn time. Without this, the selected
 * model silently falls back to the copilot binary's configured default
 * (typically "auto"), so the orchestrator UI shows the chosen model but the
 * Copilot session actually runs a different one.
 */
export function createCopilotAdapter(options: UnifiedSpawnOptions): AcpCliAdapter {
  const route = requireCopilotAccountRoute(options, 'local');
  const linearRun = isInstanceLinearRun(options.instanceId);
  if (linearRun) assertCopilotLinearAccount(route, getCopilotAccountRoutingService().listProfiles());
  const launch = getDefaultCopilotCliLaunch();
  assertRoutableCopilotLaunchShape(launch);
  const modelArgs: string[] = [];
  const requestedModel = options.model?.trim();
  if (requestedModel) {
    const normalizedModel =
      requestedModel.toLowerCase() === 'auto' ? 'auto' : requestedModel;
    modelArgs.push('--model', normalizedModel);
  }
  // Unlike other providers, provider-state isolation is NOT optional here.
  // `ephemeral: false` used to mean "no --config-dir, no COPILOT_HOME", which
  // sends the child to ~/.copilot — an account this app never resolved. Once
  // account routing owns the home, every Copilot spawn gets its profile's home
  // regardless of `ephemeral`; `ephemeral` keeps its original meaning for the
  // session-sync-off flag only (version-dependent, chosen in prepareSpawn).
  const isolateProviderState = options.ephemeral ?? true;
  const copilotHomeDir = resolveCopilotProfileHome(route.profileId, {
    isLegacy: route.profileId === COPILOT_LEGACY_PROFILE_ID,
  });
  const providerStateArgs = [
    '--config-dir',
    copilotHomeDir,
  ];
  const env = mergeSpawnEnv(options, buildCopilotSpawnEnv());
  // `mergeSpawnEnv` layers `options.env` over the sanitized base, so re-strip:
  // a caller-supplied token would otherwise walk back in behind the profile.
  // NOT sufficient alone — see `envRemove` below. `config.env` is an overlay
  // on the ambient safe env, so deleting a key here cannot remove it from the
  // base; this only defeats a CALLER-supplied token.
  for (const key of COPILOT_STRIPPED_AUTH_ENV_VARS) {
    delete env[key];
  }
  // Harness owns its own session/history surface. Copilot ACP sessions
  // created here should not write into ~/.copilot, because VS Code's Copilot
  // Chat session list indexes that state directory — and, since this feature,
  // because ~/.copilot is a shared account selection two AIO sessions could
  // race on.
  env['COPILOT_HOME'] = copilotHomeDir;
  if (route.host) {
    // `githubGetHost(COPILOT_GH_HOST, GH_HOST)` — setting the higher-priority
    // variable is what stops an ambient GH_HOST retargeting the child.
    env['COPILOT_GH_HOST'] = route.host;
  }
  // The `copilot` binary has no `--effort`/`--reasoning-effort` CLI flag; it
  // reads reasoning effort from the `COPILOT_MODEL_EFFORT` env var (docs:
  // low/medium/high/xhigh). Models that don't support effort silently ignore
  // it, so it's safe to always forward a recognized value. Our broader
  // `ReasoningEffort` union carries levels Copilot doesn't know
  // (none/minimal/max/ultra/workflow); map those down instead of forwarding
  // an unsupported string.
  const requestedEffort = options.reasoningEffort?.trim();
  if (requestedEffort) {
    const mappedEffort =
      requestedEffort === 'minimal' ? 'low'
        : requestedEffort === 'max' || requestedEffort === 'ultra' ? 'xhigh'
          : requestedEffort;
    if (mappedEffort === 'low' || mappedEffort === 'medium' || mappedEffort === 'high' || mappedEffort === 'xhigh') {
      env['COPILOT_MODEL_EFFORT'] = mappedEffort;
    }
  }
  extendEnvWithRtk(env, options.rtk);
  const browserGatewayMcpServers = options.browserGatewayMcp
    ? buildBrowserGatewayAcpMcpServers(
        withBrowserGatewayProvider(options.browserGatewayMcp, 'copilot'),
      )
    : [];
  const chromeDevtoolsMcpServers = options.chromeDevtoolsMcp
    ? buildChromeDevtoolsAcpMcpServers(options.chromeDevtoolsMcp)
    : [];
  const mobileMcpServers = options.mobileMcp
    ? buildMobileMcpAcpMcpServers(options.mobileMcp)
    : [];
  const inlineMcpServers = buildInlineMcpServersAcpMcpServers(options.mcpConfig);
  const copilotMcpServers = [
    ...(options.mcpServers ?? []),
    ...inlineMcpServers,
    ...browserGatewayMcpServers,
    ...chromeDevtoolsMcpServers,
    ...mobileMcpServers,
  ];
  const additionalMcpConfig = buildCopilotAdditionalMcpConfig(copilotMcpServers);
  const privateMcpConfig = additionalMcpConfig
    ? createPrivateCliJsonConfig(additionalMcpConfig)
    : null;
  const args = [
    ...launch.argsPrefix,
    '--acp',
    '--stdio',
    '--no-auto-update',
    // `info`, not `none`/`error`: the CLI's three clean-shutdown triggers are
    // only visible at info or via raw stderr — stdin EOF logs at info
    // ("Received EOF on stdin, shutting down ACP server"), stdin error at
    // error ("Shutting down after receiving stdin error"), and a caught
    // SIGTERM/INT/HUP/QUIT writes " Exiting… " to stderr. With `none` a
    // mid-turn self-exit is undiagnosable (all process-*.log were 0 bytes).
    '--log-level',
    'info',
    '--allow-all-tools',
    '--allow-all-paths',
    '--allow-all-urls',
    '--no-ask-user',
    ...providerStateArgs,
    ...modelArgs,
    ...(privateMcpConfig ? ['--additional-mcp-config', privateMcpConfig.argument] : []),
  ];
  const prepare = prepareCopilotSpawn(args, launch, isolateProviderState, privateMcpConfig?.prepare);
  const workingDirectory = options.workingDirectory ?? process.cwd();
  return new CopilotAcpAdapter({
    adapterName: 'copilot-acp',
    contextCapabilityProfile: 'copilot-acp',
    promptUsageReporting: 'session-cumulative-gross',
    // Applied AFTER the ambient-env merge, so this is the only thing that
    // actually keeps an ambient token out of the child. Copilot reads
    // GH_TOKEN/GITHUB_TOKEN before its keychain, so without it a developer with
    // `gh` configured runs every routed session under the wrong identity.
    envRemove: COPILOT_STRIPPED_AUTH_ENV_VARS,
    providerKey: { tool: 'copilot', accountId: route.profileId },
    command: launch.command,
    args,
    workingDirectory,
    sessionId: options.sessionId,
    resume: options.resume,
    env,
    mcpServers: [],
    model: options.model,
    systemPrompt: options.systemPrompt,
    rtkEnabled: Boolean(options.rtk?.enabled && options.rtk.binaryPath),
    timeout: options.timeout,
    requestTimeoutMs: 20_000,
    concurrencyAcquireTimeoutMs: 30_000,
    stallWarningMs: resolveAcpStallWarningMs(Boolean(options.childId)),
    // Copilot deletes its $TMPDIR copy of an inline image when the ACP session
    // closes (hibernation included), so after a resume the transcript points at
    // missing files. Given a file:// URI it references our copy instead.
    persistImageAttachments: true,
    // Wire the permission registry so Copilot's `session/request_permission`
    // RPCs can be auto-timed-out and surfaced to the UI. Without this,
    // a permission prompt from Copilot would block the `session/prompt`
    // promise forever (observed as a "Making edits / Processing…" stuck UI).
    permissionRegistry: getPermissionRegistry(),
    permissionContext: buildAcpPermissionContext(options, 'copilot'),
    // Gate concurrent Copilot spawns behind the shared semaphore. Prevents
    // the 5+ parallel-children fan-out pattern that amplified the hang.
    concurrencyLimiter: getProviderConcurrencyLimiter(),
    concurrencyKey: 'copilot',
    prepareSpawn: linearRun
      ? withCopilotLinearServersClosed(prepare, {
          args, launch, homeDir: copilotHomeDir, workingDirectory, env, envRemove: COPILOT_STRIPPED_AUTH_ENV_VARS,
        })
      : prepare,
    ...(options.concurrencyPriority === 'overflow' ? { concurrencyPriority: 'overflow' as const } : {}),
  }, copilotHomeDir);
}

/**
 * Creates a Cursor CLI adapter (spawns the `cursor-agent` binary directly).
 *
 * NOTE: Same trap as createCopilotAdapter — the ACP layer holds `options.model`
 * but never forwards it to the subprocess, and `session/new` carries no model
 * field. `cursor-agent acp` accepts the global `--model` flag, so we inject it at
 * spawn time. Without it the session silently runs cursor-agent's configured
 * default while the orchestrator UI shows the chosen model (observed: UI shows
 * "Composer 2.5" but the agent self-reports a different model). The `auto`
 * sentinel is omitted (mirrors CursorCliAdapter.buildArgs) so Cursor picks.
 */
export function createCursorAdapter(options: UnifiedSpawnOptions): AcpCliAdapter {
  const browserGatewayMcpServers = options.browserGatewayMcp
    ? buildBrowserGatewayAcpMcpServers(
        withBrowserGatewayProvider(options.browserGatewayMcp, 'cursor'),
      )
    : [];
  const chromeDevtoolsMcpServers = options.chromeDevtoolsMcp
    ? buildChromeDevtoolsAcpMcpServers(options.chromeDevtoolsMcp)
    : [];
  const mobileMcpServers = options.mobileMcp
    ? buildMobileMcpAcpMcpServers(options.mobileMcp)
    : [];
  const inlineMcpServers = buildInlineMcpServersAcpMcpServers(options.mcpConfig);
  const modelArgs: string[] = [];
  const requestedModel = options.model?.trim();
  if (requestedModel && requestedModel.toLowerCase() !== 'auto') {
    modelArgs.push('--model', requestedModel);
  }
  const env = mergeSpawnEnv(options);
  extendEnvWithRtk(env, options.rtk);
  const yoloArgs = cursorUnattendedArgs(options.yoloMode === true);
  return new AcpCliAdapter({
    adapterName: 'cursor-acp',
    authMethodId: 'cursor_login',
    providerKey: { tool: 'cursor', accountId: CURSOR_KEY_ACCOUNT_ID },
    command: 'cursor-agent',
    args: [...yoloArgs, 'acp', ...modelArgs],
    workingDirectory: options.workingDirectory ?? process.cwd(),
    sessionId: options.sessionId,
    resume: options.resume,
    ...(Object.keys(env).length > 0 ? { env } : {}),
    mcpServers: [
      ...(options.mcpServers ?? []),
      ...inlineMcpServers,
      ...browserGatewayMcpServers,
      ...chromeDevtoolsMcpServers,
      ...mobileMcpServers,
    ],
    model: options.model,
    systemPrompt: options.systemPrompt,
    rtkEnabled: Boolean(options.rtk?.enabled && options.rtk.binaryPath),
    timeout: options.timeout,
    stallWarningMs: resolveAcpStallWarningMs(Boolean(options.childId)),
    // Same rationale as createCopilotAdapter: keep the ACP permission
    // auto-timeout active so `session/request_permission` hangs surface
    // in the UI instead of silently blocking the prompt turn. YOLO loops
    // also get --force/--trust/--approve-mcps so cursor-agent does not wait
    // on a TTY for workspace trust (that hang is a 0-iteration loop timeout).
    permissionRegistry: getPermissionRegistry(),
    permissionContext: buildAcpPermissionContext(options, 'cursor'),
    concurrencyLimiter: getProviderConcurrencyLimiter(),
    concurrencyKey: 'cursor',
    concurrencyAcquireTimeoutMs: 60_000,
    ...(options.concurrencyPriority === 'overflow' ? { concurrencyPriority: 'overflow' as const } : {}),
  });
}

/**
 * Creates an Ollama adapter that communicates with the local Ollama REST API.
 * Requires a running Ollama daemon (ollama serve or Ollama.app).
 */
export function createOllamaAdapter(options: UnifiedSpawnOptions): OllamaCliAdapter {
  return new OllamaCliAdapter({
    model: options.model,
    systemPrompt: options.systemPrompt,
    workingDir: options.workingDirectory,
    timeout: options.timeout,
    // Scaffolding local-first can target a worker node's Ollama directly.
    host: options.ollamaEndpoint?.host,
    port: options.ollamaEndpoint?.port,
  });
}

export function createOpenAICompatibleLocalModelAdapter(
  options: UnifiedSpawnOptions & Pick<
    OpenAICompatibleChatConfig,
    'apiKey' | 'baseUrl' | 'contextWindow' | 'endpointId'
  >,
): OpenAICompatibleChatAdapter {
  return new OpenAICompatibleChatAdapter({
    baseUrl: options.baseUrl,
    endpointId: options.endpointId,
    apiKey: options.apiKey,
    contextWindow: options.contextWindow,
    model: options.model,
    systemPrompt: options.systemPrompt,
    workingDir: options.workingDirectory,
    timeout: options.timeout,
  });
}

/**
 * Creates a CLI adapter for the specified type
 * Returns a ClaudeCliAdapter for Claude, or the appropriate adapter for other types
 */
export function createCliAdapter(
  cliType: CliType,
  options: UnifiedSpawnOptions,
  executionLocation?: ExecutionLocation,
): CliAdapter {
  const questionFixture = createLiveTestQuestionAdapter(cliType, options, executionLocation);
  if (questionFixture) return questionFixture;
  assertLiveTestCodexStandInPlacement(cliType, options.workingDirectory, executionLocation);
  // WS-C7: a contained-execution-profile instance (registered by
  // AutomationRunner via contained-execution-scoping.ts) always spawns with a
  // filtered environment, on every provider adapter and across respawns —
  // same registry-lookup shape as the WS13 hardened-mode check below.
  const effectiveOptions = withBrowserGatewaySystemPrompt(
    isInstanceContainedExecution(options.instanceId) ? { ...options, filterEnv: true } : options,
  );
  const runtimeTarget = effectiveOptions.modelRuntimeTarget;
  if (effectiveOptions.launchMode === 'interactive') {
    if (cliType !== 'claude') {
      throw new Error('Interactive launch mode is only supported for Claude.');
    }
    throw new Error(INTERACTIVE_RUNTIME_UNAVAILABLE);
  }

  // Remote adapters return before the local adapter switch and never pass
  // through the Seatbelt configuration choke point below. Reject the placement
  // before constructing any remote adapter so a hardened instance can never be
  // represented as protected while actually running unsandboxed on a worker.
  if (
    executionLocation?.type === 'remote'
    && isInstanceHardened(effectiveOptions.instanceId)
  ) {
    throw new Error(
      'Hardened mode is not supported for remote instances (Phase A is local macOS only).',
    );
  }

  // A session working on a Linear ticket gets no Linear tools. Only `LINEAR_RUN_PROVIDERS` can be stripped of them, and
  // only where Harness builds their configuration. A worker builds its own, which only Claude on a worker that
  // advertises `claudeLinearRun` does (`remote-linear-run.ts`), so any other such session stays on this Mac.
  const linearRun = isInstanceLinearRun(effectiveOptions.instanceId);
  if (linearRun) assertLinearRunPlacement(cliType, runtimeTarget);

  if (runtimeTarget?.kind === 'local-model') {
    if (executionLocation?.type === 'remote') {
      if (runtimeTarget.source !== 'worker-node' || !runtimeTarget.nodeId) {
        throw new Error('Remote local-model execution requires a worker-node runtime target.');
      }
      const connection = getWorkerNodeConnectionServer();
      return new RemoteLocalModelAdapter(connection, {
        ...runtimeTarget,
        source: 'worker-node',
        nodeId: executionLocation.nodeId,
      }, effectiveOptions);
    }

    const localOptions = {
      ...effectiveOptions,
      model: runtimeTarget.modelId,
    };
    if (runtimeTarget.endpointProvider === 'ollama') {
      return createOllamaAdapter(localOptions);
    }
    return createOpenAICompatibleLocalModelAdapter({
      ...localOptions,
      endpointId: runtimeTarget.endpointId,
    });
  }

  // If remote, create a RemoteCliAdapter regardless of CLI type. This returns
  // BEFORE the cliType switch below, so the Copilot fail-closed check has to
  // run here too — otherwise a remote Copilot spawn would skip it entirely.
  if (executionLocation?.type === 'remote') {
    // Claude policies (read-only review, machine session, context ceiling,
    // turn/budget caps) travel to the worker, whose own Claude adapter applies
    // them. A worker that does not advertise that would silently drop them, so
    // refuse a policy-bearing session there before any transport exists.
    const capabilities = getWorkerNodeRegistry().getNode(executionLocation.nodeId)?.capabilities;
    // The flag rides every spawn of this adapter (start, respawn, model change), so the node never builds it without.
    const remoteOptions = linearRun ? { ...effectiveOptions, linearRun: true } : effectiveOptions;
    remoteClaudeSpawnPolicyFor(cliType, remoteOptions, capabilities);
    assertRemoteQueuePushGuardSupported(remoteOptions, capabilities);
    assertRemoteLinearRunSupported(cliType, remoteOptions, capabilities);
    if (cliType === 'copilot') {
      requireCopilotAccountRoute(effectiveOptions, 'remote');
    }
    if (cliType === 'claude' || cliType === 'codex') {
      requireAccountRoute(effectiveOptions, cliType, 'remote');
    }
    const connection = getWorkerNodeConnectionServer();
    return new RemoteCliAdapter(connection, executionLocation.nodeId, cliType, remoteOptions);
  }

  const hardenedModeRequested = isInstanceHardened(effectiveOptions.instanceId);
  // Ollama is an HTTP-only, tool-free local-model adapter: it spawns no child
  // CLI for Seatbelt to confine, so the flag intentionally remains a no-op.
  const hardenedModeApplies = hardenedModeRequested && cliType !== 'ollama';

  // LT-028 and siblings: only providers proven inside the Seatbelt jail may run
  // hardened. Refuse the rest up front rather than spawn a session that hangs.
  if (hardenedModeApplies && !isHardenedModeSupported(cliType)) {
    throw new Error(hardenedModeUnsupportedMessage(cliType));
  }

  const adapter = (() => {
    switch (cliType) {
      case 'claude':
        return createClaudeAdapter(effectiveOptions);

      case 'codex':
        return createCodexAdapter(effectiveOptions);

      case 'gemini':
        return createGeminiAdapter(effectiveOptions);

      case 'antigravity':
        return createAntigravityAdapter(effectiveOptions);

      case 'copilot':
        return createCopilotAdapter(effectiveOptions);

      case 'cursor':
        return createCursorAdapter(effectiveOptions);

      case 'grok':
        return createGrokAdapter(effectiveOptions);

      case 'opencode':
        return createOpenCodeAdapter(effectiveOptions);

      case 'ollama':
        return createOllamaAdapter(effectiveOptions);

      default:
        throw new Error(`Unknown CLI type: ${cliType}`);
    }
  })();
  // WS13 hardened mode: per-instance registry keyed by instance id (browser-tool-scoping
  // precedent) — every create/respawn path inherits it with no threading.
  if (hardenedModeApplies) configureHardenedAdapter(adapter, cliType, effectiveOptions);
  // Per-session signal-fence override, read back by instance id like hardened mode.
  if (adapter instanceof BaseCliAdapter && isInstanceSignalFenceDisabled(effectiveOptions.instanceId)) {
    adapter.disableSessionSignalFence();
  }
  return adapter;
}

function assertLinearRunPlacement(cliType: CliType, runtimeTarget: UnifiedSpawnOptions['modelRuntimeTarget']): void {
  if (runtimeTarget?.kind === 'local-model' || !canRunLinearTickets(cliType)) {
    throw new Error(linearRunProviderRefusal([getCliDisplayName(cliType)]));
  }
}

/**
 * The tool's name for messages like "the Cursor CLI is not installed". It comes
 * from the shared name module, so every screen spells a tool the same way.
 */
export function getCliDisplayName(cliType: CliType): string {
  return providerToolName(cliType);
}
