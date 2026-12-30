/**
 * The whole output of a job's last failed post-merge check, without credentials. The message to the worker holds only the end of it, and a
 * job on another computer cannot open anything here, so this file is what both of them read. It lives under the
 * repository's git folder until the job lands or is discarded.
 */
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { failedTestNames } from '../orchestration/verify-failure-keys';
import { QUEUE_SEND_ONLY_DIR } from '../remote-node/queue-job-rpc-schemas';
import { redactOutput, type TestMachineRun, testRunNamedIn } from './plan-queue-gate-receipts';
import { harnessDir } from './plan-queue-planning-files';
import { dataBlock, MAX_DATA_CHARS } from './plan-queue-prompts';

/** Where a job on another computer finds its copy, inside its planning folder. */
export const REMOTE_CHECK_LOG_PATH = `${QUEUE_SEND_ONLY_DIR}/post-merge.log`;
/**
 * Beyond this the start of a run's output is cut. The runners print at most 1,000,000 characters of failures and the end
 * of the test log in what is left (scripts/remote-checks/saved-output.js). Two runs, at three bytes a character, still fit
 * in the 8 MB one file may take to another computer.
 */
export const MAX_CHECK_LOG_CHARS = 1_300_000;
const RERUN_HEADING = '===== The last run of the spec files you named =====';

export interface SavedCheckLog {
  file: string;
  text: string;
}

export function checkLogFile(repoRoot: string, itemId: string): Promise<string> {
  return harnessDir(repoRoot, 'check-logs', `${itemId.replace(/[^A-Za-z0-9_-]/g, '_')}.log`);
}

function runText(command: string, output: string): string {
  const cut = output.length >= MAX_CHECK_LOG_CHARS;
  // The first line left of a cut one can hold a credential whose name is gone.
  const text = redactOutput(cut ? output.slice(output.indexOf('\n') + 1) : output).slice(-MAX_CHECK_LOG_CHARS);
  return `Command: ${command}\n\n${cut ? '[The start of this output was too long to keep.]\n' : ''}${text}`;
}

async function writeCheckLog(repoRoot: string, itemId: string, text: string): Promise<SavedCheckLog> {
  const file = await checkLogFile(repoRoot, itemId);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(temporary, text, { encoding: 'utf8', flag: 'wx' });
  await fs.rename(temporary, file);
  return { file, text };
}

export function saveCheckLog(repoRoot: string, itemId: string, command: string, output: string): Promise<SavedCheckLog> {
  return writeCheckLog(repoRoot, itemId, runText(command, output));
}

/** The check's own output, without any re-run's. */
const checkOutput = (log: SavedCheckLog): string => log.text.split(`\n\n${RERUN_HEADING}\n`)[0];

/** Where the check's tests failed. A re-run names its own computer, which may have run only some of the files. */
export function failedTestRun(log: SavedCheckLog): TestMachineRun | undefined {
  const run = testRunNamedIn(checkOutput(log));
  return run?.passed ? undefined : run;
}

/** A re-run may cover only some of what failed, so the check's own output stays, followed by the latest re-run's. */
export function addRerunToCheckLog(repoRoot: string, itemId: string, log: SavedCheckLog, command: string, output: string): Promise<SavedCheckLog> {
  return writeCheckLog(repoRoot, itemId, `${checkOutput(log)}\n\n${RERUN_HEADING}\n${runText(command, output)}`);
}

export async function readCheckLog(repoRoot: string, itemId: string): Promise<SavedCheckLog | null> {
  const file = await checkLogFile(repoRoot, itemId);
  try { return { file, text: await fs.readFile(file, 'utf8') }; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export async function removeCheckLog(repoRoot: string, itemId: string): Promise<void> {
  await fs.rm(await checkLogFile(repoRoot, itemId), { force: true });
}

/** What the worker is told beside the end of the output: every failing test, the whole file, and how to run them again. */
export function checkLogNote(log: SavedCheckLog, canRerun: boolean): string {
  const names = failedTestNames(log.text);
  const tests = canRerun ? failedTestRun(log) : undefined;
  const mac = tests?.needsMac;
  // A data block holds a limited amount, so only whole names go in it, and a shortened list says so.
  let room = MAX_DATA_CHARS;
  const listed = names.filter(name => (room -= name.length + 1) >= 0);
  const heading = listed.length === names.length ? `Every failing test (${names.length}):`
    : `Failing tests (only ${listed.length} of ${names.length} fit here; the rest are in the file below):`;
  return [
    ...(names.length ? [heading, dataBlock('failing_tests', listed.join('\n'))] : []),
    `The whole output is in \`${log.file}\`. Read it before you change anything. On another computer that path does not exist: read \`${REMOTE_CHECK_LOG_PATH}\` in your planning folder instead. If it is not there, that computer's Harness worker is too old to be sent it: work from what is in this message.`,
    ...(tests ? [`${mac ? `Those tests ran on ${tests.label}, and the files that need a Mac ran on ${mac.label}` : `Those tests failed on ${tests.label}`}. To have Harness run spec files again where they failed, against your work, add \`rerun_specs\` to your report: a list of 1 to 20 spec file paths relative to the project, for example ["src/main/example.spec.ts"]. Harness runs them before checking your work and sends you the whole output if any fail.${mac?.host === null ? ` Leave out the files that ran on ${mac.label}: they cannot be run again there on their own.` : ''}`] : []),
  ].join('\n');
}
