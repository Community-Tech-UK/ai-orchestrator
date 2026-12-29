import type { CliType } from './cli-detection';

export interface CliUpdateSpec {
  npmPackage?: string;
  selfUpdateArgs?: string[];
  ghExtension?: string;
  brewFormula?: string;
  /**
   * The CLI's own updater cannot update a Windows package-manager install, so
   * such an install is updated through `npmPackage` with its package manager
   * instead of `selfUpdateArgs`. Native installs keep the self-updater.
   */
  selfUpdateFailsForWindowsPackageInstall?: boolean;
}

/**
 * The npm registry CliLatestVersionService reads a CLI's latest version from. A live-test copy's update of a test-owned
 * CLI, and the fixture script's install and lookup of one, are pinned to it too (LIVE_TEST_NPM_REGISTRY_ENV in
 * src/main/cli/live-test-cli-updater.ts), so the update pill and the update it starts never ask different registries.
 */
export const NPM_REGISTRY_URL = 'https://registry.npmjs.org/';

export const CLI_UPDATE_SPECS: Partial<Record<CliType, CliUpdateSpec>> = {
  claude: {
    npmPackage: '@anthropic-ai/claude-code',
    selfUpdateArgs: ['update'],
  },
  codex: {
    npmPackage: '@openai/codex',
  },
  // Antigravity ships as a self-contained binary (not an npm package); it
  // self-updates via `agy update`.
  antigravity: {
    selfUpdateArgs: ['update'],
  },
  copilot: {
    npmPackage: '@github/copilot',
    selfUpdateArgs: ['update'],
    ghExtension: 'github/gh-copilot',
  },
  cursor: {
    selfUpdateArgs: ['update'],
  },
  // Grok Build ships as npm `@xai-official/grok` and also carries its own
  // updater (`grok update`, `grok update --check --json`). `grok` was already
  // in SUPPORTED_CLIS, so without this entry getUpdatePlan() answered
  // "no automatic updater is configured" and CLI Health silently skipped it.
  // Both fields earn their place: `selfUpdateArgs` wins for the update plan
  // (checked first in CliUpdateService, and `grok update` handles its own npm
  // reinstall), while `npmPackage` is what CliLatestVersionService reads to
  // learn there is a newer version at all. On Windows an npm install's
  // `grok update` runs `npm` itself, which the Rust launcher cannot find (npm
  // is `npm.cmd`), so it fails with "program not found"; those installs use
  // the npm plan instead.
  grok: {
    npmPackage: '@xai-official/grok',
    selfUpdateArgs: ['update'],
    selfUpdateFailsForWindowsPackageInstall: true,
  },
  opencode: {
    npmPackage: 'opencode-ai',
    selfUpdateArgs: ['upgrade'],
  },
  ollama: {
    brewFormula: 'ollama',
  },
};
