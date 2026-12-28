import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const python = process.platform !== 'win32' && spawnSync('python3', ['--version']).status === 0;

describe('freeze guard', () => {
  it.skipIf(!python)('passes its Python tests', () => {
    const run = spawnSync('python3', [join(process.cwd(), 'scripts/freeze-guard/freeze_guard_test.py')], { encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toMatch(/Ran \d+ tests/);
  });
});
