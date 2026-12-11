import { execFile } from 'node:child_process';
import type { BwCommandResult, BwRunner } from './browser-credential-vault';
import { buildCliEnv } from '../cli/cli-environment';
import { resolveLiveTestBwStandIn } from '../app/live-test-context';

/**
 * Default Bitwarden `bw` CLI runner for the credential vault.
 *
 * Runs `bw` with array args (no shell interpolation) and the BW_SESSION token
 * injected into the child's env only — never on the command line, never logged.
 * The execFile function is injectable so the runner unit-tests without a real
 * `bw` binary.
 */

type ExecFileFn = (
  file: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number; encoding: 'utf-8' },
  callback: (
    error: (Error & { code?: number | string }) | null,
    stdout: string,
    stderr: string,
  ) => void,
) => { stdin: { end: (input?: string) => void } | null };

export interface BwRunnerOptions {
  /**
   * Path to the bw binary. Default: the live-test stand-in when this is an owned live-test copy that has one installed
   * (looked up on every command, so installing it after start works), otherwise 'bw' (resolved from PATH).
   */
  binary?: string;
  timeoutMs?: number;
  /** Injected for tests; defaults to node:child_process execFile. */
  execFileFn?: ExecFileFn;
  /** Base environment to inherit (default process.env). */
  baseEnv?: NodeJS.ProcessEnv;
  /** Injected for tests; defaults to the host platform. Controls PATH semantics. */
  platform?: NodeJS.Platform;
}

export function createBwRunner(options: BwRunnerOptions = {}): BwRunner {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const execFileFn = options.execFileFn ?? (execFile as unknown as ExecFileFn);
  const baseEnv = buildCliEnv(options.baseEnv ?? process.env, options.platform);

  return {
    run(
      args: string[],
      opts?: { input?: string; session?: string; env?: Record<string, string> },
    ): Promise<BwCommandResult> {
      const env: NodeJS.ProcessEnv = { ...baseEnv, ...opts?.env };
      if (opts?.session) {
        // Session key travels in the child env only — not argv, not logs.
        env['BW_SESSION'] = opts.session;
      }
      const nonInteractiveArgs = args.includes('--nointeraction')
        ? [...args]
        : [...args, '--nointeraction'];
      return new Promise<BwCommandResult>((resolve) => {
        const child = execFileFn(
          options.binary ?? resolveLiveTestBwStandIn() ?? 'bw',
          nonInteractiveArgs,
          { env, timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024, encoding: 'utf-8' },
          (error, stdout, stderr) => {
            if (error) {
              const code = typeof error.code === 'number' ? error.code : 1;
              resolve({ stdout: stdout ?? '', stderr: stderr ?? error.message, code });
              return;
            }
            resolve({ stdout: stdout ?? '', stderr: stderr ?? '', code: 0 });
          },
        );
        // Never leave Bitwarden able to prompt for a master password. The
        // credential gateway supplies unlock material through child env only.
        if (opts?.input !== undefined) {
          child.stdin?.end(opts.input);
        } else {
          child.stdin?.end();
        }
      });
    },
  };
}
