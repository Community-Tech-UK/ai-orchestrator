import { writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as git from '../workspace/git/git-exec';
import * as processes from './plan-queue-process';
import { runPostMergeGate } from './plan-queue-landing';

const lint = 'npm run lint';
const tests = 'npm run test:quiet';
const cwd = process.cwd();
const remote = () => ({ kind: 'there', nodeName: 'test' } as const);
const activity = () => ({ itemId: 'job', checking: new Map<string, string>(), confirmed: vi.fn() });

afterEach(() => { vi.restoreAllMocks(); });

describe('where checks run after merging', () => {
  it('holds the landing before starting a paused check', async () => {
    const execute = vi.spyOn(processes, 'runInProcessGroup');
    const result = await runPostMergeGate([lint], cwd, undefined, () => ({ kind: 'wait', reason: 'Paused' }));
    expect(result).toMatchObject({ ok: false, command: lint, notRun: 'Paused' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('keeps a local check here, then rechecks admission before the next command', async () => {
    const tracking = activity();
    const execute = vi.spyOn(processes, 'runInProcessGroup').mockImplementation(async () => {
      expect(tracking.checking.get('job')).toBe('');
      expect(tracking.confirmed).not.toHaveBeenCalled();
      return { exitCode: 0, output: '' };
    });
    const result = await runPostMergeGate([lint, tests], cwd, undefined, () =>
      execute.mock.calls.length ? { kind: 'wait', reason: 'Paused' } : { kind: 'here' }, tracking);
    expect(tracking.checking.size).toBe(0);
    expect(tracking.confirmed.mock.calls).toEqual([['']]);
    expect(result).toMatchObject({ ok: false, command: tests, notRun: 'Paused' });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]![2].env['AIO_REMOTE_CHECKS']).toBe('off');
  });

  it('uses trusted commands in order and stops at a real failure on the chosen computer', async () => {
    const tracking = activity();
    vi.spyOn(git, 'gitExec').mockResolvedValue('a'.repeat(40));
    const execute = vi.spyOn(processes, 'runInProcessGroup').mockImplementation(async (program, args, options) => {
      expect(tracking.checking.get('job')).toBe('test');
      expect(program).toBe('node');
      expect(options.env['AIO_QUEUE_CHECK_NODE']).toBe('test');
      expect(options.env['AIO_QUEUE_CHECK_TREE']).toMatch(/^[a-f0-9]{40,64}$/);
      if (args[0]!.endsWith('checks.js')) {
        expect(args.slice(4)).toEqual([lint]);
        writeFileSync(args[2]!, JSON.stringify({ ranOn: 'test Mac', ranOnNode: 'test',
          checks: [{ command: lint, durationMs: 3, exitCode: 0, output: 'ok' }] }));
        return { exitCode: 0, output: '' };
      }
      expect(args[0]).toMatch(/run-tests-quiet.js$/);
      return { exitCode: 1, output: 'failed\nAIO_QUEUE_RAN_ON_NODE="test"\nRan on test Mac in 1s.' };
    });
    const result = await runPostMergeGate([lint, tests, lint], cwd, undefined, remote, tracking);
    expect(tracking.checking.size).toBe(0);
    expect(tracking.confirmed.mock.calls).toEqual([['test'], ['test']]);
    expect(result).toMatchObject({ ok: false, command: tests, output: expect.stringContaining('failed') });
    expect(result.ok || result.notRun).toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('saves for the job exactly what the batch runner printed, with nothing repeated after it', async () => {
    vi.spyOn(git, 'gitExec').mockResolvedValue('a'.repeat(40));
    // The runner prints a check's output without its trailing blank lines, so the receipt's end of it differs.
    const printed = `✗ ${lint}: exit 1\ndiagnostic\n`;
    vi.spyOn(processes, 'runInProcessGroup').mockImplementation(async (_program, args) => {
      writeFileSync(args[2]!, JSON.stringify({ ranOn: 'test Mac', ranOnNode: 'test',
        checks: [{ command: lint, durationMs: 3, exitCode: 1, output: 'diagnostic\n\n' }] }));
      return { exitCode: 1, output: printed };
    });

    expect(await runPostMergeGate([lint], cwd, undefined, remote)).toMatchObject({ ok: false, fullOutput: printed });
  });

  it('hands over the report of a failed test whose message quotes the line that names the computer', async () => {
    vi.spyOn(git, 'gitExec').mockResolvedValue('a'.repeat(40));
    const printed = '  ✗ src/a.spec.ts › reads the marker\n    AIO_QUEUE_RAN_ON_NODE="test"\n\nAIO_QUEUE_RAN_ON_NODE="test"\nRan on test Mac in 1s.\n';
    vi.spyOn(processes, 'runInProcessGroup').mockResolvedValue({ exitCode: 1, output: printed });

    const result = await runPostMergeGate([tests], cwd, undefined, remote);
    expect(result).toMatchObject({ ok: false, command: tests, fullOutput: printed });
    expect(result.ok || result.notRun).toBeUndefined();
  });

  it('never runs a missing batch on this Mac', async () => {
    const tracking = activity();
    vi.spyOn(git, 'gitExec').mockResolvedValue('a'.repeat(40));
    const execute = vi.spyOn(processes, 'runInProcessGroup').mockResolvedValue({ exitCode: 0, output: '' });
    const result = await runPostMergeGate([lint, tests], cwd, undefined, remote, tracking);
    expect(tracking.checking.size).toBe(0);
    expect(tracking.confirmed).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, command: lint, notRun: expect.any(String) });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]![0]).toBe('node');
  });

  it('clears the assignment without claiming a cancelled command ran', async () => {
    const tracking = activity();
    vi.spyOn(git, 'gitExec').mockResolvedValue('a'.repeat(40));
    const controller = new AbortController();
    vi.spyOn(processes, 'runInProcessGroup').mockImplementation(async () => {
      expect(tracking.checking.get('job')).toBe('test');
      controller.abort();
      throw controller.signal.reason;
    });
    await expect(runPostMergeGate([lint], cwd, controller.signal, remote, tracking)).rejects.toMatchObject({ name: 'AbortError' });
    expect(tracking.checking.size).toBe(0);
    expect(tracking.confirmed).not.toHaveBeenCalled();
  });

  it('holds the landing if the computer changes between commands', async () => {
    vi.spyOn(git, 'gitExec').mockResolvedValue('a'.repeat(40));
    const execute = vi.spyOn(processes, 'runInProcessGroup').mockResolvedValue({
      exitCode: 0, output: '1 test passed\nAIO_QUEUE_RAN_ON_NODE="test"\nRan on test Mac in 1s.',
    });
    const result = await runPostMergeGate([tests, lint], cwd, undefined, () =>
      execute.mock.calls.length ? { kind: 'there', nodeName: 'other' } : remote());
    expect(result).toMatchObject({ ok: false, command: lint, notRun: 'The computer for these checks changed.' });
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
