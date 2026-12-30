/** Machine-owned evidence, taken before a read-only checker sees the worktree. */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { gitExec } from '../workspace/git/git-exec';
import { buildCliEnv } from '../cli/cli-environment';
import { extractVerifyFailureKeys, failedTestNames } from '../orchestration/verify-failure-keys';
import { QUEUE_TEST_ENV, runInProcessGroup } from './plan-queue-process';
import { readUseThisMac, remoteChecksDir } from '../computers/test-machine-file';

export type GateEvidence = 'passed' | 'failed' | 'no-tests-found' | 'not-recognised';
export interface PlanQueueGateReceipt {
  command: string;
  head: string;
  testedTree: string;
  checkGroup?: { id: string; baseTip: string; memberItemIds: string[] };
  exitCode: number;
  durationMs: number;
  timedOut: boolean;
  /** Where a full test run happened, as the test runner reported it. Absent when it didn't say. */
  ranOn?: string;
  tail: string;
  classification: GateEvidence;
  baseline: 'new' | 'also-failing-on-base';
  failureKeyCounts: Record<string, number>;
  /** Named tests that failed, kept with the verdict so Queue health can spot one failing across unrelated jobs. */
  failingTests?: string[];
  /** Why no test machine could take the check. It did not run, so it says nothing about the code. */
  notRun?: string;
}
interface GateExecution { exitCode: number; output: string; timedOut?: boolean; durationMs?: number; ranOn?: string; notRun?: string }
type ExecuteGate = (command: string, cwd: string, signal?: AbortSignal, extraEnv?: Record<string, string>, args?: readonly string[]) => Promise<GateExecution>;
export interface GateInput {
  cwd: string; head: string; commands: readonly string[]; signal?: AbortSignal;
  scope?: string;
  documentKey?: string;
  onExecution?: () => void;
  /** First result proving that this batch ran on the assigned computer. Null means a forced local run. */
  onConfirmed?: (node: string | null) => void;
  baseSha?: string;
  withBaseline?: <T>(action: (cwd: string) => Promise<T>) => Promise<T>;
  extraEnv?: Record<string, string>;
  /** Results already wait on the assigned computer, so this has to run there too: wait for a place rather than give up. */
  belongsThere?: boolean;
}

/** As `scripts/run-tests-quiet.js` prints it: `Ran on the Mac in ...`. */
const MAC = 'the Mac';
const MAX_TAIL_CHARS = 2048;
const MAX_MACHINE_CHARS = 200;
const MAX_FAILING_TESTS = 20;
const MAX_TEST_NAME_CHARS = 300;
const STAY_ON_THE_MAC = { AIO_REMOTE_CHECKS: 'off' };
/** The exit code test runners and `checks.js` use when no test machine could take a run. It never means a failure. */
export const NOT_RUN_EXIT_CODE = 69;
/** How long a job waits for a test machine before its checks are tried again. */
export const NOT_RUN_RETRY_MS = 5 * 60_000;
/** How long the rest of a checklist waits for a place on the computer that ran the first part. */
const PLACE_WAIT_MS = 30 * 60_000;
const PLACE_RETRY_MS = 20_000;
/** As `scripts/remote-checks/run-remote.js` words them. */
const NO_PLACE = /had no free slot|could not be reached/;
const COMPUTER_FAULT = /was lost during the run|could not set up|could not store the snapshot|sent back no usable report|did not match the code sent/;
const WORK_FAULT = /the project changed before it could be checked|the snapshot (?:was refused|failed|could not be packed)|the run could not be sent|does not know one of these checks|did not confirm the check/;
/** As `scripts/run-tests-quiet.js` words it, before it chooses a computer: the project's own set-up check failed. */
const PREFLIGHT_FAILED = /^✗ Preflight failed: /m;
const NOT_RUN_FALLBACK_REASON = 'no test machine could take it';
/**
 * Checks `scripts/remote-checks/checks.js` runs as one batch, on the test machine when it can: one snapshot
 * for all of them. It has the same list. A worktree without that script runs each one as before.
 */
const BATCHED_CHECKS = new Set([
  'npx tsc --noEmit', 'npm run typecheck', 'npm run typecheck:spec', 'npm run lint', 'npm run check:ts-max-loc',
  'npm run check:ui-hints', 'npm run build:main', 'npm run build:worker-agent', 'npm run build:renderer',
]);
const CHECKS_SCRIPT = 'scripts/remote-checks/checks.js';
export const TEST_SCRIPT = 'scripts/run-tests-quiet.js';
const REDACT_SCRIPT = 'scripts/remote-checks/redact-output.js';
const FULL_TESTS = 'npm run test:quiet';
const PROJECT_SCRIPT = 'scripts/remote-checks/harness-remote-check.js';
const UNCONFIRMED = 'The chosen computer did not confirm the check.';
/**
 * Other projects' whole checklists that a test machine can run as one, by the folder under the home folder.
 * scripts/remote-checks/projects.js lists the project and remote-run.sh has its recipe. Any other checklist runs here.
 */
const PROJECT_CHECKLISTS = [
  { repository: 'work/lanternhq', commands: ['npm run install:all', 'npm run check'] },
] as const;

/**
 * What a check that did not run says: `no-place` when the computer was full or away, `fault` when it broke off, which
 * the job itself may have caused, and `work` when this job could not be sent anywhere. Null for a setting, which waits.
 */
export function notRunCause(notRun: string): 'no-place' | 'fault' | 'work' | null {
  return NO_PLACE.test(notRun) ? 'no-place' : COMPUTER_FAULT.test(notRun) ? 'fault' : WORK_FAULT.test(notRun) ? 'work' : null;
}

export function canRouteQueueChecks(commands: readonly string[]): boolean {
  return commands.length > 0 && commands.every(command => BATCHED_CHECKS.has(command) || command === FULL_TESTS);
}

export function isProjectChecklist(commands: readonly string[]): boolean {
  return PROJECT_CHECKLISTS.some(entry => entry.commands.length === commands.length
    && entry.commands.every((command, at) => command === commands[at]));
}

/** The folder counts too, by its real path: a copy with the same scripts is not the project the recipe was written for. */
export function hasProjectChecklist(root: string, commands: readonly string[], home = homedir()): boolean {
  try {
    return isProjectChecklist(commands)
      && PROJECT_CHECKLISTS.some(({ repository }) => realpathSync(join(home, repository)) === realpathSync(root));
  } catch {
    return false;
  }
}

function unavailable(reason: string): GateExecution {
  return { exitCode: NOT_RUN_EXIT_CODE, output: reason, notRun: reason };
}

/** The app's own copy of each runner, never the scripts of the branch under review. */
export function runnerPath(script: string): string {
  const bundled = process.resourcesPath && join(process.resourcesPath, script);
  return bundled && existsSync(bundled) ? bundled : join(__dirname, '../../..', script);
}

/**
 * What a command printed, without credentials: a failed test can print a whole request. For anything that is saved, given
 * to a worker or sent to another computer. The runners do the same before they shorten a report, so it is one script.
 */
export function redactOutput(output: string): string {
  const script = runnerPath(REDACT_SCRIPT);
  return (createRequire(script)(script) as { redactOutput(text: string): string }).redactOutput(stripVTControlCharacters(output));
}

/** Whether the folder's `npm run test:quiet` is Harness's own runner, which can be told which test computer to use. */
export function usesHarnessTests(cwd: string): boolean {
  try {
    const manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
    return manifest?.scripts?.['test:quiet'] === `node ${TEST_SCRIPT}`
      && !manifest.scripts['pretest:quiet'] && !manifest.scripts['posttest:quiet'];
  } catch {
    return false;
  }
}
const MACHINE_MISMATCH_NOTE = '\nThe comparison with main ran on a different machine, so this check did not finish.';
const BASE_TIMED_OUT_NOTE = '\nThe comparison with main ran out of time, so this check did not finish.';

/** `scripts/run-tests-quiet.js` prints this line for every run it routes. */
function ranOn(output: string): string | undefined {
  return [...stripVTControlCharacters(output).matchAll(/^\s*Ran on (.+?) in \d/gm)].at(-1)?.[1]?.slice(0, MAX_MACHINE_CHARS);
}

/**
 * The test computer that ran a command's tests. `host` identifies it: a label can be renamed or given to another.
 * `needsMac` has the files that ran on a Mac instead, whose `host` is null when it was this one.
 */
export interface TestMachineRun {
  host: string; label: string; passed: boolean;
  needsMac?: { host: string | null; label: string; files: string[] };
}

function isMacRun(value: unknown): value is NonNullable<TestMachineRun['needsMac']> {
  const run = value as Partial<NonNullable<TestMachineRun['needsMac']>> | null | undefined;
  return (run?.host === null || (typeof run?.host === 'string' && run.host !== '')) && typeof run.label === 'string'
    && Array.isArray(run.files) && run.files.every(file => typeof file === 'string');
}

/**
 * `scripts/run-tests-quiet.js` prints this line, for Harness's own checks, after tests ran on a test computer. A failure
 * message cannot imitate it: the runner marks every line of those.
 */
export function testRunNamedIn(output: string): TestMachineRun | undefined {
  const line = [...stripVTControlCharacters(output).matchAll(/^AIO_TEST_MACHINE=(\{.*\})\s*$/gm)].at(-1)?.[1];
  if (!line) return undefined;
  let run: Partial<TestMachineRun>;
  try { run = JSON.parse(line) as Partial<TestMachineRun>; } catch { return undefined; }
  const { host, label, passed, needsMac } = run;
  if (typeof host !== 'string' || !host || typeof label !== 'string' || typeof passed !== 'boolean') return undefined;
  return { host, label: label.slice(0, MAX_MACHINE_CHARS), passed,
    ...(isMacRun(needsMac) ? { needsMac: { ...needsMac, label: needsMac.label.slice(0, MAX_MACHINE_CHARS) } } : {}) };
}

/** The reason from the runner's `Not run: <reason>` line. */
export function notRunReason(output: string): string | undefined {
  const reason = [...stripVTControlCharacters(output).matchAll(/^\s*Not run: (.+?)\s*$/gm)].at(-1)?.[1];
  // Only our runners print this line; another command that exits 69 has simply failed.
  return reason?.slice(0, MAX_MACHINE_CHARS);
}

/** A checklist command that runs tests, so its output can say whether tests ran. */
export function isTestCommand(command: string): boolean {
  return /\b(?:test(?::[\w-]+)?|vitest|jest|pytest|mocha)\b/i.test(command);
}

export function classifyGateEvidence(command: string, exitCode: number, output: string): GateEvidence {
  const plain = stripVTControlCharacters(output);
  if (exitCode !== 0) return 'failed';
  if (/no test (?:files|suites|cases|tests)?\s*found|no tests (?:found|collected)/i.test(plain)) return 'no-tests-found';
  if (/\b0 tests? passed|\bTests\s*:?\s+0 passed|\b0 passing\b/i.test(plain)) return 'no-tests-found';
  const goPackages = plain.split(/\r?\n/).filter(line => /^\s*(?:ok|\?)\s+\S+/.test(line));
  if (goPackages.length && goPackages.every(line => /\[(?:no tests to run|no test files)\]\s*$/.test(line))) return 'no-tests-found';
  if (isTestCommand(command)) {
    return /\d+ tests? passed|Tests\s*:?\s+\d+ passed|\d+ passed.*(?:in|\[)|\b[1-9]\d* passing\b|^ok\s+\S+\s+(?:[\d.]+s|\(cached\))/im.test(plain) ? 'passed' : 'not-recognised';
  }
  return 'passed';
}

/**
 * Time one check may take. The full test suite needs about 7 minutes on a quiet machine and went past the old
 * 15 minutes whenever several workers and checkers shared it: in the first Plan Queue wave for this programme it
 * timed out in 4 of 5 jobs, whose work was otherwise sound.
 */
export const GATE_TIMEOUT_MS = 45 * 60_000;

const executeGate: ExecuteGate = (command, cwd, signal, extraEnv, args) => runInProcessGroup(command, args ?? [], {
  cwd, shell: !args, env: { ...buildCliEnv(), ...QUEUE_TEST_ENV, AIO_TEST_SUMMARY: '0', ...extraEnv }, timeoutMs: GATE_TIMEOUT_MS,
  // Retain enough for a diagnostic comparison; the persisted receipt has only a 2 KB tail.
  outputTail: 256_000, label: 'verification check', signal,
});

/** The pump reserves each job's check slot; unrelated gate sets run concurrently. */
export class PlanQueueGateRunner {
  private readonly cache = new Map<string, PlanQueueGateReceipt[]>();
  private readonly baseCache = new Map<string, PlanQueueGateReceipt[]>();
  private readonly pendingBases = new Map<string, { result: Promise<PlanQueueGateReceipt[]>; signal?: AbortSignal }>();
  constructor(
    private readonly execute: ExecuteGate = executeGate,
    private readonly readTree: (cwd: string) => string | Promise<string> = cwd => gitExec(['rev-parse', 'HEAD^{tree}'], cwd),
    private readonly useThisMac: () => boolean = readUseThisMac,
    private readonly pause: (signal?: AbortSignal) => Promise<unknown> = signal => delay(PLACE_RETRY_MS, undefined, { signal }),
    private readonly now: () => number = Date.now,
  ) {}

  cached(input: GateInput): PlanQueueGateReceipt[] | undefined {
    input.signal?.throwIfAborted();
    const cached = this.cache.get(this.key(input));
    return cached ? structuredClone(cached) : undefined;
  }

  forget(input: GateInput): void {
    this.cache.delete(this.key(input));
  }

  /** Resume asks for a fresh check: a replayed failure wouldn't show that the computer has since been fixed. */
  forgetCommit(head: string): void {
    for (const key of this.cache.keys()) if ((JSON.parse(key) as unknown[])[1] === head) this.cache.delete(key);
  }

  seed(input: GateInput, receipts: readonly PlanQueueGateReceipt[]): void {
    input.signal?.throwIfAborted();
    if (receipts.length !== input.commands.length || receipts.some((receipt, index) =>
      receipt.head !== input.head || receipt.command !== input.commands[index] || !receipt.testedTree)) {
      throw new Error('Gate receipts do not describe this member commit and checklist.');
    }
    if (this.cache.size >= 100) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(this.key(input), structuredClone(receipts).map(receipt => ({ ...receipt, failureKeyCounts: {} })));
  }

  /** Only the 80% option, which sets `documentKey`, wants a result from the computer it chose. Otherwise a pass counts wherever it ran. */
  private key(input: GateInput): string {
    const computer = input.documentKey === undefined ? [] : [input.extraEnv?.['AIO_QUEUE_CHECK_NODE'], input.extraEnv?.['AIO_REMOTE_CHECKS']];
    return JSON.stringify([input.cwd, input.head, input.baseSha, input.commands, input.documentKey, ...computer]);
  }

  async run(input: GateInput): Promise<PlanQueueGateReceipt[]> {
    const cached = this.cached(input);
    if (cached) return cached;
    const receipts = await this.compareWithBase(input, await this.executeCommands(input));
    // A timeout or a check that never ran says nothing about the code, so it must never answer for a later check.
    if (!receipts.some(receipt => receipt.timedOut || receipt.notRun)) this.seed(input, receipts);
    return receipts;
  }

  async executeCommands(input: GateInput): Promise<PlanQueueGateReceipt[]> {
    input.signal?.throwIfAborted();
    if (!input.commands.length) return [];
    const tree = this.readTree(input.cwd);
    const testedTree = typeof tree === 'string' ? tree : await tree;
    input.signal?.throwIfAborted();
    const receipts: PlanQueueGateReceipt[] = [];
    const batch = input.commands.filter(command => BATCHED_CHECKS.has(command));
    let batched: Map<string, GateExecution> | undefined;
    let announced = false;
    const announce = () => {
      if (!announced) input.onExecution?.();
      announced = true;
    };
    const assigned = input.extraEnv?.['AIO_QUEUE_CHECK_NODE'];
    let confirmed = false;
    const pending: GateExecution[] = [];
    const mixedLocal = input.extraEnv?.['AIO_REMOTE_CHECKS'] === 'off' && batch.length !== input.commands.length;
    if (assigned === undefined && !mixedLocal && batch.length && existsSync(join(input.cwd, CHECKS_SCRIPT))) {
      announce();
      batched = await this.executeBatch(batch, input);
      input.signal?.throwIfAborted();
    }
    for (const [index, command] of input.commands.entries()) {
      input.signal?.throwIfAborted();
      announce();
      const started = Date.now();
      let result: GateExecution;
      if (assigned !== undefined) {
        if (!pending.length) {
          pending.push(...await (index || input.belongsThere ? this.executeInPlace(input, index, assigned, testedTree)
            : this.executeAssigned(input, index, assigned, testedTree)));
        }
        result = pending.shift()!;
      } else {
        result = batched?.get(command) ?? await this.execute(command, input.cwd, input.signal, input.extraEnv);
      }
      input.signal?.throwIfAborted();
      const timedOut = result.timedOut === true;
      const notRun = !timedOut && (result.notRun ?? (result.exitCode === NOT_RUN_EXIT_CODE ? notRunReason(result.output) : undefined));
      const machine = result.ranOn?.slice(0, MAX_MACHINE_CHARS) ?? ranOn(result.output);
      if (!confirmed && !timedOut && !notRun && (assigned ? machine : input.extraEnv?.['AIO_REMOTE_CHECKS'] === 'off' && result.exitCode === 0)) {
        input.onConfirmed?.(assigned ?? null);
        confirmed = true;
      }
      const output = result.output.replaceAll(input.cwd, '');
      const shown = redactOutput(result.output);
      const tests = failedTestNames(shown.replaceAll(input.cwd, '')).slice(0, MAX_FAILING_TESTS).map(name => name.slice(0, MAX_TEST_NAME_CHARS));
      receipts.push({ command, head: input.head, testedTree, exitCode: timedOut ? 1 : result.exitCode, timedOut,
        ...(machine ? { ranOn: machine } : {}),
        durationMs: result.durationMs ?? Date.now() - started, tail: Buffer.from(shown).subarray(-2048).toString('utf8').replace(/^\uFFFD+/, ''),
        classification: timedOut ? 'failed' : classifyGateEvidence(command, result.exitCode, result.output), baseline: 'new',
        failureKeyCounts: Object.fromEntries(extractVerifyFailureKeys(output, {
          truncated: result.output.length >= 256_000, failureKind: 'command',
        }).keys), ...(tests.length ? { failingTests: tests } : {}), ...(notRun ? { notRun } : {}) });
      // The rest would wait behind the same computer, holding the checklist turn for nothing.
      if (timedOut || notRun) break;
    }
    return receipts;
  }

  /**
   * The rest of a checklist that has results on this computer. Giving up would lose them, and its turn keeps no other
   * checklist waiting while the computer is full. Each try has its own time limit. The script waits up to three minutes
   * for a place inside it, so the check itself keeps at least 42 of its 45.
   */
  private async executeInPlace(input: GateInput, index: number, node: string, tree: string): Promise<GateExecution[]> {
    const giveUpAt = this.now() + PLACE_WAIT_MS;
    for (;;) {
      const results = await this.executeAssigned(input, index, node, tree, { AIO_QUEUE_CHECK_WAIT: '1' });
      const notRun = results[0]?.notRun;
      if (!notRun || notRunCause(notRun) !== 'no-place' || this.now() >= giveUpAt) return results;
      await this.pause(input.signal);
    }
  }

  /** Batch only consecutive checks, so a test between two builds stays between them. */
  private async executeAssigned(input: GateInput, index: number, node: string, tree: string, wait: Record<string, string> = {}): Promise<GateExecution[]> {
    const project = isProjectChecklist(input.commands);
    if (!node.trim() || !project && !canRouteQueueChecks(input.commands)) return [unavailable('This checklist needs a different computer.')];
    const env = { AIO_REMOTE_CHECKS_DIR: remoteChecksDir(), ...input.extraEnv, ...wait, AIO_QUEUE_CHECK_TREE: tree };
    if (project) {
      const started = Date.now();
      const result = await this.executeOn(node, PROJECT_SCRIPT, input, env);
      if (result.timedOut || result.notRun) return [result];
      // One run does it all, and an install that fails there is reported as the computer not being able to set up.
      const install = { exitCode: 0, output: 'Installed as part of the next check.', durationMs: 0, ranOn: ranOn(result.output) };
      return [...input.commands.slice(1).map(() => install), { ...result, durationMs: Date.now() - started }];
    }
    if (input.commands[index] === FULL_TESTS) {
      if (!usesHarnessTests(input.cwd)) return [unavailable('This project uses a different test runner.')];
      return [await this.executeOn(node, TEST_SCRIPT, input, env)];
    }
    let end = index + 1;
    while (end < input.commands.length && BATCHED_CHECKS.has(input.commands[end]!)) end++;
    const commands = input.commands.slice(index, end);
    const jsonPath = join(tmpdir(), `aio-checks-${randomUUID()}.json`);
    try {
      const result = await this.execute('node', input.cwd, input.signal, env, [runnerPath(CHECKS_SCRIPT), '--json', jsonPath, '--', ...commands]);
      if (result.timedOut) return [result];
      const outcome = readBatchOutcome(jsonPath, commands);
      if (outcome && 'notRun' in outcome) return [unavailable(outcome.notRun)];
      if (!outcome?.ranOn || outcome.ranOnNode !== node) return [unavailable(UNCONFIRMED)];
      const firstFailure = outcome.checks.find(check => check.exitCode !== 0)?.exitCode ?? 0;
      if (result.exitCode !== (firstFailure === NOT_RUN_EXIT_CODE ? 1 : firstFailure)) return [unavailable(UNCONFIRMED)];
      return outcome.checks.map(check => ({ ...check, ranOn: outcome.ranOn! }));
    } finally {
      rmSync(jsonPath, { force: true });
    }
  }

  /** Runs one of the app's own runners, which has to name the computer it was sent to. */
  private async executeOn(node: string, script: string, input: GateInput, env: Record<string, string>): Promise<GateExecution> {
    const result = await this.execute('node', input.cwd, input.signal, env, [runnerPath(script)]);
    if (result.timedOut || result.exitCode !== 0 && PREFLIGHT_FAILED.test(result.output)) return result;
    const expected = `AIO_QUEUE_RAN_ON_NODE=${JSON.stringify(node)}`;
    // A failure's message can quote this line. The runner prints its own after everything the project printed.
    const named = [...result.output.matchAll(/^[ \t]*(AIO_QUEUE_RAN_ON_NODE=.*)$/gm)].at(-1);
    if (named?.[1] !== expected || !ranOn(result.output)) return unavailable(notRunReason(result.output) ?? UNCONFIRMED);
    // As long as before, so output that was cut off at the limit still counts as cut off.
    const end = named.index + named[0].length;
    return { ...result, output: result.output.slice(0, end - expected.length) + ' '.repeat(expected.length) + result.output.slice(end) };
  }

  /**
   * One trip for every batched check, each with its own result. A batch that ran out of time times out every
   * check in it. Undefined when the script left no usable answer, so each check then runs on its own.
   */
  private async executeBatch(commands: readonly string[], input: GateInput): Promise<Map<string, GateExecution> | undefined> {
    const jsonPath = join(tmpdir(), `aio-checks-${randomUUID()}.json`);
    // Every command comes from BATCHED_CHECKS, which holds no quote marks.
    const command = `node ${CHECKS_SCRIPT} --json '${jsonPath}' -- ${commands.map(check => `'${check}'`).join(' ')}`;
    try {
      const result = await this.execute(command, input.cwd, input.signal, input.extraEnv);
      if (result.timedOut) return new Map(commands.map(check => [check, { exitCode: 1, output: result.output, timedOut: true }]));
      const outcome = readBatchOutcome(jsonPath, commands);
      if (outcome && 'notRun' in outcome) return new Map(commands.map(check => [check,
        { exitCode: NOT_RUN_EXIT_CODE, output: result.output, notRun: outcome.notRun }]));
      const notRun = !outcome && result.exitCode === NOT_RUN_EXIT_CODE ? notRunReason(result.output) : undefined;
      if (notRun) return new Map(commands.map(check => [check, { exitCode: NOT_RUN_EXIT_CODE, output: result.output, notRun }]));
      if (!outcome) return undefined;
      return new Map(outcome.checks.map(check => [check.command, {
        exitCode: check.exitCode, output: check.output, durationMs: check.durationMs, ...(outcome.ranOn ? { ranOn: outcome.ranOn } : {}),
      }]));
    } finally {
      rmSync(jsonPath, { force: true });
    }
  }

  async compareWithBase(input: GateInput, raw: readonly PlanQueueGateReceipt[]): Promise<PlanQueueGateReceipt[]> {
    input.signal?.throwIfAborted();
    const receipts = structuredClone([...raw]);
    // A timeout can't be compared with the base, so only a real failure is worth a second run. A check that
    // never ran holds the job until a test machine is free, so a comparison would only wait for nothing.
    if (input.withBaseline && input.baseSha && !receipts.some(receipt => receipt.notRun)
      && receipts.some(receipt => receipt.classification === 'failed' && !receipt.timedOut)) {
      // Failures are matched by their message, which can differ between machines, so the run on main
      // has to happen where this one did. If this one fell back to the Mac, main must not go elsewhere.
      // With "use this Mac" off nothing falls back here, so main goes to a test machine like everything else.
      const assigned = input.extraEnv?.['AIO_QUEUE_CHECK_NODE'] !== undefined;
      const onlyOnMac = !assigned && receipts.some(receipt => receipt.classification === 'failed' && receipt.ranOn === MAC) && this.useThisMac();
      const base = await this.baseline(onlyOnMac ? { ...input, extraEnv: { ...input.extraEnv, ...STAY_ON_THE_MAC } } : input);
      const missing = assigned && base.find(entry => entry.notRun || entry.timedOut);
      for (const [index, receipt] of receipts.entries()) {
        if (missing && receipt.classification === 'failed') {
          // A time-out is counted, so a job whose comparison never finishes is set aside in the end.
          if (missing.notRun) receipt.notRun = missing.notRun;
          else { receipt.timedOut = true; receipt.tail = `${receipt.tail}${BASE_TIMED_OUT_NOTE}`.slice(-MAX_TAIL_CHARS); }
          continue;
        }
        const original = base[index];
        // Only when both sides say: a run that failed before the test runner chose a machine names none.
        if (receipt.classification === 'failed' && !receipt.timedOut && original?.ranOn && receipt.ranOn && original.ranOn !== receipt.ranOn) {
          // Marking this "new" would block the job on a difference between machines, not on its code.
          receipt.timedOut = true;
          receipt.tail = `${receipt.tail}${MACHINE_MISMATCH_NOTE}`.slice(-MAX_TAIL_CHARS);
          continue;
        }
        if (receipt.classification === 'failed' && !receipt.timedOut && original?.classification === 'failed' && !original.timedOut
          && Object.keys(receipt.failureKeyCounts).length > 0
          && Object.entries(receipt.failureKeyCounts).every(([failure, count]) => count <= (original.failureKeyCounts[failure] ?? 0))) {
          receipt.baseline = 'also-failing-on-base';
        }
      }
    }
    input.signal?.throwIfAborted();
    for (const receipt of receipts) receipt.failureKeyCounts = {};
    return receipts;
  }

  private async baseline(input: GateInput): Promise<PlanQueueGateReceipt[]> {
    input.signal?.throwIfAborted();
    const key = JSON.stringify([input.scope ?? input.cwd, input.baseSha, input.commands, input.extraEnv]);
    const cached = this.baseCache.get(key);
    if (cached) return cached;
    const pending = this.pendingBases.get(key);
    if (pending) {
      try { return await waitForBaseline(pending.result, input.signal); }
      catch (error) {
        input.signal?.throwIfAborted();
        // Another job owned that comparison and cancelled it. This job still needs evidence.
        if (pending.signal?.aborted) return this.baseline(input);
        throw error;
      }
    }
    const result = input.withBaseline!(cwd => this.executeCommands({
      cwd, head: input.baseSha!, commands: input.commands, signal: input.signal, extraEnv: input.extraEnv, belongsThere: true,
    }));
    this.pendingBases.set(key, { result, signal: input.signal });
    try {
      const base = await result;
      input.signal?.throwIfAborted();
      if (this.baseCache.size >= 20) this.baseCache.delete(this.baseCache.keys().next().value!);
      // A run on main free to go anywhere that fell back to the Mac is that moment's outage, not a
      // lasting answer: kept, it would mismatch every later job that ran on the PC.
      const fellBack = !input.extraEnv && base.some(receipt => receipt.ranOn === MAC);
      if (!fellBack && !base.some(receipt => receipt.timedOut || receipt.notRun)) this.baseCache.set(key, base);
      return base;
    } finally { this.pendingBases.delete(key); }
  }
}

/** `ranOn` is null when no test machine is set up: like a check run directly, it names no machine. */
interface BatchOutcome { ranOn: string | null; ranOnNode?: string; checks: { command: string; exitCode: number; durationMs: number; output: string }[] }

/** The script's answer, only if it covers exactly the checks asked for, in order, or says none of them ran. */
function readBatchOutcome(jsonPath: string, commands: readonly string[]): BatchOutcome | { notRun: string } | undefined {
  let outcome: Partial<BatchOutcome> & { notRun?: unknown; reason?: unknown };
  try {
    outcome = JSON.parse(readFileSync(jsonPath, 'utf8')) as typeof outcome;
  } catch {
    return undefined;
  }
  if (outcome?.notRun === true) {
    const reason = typeof outcome.reason === 'string' && outcome.reason.trim() ? outcome.reason.trim() : NOT_RUN_FALLBACK_REASON;
    return { notRun: reason.slice(0, MAX_MACHINE_CHARS) };
  }
  if (!outcome) return undefined;
  const checks = outcome.checks;
  const ranOn = outcome.ranOn ?? null;
  if ((ranOn !== null && typeof ranOn !== 'string') || !Array.isArray(checks) || checks.length !== commands.length) return undefined;
  const complete = checks.every((check, at) => check?.command === commands[at] && Number.isInteger(check.exitCode)
    && Number.isFinite(check.durationMs) && typeof check.output === 'string');
  return complete ? { ranOn, ranOnNode: outcome.ranOnNode, checks } : undefined;
}

/** Reuse only the identical base computation; unrelated gate sets never wait here. */
function waitForBaseline<T>(result: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return result;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const aborted = () => { signal.removeEventListener('abort', aborted); reject(signal.reason); };
    signal.addEventListener('abort', aborted, { once: true });
    void result.then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted));
  });
}

/** Why the checks could not run, when a check came back "not run". */
export function notRunReasonOf(receipts: readonly PlanQueueGateReceipt[]): string | undefined {
  return receipts.find(receipt => receipt.notRun)?.notRun;
}

/** True when every blocking check ran out of time, so the run says nothing about the code. */
export function onlyTimedOut(receipts: readonly PlanQueueGateReceipt[]): boolean {
  const red = blockingGateReceipts(receipts);
  return red.length > 0 && red.every(receipt => receipt.timedOut);
}

export function blockingGateReceipts(receipts: readonly PlanQueueGateReceipt[]): PlanQueueGateReceipt[] {
  return receipts.filter(receipt => receipt.baseline === 'new'
    && (receipt.timedOut || receipt.classification === 'failed' || receipt.classification === 'no-tests-found'));
}
