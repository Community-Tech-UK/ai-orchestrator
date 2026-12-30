import { execFile } from 'child_process';
import { existsSync, realpathSync } from 'fs';
import { posix as pathPosix, win32 as pathWin32 } from 'path';
import { getLogger } from '../logging/logger';
import { buildCliSpawnOptions } from './cli-environment';
import {
  CliDetectionService,
  CLI_REGISTRY,
  SUPPORTED_CLIS,
  type CliInfo,
  type CliType,
  type DetectionResult,
} from './cli-detection';
import {
  resolveCopilotCliLaunch,
  resetCopilotCliLaunchCache,
  type CopilotCliLaunchConfig,
} from './copilot-cli-launch';
import { resolveOpenCodeUpdateArgs, type OpenCodeLatestVersionResolver } from './opencode-update-policy';
import { validateOpenCodeUpdateExecution } from './opencode-update-execution';
import { withOpenCodeProcessGate } from './adapters/opencode-process-gate';
import type { CliUpdateStrategy } from '../../shared/types/diagnostics.types';
import { CLI_UPDATE_SPECS } from './cli-update-specs';
import { endLiveTestUpdate, LIVE_TEST_NPM, liveTestUpdateArgs, liveTestUpdateTarget, LiveTestUpdateSkipped, runLiveTestUpdateProcess, startLiveTestUpdate, type LiveTestUpdate } from './live-test-cli-updater';

export { CLI_UPDATE_SPECS, type CliUpdateSpec } from './cli-update-specs';

const logger = getLogger('CliUpdateService');

/** Official Ollama macOS/Linux updater — re-runs the upstream install script. */
const OLLAMA_INSTALL_SCRIPT_CMD = 'curl -fsSL https://ollama.com/install.sh | sh';

const DEFAULT_UPDATE_TIMEOUT_MS = 300_000;
const OUTPUT_PREVIEW_MAX_CHARS = 12_000;

/**
 * Strategies safe to apply unattended (policy `'auto'`): package-manager global
 * installs and a CLI's own self-updater. Deliberately excludes `homebrew`
 * (can trigger wide formula upgrades) and `gh-extension` — matching the plan's
 * "npm / native self-update only, never an unattended brew/sudo".
 */
const AUTO_APPLY_SAFE_STRATEGIES: ReadonlySet<CliUpdateStrategy> = new Set([
  'npm',
  'bun',
  'pnpm',
  'self-update',
]);

export interface CliUpdatePlan {
  cli: CliType;
  displayName: string;
  supported: boolean;
  command?: string;
  args?: string[];
  displayCommand?: string;
  activePath?: string;
  currentVersion?: string;
  reason?: string;
  /** Present only on a `supported` plan. */
  strategy?: CliUpdateStrategy;
  /**
   * Concurrency key: shared per package manager (so two npm updates serialise)
   * and per-CLI for self-update/gh-extension. Present only on a supported plan.
   */
  lockKey?: string;
  /** A live-test copy's update of a test-owned install: the install it was planned for (see live-test-cli-updater.ts). */
  liveTestInstallId?: string;
}

/**
 * Whether a plan would be applied via an unattended-safe strategy. Accepts the
 * serialisable summary shape (what the auto-update service sees via pill
 * entries); an absent/unknown strategy is treated as NOT safe.
 */
export function isAutoApplySafe(
  plan: { strategy?: string | null } | null | undefined,
): boolean {
  return Boolean(plan?.strategy && AUTO_APPLY_SAFE_STRATEGIES.has(plan.strategy as CliUpdateStrategy));
}

export type CliUpdateStatus = 'updated' | 'failed' | 'skipped';

export interface CliUpdateResult {
  cli: CliType;
  displayName: string;
  status: CliUpdateStatus;
  message: string;
  command?: string;
  beforeVersion?: string;
  afterVersion?: string;
  stdout?: string;
  stderr?: string;
  durationMs: number;
}

interface CliUpdateDetection {
  clearCache(): void;
  detectAll(forceRefresh?: boolean): Promise<DetectionResult>;
  detectOne(type: CliType): Promise<CliInfo>;
  scanAllCliInstalls(type: CliType): Promise<{ path: string; version?: string }[]>;
}

export interface CliUpdateServiceDeps {
  resolveOpenCodeLatestVersion?: OpenCodeLatestVersionResolver;
  detection?: CliUpdateDetection;
  env?: NodeJS.ProcessEnv;
  execFileAsync?: (
    file: string,
    args: string[],
    timeoutMs: number,
    env: NodeJS.ProcessEnv,
    platform: NodeJS.Platform,
    /** `liveTestUpdate`: the update of a test-owned install, run by runLiveTestUpdateProcess (see there). */
    options?: { liveTestUpdate?: LiveTestUpdate },
  ) => Promise<{ stdout: string; stderr: string }>;
  exists?: (path: string) => boolean;
  /** Resolve symlinks for an absolute path (injectable for tests). Defaults to
   *  fs.realpathSync; callers should tolerate it throwing on missing paths. */
  realpath?: (path: string) => string;
  platform?: NodeJS.Platform;
  resolveCopilotLaunch?: (
    env?: NodeJS.ProcessEnv,
    platform?: NodeJS.Platform,
  ) => CopilotCliLaunchConfig | null;
}

function trimOutput(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.length <= OUTPUT_PREVIEW_MAX_CHARS) {
    return trimmed;
  }
  return `${trimmed.slice(-OUTPUT_PREVIEW_MAX_CHARS)}\n[truncated ${trimmed.length - OUTPUT_PREVIEW_MAX_CHARS} chars]`;
}

/**
 * Concurrency key for an update strategy. Package-manager strategies share one
 * key (so two npm/bun/pnpm global installs never run at once — they mutate the
 * same global root); per-CLI strategies key by CLI (independent binaries).
 */
function lockKeyFor(strategy: CliUpdateStrategy, cli: CliType): string {
  switch (strategy) {
    case 'npm':
    case 'bun':
    case 'pnpm':
      return `pm:${strategy}`;
    case 'homebrew':
      return 'pm:homebrew';
    case 'self-update':
    case 'gh-extension':
    case 'install-script':
      return `cli:${cli}`;
  }
}

function formatDisplayCommand(command: string, args: string[]): string {
  return [command, ...args]
    .map((part) => /^[A-Za-z0-9_./:@=+-]+$/.test(part) ? part : JSON.stringify(part))
    .join(' ');
}

function quoteWindowsShellCommand(command: string): string {
  return `"${command.replace(/"/g, '""')}"`;
}

function defaultExecFileAsync(
  file: string,
  args: string[],
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  options: { liveTestUpdate?: LiveTestUpdate } = {},
): Promise<{ stdout: string; stderr: string }> {
  if (options.liveTestUpdate) return runLiveTestUpdateProcess(options.liveTestUpdate, file, args, timeoutMs, platform);
  return new Promise((resolve, reject) => {
    const spawnOptions = buildCliSpawnOptions(env, platform);
    // npm installs into the Node it runs on, and both npm and self-updaters
    // that call it find that Node through PATH. The shared PATH lists the
    // newest nvm Node first, so a CLI under an older one would be installed
    // again beside the newest and never updated itself. Windows npm shims
    // already prefer the Node next to them.
    if (platform !== 'win32' && pathPosix.isAbsolute(file)) {
      spawnOptions.env = {
        ...spawnOptions.env,
        PATH: `${pathPosix.dirname(file)}:${spawnOptions.env?.['PATH'] ?? ''}`,
      };
    }
    const fileForExec = platform === 'win32' && spawnOptions.shell && pathWin32.isAbsolute(file)
      ? quoteWindowsShellCommand(file)
      : file;
    execFile(fileForExec, args, {
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      ...spawnOptions,
    }, (error, stdout, stderr) => {
      if (error) {
        reject(Object.assign(error, { stdout, stderr }));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

export class CliUpdateService {
  private static instance: CliUpdateService | null = null;

  private readonly resolveOpenCodeLatestVersion?: OpenCodeLatestVersionResolver;
  private readonly detection: CliUpdateDetection;
  private readonly env: NodeJS.ProcessEnv;
  private readonly execFileAsync: NonNullable<CliUpdateServiceDeps['execFileAsync']>;
  private readonly exists: (path: string) => boolean;
  private readonly realpath: (path: string) => string;
  private readonly platform: NodeJS.Platform;
  private readonly resolveCopilotLaunch: NonNullable<CliUpdateServiceDeps['resolveCopilotLaunch']>;
  /** Per-lockKey promise chain so same-key updates never run concurrently. */
  private readonly locks = new Map<string, Promise<unknown>>();

  /**
   * Path helpers bound to the *target* platform (`this.platform`), not the host
   * running the process. Install paths are classified for the machine the CLI
   * lives on, so `join`/`dirname`/`isAbsolute` must use win32 vs posix semantics
   * to match — otherwise a posix path on a Windows host (or vice-versa) is split
   * on the wrong separator and sibling-executable probes miss.
   */
  private get path(): typeof pathPosix {
    return this.platform === 'win32' ? pathWin32 : pathPosix;
  }

  constructor(deps: CliUpdateServiceDeps = {}) {
    this.resolveOpenCodeLatestVersion = deps.resolveOpenCodeLatestVersion;
    this.detection = deps.detection ?? CliDetectionService.getInstance();
    this.env = deps.env ?? process.env;
    this.execFileAsync = deps.execFileAsync ?? defaultExecFileAsync;
    this.exists = deps.exists ?? existsSync;
    this.realpath = deps.realpath ?? ((p: string) => realpathSync(p));
    this.platform = deps.platform ?? process.platform;
    this.resolveCopilotLaunch = deps.resolveCopilotLaunch ?? resolveCopilotCliLaunch;
  }

  static getInstance(): CliUpdateService {
    if (!this.instance) {
      this.instance = new CliUpdateService();
    }
    return this.instance;
  }

  static _resetForTesting(): void {
    this.instance = null;
  }

  async getUpdatePlan(type: CliType): Promise<CliUpdatePlan> {
    const info = await this.detection.detectOne(type);
    return this.buildPlan(type, info);
  }

  async updateOne(type: CliType): Promise<CliUpdateResult> {
    const startedAt = Date.now();
    const plan = await this.getUpdatePlan(type);
    if (!plan.supported || !plan.command || !plan.args) {
      return {
        cli: type,
        displayName: plan.displayName,
        status: 'skipped',
        message: plan.reason ?? 'No automatic updater is available for this CLI.',
        beforeVersion: plan.currentVersion,
        durationMs: Date.now() - startedAt,
      };
    }

    logger.info('Updating CLI', {
      cli: type,
      command: plan.command,
      args: plan.args,
      beforeVersion: plan.currentVersion,
    });

    // Serialise updates that share a package manager (e.g. two npm globals) so
    // concurrent "Update all" + auto-update passes can't corrupt a global root.
    const command = plan.command;
    const args = plan.args;
    return this.runExclusive(plan.lockKey ?? `cli:${type}`, async () => {
      let live: LiveTestUpdate | null = null;
      try {
        // Live-test copy: the confined update of a test-owned install, locked until endLiveTestUpdate, or LiveTestUpdateSkipped.
        live = await startLiveTestUpdate(plan, args, this.env);
        const execute = async () => {
          if (type === 'opencode') await validateOpenCodeUpdateExecution({ plan, exists: this.exists, realpath: this.realpath,
            version: async selected => (await this.execFileAsync(selected, ['--version'], 5_000, this.env, this.platform)).stdout });
          if (live) return this.execFileAsync(live.command, live.args, DEFAULT_UPDATE_TIMEOUT_MS, live.env, this.platform, { liveTestUpdate: live });
          return this.execFileAsync(command, args, DEFAULT_UPDATE_TIMEOUT_MS, this.env, this.platform);
        };
        const output = await (type === 'opencode' ? withOpenCodeProcessGate(execute) : execute());

        this.detection.clearCache();
        // An update can move the CLI (a `gh` extension install, or a first npm
        // global install), and the launch resolution is memoized for the default
        // env/platform. Dropped AFTER the command succeeds, so the next spawn
        // re-probes and finds the new location instead of reusing a pre-install
        // answer — a cached `null` would otherwise report Copilot as missing for
        // the rest of the process lifetime.
        if (type === 'copilot') {
          resetCopilotCliLaunchCache();
        }
        const afterInfo = await this.detection.detectOne(type).catch(() => null);
        // A test-owned install's versions come from its package record; it failed unless that holds the target (endLiveTestUpdate).
        const { afterVersion, failure } = live ? endLiveTestUpdate(live, { event: 'finished', executableVersion: afterInfo?.version }) : { afterVersion: afterInfo?.version };
        const beforeVersion = live ? live.beforeVersion : plan.currentVersion;
        const executableNote = live && afterInfo?.version !== afterVersion ? ` Its executable reports ${afterInfo?.version ?? 'no version'}.` : '';
        return {
          cli: type,
          displayName: plan.displayName,
          status: failure ? 'failed' : 'updated',
          command: live ? formatDisplayCommand(live.command, live.args) : plan.displayCommand,
          beforeVersion,
          afterVersion,
          message: failure ? `${failure}.` : (afterVersion && afterVersion !== beforeVersion
            ? `Updated from ${beforeVersion ?? '?'} to ${afterVersion}.`
            : 'Update command completed.') + executableNote,
          stdout: trimOutput(output.stdout),
          stderr: trimOutput(output.stderr),
          durationMs: Date.now() - startedAt,
        };
      } catch (error) {
        if (error instanceof LiveTestUpdateSkipped) {
          logger.info('CLI update skipped', { cli: type, reason: error.message });
          return { cli: type, displayName: plan.displayName, status: 'skipped', command: plan.displayCommand, beforeVersion: error.beforeVersion, message: error.message, durationMs: Date.now() - startedAt };
        }
        if (type === 'opencode') this.detection.clearCache();
        const err = error as Error & { stdout?: string; stderr?: string };
        const receiptFailure = live ? endLiveTestUpdate(live, { event: 'failed', message: err.message }).failure : undefined; // its receipt not written
        logger.warn('CLI update failed', {
          cli: type,
          command,
          args,
          error: err.message,
        });
        return {
          cli: type,
          displayName: plan.displayName,
          status: 'failed',
          command: live ? formatDisplayCommand(live.command, live.args) : plan.displayCommand,
          beforeVersion: live ? live.beforeVersion : plan.currentVersion,
          message: receiptFailure ? `${err.message} Also, ${receiptFailure}.` : err.message,
          stdout: trimOutput(err.stdout ?? ''),
          stderr: trimOutput(err.stderr ?? ''),
          durationMs: Date.now() - startedAt,
        };
      }
    });
  }

  /**
   * Serialise `fn` against others sharing `key` via a per-key promise chain.
   * The stored handle swallows rejection so one failed update never rejects the
   * next caller waiting on the same key.
   */
  private runExclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prior = this.locks.get(key) ?? Promise.resolve();
    const run = prior.then(() => fn());
    this.locks.set(key, run.then(() => undefined, () => undefined));
    return run;
  }

  async updateAllInstalled(): Promise<CliUpdateResult[]> {
    const detection = await this.detection.detectAll(true);
    const installed = SUPPORTED_CLIS.filter((type) =>
      detection.detected.some((info) => info.name === type && info.installed)
    );
    const results: CliUpdateResult[] = [];

    for (const type of installed) {
      results.push(await this.updateOne(type));
    }

    return results;
  }

  private async buildPlan(type: CliType, info: CliInfo): Promise<CliUpdatePlan> {
    const displayName = CLI_REGISTRY[type]?.displayName ?? type;
    // A live-test copy with test-owned installs updates only those: the owned one is the CLI's only install (`info`), no PATH scan.
    const { ownedOnly, owned, unusable } = liveTestUpdateTarget(type);
    if (unusable) return { cli: type, displayName, supported: false, currentVersion: info.version, reason: `${displayName} is not updated: ${unusable}` };
    const installs = ownedOnly ? [] : await this.detection.scanAllCliInstalls(type).catch(() => []);
    // OpenCode sessions prefer a supported v2 over PATH order. Detection uses
    // that same resolver; do not update an unrelated v1 from the scan instead.
    const activeInstall = type === 'opencode'
      ? (info.path ? { path: info.path, version: info.version } : undefined)
      : installs[0];
    const activePath = activeInstall?.path ?? info.path;
    const currentVersion = activeInstall
      ? activeInstall.version ?? (this.pathEquals(activeInstall.path, info.path) ? info.version : undefined)
      : info.version;
    const base: CliUpdatePlan = {
      cli: type,
      displayName,
      supported: false,
      activePath,
      currentVersion,
    };

    if (ownedOnly && !owned) return { ...base, reason: `${displayName} has no test-owned install in this live-test copy, so it is not updated.` };

    if (!info.installed) {
      return {
        ...base,
        reason: `${displayName} is not installed.`,
      };
    }

    if (owned) {
      return { ...this.withCommand(base, LIVE_TEST_NPM, liveTestUpdateArgs(owned), 'npm'), liveTestInstallId: owned.installId };
    }

    if (type === 'opencode') {
      if (!activePath || !this.path.isAbsolute(activePath) || !this.exists(activePath)) {
        return { ...base, reason: 'The selected OpenCode install path is missing or could not be confirmed. Check the install before updating.' };
      }
      const update = await resolveOpenCodeUpdateArgs({ activePath, currentVersion, realpath: (path) => this.resolveRealPath(path), resolveLatestVersion: this.resolveOpenCodeLatestVersion });
      if (!update.args) return { ...base, reason: update.reason };
      return this.withCommand(base, activePath, update.args, 'self-update');
    }

    if (type === 'copilot') {
      const copilotPlan = this.buildCopilotPlan(base);
      if (copilotPlan) {
        return copilotPlan;
      }
    }

    if (type === 'ollama') {
      return this.buildOllamaPlan(base, activePath);
    }

    const spec = CLI_UPDATE_SPECS[type];
    if (!spec) {
      return {
        ...base,
        reason: `No automatic updater is configured for ${displayName}.`,
      };
    }

    const selfUpdateUsable = !(
      spec.selfUpdateFailsForWindowsPackageInstall
      && spec.npmPackage
      && this.isWindowsPackageManagerInstall(activePath)
    );

    if (spec.selfUpdateArgs && selfUpdateUsable) {
      const command = this.resolveRunnableCommand(activePath, CLI_REGISTRY[type]?.command ?? type);
      return this.withCommand(base, command, spec.selfUpdateArgs, 'self-update');
    }

    if (spec.npmPackage) {
      return this.buildNpmFamilyPlan(base, spec.npmPackage, activePath);
    }

    if (spec.brewFormula && activePath && this.isHomebrewPath(activePath)) {
      const command = this.resolveHomebrewCommand(activePath);
      return this.withCommand(base, command, ['upgrade', spec.brewFormula], 'homebrew');
    }

    return {
      ...base,
      reason: `${displayName} does not expose a safe automatic updater for this install path.`,
    };
  }

  /**
   * Ollama ships via three common paths: Homebrew (`Cellar/ollama`), the
   * official macOS app (symlink at `/usr/local/bin/ollama`), and the Linux
   * install script (`/usr/bin/ollama`). Path prefix alone is not enough —
   * `/usr/local/bin/ollama` is the official symlink, not Homebrew.
   */
  private buildOllamaPlan(base: CliUpdatePlan, activePath: string | undefined): CliUpdatePlan {
    if (!activePath) {
      return {
        ...base,
        reason: `${base.displayName} path could not be determined.`,
      };
    }

    const resolved = this.resolveRealPath(activePath);

    // Direct app-bundle binary — the desktop app has its own updater. The
    // standard `/usr/local/bin/ollama` shim resolves here too; that case is
    // handled below via the install script.
    if (this.pathIsUnder(activePath, '/Applications/Ollama.app')) {
      return {
        ...base,
        reason: `${base.displayName} is bundled with Ollama.app. Use the menu bar app (Restart to Update) or re-run the installer from ollama.com.`,
      };
    }

    if (this.isHomebrewCellarPath(resolved)) {
      const command = this.resolveHomebrewCommand(resolved);
      return this.withCommand(base, command, ['upgrade', 'ollama'], 'homebrew');
    }

    if (this.platform === 'darwin' || this.platform === 'linux') {
      return this.withCommand(base, '/bin/sh', ['-c', OLLAMA_INSTALL_SCRIPT_CMD], 'install-script');
    }

    return {
      ...base,
      reason: `${base.displayName} does not expose a safe automatic updater for this install path.`,
    };
  }

  private buildCopilotPlan(base: CliUpdatePlan): CliUpdatePlan | null {
    const launch = this.resolveCopilotLaunch(this.env, this.platform);
    if (!launch) {
      return null;
    }

    if (launch.argsPrefix.length > 0) {
      const extension = CLI_UPDATE_SPECS.copilot?.ghExtension;
      if (!extension) {
        return null;
      }
      return this.withCommand(base, launch.command, ['extension', 'upgrade', extension], 'gh-extension');
    }

    return this.withCommand(base, launch.command, CLI_UPDATE_SPECS.copilot?.selfUpdateArgs ?? ['update'], 'self-update');
  }

  private withCommand(
    base: CliUpdatePlan,
    command: string,
    args: string[],
    strategy: CliUpdateStrategy,
  ): CliUpdatePlan {
    return {
      ...base,
      supported: true,
      command,
      args,
      displayCommand: formatDisplayCommand(command, args),
      reason: undefined,
      strategy,
      lockKey: lockKeyFor(strategy, base.cli),
    };
  }

  private resolveRunnableCommand(activePath: string | undefined, fallbackCommand: string): string {
    if (activePath && this.path.isAbsolute(activePath) && this.exists(activePath)) {
      return activePath;
    }
    return fallbackCommand;
  }

  private resolveSiblingNpm(activePath: string | undefined): string {
    if (activePath && this.path.isAbsolute(activePath)) {
      const dir = this.path.dirname(activePath);
      const candidates = this.platform === 'win32'
        ? [this.path.join(dir, 'npm.cmd'), this.path.join(dir, 'npm'), 'npm.cmd', 'npm']
        : [this.path.join(dir, 'npm'), 'npm'];
      const found = candidates.find((candidate) => candidate === 'npm' || candidate === 'npm.cmd' || this.exists(candidate));
      if (found) {
        return found;
      }
    }
    return this.platform === 'win32' ? 'npm.cmd' : 'npm';
  }

  /**
   * Build the update plan for an npm-published CLI, choosing the package
   * manager the binary was actually installed with. The default path heuristic
   * always shelled out to `npm install -g`, which runs the WRONG manager when a
   * user installed the CLI via bun or pnpm (the update silently no-ops or
   * installs a parallel npm copy). We resolve symlinks first (a binary is often
   * symlinked into the manager's bin dir) and classify by the manager's global
   * root, falling back to npm — so detection failure never makes things worse.
   */
  private buildNpmFamilyPlan(
    base: CliUpdatePlan,
    npmPackage: string,
    activePath: string | undefined,
  ): CliUpdatePlan {
    const resolved = activePath ? this.resolveRealPath(activePath) : undefined;
    const probePaths = [activePath, resolved].filter((p): p is string => Boolean(p));

    if (probePaths.some((p) => this.isBunGlobalPath(p))) {
      return this.withCommand(base, this.resolveGlobalManager(activePath, 'bun'), ['add', '-g', `${npmPackage}@latest`], 'bun');
    }
    if (probePaths.some((p) => this.isPnpmGlobalPath(p))) {
      return this.withCommand(base, this.resolveGlobalManager(activePath, 'pnpm'), ['add', '-g', `${npmPackage}@latest`], 'pnpm');
    }
    // Default: npm (unchanged behaviour). Prefer a sibling npm of the original
    // (un-resolved) path — npm's bin dir holds the global shims.
    return this.withCommand(base, this.resolveSiblingNpm(activePath), ['install', '-g', `${npmPackage}@latest`], 'npm');
  }

  /**
   * True when a Windows CLI path was installed by npm, pnpm or bun. npm and
   * pnpm put script shims (`.cmd`, `.ps1`, or an extensionless shell script)
   * in their bin folder; bun's shim is an `.exe` under its global root. A
   * native install is a bare `.exe` outside those roots.
   */
  private isWindowsPackageManagerInstall(activePath: string | undefined): boolean {
    if (this.platform !== 'win32' || !activePath || !this.path.isAbsolute(activePath)) {
      return false;
    }
    if (this.isBunGlobalPath(activePath) || this.isPnpmGlobalPath(activePath)) {
      return true;
    }
    return this.path.extname(activePath).toLowerCase() !== '.exe';
  }

  /** Resolve symlinks for an absolute path; returns the input on any failure. */
  private resolveRealPath(activePath: string): string {
    if (!this.path.isAbsolute(activePath)) {
      return activePath;
    }
    try {
      return this.realpath(activePath);
    } catch {
      return activePath;
    }
  }

  private homeDir(): string | undefined {
    return this.env['HOME'] || this.env['USERPROFILE'] || undefined;
  }

  /** True when `p` is the binary of a bun global install (`bun add -g`). */
  private isBunGlobalPath(p: string): boolean {
    const roots: string[] = [];
    const bunInstall = this.env['BUN_INSTALL'];
    if (bunInstall) roots.push(bunInstall);
    const home = this.homeDir();
    if (home) roots.push(this.path.join(home, '.bun'));
    return roots.some((root) => this.pathIsUnder(p, root));
  }

  /** True when `p` is the binary of a pnpm global install (`pnpm add -g`). */
  private isPnpmGlobalPath(p: string): boolean {
    const roots: string[] = [];
    const pnpmHome = this.env['PNPM_HOME'];
    if (pnpmHome) roots.push(pnpmHome);
    const home = this.homeDir();
    if (home) {
      roots.push(this.path.join(home, 'Library', 'pnpm')); // macOS default
      roots.push(this.path.join(home, '.local', 'share', 'pnpm')); // Linux default
    }
    const localAppData = this.env['LOCALAPPDATA'];
    if (localAppData) roots.push(this.path.join(localAppData, 'pnpm')); // Windows default
    return roots.some((root) => this.pathIsUnder(p, root));
  }

  /** Path-prefix containment that tolerates `\` vs `/` and a trailing slash. */
  private pathIsUnder(candidate: string, root: string): boolean {
    if (!root) return false;
    const norm = (s: string) => s.split('\\').join('/').replace(/\/+$/, '');
    const c = norm(candidate);
    const r = norm(root);
    return c === r || c.startsWith(`${r}/`);
  }

  private pathEquals(left: string | undefined, right: string | undefined): boolean {
    if (!left || !right) return false;
    const norm = (s: string) => {
      const normalized = s.split('\\').join('/').replace(/\/+$/, '');
      return this.platform === 'win32' ? normalized.toLowerCase() : normalized;
    };
    return norm(left) === norm(right);
  }

  /** Locate the bun/pnpm executable — a sibling of the CLI binary if present,
   *  else the bare command name (resolved via PATH at exec time). On Windows
   *  bun ships as `bun.exe` and pnpm as `pnpm.cmd`/`pnpm.exe`, so try both
   *  extensions there (mirrors `resolveSiblingNpm`'s multi-candidate probe). */
  private resolveGlobalManager(activePath: string | undefined, manager: 'bun' | 'pnpm'): string {
    if (activePath && this.path.isAbsolute(activePath)) {
      const dir = this.path.dirname(activePath);
      const siblings = this.platform === 'win32'
        ? [this.path.join(dir, `${manager}.cmd`), this.path.join(dir, `${manager}.exe`)]
        : [this.path.join(dir, manager)];
      const found = siblings.find((candidate) => this.exists(candidate));
      if (found) {
        return found;
      }
    }
    return manager;
  }

  private isHomebrewPath(activePath: string): boolean {
    return this.isHomebrewCellarPath(this.resolveRealPath(activePath));
  }

  /** True when the resolved binary lives under a Homebrew Cellar tree. */
  private isHomebrewCellarPath(resolvedPath: string): boolean {
    return resolvedPath.includes('/Cellar/');
  }

  private resolveHomebrewCommand(activePath: string): string {
    if (activePath.startsWith('/opt/homebrew/') && this.exists('/opt/homebrew/bin/brew')) {
      return '/opt/homebrew/bin/brew';
    }
    if (activePath.startsWith('/usr/local/') && this.exists('/usr/local/bin/brew')) {
      return '/usr/local/bin/brew';
    }
    return 'brew';
  }
}

export function getCliUpdateService(): CliUpdateService {
  return CliUpdateService.getInstance();
}
