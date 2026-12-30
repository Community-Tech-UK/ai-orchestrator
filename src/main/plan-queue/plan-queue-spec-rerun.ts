/**
 * After a post-merge check's tests failed on a test computer, its worker may name spec files in its report. Harness runs
 * exactly those on that computer, against the saved work, before checking it, so the worker sees what only that computer
 * shows. It never runs them anywhere else, and a run nobody could confirm never counts as a result.
 */
import { createHash } from 'node:crypto';
import { buildCliEnv } from '../cli/cli-environment';
import { remoteChecksDir } from '../computers/test-machine-file';
import { gitExec } from '../workspace/git/git-exec';
import { addRerunToCheckLog, checkLogNote, failedTestRun, MAX_CHECK_LOG_CHARS, readCheckLog } from './plan-queue-check-log';
import { eventsSinceMergeCheck } from './plan-queue-check-timeouts';
import {
  NOT_RUN_EXIT_CODE, NOT_RUN_RETRY_MS, notRunReason, redactOutput, runnerPath, TEST_SCRIPT, type TestMachineRun, testRunNamedIn, usesHarnessTests,
} from './plan-queue-gate-receipts';
import type { PlanQueueFlowHost } from './plan-queue-host';
import { QUEUE_TEST_ENV, runInProcessGroup } from './plan-queue-process';
import { buildSpecRerunPrompt } from './plan-queue-prompts';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

/** After this many failed or unconfirmed re-runs of one failed check, the job goes on to its ordinary checks. */
export const MAX_SPEC_RERUNS = 3;
export const SPEC_RERUN_EVENTS = {
  passed: 'spec-rerun-passed',
  failed: 'spec-rerun-failed',
  notRun: 'spec-rerun-not-run',
  skipped: 'spec-rerun-skipped',
} as const;
const TIMEOUT_MS = 15 * 60_000;
const WAIT_FOR_COMPUTER_MS = 5 * 60_000;
/** As much of the output as goes in the message; the whole of it is in the saved file. */
const PROMPT_OUTPUT_CHARS = 6000;

export type SpecRerun =
  | { kind: 'none' }
  | { kind: 'wait'; detail: string; retryMs?: number }
  | { kind: 'fix'; prompt: string; detail: string };

const TEST_FILE = /\.(?:spec|test)\.[cm]?[jt]sx?$/;

interface ComputerRun { host: string | null; label: string; specs: string[] }

/** The computer this file goes back to, the one that ran it in the check: files that need a Mac may have run on another. */
function computerFor(failed: TestMachineRun, spec: string): { host: string | null; label: string } {
  return failed.needsMac?.files.includes(spec) ? failed.needsMac : failed;
}

/** The named files by the computer that ran them, the main one first. */
function runsFor(failed: TestMachineRun, specs: readonly string[]): ComputerRun[] {
  return [failed, ...(failed.needsMac ? [failed.needsMac] : [])]
    .map(computer => ({ host: computer.host, label: computer.label, specs: specs.filter(spec => computerFor(failed, spec) === computer) }))
    .filter(part => part.specs.length > 0);
}

/**
 * Why the names cannot be run as they are. Only the saved work is sent, so each must be a file in it (not a link). And
 * Vitest runs every test file whose path contains a name, in either case, so any such file must be named too, and must belong
 * to the same computer: each is sent only its own files.
 */
async function specListFault(folder: string, commit: string, failed: TestMachineRun, runs: readonly ComputerRun[]): Promise<string | undefined> {
  // Each entry is "<mode> <type> <id>\t<path>"; an ordinary file's mode starts with 100.
  const saved = (await gitExec(['ls-tree', '-r', '-z', commit], folder)).split('\0').filter(Boolean)
    .map(entry => ({ isFile: entry.startsWith('100'), file: entry.slice(entry.indexOf('\t') + 1) }));
  const files = new Set(saved.filter(entry => entry.isFile).map(entry => entry.file));
  const unknown = runs.flatMap(part => part.specs).filter(spec => !files.has(spec));
  if (unknown.length) return `these are not spec files in your saved work: ${unknown.join(', ')}`;
  const unnamed: string[] = [];
  for (const part of runs) {
    for (const { file } of saved) {
      if (!TEST_FILE.test(file) || part.specs.includes(file)) continue;
      const name = part.specs.find(spec => file.toLowerCase().includes(spec.toLowerCase()));
      if (!name) continue;
      const elsewhere = computerFor(failed, file);
      if (elsewhere.host !== part.host) {
        return `on ${part.label}, Vitest would also run ${file}, because it contains the name ${name}, but that file belongs to ${elsewhere.label}. Leave out ${name}; the full check runs it again`;
      }
      unnamed.push(file);
    }
  }
  return unnamed.length ? `Vitest would also run ${unnamed.join(', ')}, because each contains a name you gave. Name those too` : undefined;
}

export async function rerunRequestedSpecs(
  host: Pick<PlanQueueFlowHost, 'history' | 'getItem' | 'save' | 'checksAdmitted'>,
  item: PlanQueueItem,
  run: PlanQueueRun,
  signal: AbortSignal,
  execute: typeof runInProcessGroup = runInProcessGroup,
): Promise<SpecRerun> {
  const specs = item.workerReport?.rerunSpecs;
  const folder = item.worktreePath;
  if (!specs?.length || !folder || !usesHarnessTests(folder)) return { kind: 'none' };
  const log = await readCheckLog(run.workspaceCwd, item.id);
  const failed = log && failedTestRun(log);
  if (!failed) return { kind: 'none' };
  const runs = runsFor(failed, specs);
  const machine = runs.map(each => each.label).join(' and ');

  const since = eventsSinceMergeCheck(host, item);
  const count = (reason: string) => since.filter(event => event.reason === reason).length;
  // Read once: the names are checked, the files sent and the result recorded against this commit, even if HEAD moves on.
  const commit = await gitExec(['rev-parse', 'HEAD'], folder);
  const tested = `${commit}:${createHash('sha256').update(specs.join('\n')).digest('hex').slice(0, 12)}`;
  const record = (reason: string) => host.history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state,
    toState: item.state, reason, detailHead: tested, round: item.round, tokens: 0 });
  if (since.some(event => event.reason === SPEC_RERUN_EVENTS.passed && event.detailHead === tested)) return { kind: 'none' };
  if (count(SPEC_RERUN_EVENTS.failed) >= MAX_SPEC_RERUNS || count(SPEC_RERUN_EVENTS.notRun) >= MAX_SPEC_RERUNS) {
    if (!count(SPEC_RERUN_EVENTS.skipped)) record(SPEC_RERUN_EVENTS.skipped);
    return { kind: 'none' };
  }

  const stuck = runs.find(each => each.host === null);
  const fault = await specListFault(folder, commit, failed, runs)
    ?? (stuck && `these ran on ${stuck.label}, and cannot be run again there on their own: ${stuck.specs.join(', ')}. Leave them out; the full check runs them again`);
  if (fault) {
    record(SPEC_RERUN_EVENTS.failed);
    return { kind: 'fix', detail: 'The list of test files to run again cannot be run as it is; the worker is correcting it.',
      prompt: buildSpecRerunPrompt(machine, `Nothing ran: ${fault}.`, checkLogNote(log, true)) };
  }
  if (!host.checksAdmitted(run, true)) return { kind: 'wait', detail: 'Checks are paused or the computer is busy.' };

  // The runner sends the files on disk, so it is told which tree they must make, and refuses any other.
  const tree = await gitExec(['rev-parse', `${commit}^{tree}`], folder);
  for (const [at, part] of runs.entries()) {
    const files = part.specs.length === 1 ? '1 test file' : `${part.specs.length} test files`;
    host.save({ ...host.getItem(item.id), detail: `Running ${files} again on ${part.label}.` });
    let result;
    try {
      result = await execute('node', [runnerPath(TEST_SCRIPT), ...part.specs], {
        cwd: folder,
        env: { ...buildCliEnv(), ...QUEUE_TEST_ENV, AIO_TEST_SUMMARY: '0', AIO_TEST_ALL_FAILURES: '1',
          AIO_REMOTE_CHECKS_DIR: remoteChecksDir(), AIO_TEST_ON_MACHINE: part.host!, AIO_QUEUE_CHECK_TREE: tree,
          AIO_REMOTE_WAIT_LIMIT_MS: String(WAIT_FOR_COMPUTER_MS) },
        timeoutMs: TIMEOUT_MS, outputTail: MAX_CHECK_LOG_CHARS, label: 'spec re-run', signal,
      });
    } catch (error) {
      if (!signal.aborted) throw error;
      return { kind: 'wait', detail: 'Checks were stopped.' };
    }
    const confirmed = !result.timedOut && result.exitCode !== NOT_RUN_EXIT_CODE && testRunNamedIn(result.output)?.host === part.host;
    if (!confirmed) {
      record(SPEC_RERUN_EVENTS.notRun);
      const reason = result.timedOut ? 'the tests ran out of time' : notRunReason(result.output) ?? 'the run could not be confirmed';
      return { kind: 'wait', detail: `Waiting to run ${files} again on ${part.label}: ${reason}`, retryMs: NOT_RUN_RETRY_MS };
    }
    if (result.exitCode !== 0) {
      record(SPEC_RERUN_EVENTS.failed);
      const saved = await addRerunToCheckLog(run.workspaceCwd, item.id, log, `npm run test:quiet -- ${part.specs.join(' ')}`, result.output);
      const later = runs.slice(at + 1).map(each => `Not run yet, because this failed first: ${each.specs.join(', ')} on ${each.label}.\n`);
      return { kind: 'fix', detail: `Tests still fail on ${part.label}; the worker is fixing them.`,
        prompt: buildSpecRerunPrompt(part.label, redactOutput(result.output).slice(-PROMPT_OUTPUT_CHARS), `${later.join('')}${checkLogNote(saved, true)}`) };
    }
  }
  record(SPEC_RERUN_EVENTS.passed);
  return { kind: 'none' };
}
