import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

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
