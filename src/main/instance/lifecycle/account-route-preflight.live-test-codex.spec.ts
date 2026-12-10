import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const liveTest = vi.hoisted(() => ({ on: false }));
vi.mock('../../app/live-test-context', () => ({
  isHarnessLiveTest: () => liveTest.on,
  harnessLiveTestDataPath: () => null,
}));
vi.mock('../../providers/account-pool/provider-account-routing-service', () => ({
  getProviderAccountRoutingService: () => {
    throw new Error('the injected routing service must be used');
  },
}));

import { attachAccountRoute } from './account-route-preflight';
import type { ProviderAccountRoutingService } from '../../providers/account-pool/provider-account-routing-service';
import { _resetLiveTestCodexStandInFoldersForTesting, claimLiveTestCodexStandInFolder } from '../../cli/adapters/live-test-codex-stand-in';

const FOLDER = '/tmp/aio-lt-route-spec/codex-stand-in-a';

describe('attachAccountRoute for a live-test Codex stand-in session', () => {
  const resolveRouteForSpawn = vi.fn(async () => ({
    ok: true as const,
    route: { provider: 'codex' as const, profileId: 'pro-a', source: 'explicit' as const, executionNodeId: 'local' },
  }));
  const service = { resolveRouteForSpawn } as unknown as ProviderAccountRoutingService;

  beforeEach(() => {
    resolveRouteForSpawn.mockClear();
    _resetLiveTestCodexStandInFoldersForTesting();
    liveTest.on = true;
    claimLiveTestCodexStandInFolder(FOLDER, 1);
  });
  afterEach(() => {
    liveTest.on = false;
    _resetLiveTestCodexStandInFoldersForTesting();
  });

  it('takes no real account for the claimed folder', async () => {
    const options = { workingDirectory: FOLDER };
    await expect(attachAccountRoute('codex', options, 'interactive', { routingService: service })).resolves.toBe(options);
    expect(resolveRouteForSpawn).not.toHaveBeenCalled();
  });

  it('routes any other Codex folder as usual, and the claimed folder as usual outside a live-test copy', async () => {
    const other = await attachAccountRoute('codex', { workingDirectory: '/w' }, 'interactive', { routingService: service });
    expect(other.accountRoute?.profileId).toBe('pro-a');
    liveTest.on = false;
    const ordinary = await attachAccountRoute('codex', { workingDirectory: FOLDER }, 'interactive', { routingService: service });
    expect(ordinary.accountRoute?.profileId).toBe('pro-a');
    expect(resolveRouteForSpawn).toHaveBeenCalledTimes(2);
  });
});
