import { execFile, execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { extractVerifyFailureKeys, failedTestNames } from '../src/main/orchestration/verify-failure-keys';
import { checkLogNote, MAX_CHECK_LOG_CHARS } from '../src/main/plan-queue/plan-queue-check-log';
import { testRunNamedIn } from '../src/main/plan-queue/plan-queue-gate-receipts';

interface QuietRunnerExports {
  candidateBaseUrls?: () => string[];
  describeProgress?: (logText: string) => string;
  compileMainIfMissing?: (root: string, run: (file: string, args: string[], options: { cwd: string }) => void) => void;
}

function loadQuietRunner(appData: string): QuietRunnerExports {
  const scriptPath = join(__dirname, 'run-tests-quiet.js');
  const source = readFileSync(scriptPath, 'utf8').replace(
    /\nmain\(\)\.catch\([\s\S]*$/,
    '\nmodule.exports = { candidateBaseUrls, describeProgress, compileMainIfMissing };\n',
  );
  const module = { exports: {} as QuietRunnerExports };
  const processForTest = {
    ...process,
    argv: ['node', scriptPath],
    env: { ...process.env, APPDATA: appData, AIO_AUX_LLM_URL: undefined },
  };
  vm.runInNewContext(source, {
    AbortController,
    URL,
    __dirname,
    __filename: scriptPath,
    clearTimeout,
    console,
    fetch,
    module,
    process: processForTest,
    require: createRequire(scriptPath),
    setTimeout,
  });
  return module.exports;
}

function loadCandidateBaseUrls(appData: string): () => string[] {
  const { candidateBaseUrls } = loadQuietRunner(appData);
  if (!candidateBaseUrls) throw new Error('candidateBaseUrls was not loaded from run-tests-quiet.js');
  return candidateBaseUrls;
}

describe('run-tests-quiet compiled build before a full run', () => {
  const load = () => {
    const { compileMainIfMissing } = loadQuietRunner(mkdtempSync(join(tmpdir(), 'quiet-compile-')));
    if (!compileMainIfMissing) throw new Error('compileMainIfMissing was not loaded from run-tests-quiet.js');
    return compileMainIfMissing;
  };

  it('compiles when a fresh folder has no dist/main', () => {
    const root = mkdtempSync(join(tmpdir(), 'quiet-fresh-'));
    const steps: string[] = [];
    load()(root, (_file, args, options) => {
      steps.push(`${args.join(' ')} in ${options.cwd}`);
      mkdirSync(join(root, 'dist', 'main'), { recursive: true });
    });
    expect(steps).toEqual([`scripts/compile-main.js in ${root}`]);
  });

  it('leaves an existing dist/main alone', () => {
    const root = mkdtempSync(join(tmpdir(), 'quiet-built-'));
    mkdirSync(join(root, 'dist', 'main'), { recursive: true });
    const steps: string[][] = [];
    load()(root, (_file, args) => steps.push(args));
    expect(steps).toEqual([]);
  });

  it('compiles again when another build was stopped while copying straight after this one', () => {
    const root = mkdtempSync(join(tmpdir(), 'quiet-overlap-'));
    const mark = join(root, 'dist', 'sync-unfinished');
    let compiles = 0;
    load()(root, () => {
      mkdirSync(join(root, 'dist', 'main'), { recursive: true });
      if (++compiles === 1) writeFileSync(mark, '');
      else rmSync(mark);
    });
    expect(compiles).toBe(2);
  });

  it('stops rather than testing a build that never finishes', () => {
    const root = mkdtempSync(join(tmpdir(), 'quiet-never-'));
    mkdirSync(join(root, 'dist', 'main'), { recursive: true });
    writeFileSync(join(root, 'dist', 'sync-unfinished'), '');
    expect(() => load()(root, () => undefined)).toThrow(/still unfinished after 3 compiles/);
  });

  it('stops with the compiler output when the compile fails', () => {
    const root = mkdtempSync(join(tmpdir(), 'quiet-broken-'));
    expect(() => load()(root, () => {
      throw Object.assign(new Error('Command failed'), { stdout: 'src/a.ts(1,1): error TS1005', stderr: '' });
    })).toThrow(/could not compile dist\/main:\nsrc\/a\.ts\(1,1\): error TS1005/);
  });

  it('compiles again after a layout that failed part way, although dist/main is there', () => {
    const root = mkdtempSync(join(tmpdir(), 'quiet-half-built-'));
    const assets = join(root, 'src', 'main', 'doc-review', 'assets');
    for (const dir of [assets, join(root, 'scripts'), join(root, 'node_modules', 'typescript', 'bin'), join(root, 'node_modules', 'tsx', 'dist')]) {
      mkdirSync(dir, { recursive: true });
    }
    for (const script of ['compile-main.js', 'sync-dist.js']) copyFileSync(join(__dirname, script), join(root, 'scripts', script));
    writeFileSync(join(root, 'node_modules', 'typescript', 'bin', 'tsc'), `
      const main = process.argv[process.argv.indexOf('--outDir') + 1] + '/src/main';
      require('node:fs').mkdirSync(main, { recursive: true });
      require('node:fs').writeFileSync(main + '/index.js', '');
    `);
    writeFileSync(join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs'), '');
    const compile = load();

    // An empty asset folder makes the real layout step fail its last check, after it has made dist/main.
    expect(() => compile(root, execFileSync)).toThrow(/doc-review assets missing or empty/);
    expect(existsSync(join(root, 'dist', 'main'))).toBe(true);

    writeFileSync(join(assets, 'template.html'), 'template');
    compile(root, execFileSync);
    expect(readFileSync(join(root, 'dist', 'main', 'doc-review', 'assets', 'template.html'), 'utf8')).toBe('template');

    // The finished build is then left alone.
    const steps: string[][] = [];
    compile(root, (_file, args) => steps.push(args));
    expect(steps).toEqual([]);
  });
});

describe('run-tests-quiet progress line', () => {
  const describeProgress = (text: string): string => {
    const { describeProgress: describe } = loadQuietRunner(mkdtempSync(join(tmpdir(), 'quiet-progress-')));
    if (!describe) throw new Error('describeProgress was not loaded from run-tests-quiet.js');
    return describe(text);
  };

  it('counts finished files in a real coloured log, which a raw pattern never matched', () => {
    const line = (mark: string, file: string) => ` \u001b[32m${mark}\u001b[39m \u001b[30m\u001b[45m main \u001b[49m\u001b[39m ${file} \u001b[2m(5 tests)\u001b[22m\u001b[32m 6\u001b[2mms\u001b[22m\u001b[39m`;
    expect(describeProgress([
      '\u001b[90mstdout\u001b[2m | src/a.spec.ts\u001b[2m > \u001b[22mtest',
      line('✓', 'src/a.spec.ts'),
      line('❯', 'src/b.spec.ts'),
      '   \u001b[32m✓\u001b[39m a single test inside a file',
    ].join('\n'))).toBe('2 test file(s) done');
  });

  it('reports the worker count the run was given', () => {
    expect(describeProgress('[test pool] 1 test worker(s); 16.7 of 18 cores busy at the start\n ✓ |main| src/a.spec.ts (1 test) 4ms'))
      .toBe('1 test file(s) done, 1 test worker(s)');
  });

  it('still reports a run that has not finished a file', () => {
    expect(describeProgress('[test pool] 8 test worker(s); 2.0 of 18 cores busy at the start\n')).toBe('0 test file(s) done, 8 test worker(s)');
  });
});

describe('run-tests-quiet after builds that overlapped', () => {
  it('reuses the good build when the other could not bundle its preload', () => {
    const root = mkdtempSync(join(tmpdir(), 'quiet-overlap-preload-'));
    for (const dir of ['scripts', 'node_modules/typescript/bin', 'node_modules/tsx/dist']) mkdirSync(join(root, dir), { recursive: true });
    for (const script of ['compile-main.js', 'sync-dist.js']) copyFileSync(join(__dirname, script), join(root, 'scripts', script));
    // As TypeScript does, this leaves a preload the window cannot load until the bundler replaces it. A second build runs
    // from start to finish while the first one compiles, so whatever the first does to dist afterwards would show.
    writeFileSync(join(root, 'node_modules/typescript/bin/tsc'), `
      const fs = require('node:fs');
      const out = process.argv[process.argv.indexOf('--outDir') + 1] + '/src/';
      for (const dir of ['main', 'preload']) fs.mkdirSync(out + dir, { recursive: true });
      fs.writeFileSync(out + 'main/index.js', '');
      fs.writeFileSync(out + 'preload/preload.js', 'not bundled');
      if (!process.env.SECOND_BUILD) {
        require('node:child_process').execFileSync(process.execPath, ['scripts/compile-main.js'], { env: { ...process.env, SECOND_BUILD: '1' } });
      }
    `);
    writeFileSync(join(root, 'node_modules/tsx/dist/cli.mjs'), `
      import { writeFileSync } from 'node:fs';
      if (!process.env.SECOND_BUILD) throw new Error('the first build could not bundle');
      writeFileSync(process.argv[3], 'bundled');
    `);
    const { compileMainIfMissing } = loadQuietRunner(root);
    if (!compileMainIfMissing) throw new Error('compileMainIfMissing was not loaded from run-tests-quiet.js');

    expect(() => compileMainIfMissing(root, execFileSync)).toThrow(/the first build could not bundle/);
    expect(readFileSync(join(root, 'dist/preload/preload.js'), 'utf8')).toBe('bundled');
    const steps: string[][] = [];
    compileMainIfMissing(root, (_file, args) => steps.push(args));
    expect(steps).toEqual([]);
  });
});

describe('run-tests-quiet local-model endpoint routing', () => {
  it('does not fall back to localhost when the app setting disables Mac Ollama', () => {
    const appData = mkdtempSync(join(tmpdir(), 'aio-test-summary-'));
    const harnessDir = join(appData, 'harness');
    mkdirSync(harnessDir);
    writeFileSync(
      join(harnessDir, 'settings.json'),
      JSON.stringify({
        auxiliaryLlmEndpointsJson: '[]',
        auxiliaryLlmUseLocalhostOllama: false,
      }),
    );

    expect(loadCandidateBaseUrls(appData)()).toEqual([]);
  });
});

describe('run-tests-quiet failure list', () => {
  const failures = Array.from({ length: 25 }, (_, index) => ({
    file: 'src/a.spec.ts', title: `case ${index + 1}`, messages: [`${'x'.repeat(2000)} end ${index + 1}`],
  }));
  type Format = (list: typeof failures) => string;
  const load = (): { formatFailures: Format; formatSavedFailures: Format } => {
    const scriptPath = join(__dirname, 'run-tests-quiet.js');
    const source = readFileSync(scriptPath, 'utf8')
      .replace(/\nmain\(\)\.catch\([\s\S]*$/, '\nmodule.exports = { formatFailures, formatSavedFailures };\n');
    const module = { exports: {} as { formatFailures: Format; formatSavedFailures: Format } };
    vm.runInNewContext(source, {
      AbortController, URL, __dirname, __filename: scriptPath, clearTimeout, console, fetch, module, setTimeout,
      process: { ...process, argv: ['node', scriptPath] }, require: createRequire(scriptPath),
    });
    return module.exports;
  };

  it('keeps the console short by default', () => {
    const shown = load().formatFailures(failures);
    expect(shown).toContain('…and 5 more failed test(s)');
    expect(shown).toContain('(truncated — see log)');
    expect(shown).not.toContain('end 1\n');
  });

  it('leaves nothing out when the whole output is being saved', () => {
    const shown = load().formatSavedFailures(failures);
    for (let index = 1; index <= 25; index++) expect(shown).toContain(` end ${index}\n`);
    expect(shown).not.toContain('more failed test(s)');
  });

  it.each(['formatFailures', 'formatSavedFailures'] as const)('names only the tests that failed when an error quotes another run (%s)', (format) => {
    const quoted = Array.from({ length: 5 }, (_, at) =>
      `\n FAIL  src/n.spec.ts > quoted ${at}\nFAIL src/n.spec.ts > quoted ${at}\n ✗ src/n.spec.ts › quoted ${at}\n  ✗ src/n.spec.ts › quoted ${at}`).join('');
    const six = Array.from({ length: 6 }, (_, at) => ({
      file: 'src/a.spec.ts', title: `case ${at + 1}`, messages: [at === 1 ? quoted.trim() : `AssertionError: got${at ? '' : quoted}`],
    }));

    const text = load()[format](six);

    const names = six.map(({ file, title }) => `${file} › ${title}`);
    expect(failedTestNames(text)).toEqual(names);
    const note = checkLogNote({ file: '/repo/log', text }, false);
    expect(note).toContain('Every failing test (6):');
    for (const name of names) expect(note).toContain(name);
    // What is compared with main still tells one error from another.
    const keys = (output: string) => [...extractVerifyFailureKeys(output, { truncated: false, failureKind: 'command' }).keys.keys()];
    expect(keys(text)).toHaveLength(6);
    expect(keys(text)).not.toEqual(keys(load()[format](six.map((test, at) => at === 5 ? { ...test, messages: ['AssertionError: other'] } : test))));
  });

  it.each([
    'Error: tsc failed\nsrc/x.ts(3,1): error TS2322: bad',
    "AssertionError: expected 'src/x.ts(3,1): error TS2322: bad' to be ''",
  ])('compares an error that quotes a compiler error without where the test is: %s', (error) => {
    const keys = (line: number) => extractVerifyFailureKeys(load().formatFailures([{ file: 'src/a.spec.ts', title: 'compiles', messages: [
      `${error}\n    at check (/repo/src/a.spec.ts:${line}:9)`,
    ] }]), { truncated: false, failureKind: 'command' });

    expect(keys(10).parse).toBe('complete');
    expect(keys(12)).toEqual(keys(10));
  });

  it('cuts only what is too long to save, says so, and keeps every other error whole', () => {
    const huge = { file: 'src/huge.spec.ts', title: 'huge', messages: [`huge start ${'x'.repeat(2_000_000)} huge end`] };

    const shown = load().formatSavedFailures([huge, ...failures]);

    expect(shown.length).toBeLessThan(MAX_CHECK_LOG_CHARS);
    expect(shown).toContain('huge start');
    expect(shown).not.toContain('huge end');
    expect(shown.split('too long to keep')).toHaveLength(2);
    for (let index = 1; index <= 25; index++) expect(shown).toContain(` end ${index}\n`);
  });

  it('stays within what is saved with thousands of failures, names first, and counts what it left out', () => {
    const many = (count: number, title: string) => Array.from({ length: count }, (_, at) => ({
      file: 'src/shared-setup.spec.ts', title: `${title} ${at + 1}`, messages: [`setup broke ${'x'.repeat(500)}`],
    }));

    const named = load().formatSavedFailures(many(9000, 'a case with a title of an ordinary length'));
    expect(named.length).toBeLessThan(MAX_CHECK_LOG_CHARS);
    expect(failedTestNames(named)).toHaveLength(9000);
    expect(named).toContain('9000 error(s) are left out');

    const unnamed = load().formatSavedFailures(many(9000, 't'.repeat(200)));
    expect(unnamed.length).toBeLessThan(MAX_CHECK_LOG_CHARS);
    expect(failedTestNames(unnamed).length + Number(/…and (\d+) more failed test/.exec(unnamed)?.[1])).toBe(9000);
  });
});

type QuietReport = {
  numFailedTests: number;
  numPassedTests?: number;
  numTotalTests: number;
};

type ClassifyRun = (
  report: QuietReport | null,
  exitCode: number,
  logText: string,
) => 'pass' | 'real_failures' | 'worker_rpc_timeout_after_pass' | 'crash';

/** Loads exported helpers without executing `main()`. */
function loadQuietRunnerExports(): {
  formatVerdictLine: (report: QuietReport | null, exitCode: number) => string;
  classifyRun: ClassifyRun;
} {
  const scriptPath = join(__dirname, 'run-tests-quiet.js');
  const source = readFileSync(scriptPath, 'utf8').replace(
    /\nmain\(\)\.catch\([\s\S]*$/,
    '\nmodule.exports = { formatVerdictLine, classifyRun };\n',
  );
  const module = { exports: {} as Record<string, unknown> };
  vm.runInNewContext(source, {
    AbortController,
    URL,
    __dirname,
    __filename: scriptPath,
    clearTimeout,
    console,
    fetch,
    module,
    process: { ...process, argv: ['node', scriptPath] },
    require: createRequire(scriptPath),
    setTimeout,
  });
  const formatVerdictLine = module.exports['formatVerdictLine'];
  const classifyRun = module.exports['classifyRun'];
  if (typeof formatVerdictLine !== 'function' || typeof classifyRun !== 'function') {
    throw new Error('run-tests-quiet helpers were not loaded');
  }
  return {
    formatVerdictLine: formatVerdictLine as ReturnType<typeof loadQuietRunnerExports>['formatVerdictLine'],
    classifyRun: classifyRun as ClassifyRun,
  };
}

function loadFormatVerdictLine(): (
  report: QuietReport | null,
  exitCode: number,
) => string {
  return loadQuietRunnerExports().formatVerdictLine;
}

describe('run-tests-quiet failure verdict', () => {
  // 2026-08-30: a full run with 2 failures was read as a pass. The failure
  // summary is printed FIRST, above pages of stack traces, while the success
  // summary is the LAST line — so any truncated read (`| tail -3`, a CI log
  // excerpt, a pasted snippet) showed a stack trace then `full log: ...` and
  // looked green. The verdict is now repeated last on the failure path too.
  it('states the failure count and the exit code it will use', () => {
    const line = loadFormatVerdictLine()({ numFailedTests: 2, numTotalTests: 19706 }, 0);
    expect(line).toContain('FAILED');
    expect(line).toContain('2 of 19706');
    // vitest exited 0 despite failures; the wrapper floors it to 1.
    expect(line).toContain('exit 1');
  });

  it('reports vitest\'s own non-zero code when it had one', () => {
    expect(loadFormatVerdictLine()({ numFailedTests: 1, numTotalTests: 10 }, 137)).toContain('exit 137');
  });

  it('is explicit when there is no usable report, rather than implying a pass', () => {
    const line = loadFormatVerdictLine()(null, 1);
    expect(line).toContain('FAILED');
    expect(line).toContain('no usable JSON report');
  });

  it('does not call a present zero-failure report "no usable JSON report"', () => {
    const line = loadFormatVerdictLine()(
      { numFailedTests: 0, numPassedTests: 5604, numTotalTests: 5605 },
      1,
    );
    expect(line).toContain('FAILED');
    expect(line).toContain('5604 passed');
    expect(line).toContain('unhandled runner error');
    expect(line).not.toContain('no usable JSON report');
  });
});

describe('run-tests-quiet worker RPC timeout classification', () => {
  const passedReport: QuietReport = {
    numFailedTests: 0,
    numPassedTests: 5604,
    numTotalTests: 5605,
  };
  const flakeLog = [
    'Vitest caught 1 unhandled error during the test run.',
    'Error: [vitest-worker]: Timeout calling "onTaskUpdate"',
    ' Test Files  508 passed (508)',
    '      Tests  5604 passed | 1 skipped (5605)',
    '     Errors  1 error',
  ].join('\n');

  it('treats an all-pass shard with a single onTaskUpdate ACK timeout as that flake', () => {
    const { classifyRun } = loadQuietRunnerExports();
    expect(classifyRun(passedReport, 1, flakeLog)).toBe('worker_rpc_timeout_after_pass');
  });

  it('classifies the same flake when the CI log still has ANSI color codes', () => {
    const { classifyRun } = loadQuietRunnerExports();
    const ansiLog = [
      '\u001B[31m\u001B[1mVitest caught 1 unhandled error during the test run.',
      '\u001B[31m\u001B[1mError\u001B[22m: [vitest-worker]: Timeout calling "onTaskUpdate"\u001B[39m',
      '\u001B[2m Test Files \u001B[22m \u001B[1m\u001B[32m508 passed\u001B[39m\u001B[22m\u001B[90m (508)\u001B[39m',
      '\u001B[2m      Tests \u001B[22m \u001B[1m\u001B[32m5604 passed\u001B[39m\u001B[22m\u001B[2m | \u001B[22m\u001B[33m1 skipped\u001B[39m\u001B[90m (5605)\u001B[39m',
    ].join('\n');
    expect(classifyRun(passedReport, 1, ansiLog)).toBe('worker_rpc_timeout_after_pass');
  });

  it('still classifies a real failed test when the same timeout is also in the log', () => {
    const { classifyRun } = loadQuietRunnerExports();
    expect(
      classifyRun({ numFailedTests: 2, numPassedTests: 10, numTotalTests: 12 }, 1, flakeLog),
    ).toBe('real_failures');
  });

  it('does not treat a missing report or extra unhandled errors as the flake', () => {
    const { classifyRun } = loadQuietRunnerExports();
    expect(classifyRun(null, 1, flakeLog)).toBe('crash');
    expect(
      classifyRun(
        passedReport,
        1,
        flakeLog.replace('caught 1 unhandled error', 'caught 2 unhandled errors'),
      ),
    ).toBe('crash');
  });

  it('does not treat a timeout as the flake when the Vitest summary lists failures', () => {
    const { classifyRun } = loadQuietRunnerExports();
    const failedSummary = flakeLog
      .replace('Test Files  508 passed (508)', 'Test Files  1 failed | 507 passed (508)')
      .replace('Tests  5604 passed | 1 skipped (5605)', 'Tests  2 failed | 5602 passed (5604)');
    expect(classifyRun(passedReport, 1, failedSummary)).toBe('crash');
  });
});

describe('run-tests-quiet naming the test computer', () => {
  const printed = (showAll: string | undefined, machine: unknown): string => {
    const scriptPath = join(__dirname, 'run-tests-quiet.js');
    const source = readFileSync(scriptPath, 'utf8')
      .replace(/\nmain\(\)\.catch\([\s\S]*$/, '\nmodule.exports = { logTestMachine };\n');
    const module = { exports: {} as { logTestMachine(machine: unknown, passed: boolean): void } };
    let output = '';
    vm.runInNewContext(source, {
      AbortController, URL, __dirname, __filename: scriptPath, clearTimeout, console, fetch, module, setTimeout,
      process: {
        ...process, argv: ['node', scriptPath], env: { ...process.env, AIO_TEST_ALL_FAILURES: showAll },
        stdout: { write: (text: string) => { output += text; } },
      },
      require: createRequire(scriptPath),
    });
    module.exports.logTestMachine(machine, false);
    return output;
  };
  const machine = { host: 'windows-pc', label: 'the Windows PC', sshConfig: '/private/config' };

  it('writes, for Harness\'s checks only, the line Harness reads back', () => {
    expect(testRunNamedIn(printed('1', machine))).toEqual({ host: 'windows-pc', label: 'the Windows PC', passed: false });
    expect(printed(undefined, machine)).toBe('');
    expect(printed('1', undefined)).toBe('');
  });
});

describe('run-tests-quiet saving what failed outside the tests', () => {
  // The real Vitest: what it reports of a group, a file and a stray error is what is being tested.
  const hooks = `
    import { afterAll, beforeAll, chai, describe, expect, it } from 'vitest';
    import { AssertionError } from 'node:assert';
    const quoted = title => ['got', ' RUN  v5.1.0 /quoted', '', '⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯⎯', '',
      ' FAIL  src/hooks.spec.ts > ' + title, 'Error: quoted', '', '⎯⎯⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯⎯⎯', ''].join('\\n');
    if (process.env.WITH_FAILED_TEST) it('plain failure\\nin two lines', () => { throw new Error(quoted('archived by a test'), { cause: new Error('why the test failed') }); });
    if (process.env.WITH_FAILED_TEST) it('compares', () => { expect({ kept: 1, wrong: 'got this' }).toEqual({ kept: 1, wrong: 'wanted this' }); });
    const login = { password: 'placeholder', status: 418 };
    if (process.env.WITH_FAILED_TEST) describe.each([[login]])('group %j', () => {
      it.each([[login]])('json %j', () => { throw new Error('refused'); });
      it.each([[login]])('object %o', () => { throw new Error('refused'); });
      it.each([[login.password]])('text password: %s', () => { throw new Error('refused'); });
    });
    it('sound', async () => {
      setTimeout(() => { void Promise.reject(new Error('nobody caught this')); }, 0);
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    describe('quoting hook', () => {
      beforeAll(() => { throw new Error(quoted('archived by a hook') + 'y'.repeat(700000) + '\\nthe end of the long error'); });
      it('never runs', () => {});
    });
    describe('outer', () => {
      describe('inner', () => {
        beforeAll(() => { throw new Error('first cause'); });
        afterAll(() => { throw new Error('second cause', { cause: new Error('what led to it') }); });
        it('never runs', () => {});
      });
    });
    describe('coloured', () => {
      // Too long to keep with its colour codes, and not without them.
      beforeAll(() => { throw new Error('\\u001b[31mx\\u001b[39m'.repeat(100000) + '\\nthe end of the coloured error'); });
      it('never runs', () => {});
    });
    describe('empty group', () => {});
    describe('details', () => {
      beforeAll(() => { throw new TypeError('fetch failed', { cause: new AggregateError([Object.assign(new Error('connect refused'), { port: 59999 })]) }); });
      it('never runs', () => {});
    });
    describe.each([
      { type: 'about:blank', name: 'HttpError', status: 503, ok: false },
      { name: 'NamedError', code: 'E_NAMED', message: 'has a name' },
      new Error('outer', { cause: { type: 'cause-type', code: 3 } }),
      Object.assign(new Error('invalid'), { errors: { email: 'required' } }),
      Object.assign(new Error('build'), { errors: [{ message: 'bad syntax', line: 4242 }] }),
      { message: { detail: 'not text' }, status: 500 },
      Object.assign(new Error('before'), { name: 'RenamedError', message: 'changed later' }),
      new DOMException('stopped', 'AbortError'),
      Object.assign(new AssertionError({ actual: 'left side', expected: 'right side', operator: 'strictEqual' }), { attempt: 7171 }),
      Object.assign(new chai.AssertionError('from chai'), { attempt: 7272, code: 'E_MINE' }),
      Object.assign(new Error('refused'), { response: { status: 418, request: { headers: { authorization: 'Bearer placeholder', cookie: ['placeholder'] } } } }),
    ])('thrown', (thrown) => {
      beforeAll(() => { throw thrown; });
      it('never runs', () => {});
    });
  `;

  it.each([
    ['beside a failed test', '1', '✗ 5 of 22 tests failed'],
    ['with no failed test', '', '✗ test run failed (exit 1): it failed outside its tests.'],
  ])('names the groups and files, and prints all of their errors, %s', async (_when, withFailedTest, heading) => {
    const project = mkdtempSync(join(tmpdir(), 'quiet-outside-'));
    try {
      mkdirSync(join(project, 'scripts'));
      mkdirSync(join(project, 'src'));
      cpSync(join(__dirname, 'run-tests-quiet.js'), join(project, 'scripts', 'run-tests-quiet.js'));
      cpSync(join(__dirname, 'remote-checks'), join(project, 'scripts', 'remote-checks'), { recursive: true });
      symlinkSync(join(__dirname, '..', 'node_modules'), join(project, 'node_modules'));
      writeFileSync(join(project, 'package.json'), '{}');
      writeFileSync(join(project, 'src/hooks.spec.ts'), hooks);
      writeFileSync(join(project, 'src/load.spec.ts'), "import './gone';\n");
      writeFileSync(join(project, 'src/json.spec.ts'), "import './broken.json';\n");
      writeFileSync(join(project, 'src/broken.json'), '{ "a": 1, }');
      writeFileSync(join(project, 'src/file-hook.spec.ts'), "import { beforeAll, it } from 'vitest';\nbeforeAll(() => { throw 'a thrown string'; });\nit('never runs', () => {});\n");
      const env = { ...process.env, NODE_OPTIONS: '', AIO_REMOTE_CHECKS_DIR: join(project, 'no-config'), AIO_TEST_ALL_FAILURES: '1', AIO_TEST_SUMMARY: '0', WITH_FAILED_TEST: withFailedTest };
      for (const name of ['AIO_QUEUE_CHECK_NODE', 'AIO_TEST_ON_MACHINE', 'AIO_TEST_OUT_SUFFIX', 'GITHUB_ACTIONS']) delete (env as NodeJS.ProcessEnv)[name];

      const output = await new Promise<string>((resolve) => execFile(process.execPath,
        [join(project, 'scripts', 'run-tests-quiet.js'), 'src'], { cwd: project, env, maxBuffer: 8 * 1024 * 1024 }, (_error, stdout) => resolve(stdout)));

      expect(output).toContain(heading);
      expect(failedTestNames(output).sort()).toEqual([
        'src/file-hook.spec.ts › (failed outside its tests)',
        'src/hooks.spec.ts › coloured',
        ...(withFailedTest ? ['src/hooks.spec.ts › compares'] : []),
        'src/hooks.spec.ts › details',
        'src/hooks.spec.ts › empty group',
        ...(withFailedTest ? [
          'src/hooks.spec.ts › group {"password":"[hidden]","status":418} json {"password":"[hidden]","status":418}',
          'src/hooks.spec.ts › group {"password":"[hidden]","status":418} object { password: \'[hidden]\', status: 418 }',
          'src/hooks.spec.ts › group {"password":"[hidden]","status":418} text password: [hidden]',
        ] : []),
        'src/hooks.spec.ts › outer inner',
        ...(withFailedTest ? ['src/hooks.spec.ts › plain failure in two lines'] : []),
        'src/hooks.spec.ts › quoting hook',
        'src/hooks.spec.ts › thrown',
        'src/json.spec.ts › (failed outside its tests)',
        'src/load.spec.ts › (failed outside its tests)',
      ]);
      const list = output.slice(output.indexOf('===== End of the test log ====='));
      for (const error of ['a thrown string', 'the end of the long error', 'the end of the coloured error', 'Error: first cause', 'Error: second cause', 'Caused by: Error: what led to it',
        'No test found in suite empty group', "Cannot find module './gone'", 'Unhandled Rejection in ', 'Error: nobody caught this',
        'Caused by: AggregateError', 'One of its errors: Error: connect refused', 'port: 59999',
        "type: 'about:blank'", 'HttpError', 'status: 503', 'ok: false', 'NamedError: has a name', "code: 'E_NAMED'", "type: 'cause-type'", "email: 'required'",
        'One of its errors: bad syntax', 'line: 4242', "detail: 'not text'", 'RenamedError: changed later', 'AbortError: stopped', '{ attempt: 7171 }', "{ attempt: 7272, code: 'E_MINE' }", "plugin: 'builtin:vite-json'",
        ...(withFailedTest ? ['Caused by: Error: why the test failed', 'wanted this', 'got this'] : [])]) expect(list).toContain(error);
      // Neither the list nor the test log above it has the credentials of a request, or those in a test's name.
      for (const kept of ['status: 418', "authorization: '[hidden]'", "cookie: [ '[hidden]' ]"]) expect(list).toContain(kept);
      expect(output).not.toContain('placeholder');
      // Nor do the files the run leaves behind.
      const left = readdirSync(join(project, '_scratch')).filter(name => name.startsWith('test-'));
      expect(left).toHaveLength(2);
      for (const name of left) expect(readFileSync(join(project, '_scratch', name), 'utf8')).not.toContain('placeholder');
      // What Vitest puts on every error is not part of any.
      for (const noise of ['too long to keep', 'Function<', 'INDEX_SIZE_ERR', 'Caused by: Caused by', 'VITEST_', 'generatedMessage', 'ERR_ASSERTION\'', 'operator:', '{ ok: false }']) expect(list).not.toContain(noise);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('run-tests-quiet writing a long report to a pipe', () => {
  // Each entry is the source of a test's error messages. A message of short lines doubles once indented.
  it.each([
    ['one long line', "['x'.repeat(90000) + ' first error ' + at, 'second error ' + at]", ['first error', 'second error']],
    ['many short lines', "['first error ' + at + '\\n' + 'xxx\\n'.repeat(22500)]", ['first error']],
    // 660,090 characters in all, which fits, so none of it may be cut.
    ['110,015 characters', "['first error ' + at + '\\n' + 'x'.repeat(109985) + '\\nend of error ' + at]", ['first error', 'end of error']],
    // One takes most of the room, and the short ones leave it theirs.
    ['very different lengths', "['first error ' + at + ' ' + 'x'.repeat(at ? 100 : 800000) + '\\nend of error ' + at]", ['first error', 'end of error']],
  ])('prints six very long failures of %s within what is saved, and the verdict before it exits', async (_shape, messages, printed) => {
    const project = mkdtempSync(join(tmpdir(), 'quiet-pipe-'));
    try {
      mkdirSync(join(project, 'scripts'));
      cpSync(join(__dirname, 'run-tests-quiet.js'), join(project, 'scripts', 'run-tests-quiet.js'));
      cpSync(join(__dirname, 'remote-checks'), join(project, 'scripts', 'remote-checks'), { recursive: true });
      // A stand-in Vitest that only writes its report, with far more text than a pipe holds at once.
      const vitest = join(project, 'node_modules', 'vitest');
      mkdirSync(vitest, { recursive: true });
      writeFileSync(join(vitest, 'package.json'), JSON.stringify({ name: 'vitest', bin: { vitest: 'vitest.js' } }));
      writeFileSync(join(vitest, 'vitest.js'), `
        const out = process.argv.find(arg => arg.startsWith('--outputFile.json=')).slice('--outputFile.json='.length);
        const assertionResults = Array.from({ length: 6 }, (_, at) => ({ status: 'failed', fullName: 'case ' + at + '\\n FAIL src/title.spec.ts > second line',
          failureMessages: ${messages} }));
        require('fs').writeFileSync(out, JSON.stringify({ numTotalTests: 6, numPassedTests: 0, numFailedTests: 6,
          testResults: [{ name: __dirname + '/../../src/a.spec.ts', assertionResults }] }));
        process.exit(1);
      `);
      const env = { ...process.env, AIO_REMOTE_CHECKS_DIR: join(project, 'no-config'), AIO_TEST_ALL_FAILURES: '1', AIO_TEST_SUMMARY: '0' };
      for (const name of ['AIO_QUEUE_CHECK_NODE', 'AIO_TEST_ON_MACHINE', 'AIO_TEST_OUT_SUFFIX', 'GITHUB_ACTIONS']) delete (env as NodeJS.ProcessEnv)[name];

      const output = await new Promise<string>((resolve) => execFile(process.execPath,
        [join(project, 'scripts', 'run-tests-quiet.js'), 'src/a.spec.ts'],
        { env, maxBuffer: 4 * 1024 * 1024 }, (_error, stdout) => resolve(stdout)));

      // A saved check log keeps only the end of a run, so the whole report has to fit.
      expect(output.length).toBeLessThan(MAX_CHECK_LOG_CHARS);
      expect(failedTestNames(output)).toHaveLength(6);
      for (let at = 0; at < 6; at++) {
        for (const error of printed) expect(output).toContain(`${error} ${at}`);
      }
      expect(output).not.toContain('too long to keep');
      expect(output.trimEnd().split('\n').at(-1)).toBe('✗ FAILED — 6 of 6 tests failed (exit 1).');
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});

describe('run-tests-quiet when Vitest stops without a report', () => {
  it.each([
    ['all of the log when it is being saved', '1', true],
    ['the end of the log otherwise', undefined, false],
  ])('shows %s', async (_what, saving, whole) => {
    const project = mkdtempSync(join(tmpdir(), 'quiet-crash-'));
    try {
      mkdirSync(join(project, 'scripts'));
      cpSync(join(__dirname, 'run-tests-quiet.js'), join(project, 'scripts', 'run-tests-quiet.js'));
      cpSync(join(__dirname, 'remote-checks'), join(project, 'scripts', 'remote-checks'), { recursive: true });
      const vitest = join(project, 'node_modules', 'vitest');
      mkdirSync(vitest, { recursive: true });
      writeFileSync(join(vitest, 'package.json'), JSON.stringify({ name: 'vitest', bin: { vitest: 'vitest.js' } }));
      writeFileSync(join(vitest, 'vitest.js'), "for (let at = 1; at <= 5000; at++) console.log('log line ' + at + '.');\nprocess.exitCode = 1;\n");
      const env: NodeJS.ProcessEnv = { ...process.env, AIO_REMOTE_CHECKS_DIR: join(project, 'no-config'), AIO_TEST_SUMMARY: '0' };
      for (const name of ['AIO_QUEUE_CHECK_NODE', 'AIO_TEST_ON_MACHINE', 'AIO_TEST_OUT_SUFFIX', 'GITHUB_ACTIONS', 'AIO_TEST_ALL_FAILURES']) delete env[name];
      if (saving) env['AIO_TEST_ALL_FAILURES'] = saving;

      const output = await new Promise<string>((resolve) => execFile(process.execPath,
        [join(project, 'scripts', 'run-tests-quiet.js'), 'src/a.spec.ts'], { env }, (_error, stdout) => resolve(stdout)));

      expect(output).toContain('produced no JSON report');
      expect(output.includes('log line 1.\n')).toBe(whole);
      expect(output).toContain('log line 5000.\n');
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});
