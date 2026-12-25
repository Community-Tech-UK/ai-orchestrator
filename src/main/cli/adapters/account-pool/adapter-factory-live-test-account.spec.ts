/**
 * A stand-in pooled account a live-test copy made must never start the real Claude CLI, whatever the cached sign-in check
 * said when the session was routed to it.
 */

import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedAccountRoute } from '../../../../shared/types/provider-account.types';

/** `standIn` is what the next look finds; `looks` counts them, and `goneAfterFirstLook` removes it in between. */
const live = vi.hoisted(() => ({ standIn: null as string | null, looks: 0, goneAfterFirstLook: false }));
const stateRoot = { current: '' };

vi.mock('../../../app/live-test-context', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../app/live-test-context')>(),
  resolveLiveTestClaudeStandIn: () => {
    live.looks += 1;
    return live.goneAfterFirstLook && live.looks > 1 ? null : live.standIn;
  },
}));
vi.mock('../adapter-spawn-helpers', async (importOriginal) => ({
  ...await importOriginal<typeof import('../adapter-spawn-helpers')>(),
  getProviderStateRoot: () => stateRoot.current,
}));
vi.mock('../../../providers/account-pool/provider-account-store', () => ({
  isAccountPoolActive: () => true,
  getProviderAccountStore: () => ({ getPoolPolicy: () => ({ continuation: 'replay' }), listProfiles: () => [] }),
}));
const seedClaudeProfileHome = vi.hoisted(() => vi.fn());
vi.mock('../../../providers/account-pool/claude-profile-seed', () => ({ seedClaudeProfileHome }));
vi.mock('../../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { createClaudeAdapter, createCliAdapter } from '../adapter-factory';

const STAND_IN_ACCOUNT = 'livetest-stand-in--a1';
const STAND_IN_PATH = '/tmp/aio-lt-x/live-test-overrides/claude';

const route = (profileId: string): ResolvedAccountRoute => (
  { provider: 'claude', profileId, source: 'default', executionNodeId: 'local' }
);
const options = (profileId: string) => ({ workingDirectory: tmpdir(), accountRoute: route(profileId) });
const commandFor = (profileId: string) => createClaudeAdapter(options(profileId)).getConfig().command;

beforeEach(() => {
  stateRoot.current = mkdtempSync(join(tmpdir(), 'factory-lt-account-'));
  Object.assign(live, { standIn: null, looks: 0, goneAfterFirstLook: false });
  seedClaudeProfileHome.mockClear();
});
afterEach(() => {
  rmSync(stateRoot.current, { recursive: true, force: true });
});

describe('createClaudeAdapter for a live-test stand-in account', () => {
  it('starts only the stand-in while it is installed', () => {
    live.standIn = STAND_IN_PATH;
    expect(commandFor(STAND_IN_ACCOUNT)).toBe(STAND_IN_PATH);
  });

  it("never links this computer's own Claude settings, history or MCP servers into the stand-in's profile", () => {
    live.standIn = STAND_IN_PATH;
    const { env } = createClaudeAdapter(options(STAND_IN_ACCOUNT)).getConfig();
    expect(env?.['CLAUDE_CONFIG_DIR']).toContain(STAND_IN_ACCOUNT);
    expect(seedClaudeProfileHome).not.toHaveBeenCalled();
    expect(readdirSync(env?.['CLAUDE_CONFIG_DIR'] ?? '')).toEqual([]);
  });

  it('keeps the stand-in it checked when the file disappears while the adapter is being built', () => {
    live.standIn = STAND_IN_PATH;
    live.goneAfterFirstLook = true;
    expect(commandFor(STAND_IN_ACCOUNT)).toBe(STAND_IN_PATH);
  });

  it('refuses to start once the stand-in is gone', () => {
    expect(() => createClaudeAdapter(options(STAND_IN_ACCOUNT))).toThrow(/stand-in test account/);
  });

  it('refuses to start on another computer, where the stand-in is not used', () => {
    live.standIn = STAND_IN_PATH;
    expect(() => createCliAdapter('claude', options(STAND_IN_ACCOUNT), { type: 'remote', nodeId: 'worker-1' }))
      .toThrow(/stand-in test account/);
  });

  it('leaves the original sign-in and ordinary accounts alone', () => {
    expect(commandFor('legacy')).toBe('claude');
    expect(commandFor('real-pool-b')).toBe('claude');
    // An ordinary pooled account still gets the shared configuration.
    expect(seedClaudeProfileHome).toHaveBeenCalledTimes(1);
  });
});
