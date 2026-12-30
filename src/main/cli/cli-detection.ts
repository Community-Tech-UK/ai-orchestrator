/**
 * CLI Detection Service - Auto-detects and caches available AI CLI tools
 * Supports Claude Code, OpenAI Codex, Google Gemini, Ollama, and more
 */

import { spawn } from 'child_process';
import { existsSync, realpathSync } from 'fs';
import { win32 as pathWin32, posix as pathPosix } from 'path';
import { CliCapabilities } from './adapters/base-cli-adapter';
import { getLogger } from '../logging/logger';
import { isLiveTestCodexPinned } from '../app/live-test-context';
import { detectPinnedCodex, scanPinnedCodex } from './codex-pin-detection';
import { buildCliSpawnOptions, getCliAdditionalPaths } from './cli-environment';
import { resolveOpenCodeLaunch } from './adapters/opencode-cli-launch';
import { resolveCopilotCliLaunch } from './copilot-cli-launch';
import { resolveCommandOnPath } from './cli-path-resolver';
import { probeLiveTestOwnedInstall, probeLiveTestOwnedInstalls } from './live-test-cli-updater';
import {
  CLI_REGISTRY,
  SUPPORTED_CLIS,
  WINDOWS_EXECUTABLE_EXTENSIONS,
  getCliCandidatePaths,
  expandInstallerMirrorDirs,
  isMacAppBundlePath,
  type CliRegistryEntry,
  type CliType,
} from './cli-registry';
import {
  buildShadowReport,
  isOwnAppBundlePath,
  tagInstallerMirrors,
  type CliInstall,
  type CliShadowReport,
} from './cli-install-mirrors';

// Re-exported because existing importers reference these from
// './cli-detection'. The definitions now live in ./cli-registry and
// ./cli-install-mirrors.
export { CLI_REGISTRY, SUPPORTED_CLIS };
export type { CliType };
export type { CliShadowReport };

const logger = getLogger('CliDetection');

function quoteWindowsShellCommand(command: string): string {
  return `"${command.replace(/"/g, '""')}"`;
}

/**
 * Information about a detected CLI tool
 */
export interface CliInfo {
  name: string;
  command: string;
  displayName: string;
  installed: boolean;
  version?: string;
  path?: string;
  authenticated?: boolean;
  error?: string;
  capabilities?: string[];
}

/**
 * Result of CLI detection
 */
export interface DetectionResult {
  detected: CliInfo[];
  available: CliInfo[];
  unavailable: CliInfo[];
  timestamp: Date;
}

/**
 * CLI Detection Service - Singleton that detects and caches available CLI tools
 */
export class CliDetectionService {
  private static instance: CliDetectionService | null = null;
  private cache: DetectionResult | null = null;
  private cacheTimeout = 60000; // 1 minute cache
  private cacheTime = 0;
  private inFlightNormal: Promise<DetectionResult> | null = null;
  private inFlightForced: Promise<DetectionResult> | null = null;
  /**
   * Short-lived per-CLI install scans. One CLI Health refresh asks for the
   * same scan three times over (the card's install list, the update plan, and
   * the `cli_shadow_check` probe), each re-spawning `--version` for every copy
   * on PATH. Beyond the wasted processes, those scans could disagree: a probe
   * that times out under fork pressure in one pass and succeeds in the next
   * made the card claim the copies agreed while the probe row beside it
   * reported a version conflict. Reuse is bounded by a short TTL; a caller
   * that needs one scan to back several reads regardless of how long they take
   * (CLI Health's refresh) pins it with `withPinnedInstallScans`. Cleared by
   * `clearCache()` after an update.
   *
   * `installScanGeneration` moves on every `clearCache()`. A scan that was
   * already running when an update finished must neither store its pre-update
   * result nor be joined by a later caller — otherwise the Refresh straight
   * after "Run updater" could show the old version.
   */
  private installScans = new Map<CliType, { installs: CliInstall[]; at: number }>();
  private installScansInFlight = new Map<
    CliType,
    { generation: number; scan: Promise<CliInstall[]> }
  >();
  private installScanGeneration = 0;
  private installScanTtlMs = 5000;
  /**
   * Upper bound on reuse while pinned. A pin should only span one refresh, but
   * `ProviderDoctor.diagnose` has no overall timeout — without a cap a probe
   * that never settled would hold the pin and switch expiry off until restart.
   */
  private installScanPinnedMaxAgeMs = 60_000;
  private installScanPins = 0;

  // eslint-disable-next-line @typescript-eslint/no-empty-function
  private constructor() {}

  /**
   * Get the singleton instance
   */
  static getInstance(): CliDetectionService {
    if (!this.instance) {
      this.instance = new CliDetectionService();
    }
    return this.instance;
  }

  static _resetForTesting(): void {
    CliDetectionService.instance = null;
  }

  /**
   * Detect all available CLI tools
   */
  async detectAll(forceRefresh = false): Promise<DetectionResult> {
    logger.debug('detectAll called', { forceRefresh, home: process.env['HOME'] });

    // Check cache (only for non-forced calls)
    if (!forceRefresh && this.cache) {
      const age = Date.now() - this.cacheTime;
      if (age < this.cacheTimeout) {
        logger.debug('Returning cached result');
        return this.cache;
      }
    }

    // Deduplicate concurrent scans: return the in-flight promise if one is running.
    if (forceRefresh) {
      if (this.inFlightForced) {
        logger.debug('Reusing in-flight forced scan');
        return this.inFlightForced;
      }
    } else {
      if (this.inFlightNormal) {
        logger.debug('Reusing in-flight normal scan');
        return this.inFlightNormal;
      }
    }

    const scan = this.runScan();

    if (forceRefresh) {
      this.inFlightForced = scan;
      scan.finally(() => { this.inFlightForced = null; });
    } else {
      this.inFlightNormal = scan;
      scan.finally(() => { this.inFlightNormal = null; });
    }

    return scan;
  }

  private async runScan(): Promise<DetectionResult> {
    // Detect only supported CLIs (ones with provider implementations)
    const cliTypes = SUPPORTED_CLIS;
    logger.debug('Checking CLIs', { cliTypes });
    const results = await Promise.all(
      cliTypes.map((type) => this.checkCli(type))
    );

    logger.debug('Detection results', {
      results: results.map((r) => ({
        name: r.name,
        installed: r.installed,
        version: r.version,
        path: r.path,
        error: r.error
      }))
    });

    const detectionResult: DetectionResult = {
      detected: results,
      available: results.filter((r) => r.installed),
      unavailable: results.filter((r) => !r.installed),
      timestamp: new Date()
    };

    logger.info('CLI detection complete', {
      available: detectionResult.available.map((r) => r.name)
    });

    // Update cache
    this.cache = detectionResult;
    this.cacheTime = Date.now();

    return detectionResult;
  }

  /**
   * Detect a specific CLI tool
   */
  async detectOne(type: CliType): Promise<CliInfo> {
    return this.checkCli(type);
  }

  /**
   * The last detection result regardless of cache age, without detecting.
   * For synchronous callers that can tolerate a slightly stale answer.
   */
  peekCachedResult(): DetectionResult | null {
    return this.cache;
  }

  /**
   * Clear the detection cache
   */
  clearCache(): void {
    this.cache = null;
    this.cacheTime = 0;
    this.installScans.clear();
    this.installScanGeneration += 1;
  }

  /**
   * Set cache timeout
   */
  setCacheTimeout(ms: number): void {
    this.cacheTimeout = ms;
  }

  /**
   * Check a specific CLI tool
   */
  private async checkCli(type: CliType): Promise<CliInfo> {
    const config = CLI_REGISTRY[type];
    if (!config) {
      return {
        name: type,
        command: type,
        displayName: type,
        installed: false,
        error: 'Unknown CLI type'
      };
    }

    if (type === 'codex' && isLiveTestCodexPinned()) return detectPinnedCodex(config, (pinned) => this.checkCommand(pinned, config, { cleanExitOnly: true }));
    const owned = probeLiveTestOwnedInstall(type, (command, env) => this.checkCommand(command, config, { env }),
      error => ({ name: config.name, command: config.command, displayName: config.displayName, installed: false, capabilities: config.capabilities, error })); if (owned) return owned;
    if (type === 'opencode') {
      try {
        const launch = await resolveOpenCodeLaunch();
        return {
          name: config.name,
          command: config.command,
          displayName: config.displayName,
          installed: true,
          version: launch.version,
          path: launch.command,
          capabilities: config.capabilities,
        };
      } catch (error) {
        return { name: config.name, command: config.command, displayName: config.displayName,
          installed: false, capabilities: config.capabilities,
          error: error instanceof Error ? error.message : 'Unable to select OpenCode' };
      }
    }

    if (type === 'copilot') {
      const launch = resolveCopilotCliLaunch();
      if (!launch) {
        return {
          name: config.name,
          command: 'gh copilot',
          displayName: config.displayName,
          installed: false,
          capabilities: config.capabilities,
          error: 'Neither `copilot` nor `gh copilot` was found',
        };
      }

      return this.checkCommand(launch.command, config, {
        args: [...launch.argsPrefix, '--version'],
        reportedCommand: launch.displayCommand,
      });
    }

    // First try the main command
    let result = await this.checkCommand(config.command, config);

    // If the bare-command probe failed, resolve the real binary via which/where
    // and probe that absolute path. spawn() on POSIX resolves the executable
    // against the *parent* (packaged-Electron, often stripped) PATH — not the
    // augmented env.PATH we pass — so an install in nvm/~/.local/bin/Homebrew or
    // any other login-shell dir is invisible to the bare spawn even though our
    // env lists it. `which`/`where` reads the augmented PATH we hand it and
    // returns the concrete path. This is the same resolution Copilot already
    // uses; generalising it here fixes silent non-detection of `agy` (and any
    // CLI installed outside the small hardcoded alternativePaths list below).
    // Guarded: a resolver failure (e.g. no `which` on PATH) must never break
    // detection — we fall through to the existing candidate-path fallbacks.
    if (!result.installed) {
      try {
        const resolvedPath = resolveCommandOnPath(config.command);
        if (resolvedPath && resolvedPath !== config.command && existsSync(resolvedPath)) {
          const viaPath = await this.checkCommand(resolvedPath, config);
          if (viaPath.installed) {
            viaPath.path = resolvedPath;
            result = viaPath;
          }
        }
      } catch (err) {
        logger.debug('which/where resolution failed', {
          cli: type,
          error: (err as Error).message,
        });
      }
    }

    // If not found, try alternative paths. On Windows this also covers npm
    // shims (`<cmd>.cmd`) and native-installer binaries (`<cmd>.exe`) across
    // every known install dir — see getCliCandidatePaths.
    const candidatePaths = getCliCandidatePaths(config);
    if (!result.installed && candidatePaths.length > 0) {
      for (const expandedPath of candidatePaths) {
        if (existsSync(expandedPath)) {
          result = await this.checkCommand(expandedPath, config);
          if (result.installed) {
            result.path = expandedPath;
            break;
          }
        }
      }
    }

    // Last-resort fallback: if every `--version` probe failed (typically a
    // transient SIGTERM/timeout under fork pressure when 6 CLI scans run
    // concurrently at startup) but the binary still exists on disk at a
    // known install path, trust file existence as proof of installation.
    // We surface the binary path without a version; the UI already handles
    // missing version (renders "Unknown"). Without this fallback, a single
    // slow startup can poison the 60s cache and make the Startup Capability
    // probe falsely report "<CLI> is not available on PATH" — see app.log
    // entries where ProviderDoctor's lighter `which` probe reported the
    // same CLI as healthy in the same run.
    if (!result.installed) {
      for (const expandedPath of candidatePaths) {
        if (existsSync(expandedPath)) {
          logger.warn(
            'CLI version probe failed for every candidate, but binary exists on disk — marking installed by path',
            {
              cli: type,
              path: expandedPath,
              lastError: result.error,
            },
          );
          result = {
            name: config.name,
            command: config.command,
            displayName: config.displayName,
            installed: true,
            path: expandedPath,
            // version intentionally left undefined — we couldn't probe it.
            // authenticated likewise unknown; downstream auth probes handle this.
            capabilities: config.capabilities,
          };
          break;
        }
      }
    }

    return result;
  }

  /** Check if a specific command is available: a version in the output is enough, whatever the exit code, unless `cleanExitOnly` (a pinned
   * live-test Codex, judged as `codex-pin.js held` judges it). `env` stands in for the app's own (an owned install, live-test-cli-updater.ts). */
  private checkCommand(
    command: string,
    config: CliRegistryEntry,
    { args: argsOverride, reportedCommand, cleanExitOnly = false, env = process.env }:
      { args?: string[]; reportedCommand?: string; cleanExitOnly?: boolean; env?: NodeJS.ProcessEnv } = {},
  ): Promise<CliInfo> {
    return new Promise((resolve) => {
      const result: CliInfo = {
        name: config.name,
        command: reportedCommand ?? config.command,
        displayName: config.displayName,
        installed: false,
        capabilities: config.capabilities
      };

      // Allow alternative paths (absolute paths starting with / or expanded ~)
      // The guard only rejects if someone passes a different command name.
      // Use platform-appropriate absolute-path semantics: on Windows a native
      // path like `C:\Users\...\claude.exe` must be recognised as absolute even
      // though Node's default `isAbsolute` follows the host OS (which breaks the
      // win32 detection path when running on posix hosts / under test).
      const isAbsolutePath = process.platform === 'win32'
        ? pathWin32.isAbsolute(command)
        : pathPosix.isAbsolute(command);
      if (!isAbsolutePath && command !== config.command) {
        result.error = 'Invalid CLI command';
        resolve(result);
        return;
      }
      try {
        // Build the version check arguments
        const args = argsOverride ?? config.versionFlag.split(' ');

        // Extend PATH to include common CLI installation directories
        // This is needed for packaged Electron apps where PATH may be limited
        const spawnOptions = buildCliSpawnOptions(env);
        const commandForSpawn = process.platform === 'win32' && isAbsolutePath && spawnOptions.shell
          ? quoteWindowsShellCommand(command)
          : command;

        logger.debug('Checking command', {
          command,
          args: args.join(' '),
          shell: spawnOptions.shell,
        });

        const proc = spawn(commandForSpawn, args, {
          timeout: 5000,
          ...spawnOptions,
        });

        let stdout = '';
        let stderr = '';

        proc.stdout?.on('data', (data) => {
          stdout += data.toString();
        });

        proc.stderr?.on('data', (data) => {
          stderr += data.toString();
        });

        proc.on('close', (code) => {
          const output = stdout + stderr;
          const versionMatch = output.match(config.versionPattern);

          logger.debug('Command close event', {
            command,
            code,
            stdoutPreview: stdout.substring(0, 100),
            stderrPreview: stderr.substring(0, 100)
          });

          if (code === 0 || (versionMatch && !cleanExitOnly)) {
            result.installed = true;
            result.version = versionMatch?.[1];
            result.path = command;
            // A version probe establishes installation, not authentication.
            // Provider-specific status commands own auth truth; assuming that
            // arbitrary version output means "logged in" hid expired OAuth.
            logger.debug('CLI detected', { command, version: result.version });
          } else {
            result.error = stderr.trim() || 'Command failed';
            logger.debug('CLI not detected', { command, error: result.error });
          }
          resolve(result);
        });

        proc.on('error', (err) => {
          logger.debug('Command error event', { command, error: err.message });
          result.error = err.message;
          resolve(result);
        });

        // Timeout fallback
        setTimeout(() => {
          if (!result.installed && !result.error) {
            proc.kill();
            result.error = 'Timeout checking CLI';
            resolve(result);
          }
        }, 5000);
      } catch (err) {
        result.error = (err as Error).message;
        resolve(result);
      }
    });
  }

  /**
   * Finds every copy of a CLI in all known search directories and reports
   * their versions.  Used to detect "shadow" installs where e.g. a stale
   * Homebrew-npm copy at `/opt/homebrew/bin/<cli>` sits alongside a newer
   * nvm install and silently gets picked up because it appears first in
   * PATH.
   *
   * Walks the same list of directories as `getCliAdditionalPaths()` plus
   * the real `$PATH`, dedupes by realpath (symlinks resolving to the same
   * file count as one install), and runs each copy with its version flag.
   */
  async scanAllCliInstalls(
    type: CliType,
    options: { forceRefresh?: boolean } = {},
  ): Promise<CliInstall[]> {
    // `forceRefresh` is for a user asking to look again (CLI Health's Refresh):
    // it skips the recent result, but still joins a scan already in flight,
    // since that one started just now. Later callers in the same refresh then
    // reuse this fresh scan instead of re-running it.
    const cached = this.installScans.get(type);
    const maxAge = this.installScanPins > 0
      ? this.installScanPinnedMaxAgeMs
      : this.installScanTtlMs;
    const reusable = cached && Date.now() - cached.at < maxAge;
    if (!options.forceRefresh && reusable) {
      return cached.installs;
    }

    const generation = this.installScanGeneration;
    const inFlight = this.installScansInFlight.get(type);
    if (inFlight && inFlight.generation === generation) return inFlight.scan;

    const scan: Promise<CliInstall[]> = this.runInstallScan(type)
      .then((installs) => {
        if (generation === this.installScanGeneration) {
          this.installScans.set(type, { installs, at: Date.now() });
        }
        return installs;
      })
      .finally(() => {
        if (this.installScansInFlight.get(type)?.scan === scan) {
          this.installScansInFlight.delete(type);
        }
      });
    this.installScansInFlight.set(type, { generation, scan });
    return scan;
  }

  /**
   * Run `work` with stored install scans pinned: none expires until `work`
   * settles (bounded at a minute), so every read inside it sees the same scan
   * however long its other steps take. CLI Health's refresh needs this — between the card's scan and
   * the `cli_shadow_check` probe it also runs `--version` and `which` probes
   * with 5s timeouts, and under fork pressure a plain TTL could lapse and let
   * the probe row disagree with the card. `clearCache()` still wins.
   */
  async withPinnedInstallScans<T>(work: () => Promise<T>): Promise<T> {
    this.installScanPins += 1;
    try {
      return await work();
    } finally {
      this.installScanPins -= 1;
    }
  }

  private async runInstallScan(type: CliType): Promise<CliInstall[]> {
    const config = CLI_REGISTRY[type];
    if (!config) return [];
    if (type === 'codex' && isLiveTestCodexPinned()) return scanPinnedCodex(config, (pinned) => this.checkCommand(pinned, config, { cleanExitOnly: true }));

    const owned = probeLiveTestOwnedInstalls(type, (command, env) => this.checkCommand(command, config, { env })); if (owned) return owned;
    const cmd = config.command;
    const searchDirs = [
      ...getCliAdditionalPaths(process.env, process.platform),
      ...(process.env['PATH'] || '').split(process.platform === 'win32' ? ';' : ':'),
      // Directories this CLI's own installer writes (e.g. `$GROK_HOME/bin`).
      // Scanned for this CLI only and appended last, so they neither reorder
      // the result nor leak onto the spawn PATH every CLI shares; the realpath
      // dedupe below drops any already reached through PATH.
      ...expandInstallerMirrorDirs(config, process.env),
    ].filter(Boolean);

    // On Windows a CLI may exist only as `<cmd>.exe` — Claude Code's native
    // installer drops `claude.exe` in `~/.local/bin` with NO extensionless
    // shim, so probing the bare `<cmd>` alone (which works for npm CLIs like
    // codex, whose `.cmd`/`.ps1` shims ship alongside an extensionless launcher)
    // finds nothing and the CLI Health tab falsely reports "not installed".
    // Probe in the same executable-extension priority Windows uses. npm global
    // bins often include an extensionless POSIX shell stub beside the real
    // `.cmd`; picking the stub first makes health/updater prefer stale NVM
    // copies that happen not to live under "Program Files".
    const candidateNames = process.platform === 'win32'
      ? WINDOWS_EXECUTABLE_EXTENSIONS.map((ext) => `${cmd}${ext}`)
      : [cmd];

    const seenReal = new Set<string>();
    const candidates: string[] = [];
    for (const dir of searchDirs) {
      // One install per directory: take the first matching name (the copy the
      // OS would actually run), so an npm shim trio isn't reported as 3 installs.
      let candidate: string | undefined;
      for (const name of candidateNames) {
        const probe = `${dir}/${name}`;
        if (existsSync(probe)) {
          candidate = probe;
          break;
        }
      }
      if (!candidate) continue;
      let real: string;
      try {
        real = realpathSync(candidate);
      } catch {
        real = candidate;
      }
      // A CLI embedded in a signed macOS application bundle is owned and
      // updated by that application. It is not a user-managed installation and
      // must never be presented as a stale copy to remove from PATH. Check the
      // resolved target too, so a symlink to an app resource remains excluded.
      // Claude's native installer ships each version as its own bundle; that one
      // is the user's install.
      const inAppBundle = isMacAppBundlePath(candidate) || isMacAppBundlePath(real);
      if (inAppBundle && !isOwnAppBundlePath(config, real)) continue;
      if (seenReal.has(real)) continue;
      seenReal.add(real);
      candidates.push(candidate);
    }

    const results = await Promise.all(
      candidates.map(async (path): Promise<CliInstall> => {
        const info = await this.checkCommand(path, config);
        if (!info.installed && existsSync(path)) {
          logger.warn('CLI scan version probe failed, but binary exists on disk — preserving install order', {
            cli: type,
            path,
            error: info.error,
          });
          return {
            path,
            installed: true,
            error: info.error,
          };
        }
        return {
          path,
          version: info.version,
          installed: info.installed,
          error: info.error,
        };
      }),
    );

    return tagInstallerMirrors(config, results.filter((r) => r.installed));
  }

  /**
   * The full PATH picture for a CLI: every distinct copy found (installer
   * duplicates included, tagged with `installerCopy`), plus the shadow report,
   * which is null when there is nothing to warn about. Callers needing both —
   * the `cli_shadow_check` probe reports the copy count either way — get them
   * from one scan.
   */
  async inspectCliInstalls(type: CliType): Promise<{
    installs: CliInstall[];
    shadow: CliShadowReport | null;
  }> {
    const installs = await this.scanAllCliInstalls(type);
    return { installs, shadow: buildShadowReport(type, installs) };
  }

  /**
   * Map capability strings to CliCapabilities object
   */
  mapCapabilities(capabilities: string[]): CliCapabilities {
    return {
      streaming: capabilities.includes('streaming'),
      toolUse: capabilities.includes('tool-use'),
      fileAccess: capabilities.includes('file-access'),
      shellExecution: capabilities.includes('shell'),
      multiTurn: capabilities.includes('multi-turn'),
      vision: capabilities.includes('vision'),
      codeExecution:
        capabilities.includes('code-execution') ||
        capabilities.includes('shell'),
      contextWindow: capabilities.includes('large-context') ? 1000000 : 200000,
      outputFormats: ['text']
    };
  }
}

export function getCliDetectionService(): CliDetectionService {
  return CliDetectionService.getInstance();
}

// Convenience functions for backward compatibility
export async function detectAvailableClis(): Promise<CliInfo[]> {
  const service = CliDetectionService.getInstance();
  const result = await service.detectAll();
  return result.detected;
}

export async function isCliAvailable(type: CliType): Promise<CliInfo> {
  const service = CliDetectionService.getInstance();
  return service.detectOne(type);
}
