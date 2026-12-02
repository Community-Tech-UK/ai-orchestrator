import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { READBACK_MARKER, SUDO_PROMPT } from './macos-admin-command';

/**
 * Runs one fixed administrator script on the test Mac and answers its two password prompts (`su`, then `sudo`)
 * from memory.
 *
 * The test Mac's `suas` login is not an administrator and the administrator login cannot sign in over SSH, so
 * Harness signs in as `suas` with its usual key and the script switches to the administrator with `su`. `su` and
 * `sudo` read their password from a terminal, so ssh is told to give the command one (`-tt`). The password is
 * written to ssh's standard input only when a prompt appears. It is not in the ssh arguments, not in the
 * environment, not in the Mac's process list and never put in a log, an error or a result: what the Mac prints is
 * cleaned of it and only a few fixed facts leave this file.
 */

export type MacosAdminFailure = 'unreachable' | 'wrong_password' | 'timeout' | 'command_failed';

export type MacosAdminOutcome =
  | { ok: true; readback: string[] }
  | { ok: false; reason: MacosAdminFailure };

export interface MacosAdminSessionInput {
  /** Everything ssh needs before the command, such as `-F <file>`, ending with the host name. */
  sshTarget: readonly string[];
  /** The one command ssh runs on the Mac. */
  remoteCommand: string;
  /** The administrator's password. Held only for this call. */
  password: string;
  timeoutMs?: number;
  /** Replaceable in tests. */
  spawnProcess?: typeof spawn;
}

const DEFAULT_TIMEOUT_MS = 60_000;
/** `su` once, then `sudo` at most once more for each of the few commands in a script. */
const MAX_PASSWORD_ANSWERS = 4;
const PROMPT_AT_END = new RegExp(`(?:Password|${SUDO_PROMPT}):?\\s*$`);
const REFUSED_PASSWORD = /\bSorry\b|incorrect password|Authentication failure/i;
const SSH_FAILED = 255;

function withoutPassword(text: string, password: string): string {
  return password ? text.split(password).join('[hidden]') : text;
}

function readbackLines(output: string): string[] | null {
  const lines = output.split(/\r?\n/);
  const marker = lines.findIndex(line => line.trim() === READBACK_MARKER);
  return marker < 0 ? null : lines.slice(marker + 1).map(line => line.replace(/\r/g, '')).filter(line => line.trim() !== '');
}

export function runMacosAdminScript(input: MacosAdminSessionInput): Promise<MacosAdminOutcome> {
  const { password, remoteCommand } = input;
  const run = input.spawnProcess ?? spawn;
  // The password is a single line; anything else could not be typed at a prompt.
  if (!password || /[\r\n]/.test(password)) return Promise.resolve({ ok: false, reason: 'wrong_password' });
  return new Promise<MacosAdminOutcome>((resolve) => {
    const child: ChildProcessWithoutNullStreams = run(
      'ssh',
      ['-tt', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'StrictHostKeyChecking=yes', ...input.sshTarget, remoteCommand],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    ) as ChildProcessWithoutNullStreams;
    let output = '';
    let answeredUpTo = 0;
    let answers = 0;
    let settled = false;
    let forced: MacosAdminFailure | null = null;

    const finish = (outcome: MacosAdminOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    const stop = (reason: MacosAdminFailure): void => {
      forced = reason;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => stop('timeout'), input.timeoutMs ?? DEFAULT_TIMEOUT_MS);

    const onData = (chunk: Buffer): void => {
      output += chunk.toString('utf8');
      const unanswered = output.slice(answeredUpTo);
      if (answers > 0 && REFUSED_PASSWORD.test(unanswered)) {
        stop('wrong_password');
        return;
      }
      if (PROMPT_AT_END.test(unanswered)) {
        if (answers >= MAX_PASSWORD_ANSWERS) {
          stop('command_failed');
          return;
        }
        answers += 1;
        answeredUpTo = output.length;
        child.stdin.write(`${password}\n`);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.stdin.on('error', () => { /* the far end went away; `close` reports it */ });
    child.on('error', () => finish({ ok: false, reason: 'unreachable' }));
    child.on('close', (code) => {
      const text = withoutPassword(output, password);
      if (forced) return finish({ ok: false, reason: forced });
      if (code === SSH_FAILED) return finish({ ok: false, reason: 'unreachable' });
      if (REFUSED_PASSWORD.test(text)) return finish({ ok: false, reason: 'wrong_password' });
      const readback = code === 0 ? readbackLines(text) : null;
      return finish(readback ? { ok: true, readback } : { ok: false, reason: 'command_failed' });
    });
  });
}
