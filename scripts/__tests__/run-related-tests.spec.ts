import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const runner = path.resolve('scripts/run-related-tests.mjs');
const fixtures: string[] = [];

function fixture(): string {
  const cwd = mkdtempSync(path.join(tmpdir(), 'aio-related-tests-'));
  fixtures.push(cwd);
  // No repository-wide discovery in this subprocess regression. Dependencies
  // resolve from the installed runner; the fixture config needs no imports.
  writeFileSync(path.join(cwd, 'vitest.config.mjs'), 'export default { test: { globals: true, environment: "node", maxWorkers: 1, minWorkers: 1 } };');
  writeFileSync(path.join(cwd, 'shared.js'), 'export const value = 42;');
  writeFileSync(path.join(cwd, 'other.js'), 'export const value = 7;');
  for (const [name, dependency] of [['first', 'shared'], ['second', 'shared'], ['unrelated', 'other']]) {
    writeFileSync(path.join(cwd, `${name}.test.js`), `
      import { appendFileSync } from 'node:fs';
      import { value } from './${dependency}.js';
      test('${name}', () => {
        expect(value).toBe(${dependency === 'shared' ? 42 : 7});
        appendFileSync('executed.txt', '${name}\\n');
      });
    `);
  }
  return cwd;
}

function run(cwd: string, input: string, args: string[] = []) {
  return spawnSync(process.execPath, [runner, ...args], {
    cwd,
    input,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, NODE_OPTIONS: '', AIO_TEST_MAX_FORKS: '1' },
  });
}

afterEach(() => {
  for (const cwd of fixtures.splice(0)) rmSync(cwd, { recursive: true, force: true });
});

describe('run-related-tests subprocess', () => {
  it('runs both dependants exactly once and excludes unrelated tests', () => {
    const cwd = fixture();
    const result = run(cwd, JSON.stringify(['shared.js', 'first.test.js', 'shared.js']));
    expect(result.error).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(readFileSync(path.join(cwd, 'executed.txt'), 'utf8').trim().split('\n').sort()).toEqual(['first', 'second']);
  }, 40_000);

  it('propagates a real failing related test', () => {
    const cwd = fixture();
    writeFileSync(path.join(cwd, 'shared.js'), 'export const value = 0;');
    const result = run(cwd, JSON.stringify(['shared.js']));
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).toContain('expected +0 to be 42');
  }, 40_000);

  it('writes its report with a reporter from outside the project, as a test machine does', () => {
    const cwd = fixture();
    symlinkSync(path.resolve('node_modules'), path.join(cwd, 'node_modules'));
    writeFileSync(path.join(cwd, 'first.test.js'), `
      import './shared.js';
      describe('group', () => { beforeAll(() => { throw new Error('hook broke'); }); test('never runs', () => {}); });
    `);
    const elsewhere = mkdtempSync(path.join(tmpdir(), 'aio-related-reporter-'));
    fixtures.push(elsewhere);
    const [report, reporter] = [path.join(elsewhere, 'results.json'), path.join(elsewhere, 'reporter.mjs')];
    copyFileSync(path.resolve('scripts/remote-checks/saved-report.mjs'), reporter);
    copyFileSync(path.resolve('scripts/remote-checks/redact-output.js'), path.join(elsewhere, 'redact-output.js'));

    const result = run(cwd, JSON.stringify(['shared.js']), [report, reporter]);

    expect(result.status, result.stdout + result.stderr).toBe(1);
    const saved = JSON.parse(readFileSync(report, 'utf8')) as { numTotalTests: number; testResults: { name: string; failedGroups: unknown[] }[]; unhandledErrors: string[] };
    expect(saved).toMatchObject({ numTotalTests: 2, unhandledErrors: [] });
    expect(saved.testResults.find(file => file.name.endsWith('first.test.js'))?.failedGroups)
      .toEqual([{ titles: ['group'], messages: [expect.stringContaining('hook broke')] }]);
    expect(saved.testResults.find(file => file.name.endsWith('second.test.js'))?.failedGroups).toEqual([]);
  }, 40_000);

  it('writes no credential into that report, wherever Vitest has it', () => {
    const cwd = fixture();
    symlinkSync(path.resolve('node_modules'), path.join(cwd, 'node_modules'));
    writeFileSync(path.join(cwd, 'first.test.js'), `
      import './shared.js';
      const refused = () => Object.assign(new Error('refused {"credentials": {\\n"pass": "placeholder"\\n}}'), {
        request: { headers: { authorization: 'Bearer placeholder', cookie: 'sid=placeholder' }, credentials: { otp: 7654321 } }, status: 418 });
      beforeAll(() => { throw refused(); });
      describe('group', () => { beforeAll(() => { throw refused(); }); test('never runs', () => {}); });
    `);
    writeFileSync(path.join(cwd, 'second.test.js'), `
      import './shared.js';
      const refused = Object.assign(new Error('refused'), { request: { headers: { authorization: 'Bearer placeholder' }, credentials: { otp: 7654321 } } });
      test('sends ghp_' + 'a1'.repeat(10), ({ task }) => {
        task.meta.password = 'placeholder';
        void Promise.reject(refused);
        throw refused;
      });
    `);
    const elsewhere = mkdtempSync(path.join(tmpdir(), 'aio-related-reporter-'));
    fixtures.push(elsewhere);
    const [report, reporter] = [path.join(elsewhere, 'results.json'), path.join(elsewhere, 'reporter.mjs')];
    copyFileSync(path.resolve('scripts/remote-checks/saved-report.mjs'), reporter);
    copyFileSync(path.resolve('scripts/remote-checks/redact-output.js'), path.join(elsewhere, 'redact-output.js'));

    const result = run(cwd, JSON.stringify(['shared.js']), [report, reporter]);

    expect(result.status, result.stdout + result.stderr).toBe(1);
    const text = readFileSync(report, 'utf8');
    expect(text).not.toMatch(/placeholder|7654321|a1a1/);
    const saved = JSON.parse(text) as { testResults: { name: string; failedGroups: { messages: string[] }[]; assertionResults: { fullName: string; ancestorTitles: string[]; failureMessages: string[] }[] }[]; unhandledErrors: string[] };
    const second = saved.testResults.find(file => file.name.endsWith('second.test.js'))!.assertionResults[0];
    expect(second).toMatchObject({ fullName: 'sends [hidden]', ancestorTitles: [] });
    const first = saved.testResults.find(file => file.name.endsWith('first.test.js'))!;
    for (const [message] of [second.failureMessages, saved.unhandledErrors, ...first.failedGroups.map(group => group.messages)]) {
      expect(message).toContain('refused');
      expect(message).toContain('otp: [hidden]');
    }
  }, 40_000);

  it('accepts an empty or unmatched selection without running unrelated tests', () => {
    const cwd = fixture();
    for (const files of [[], ['missing.js']]) {
      const result = run(cwd, JSON.stringify(files));
      expect(result.error).toBeUndefined();
      expect(result.status, result.stdout + result.stderr).toBe(0);
    }
    expect(() => readFileSync(path.join(cwd, 'executed.txt'))).toThrow();
  }, 40_000);

  it('rejects malformed or non-path input', () => {
    const cwd = fixture();
    for (const input of ['invalid json', '{}', '[42]', '[" "]']) {
      const result = run(cwd, input);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
    }
  }, 40_000);
});
