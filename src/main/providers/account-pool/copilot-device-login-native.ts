import { spawn, type SpawnOptions } from 'node:child_process';
import { accessSync, constants, lstatSync, mkdirSync, openSync, readSync, closeSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { getProviderStateRoot } from '../../cli/adapters/adapter-spawn-helpers';
import { COPILOT_LEGACY_PROFILE_ID, COPILOT_PROFILE_ID_PATTERN, normalizeCopilotHost } from '../../../shared/types/copilot-account.types';
import type { CodexDeviceLoginChild } from './codex-device-login';

/**
 * The Copilot half of the native sign-in: where the tool is, a fresh home for the account, how its login is started, and
 * who it ended up signed in as. Same rules as Codex's (no shell, no inherited credentials, never adopt an existing home).
 */

const PROFILES_ROOT_DIR = 'copilot-cli-profiles';
const CONFIG_READ_LIMIT = 65_536;
const FORBIDDEN_LAUNCHER = /\.(?:cmd|bat|js|mjs|cjs)$/i;

/**
 * Filesystem discovery only; never run npm, `which` or a shell. The npm install of Copilot is a script with a
 * `#!/usr/bin/env node` first line, so the path found is run as it stands (not resolved to its script); a Windows
 * `.cmd` or `.bat` shim is refused, which leaves Windows needing the `copilot.exe` install.
 */
export function discoverCopilotLoginExecutable(candidates = defaultCandidates()): string {
  for (const candidate of candidates) {
    if (!isAbsolute(candidate) || FORBIDDEN_LAUNCHER.test(candidate)) continue;
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
      return candidate;
    } catch { /* try the next place */ }
  }
  throw new Error('native_executable_unavailable');
}

function defaultCandidates(): string[] {
  const dirs = (process.env['PATH'] ?? '').split(delimiter).filter(isAbsolute);
  dirs.push('/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local', 'bin'));
  return dirs.map(dir => join(dir, process.platform === 'win32' ? 'copilot.exe' : 'copilot'));
}

/** Exclusive creation: never adopt or modify an existing profile home, even an empty one. */
export function prepareCopilotDeviceLoginHome(profileId: string): string {
  if (!COPILOT_PROFILE_ID_PATTERN.test(profileId) || profileId === COPILOT_LEGACY_PROFILE_ID) throw new Error('fresh_profile_required');
  try {
    const root = join(realpathSync(getProviderStateRoot()), PROFILES_ROOT_DIR);
    try { mkdirSync(root, { mode: 0o700 }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const stat = lstatSync(root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('unsafe_root');
    const home = join(root, profileId);
    try { mkdirSync(home, { mode: 0o700 }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('fresh_profile_required');
      throw error;
    }
    return home;
  } catch (error) {
    throw new Error(error instanceof Error && error.message === 'fresh_profile_required' ? 'fresh_profile_required' : 'profile_preparation_failed');
  }
}

export function copilotDeviceLoginSpawnOptions(home: string): SpawnOptions {
  // No inherited token, host override, proxy or debug variables: only what a program needs to start.
  const env: NodeJS.ProcessEnv = {};
  const allowed = new Set(['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'APPDATA', 'LOCALAPPDATA']);
  for (const [key, value] of Object.entries(process.env)) {
    if (allowed.has(key.toUpperCase()) && value !== undefined) env[key] = value;
  }
  env['COPILOT_HOME'] = home;
  return { cwd: home, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] };
}

/** The composition root supplies a discovered executable, never a model command. */
export function spawnCopilotDeviceLogin(executable: string, home: string): CodexDeviceLoginChild {
  if (!isAbsolute(executable) || FORBIDDEN_LAUNCHER.test(executable)) throw new Error('native_executable_required');
  try {
    // `--device-code` is required: without it a desktop computer opens its own browser for a loopback sign-in (copilot
    // 1.0.118, checked 2 December), which is the one thing this flow exists to avoid.
    const child = spawn(executable, ['login', '--device-code', '--config-dir', home], copilotDeviceLoginSpawnOptions(home));
    if (!child.stdout || !child.stderr) { child.kill('SIGKILL'); throw new Error('login_spawn_failed'); }
    return Object.assign(child, { stdout: child.stdout, stderr: child.stderr });
  } catch { throw new Error('login_spawn_failed'); }
}

/**
 * Who the fresh home is signed in as, read from the account list Copilot writes there after a login. Only a home with
 * exactly one signed-in user on github.com gives an answer; anything else is "unknown" and so a mismatch.
 */
export async function probeCopilotDeviceLoginIdentity(home: string, signal: AbortSignal): Promise<string | null> {
  if (signal.aborted) throw new Error('identity_probe_failed');
  let fd: number | undefined;
  try {
    fd = openSync(join(home, 'config.json'), 'r');
    const buffer = Buffer.alloc(CONFIG_READ_LIMIT + 1);
    const length = readSync(fd, buffer, 0, buffer.length, 0);
    if (length > CONFIG_READ_LIMIT) throw new Error('identity_probe_failed');
    const parsed: unknown = JSON.parse(buffer.toString('utf8', 0, length).replace(/^[ \t]*\/\/.*$/gm, ''));
    const users = (parsed as { loggedInUsers?: unknown } | null)?.loggedInUsers;
    if (!Array.isArray(users) || users.length !== 1) return null;
    const { host, login } = (users[0] ?? {}) as { host?: unknown; login?: unknown };
    // Copilot records the host as a full origin (`https://github.com`); it is compared as a hostname.
    return typeof host === 'string' && normalizeCopilotHost(host) === 'github.com' && typeof login === 'string' ? login.trim() : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('identity_probe_failed');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
