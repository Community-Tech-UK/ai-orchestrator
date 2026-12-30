import {
  BaseCliAdapter,
  type CliAdapterConfig,
  type CliCapabilities,
  type CliStatus,
  type ResumeAttemptResult,
} from './base-cli-adapter';
import type { ChildProcess } from 'child_process';
import { resolveLiveTestCodexPin } from '../../app/live-test-context';
import { CodexHomeManager } from './codex/codex-home-manager';
import type { CodexCliConfig } from './codex-adapter-config';
import { PROVIDER_MODEL_LIST, type ModelDisplayInfo } from '../../../shared/types/provider.types';
import { getSafeEnvForTrustedProcess } from '../../security/env-filter';
import { getLogger } from '../../logging/logger';
import { checkAppServerAvailability } from './codex/app-server-client';
import { discoverCodexModels } from './codex/model-list';
import { probeVersionStatus } from './cli-status-probe';
import { ActivityStateDetector } from '../../providers/activity-state-detector';
import type { ResumeCursor } from '../../session/session-continuity';
import { CodexEphemeralUsageTracker } from './codex/ephemeral-usage';
import { CodexUsageAccounting } from './codex/usage-accounting';

const logger = getLogger('CodexBaseAdapter');
const BACKGROUND_WORK_INSTRUCTIONS = '[Background commands]\n'
  + 'Start long commands as your own background command and end the turn. Harness keeps the session awake while the command runs and messages you when it exits; check its output, then continue the work you were waiting to complete. '
  + "Do not use another agent's monitor or schedule tools to watch your work. "
  + 'Only claim the work is being monitored when Harness shows it as background work.';

/** Shared process configuration and isolated CODEX_HOME lifecycle. */
export abstract class CodexBaseAdapter extends BaseCliAdapter {
  protected readonly cliConfig: CodexCliConfig;
  private readonly codexHome: CodexHomeManager;
  private harnessBackgroundWorkManaged = false;
  /** Which config.toml treatment the current prepared CODEX_HOME has, if any. */
  protected preparedHomeKind: 'app-server' | 'exec' | null = null;
  protected cumulativeTokensUsed = 0;
  protected cumulativeCostUsd = 0;
  protected lastTurnTokens = 0;
  protected hasTokenUsageNotification = false;
  protected readonly usageAccounting = new CodexUsageAccounting();
  protected readonly ephemeralUsage: CodexEphemeralUsageTracker;

  /**
   * Books spend that never reached a completed response (a stopped, interrupted or failed round).
   * `turn` names the round so its cost row carries the same identity as its turn-share row (Costs lists it once).
   */
  protected flushPartialUsage(turn?: { threadId: string; turnId?: string | null }): void {
    const usage = this.usageAccounting.take(this.cliConfig.model);
    if (!usage) return;
    this.cumulativeCostUsd += usage.cost ?? 0;
    this.emit('usage', usage, turn?.turnId ? { codexTurn: { threadId: turn.threadId, turnId: turn.turnId } } : undefined);
    // Re-publish the authoritative total; notification spend is already included.
    this.cumulativeTokensUsed = this.usageAccounting.cumulativeTokens;
    const contextWindow = this.resolveContextWindow();
    this.emit('context', {
      used: this.lastTurnTokens,
      total: contextWindow,
      percentage: contextWindow > 0 ? Math.min((this.lastTurnTokens / contextWindow) * 100, 100) : 0,
      cumulativeTokens: this.cumulativeTokensUsed,
      costEstimate: this.cumulativeCostUsd,
      ...(this.lastTurnTokens === 0 ? { isEstimated: true } : {}),
    });
    this.emit('cost', { costEstimate: this.cumulativeCostUsd });
  }
  protected codexReportedContextWindow = 0;
  protected resumeCursor: ResumeCursor | null = null;
  protected lastResumeAttemptResult: ResumeAttemptResult | null = null;
  protected activityDetector: ActivityStateDetector | null = null;

  protected constructor(config: CodexCliConfig = {}) {
    const adapterConfig: CliAdapterConfig = {
      command: 'codex',
      args: [],
      cwd: config.workingDir,
      timeout: config.timeout || 300000,
      sessionPersistence: !config.ephemeral,
      env: config.env,
      ...(config.envRemove && config.envRemove.length > 0 ? { envRemove: config.envRemove } : {}),
    };
    super(adapterConfig);
    this.cliConfig = { ...config };
    this.ephemeralUsage = new CodexEphemeralUsageTracker(this.cliConfig, this.usageAccounting);
    this.codexHome = new CodexHomeManager({
      ...(config.authSourceDir ? { authSourceDir: config.authSourceDir } : {}),
      ...(config.dropLinearServers ? { dropLinearServers: true } : {}),
      ...(config.env ? { harnessCliEnv: Object.fromEntries(
        Object.entries(config.env).filter(([key]) => !config.envRemove?.includes(key)),
      ) } : {}),
    });
    this.sessionId = config.sessionId || `codex-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  /** Record Harness ownership; only persistent app-server mode may promise background delivery. */
  enableHarnessBackgroundWorkInstructions(): void {
    this.harnessBackgroundWorkManaged = true;
    // Warmed adapters are bound after spawn; their first turn still needs the rule.
    if (this.getAdapterCapabilities().residentSession) this.applyHarnessBackgroundWorkInstructions();
  }

  protected applyHarnessBackgroundWorkInstructions(): void {
    if (!this.harnessBackgroundWorkManaged) return;
    const prompt = this.cliConfig.systemPrompt ?? '';
    if (!prompt.includes(BACKGROUND_WORK_INSTRUCTIONS)) {
      this.cliConfig.systemPrompt = prompt ? `${prompt}\n\n${BACKGROUND_WORK_INSTRUCTIONS}` : BACKGROUND_WORK_INSTRUCTIONS;
    }
  }

  getName(): string {
    return 'codex-cli';
  }

  /** A pinned live-test copy runs its one Codex, checked again at every start. */
  protected override spawnProcess(args: string[]): ChildProcess {
    const pinned = resolveLiveTestCodexPin();
    if (pinned) this.setSpawnCommand(pinned);
    return super.spawnProcess(args);
  }

  setActivityDetector(detector: ActivityStateDetector): void {
    this.activityDetector = detector;
  }

  getCapabilities(): CliCapabilities {
    return {
      streaming: true,
      toolUse: true,
      fileAccess: true,
      shellExecution: true,
      multiTurn: true,
      vision: true,
      codeExecution: true,
      contextWindow: this.resolveContextWindow(),
      outputFormats: ['text', 'json'],
    };
  }

  async checkStatus(): Promise<CliStatus> {
    return probeVersionStatus({
      spawn: () => this.spawnProcess(['--version']),
      path: 'codex',
      timeoutError: 'Timeout checking Codex CLI',
      spawnError: (err) => `Failed to spawn codex: ${err.message}`,
      unavailableError: ({ output }) => `Codex CLI not found or not configured: ${output}`,
      isAvailable: ({ code, output }) => code === 0 || output.includes('codex'),
      metadata: () => ({ appServerAvailable: checkAppServerAvailability() }),
    });
  }

  async listAvailableModels(
    options: { fallbackToStatic?: boolean } = {},
  ): Promise<ModelDisplayInfo[]> {
    try {
      return await discoverCodexModels({
        cwd: this.cliConfig.workingDir || process.cwd(),
        env: this.buildChildEnv(),
      });
    } catch (error) {
      if (options.fallbackToStatic === false) throw error;
      logger.warn('Falling back to static Codex model list', {
        error: error instanceof Error ? error.message : String(error),
      });
      return [...(PROVIDER_MODEL_LIST['codex'] ?? [])];
    }
  }

  protected abstract resolveContextWindow(): number;

  /** Ambient safe env + adapter env, minus the account-pool strip list. */
  protected buildChildEnv(): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries({ ...getSafeEnvForTrustedProcess(), ...this.config.env })) {
      if (typeof value === 'string') env[key] = value;
    }
    for (const key of this.config.envRemove ?? []) {
      delete env[key];
    }
    return env;
  }

  /** `-c` overrides as argv, e.g. the file credential-store pin for a profile route. */
  protected configOverrideArgs(): string[] {
    return (this.cliConfig.configOverrides ?? []).flatMap((override) => ['-c', override]);
  }

  /** Codex thread resumption is independent of approval policy. */
  protected supportsNativeResume(): boolean {
    return true;
  }

  /** Prepare a session-isolated CODEX_HOME with mode-specific MCP treatment. */
  protected prepareCodexHome(kind: 'app-server' | 'exec'): void {
    const codexHomeDir = this.cliConfig.mcpServersConfigToml
      ? this.codexHome.prepareHomeWithMcpConfig(this.cliConfig.mcpServersConfigToml, kind)
      : kind === 'app-server'
        ? this.codexHome.prepareSessionIsolatedHome()
        : this.codexHome.prepareMcpFreeHome();
    if (!codexHomeDir) {
      const reason = this.codexHome.lastFailure ? `: ${this.codexHome.lastFailure}` : '';
      throw new Error(
        `Failed to prepare isolated CODEX_HOME${reason}; refusing to start Codex without state isolation`,
      );
    }
    this.preparedHomeKind = kind;
    this.config.env = { ...this.config.env, CODEX_HOME: codexHomeDir };
  }

  protected cleanupCodexHome(): void {
    this.codexHome.cleanup();
    this.preparedHomeKind = null;
  }
}
