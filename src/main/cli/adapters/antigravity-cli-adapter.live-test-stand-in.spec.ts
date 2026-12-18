import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ standIn: null as string | null | Error }));

vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../app/live-test-context', () => ({
  resolveLiveTestAntigravityStandIn: () => {
    if (mocks.standIn instanceof Error) throw mocks.standIn;
    return mocks.standIn;
  },
}));

import { AntigravityCliAdapter } from './antigravity-cli-adapter';

describe('AntigravityCliAdapter live-test stand-in', () => {
  beforeEach(() => { mocks.standIn = null; });

  it('spawns the bare agy command when no stand-in is installed', () => {
    expect(new AntigravityCliAdapter().getConfig().command).toBe('agy');
  });

  it('spawns the owned stand-in when the live-test profile has one', () => {
    mocks.standIn = '/tmp/aio-lt-x/live-test-overrides/agy';
    expect(new AntigravityCliAdapter().getConfig().command).toBe('/tmp/aio-lt-x/live-test-overrides/agy');
  });

  it('surfaces an unsafe stand-in instead of falling back to the real agy', () => {
    mocks.standIn = new Error('unsafe stand-in');
    expect(() => new AntigravityCliAdapter()).toThrow('unsafe stand-in');
  });
});
