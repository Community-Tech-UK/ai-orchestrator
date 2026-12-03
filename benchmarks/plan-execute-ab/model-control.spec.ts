import { afterEach, describe, expect, it, vi } from 'vitest';
import * as exec from './exec';
import { ModelControl } from './model-control';
import type { CommandResult } from './types';

afterEach(() => vi.restoreAllMocks());

describe('model control command completion', () => {
  it.each([
    ['successful completion', 0, false, true],
    ['timeout followed by a clean exit', 0, true, false],
    ['failed completion', 2, false, false],
  ] as const)('reports %s correctly for loading and helper restoration', async (_label, exitCode, timedOut, ok) => {
    const control = new ModelControl({
      remoteArgv: ['fixture-command', '{cmd}'],
      loadCommands: { fixture: 'fixture-load-only' },
      unloadCommands: {},
      helperReloadCommand: 'fixture-helper-only',
    });
    for (const command of ['fixture-load-only', 'fixture-helper-only']) {
      const result: CommandResult = {
        command: ['fixture-command', command], exitCode, timedOut,
        stdout: 'fixture stdout', stderr: 'fixture stderr', durationMs: 1,
      };
      const run = vi.spyOn(exec, 'runCommand').mockResolvedValueOnce(result);
      const actual = command === 'fixture-load-only'
        ? await control.loadModel('fixture')
        : await control.reloadHelperModels();
      expect(actual.ok).toBe(ok);
      expect(actual.command).toBe(command);
      expect(actual.result).toBe(result);
      expect(run).toHaveBeenLastCalledWith(result.command, { timeoutMs: 120_000 });
      if (timedOut) expect(actual.error).toBe('timed out after 120000ms: fixture stderr');
      if (exitCode !== 0) expect(actual.error).toBe(`exit ${exitCode}: fixture stderr`);
      if (ok) expect(actual.error).toBeUndefined();
    }
  });
});
