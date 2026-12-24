import { writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as git from '../workspace/git/git-exec';
import * as processes from './plan-queue-process';
import { runPostMergeGate } from './plan-queue-landing';

const lint = 'npm run lint';
const tests = 'npm run test:quiet';
const cwd = process.cwd();
const remote = () => ({ kind: 'there', nodeName: 'test' } as const);

afterEach(() => { vi.restoreAllMocks(); });

describe('where checks run after merging', () => {
  it('holds the landing before starting a paused check', async () => {
    const execute = vi.spyOn(processes, 'runInProcessGroup');
    const result = await runPostMergeGate([lint], cwd, undefined, () => ({ kind: 'wait', reason: 'Paused' }));
    expect(result).toMatchObject({ ok: false, command: lint, notRun: 'Paused' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('keeps a local check here, then rechecks admission before the next command', async () => {
    const execute = vi.spyOn(processes, 'runInProcessGroup').mockResolvedValue({ exitCode: 0, output: '' });
    const result = await runPostMergeGate([lint, tests], cwd, undefined, () =>
      execute.mock.calls.length ? { kind: 'wait', reason: 'Paused' } : { kind: 'here' });
    expect(result).toMatchObject({ ok: false, command: tests, notRun: 'Paused' });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]![2].env['AIO_REMOTE_CHECKS']).toBe('off');
  });

  it('uses trusted commands in order and stops at a real failure on the chosen computer', async () => {
    vi.spyOn(git, 'gitExec').mockResolvedValue('a'.repeat(40));
    const execute = vi.spyOn(processes, 'runInProcessGroup').mockImplementation(async (program, args, options) => {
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
    const result = await runPostMergeGate([lint, tests, lint], cwd, undefined, remote);
    expect(result).toMatchObject({ ok: false, command: tests, output: expect.stringContaining('failed') });
    expect(result.ok || result.notRun).toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('never runs a missing batch on this Mac', async () => {
    vi.spyOn(git, 'gitExec').mockResolvedValue('a'.repeat(40));
    const execute = vi.spyOn(processes, 'runInProcessGroup').mockResolvedValue({ exitCode: 0, output: '' });
    const result = await runPostMergeGate([lint, tests], cwd, undefined, remote);
    expect(result).toMatchObject({ ok: false, command: lint, notRun: expect.any(String) });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]![0]).toBe('node');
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
