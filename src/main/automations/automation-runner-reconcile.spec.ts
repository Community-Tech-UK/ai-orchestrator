import { describe, expect, it } from 'vitest';
import type { Instance, OutputMessage } from '../../shared/types/instance.types';
import { ACCOUNT_RULES_REFUSED_PREFIX } from '../../shared/copy/automation-failure-copy';
import { failedInstanceReason } from './automation-runner-reconcile';

const SENTENCE = 'No enabled Claude account is left for this session outside your never-use list. Remove one from that list on the Plan Queue page, or enable an account.';

function instanceWith(...outputBuffer: OutputMessage[]): Instance {
  return { outputBuffer } as unknown as Instance;
}

function startNotice(metadata: Record<string, unknown>): OutputMessage {
  return { id: 'm1', timestamp: 1, type: 'error', content: 'This session could not start.', metadata: { source: 'session-start-failed', ...metadata } };
}

describe('failedInstanceReason', () => {
  it('names the account rules and is not retried when they refused every account', () => {
    const notice = startNotice({ accountRouteFailure: 'automation-disallowed', errorPresentation: { rawDetail: SENTENCE } });

    expect(failedInstanceReason(instanceWith(notice), 'error'))
      .toEqual({ reason: `${ACCOUNT_RULES_REFUSED_PREFIX}${SENTENCE}`, options: { retryable: false } });
  });

  it('keeps the generic reason, and retrying, for any other start failure', () => {
    const notice = startNotice({ errorPresentation: { rawDetail: 'spawn claude ENOENT' } });

    expect(failedInstanceReason(instanceWith(notice), 'error')).toEqual({ reason: 'Instance entered error' });
    expect(failedInstanceReason(instanceWith(), 'failed')).toEqual({ reason: 'Instance entered failed' });
    expect(failedInstanceReason(undefined, 'error')).toEqual({ reason: 'Instance entered error' });
  });

  it('ignores a refusal code on a transient routing failure', () => {
    const notice = startNotice({ accountRouteFailure: 'all-profiles-parked', errorPresentation: { rawDetail: 'All parked' } });

    expect(failedInstanceReason(instanceWith(notice), 'error')).toEqual({ reason: 'Instance entered error' });
  });
});
