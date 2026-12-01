/**
 * Starts `claude setup-token` for one account on this computer, in a terminal (the command draws with a terminal UI),
 * with the account's own `CLAUDE_CONFIG_DIR` and none of the ambient sign-in variables that would outrank it. Its output
 * goes to the caller's private reader only; this file logs nothing it prints.
 */

import { accessSync, constants, mkdirSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { SetupTokenProcess } from '../main/providers/account-pool/claude-setup-token';
import { CLAUDE_STRIPPED_AUTH_ENV_VARS } from '../main/cli/adapters/adapter-spawn-helpers';
import { getSafeEnvForTrustedProcess } from '../main/security/env-filter';
import { resolveAccountProfileHome } from '../main/cli/adapters/account-pool/provider-account-home-resolver';
import { lazyDefaultSpawn, type PtySpawnFn } from './worker-terminal-handler';

/** Wide enough that the terminal UI never wraps the token or the approval address across lines. */
const COLUMNS = 1000;

export interface SetupTokenSpawnDependencies {
  spawnPty?: () => PtySpawnFn;
  findClaude?: () => string | null;
  homeFor?: (profileId: string) => string;
  baseEnv?: () => NodeJS.ProcessEnv;
}

/** `claude` (`claude.exe` on Windows) on the PATH or in the usual install folders. A `.cmd` shim cannot run in a terminal directly. */
export function findClaudeExecutable(env: NodeJS.ProcessEnv = process.env, platform = process.platform, home = env['HOME'] ?? env['USERPROFILE'] ?? ''): string | null {
  const name = platform === 'win32' ? 'claude.exe' : 'claude';
  const dirs = (env['PATH'] ?? env['Path'] ?? '').split(delimiter).filter((dir) => dir && isAbsolute(dir));
  if (home) dirs.push(join(home, '.local', 'bin'), join(home, '.claude', 'local'));
  if (platform !== 'win32') dirs.push('/opt/homebrew/bin', '/usr/local/bin');
  for (const dir of dirs) {
    const candidate = join(dir, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, platform === 'win32' ? constants.F_OK : constants.X_OK);
      return candidate;
    } catch { /* next */ }
  }
  return null;
}

export function createSetupTokenSpawner(deps: SetupTokenSpawnDependencies = {}): (profileId: string) => SetupTokenProcess {
  return (profileId) => {
    const executable = (deps.findClaude ?? (() => findClaudeExecutable()))();
    if (!executable) throw new Error('executable_unavailable');
    const home = (deps.homeFor ?? ((id) => {
      const resolved = resolveAccountProfileHome({ provider: 'claude', profileId: id });
      if (resolved.kind !== 'derived') throw new Error('process_failed');
      return resolved.home;
    }))(profileId);
    mkdirSync(home, { recursive: true });
    const env: NodeJS.ProcessEnv = { ...(deps.baseEnv ?? getSafeEnvForTrustedProcess)() };
    delete env['CLAUDECODE'];
    for (const key of CLAUDE_STRIPPED_AUTH_ENV_VARS) delete env[key];
    env['CLAUDE_CONFIG_DIR'] = home;
    env['TERM'] = 'xterm-256color';
    const cleanEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(env)) if (typeof value === 'string') cleanEnv[key] = value;
    const pty = (deps.spawnPty ?? lazyDefaultSpawn)()(executable, ['setup-token'], {
      name: 'xterm-256color', cols: COLUMNS, rows: 40, cwd: tmpdir(), env: cleanEnv,
    });
    return {
      onData: (listener) => pty.onData(listener),
      onExit: (listener) => pty.onExit(() => listener()),
      write: (text) => pty.write(text),
      kill: () => pty.kill(),
    };
  };
}
