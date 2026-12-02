import { execFile, spawn } from 'node:child_process';
import { buildCliSpawnOptions } from '../cli/cli-environment';
import { resolveCommandOnPath } from '../cli/cli-path-resolver';
import type { CliDeviceSignInProvider } from './cli-device-sign-in-providers';

/** A running sign-in command. Its output reaches the custody only through `onOutput`; nothing else reads it. */
export interface CliSignInProcess {
  onOutput(listener: (text: string) => void): void;
  onExit(listener: (exitCode: number | null) => void): void;
  kill(): void;
}

/** Runs the tool's commands on this computer. Injected so specs never start a real tool. */
export interface CliDeviceSignInRunner {
  /** Starts the sign-in command. Throws when the tool is not installed. */
  start(login: CliDeviceSignInProvider['login']): CliSignInProcess;
  /** Runs a short command and resolves with its standard output. Rejects with a fixed error, never the tool's output. */
  run(command: string, args: readonly string[]): Promise<string>;
}

function launchOptions(extraEnv: Readonly<Record<string, string>> = {}) {
  const options = buildCliSpawnOptions();
  return { ...options, env: { ...options.env, ...extraEnv } };
}

function resolveTool(command: string): string {
  const path = resolveCommandOnPath(command);
  if (!path) throw new Error('cli_not_installed');
  return path;
}

export function createCliDeviceSignInRunner(): CliDeviceSignInRunner {
  return {
    start: (login) => {
      const child = spawn(resolveTool(login.command), [...login.args], { ...launchOptions(login.env), stdio: ['ignore', 'pipe', 'pipe'] });
      return {
        onOutput: (listener) => {
          child.stdout?.on('data', (chunk: Buffer) => listener(chunk.toString()));
          child.stderr?.on('data', (chunk: Buffer) => listener(chunk.toString()));
        },
        onExit: (listener) => {
          child.on('error', () => listener(null));
          child.on('close', (exitCode) => listener(exitCode));
        },
        kill: () => { child.kill('SIGTERM'); },
      };
    },
    run: (command, args) => new Promise((resolve, reject) => {
      execFile(resolveTool(command), [...args], { ...launchOptions(), timeout: 15_000, maxBuffer: 16_384 },
        (error, stdout) => (error ? reject(new Error('cli_check_failed')) : resolve(stdout)));
    }),
  };
}
