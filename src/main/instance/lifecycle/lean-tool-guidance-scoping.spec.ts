import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  quiet: vi.fn(),
  getRawDb: vi.fn(() => ({ raw: true })),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('../../automations/automation-browser-use', () => ({ automationBrowserQuiet: mocks.quiet }));
vi.mock('../../persistence/rlm-database', () => ({ getRLMDatabase: () => ({ getRawDb: mocks.getRawDb }) }));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: mocks.info, warn: mocks.warn, error: vi.fn(), debug: vi.fn() }),
}));

import {
  _resetLeanToolGuidanceScopingForTesting,
  isInstanceLeanToolGuidance,
  leaveOutToolGuidance,
  removeInstanceLeanToolGuidance,
  setInstanceLeanToolGuidance,
} from './lean-tool-guidance-scoping';

describe('lean tool guidance scoping', () => {
  beforeEach(() => {
    _resetLeanToolGuidanceScopingForTesting();
    mocks.quiet.mockReset().mockReturnValue(false);
    mocks.info.mockClear();
    mocks.warn.mockClear();
  });

  it('sets, reads, removes and resets the flag, writing one log line per set', () => {
    setInstanceLeanToolGuidance('a', 'queue-worker');
    expect(isInstanceLeanToolGuidance('a')).toBe(true);
    expect(isInstanceLeanToolGuidance('b')).toBe(false);
    expect(isInstanceLeanToolGuidance(undefined)).toBe(false);
    expect(mocks.info).toHaveBeenCalledTimes(1);
    expect(mocks.info).toHaveBeenCalledWith('Left out browser and desktop instructions', { instanceId: 'a', reason: 'queue-worker' });

    removeInstanceLeanToolGuidance('a');
    expect(isInstanceLeanToolGuidance('a')).toBe(false);

    setInstanceLeanToolGuidance('a', 'quiet-automation');
    setInstanceLeanToolGuidance('a', null);
    expect(isInstanceLeanToolGuidance('a')).toBe(false);
    expect(mocks.info).toHaveBeenCalledTimes(2);

    setInstanceLeanToolGuidance('c', 'quiet-automation');
    _resetLeanToolGuidanceScopingForTesting();
    expect(isInstanceLeanToolGuidance('c')).toBe(false);
  });

  describe('leaveOutToolGuidance', () => {
    it('leaves the text out for a queue worker unless the run is a live check', () => {
      expect(leaveOutToolGuidance({ planQueueRole: 'worker' })).toBe('queue-worker');
      expect(leaveOutToolGuidance({ planQueueRole: 'worker', planQueueLiveChecks: false })).toBe('queue-worker');
      expect(leaveOutToolGuidance({ planQueueRole: 'worker', planQueueLiveChecks: true })).toBeNull();
      expect(mocks.quiet).not.toHaveBeenCalled();
    });

    it('keeps the text for everything else', () => {
      expect(leaveOutToolGuidance(undefined)).toBeNull();
      expect(leaveOutToolGuidance({})).toBeNull();
      expect(leaveOutToolGuidance({ planQueueRole: 'verifier' })).toBeNull();
    });

    it('asks the job history for a scheduled job, excluding the run starting now', () => {
      mocks.quiet.mockReturnValue(true);
      expect(leaveOutToolGuidance({ automationId: 'auto-1', automationRunId: 'run-9' }, 1234)).toBe('quiet-automation');
      expect(mocks.quiet).toHaveBeenCalledWith({ raw: true }, 'auto-1', 'run-9', 1234);

      mocks.quiet.mockReturnValue(false);
      expect(leaveOutToolGuidance({ automationId: 'auto-1' })).toBeNull();
    });

    it('keeps the text, with a warning, when the job history cannot be read', () => {
      mocks.quiet.mockImplementation(() => { throw new Error('no database'); });
      expect(leaveOutToolGuidance({ automationId: 'auto-1' })).toBeNull();
      expect(mocks.warn).toHaveBeenCalledTimes(1);
    });
  });
});
