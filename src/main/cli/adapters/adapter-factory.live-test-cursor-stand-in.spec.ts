import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ standIn: null as string | null | Error }));

vi.mock('../../app/live-test-context', async importOriginal => ({
  ...(await importOriginal<typeof import('../../app/live-test-context')>()),
  resolveLiveTestCursorStandIn: () => {
    if (mocks.standIn instanceof Error) throw mocks.standIn;
    return mocks.standIn;
  },
}));

import { createCursorAdapter } from './adapter-factory';

describe('createCursorAdapter live-test stand-in', () => {
  beforeEach(() => { mocks.standIn = null; });

  it('spawns the bare cursor-agent command when no stand-in is installed', () => {
    const config = createCursorAdapter({ workingDirectory: '/tmp' }).getConfig();
    expect(config.command).toBe('cursor-agent');
  });

  it('spawns the owned stand-in, with the same arguments, when the live-test profile has one', () => {
    const bare = createCursorAdapter({ workingDirectory: '/tmp', model: 'composer-2.5' }).getConfig();
    mocks.standIn = '/tmp/aio-lt-x/live-test-overrides/cursor-agent';
    const owned = createCursorAdapter({ workingDirectory: '/tmp', model: 'composer-2.5' }).getConfig();
    expect(owned.command).toBe('/tmp/aio-lt-x/live-test-overrides/cursor-agent');
    expect(owned.args).toEqual(bare.args);
    expect(owned.args).toContain('acp');
  });

  it('surfaces an unsafe stand-in instead of falling back to the real cursor-agent', () => {
    mocks.standIn = new Error('unsafe stand-in');
    expect(() => createCursorAdapter({ workingDirectory: '/tmp' })).toThrow('unsafe stand-in');
  });
});
