/**
 * Vitest's JSON report, with what that leaves out: the groups and files that failed outside their tests, such as by a hook
 * that threw, the errors nothing caught, and all but the stack of a test's error. A run whose whole output Harness saves
 * uses it (AIO_TEST_ALL_FAILURES=1). The same errors in the printed log cannot be told from another run's that one quotes.
 *
 * It adds `failedGroups` to each file's result, a list of `{ titles, messages }` where the file itself has no titles, and
 * `unhandledErrors`, a list of texts, to the report.
 *
 * Credentials are hidden before any of it is written, since a run on another computer sends its report back. So a file's own
 * `message` is left empty, and so is each test's `meta`: neither is read.
 *
 * run-remote.js sends this file and redact-output.js to a test machine, and the installed app has no Vitest beside it, so
 * it needs nothing but that, Node and the Vitest of the project being tested.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { inspect, stripVTControlCharacters } from 'node:util';

const { JsonReporter } = createRequire(path.resolve('package.json'))('vitest/node');
const { redactOutput } = createRequire(import.meta.url)('./redact-output.js');

/** Harness keeps this much of all the failures together, without colour codes (saved-output.js), so no more of one error is any use. */
const ERROR_CHARS = 1_000_000;
/**
 * Past this a report nears the longest text Node can make, which would lose all of it. By then there are far too many
 * errors to keep, so each is cut to less than OVERFLOW_CHARS when they are saved, and says so there.
 */
let roomForWhole = 200_000_000;
const OVERFLOW_CHARS = 10_000;

/** What Vitest adds to an error for its own use, and the prototype's members, which it copies on to it. */
const NOT_ITS_OWN = new Set([
  'stacks', 'showDiff', 'diffOptions', 'runnerError', 'VITEST_TEST_NAME', 'VITEST_TEST_PATH', '__vitest_error_context__', '__vitest_test_syntax_error__',
  ...Object.getOwnPropertyNames(Object.prototype), 'toString', ...Object.keys(DOMException),
]);

/** What Vitest's and Node's assertions put on every error of theirs, which only repeats its message and diff. A test can add more. */
const OF_EVERY_ASSERTION = ['actual', 'expected', 'operator', 'generatedMessage', 'ok'];

/** Everything on the error that is not printed yet. Limited in depth and in items: one can hold a whole request. */
function detailsOf(error, shown) {
  const isRepeated = key => error.name === 'AssertionError' && (OF_EVERY_ASSERTION.includes(key) || (key === 'code' && error.code === 'ERR_ASSERTION'));
  const own = Object.getOwnPropertyNames(error).filter(key => !shown.has(key) && !NOT_ITS_OWN.has(key) && !isRepeated(key) && error[key] !== undefined);
  if (!own.length) return '';
  return inspect(Object.fromEntries(own.map(key => [key, error[key]])), { depth: 4, maxArrayLength: 1000, maxStringLength: ERROR_CHARS });
}

/**
 * What was thrown, then the errors in it and what caused it. `told` names fields the caller has printed. An error that
 * leads back to an earlier one would never end.
 */
function errorText(error, told = [], printed = new Set()) {
  if (error === null || typeof error !== 'object') return String(error);
  if (printed.has(error)) return '[an error already shown]';
  printed.add(error);
  const shown = new Set(told);
  const show = (key) => {
    if (typeof error[key] !== 'string') return '';
    shown.add(key);
    return error[key];
  };
  const stack = show('stack');
  // A real error's stack starts with both of these, unless they were changed later. Vitest's log reporter marks a cause's name.
  const heading = [show('name').replace(/^Caused by(?:: |$)/, ''), show('message')].filter(text => !stack.includes(text)).join(': ');
  const parts = [stack, heading, show('frame'), show('diff')];
  if (error.diff) for (const compared of ['actual', 'expected']) shown.add(compared);
  const inner = Array.isArray(error.errors) ? error.errors : [];
  if (inner.length) shown.add('errors');
  const caused = error.cause !== undefined && error.cause !== null;
  if (caused) shown.add('cause');
  parts.push(detailsOf(error, shown), ...inner.map(each => `One of its errors: ${errorText(each, [], printed)}`));
  if (caused) parts.push(`Caused by: ${errorText(error.cause, [], printed)}`);
  return parts.filter(Boolean).join('\n') || inspect(error);
}

/** Without credentials, and then no longer than it may be: a cut can take what a credential is known by. */
function limited(text) {
  const kept = redactOutput(stripVTControlCharacters(text)).slice(0, roomForWhole > 0 ? ERROR_CHARS : OVERFLOW_CHARS);
  roomForWhole -= kept.length;
  return kept;
}

/** A copy of a file, group or test in which each error is only a `stack`: the text to save. */
function toSave(task, suite) {
  const errors = task.result?.errors?.map(error => ({ stack: limited(errorText(error)), message: '' }));
  const name = redactOutput(stripVTControlCharacters(task.name));
  const copy = { ...task, suite: task.suite && suite, name, meta: {}, result: task.result && { ...task.result, errors } };
  if (task.tasks) copy.tasks = task.tasks.map(each => toSave(each, copy));
  return copy;
}

function failedGroups(suite, titles = []) {
  const messages = (suite.result?.errors ?? []).map(error => error.stack);
  return [
    ...(messages.length ? [{ titles, messages }] : []),
    ...suite.tasks.filter(task => task.type === 'suite').flatMap(group => failedGroups(group, [...titles, group.name])),
  ];
}

function unhandledText(error) {
  const from = [error.VITEST_TEST_PATH && ` in ${error.VITEST_TEST_PATH}`, error.VITEST_TEST_NAME && ` during "${error.VITEST_TEST_NAME}"`];
  return limited(`${error.type || 'Unhandled Error'}${from.filter(Boolean).join('')}\n${errorText(error, ['type'])}`);
}

export default class SavedReport extends JsonReporter {
  async onTestRunEnd(testModules, unhandledErrors) {
    const files = testModules.map(({ task }) => toSave(task));
    await super.onTestRunEnd(files.map(task => ({ task })));
    const file = path.resolve(this.ctx.config.root, this.ctx.config.outputFile.json);
    const report = JSON.parse(readFileSync(file, 'utf8'));
    for (const [at, task] of files.entries()) report.testResults[at].failedGroups = failedGroups(task);
    report.unhandledErrors = unhandledErrors.map(unhandledText);
    writeFileSync(file, JSON.stringify(report));
  }
}
