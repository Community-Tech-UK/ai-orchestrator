import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { gitExec, gitFailureReason } from './git-exec';

const failure = (run: Promise<string>) => run.then(() => { throw new Error('expected git to fail'); }, (error: unknown) => error);

describe('gitFailureReason', () => {
  it("gives git's own words on one line", async () => {
    const error = await failure(gitExec(['rev-parse', '--verify', 'refs/heads/no-such-branch'], process.cwd()));
    expect(gitFailureReason(error)).toBe('fatal: Needed a single revision');
  });

  it('says when git ran out of time', async () => {
    const error = await failure(gitExec(['-c', 'alias.wait=!sleep 5', 'wait'], tmpdir(), 100));
    expect(gitFailureReason(error)).toBe('git ran out of time');
  });

  it('falls back to the error when git never ran', () => {
    expect(gitFailureReason(new Error('spawn git ENOENT'))).toBe('spawn git ENOENT');
  });
});
