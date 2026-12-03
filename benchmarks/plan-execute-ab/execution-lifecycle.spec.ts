import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it, vi } from 'vitest';
import { runCommand } from './exec';
import { executionSignal, registerOwnedProcess, withExecutionScope } from './execution-lifecycle';

describe('execution scope cleanup failure', () => {
  it.each(['next command', 'scope completion'])('rejects %s without treating failed owned cleanup as cancellation', async (phase) => {
    const dir = mkdtempSync(join(tmpdir(), 'plan-ex-ab-cleanup-'));
    const commandMarker = join(dir, 'next-command');
    const acceptedMarker = join(dir, 'accepted-result');
    const before = ['SIGINT', 'SIGTERM', 'exit'].map((event) => process.listenerCount(event));
    const restoreHelpers = vi.fn(async () => 130);
    try {
      const operation = withExecutionScope(async () => {
        const settled = registerOwnedProcess({ terminate: () => undefined, killNow: () => undefined });
        settled('fixture owned group cleanup failed');
        expect(executionSignal()?.aborted).toBe(false);
        if (phase === 'next command') {
          await runCommand([process.execPath, '-e', "require('fs').writeFileSync(process.argv[1], 'started')", commandMarker]);
        }
        return 0;
      }, restoreHelpers).then((result) => {
        writeFileSync(acceptedMarker, String(result));
        return result;
      });
      await expect(operation).rejects.toThrow('fixture owned group cleanup failed');
      expect(existsSync(commandMarker)).toBe(false);
      expect(existsSync(acceptedMarker)).toBe(false);
      expect(restoreHelpers).not.toHaveBeenCalled();
      expect(['SIGINT', 'SIGTERM', 'exit'].map((event) => process.listenerCount(event))).toEqual(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
