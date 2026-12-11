import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getSafeEnvForTrustedProcess } from '../env-filter';

/**
 * A disposable Windows worker (dev-app.js worker-start --remote-checks) points its jobs at its own test-machine config with
 * AIO_REMOTE_CHECKS_DIR. The agent a job runs gets the worker's environment through this filter, so the variable has to
 * survive it or `npm run test:quiet` in the job would read the PC user's real profile again.
 */
describe('env-filter: AIO_REMOTE_CHECKS_DIR reaches a worker job', () => {
  const original = process.env['AIO_REMOTE_CHECKS_DIR'];
  beforeEach(() => { process.env['AIO_REMOTE_CHECKS_DIR'] = 'C:\\Users\\someone\\AppData\\Local\\Temp\\aio-lt-winworker-4500\\remote-checks'; });
  afterEach(() => {
    if (original === undefined) delete process.env['AIO_REMOTE_CHECKS_DIR'];
    else process.env['AIO_REMOTE_CHECKS_DIR'] = original;
  });

  it('keeps the folder the worker was started with', () => {
    expect(getSafeEnvForTrustedProcess()['AIO_REMOTE_CHECKS_DIR']).toBe(process.env['AIO_REMOTE_CHECKS_DIR']);
  });
});
