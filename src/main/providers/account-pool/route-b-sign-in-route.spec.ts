import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SignInRepairExecutor } from './provider-sign-in-repair';

const fakes = vi.hoisted(() => ({
  nodes: new Map<string, { status: string; capabilities: { codexDeviceLogin?: number; copilotDeviceLogin?: number } }>(),
  tabs: [] as Record<string, unknown>[],
  findOrOpen: vi.fn(),
  register: vi.fn(),
  cleanup: vi.fn(),
  controller: { start: vi.fn(), read: vi.fn(), fill: vi.fn() },
  owner: { owner: { sessionId: 'repair-x', generation: 'g' }, release: vi.fn() },
}));

vi.mock('../../remote-node/worker-node-registry', () => ({ getWorkerNodeRegistry: () => ({ getNode: (id: string) => fakes.nodes.get(id) }) }));
vi.mock('../../browser-gateway/browser-extension-tab-store', () => ({ getBrowserExtensionTabStore: () => ({ listTabs: () => fakes.tabs }) }));
vi.mock('../../browser-gateway/browser-gateway-service', () => ({ getBrowserGatewayService: () => ({ findOrOpen: fakes.findOrOpen }) }));
vi.mock('../../browser-gateway/browser-device-login-runtime', () => ({
  getCodexDeviceLoginController: () => fakes.controller,
  createBrowserDeviceLoginInternalOwner: () => fakes.owner,
}));
vi.mock('../../util/cleanup-registry', () => ({ registerCleanup: fakes.cleanup }));
vi.mock('./provider-sign-in-repair', () => ({ getProviderSignInRepair: () => ({ registerExecutor: fakes.register }) }));

import { initializeRouteBSignInRoute } from './route-b-sign-in-route';

const tab = (over: Record<string, unknown>) => ({ profileId: 'p', targetId: 't', origin: 'https://auth.openai.com', nodeId: 'pc', updatedAt: 1, ...over });
const target = { tool: 'codex', profileId: 'work', nodeId: 'pc', computerName: 'PC', route: 'B', attemptId: 'repair-1' } as const;

/** Registers the route and returns the executor it registered. */
async function run(): Promise<{ executor: SignInRepairExecutor }> {
  initializeRouteBSignInRoute();
  return { executor: fakes.register.mock.calls[0]![2] as SignInRepairExecutor };
}

describe('Route B wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fakes.nodes.clear(); fakes.tabs.length = 0;
    fakes.nodes.set('pc', { status: 'connected', capabilities: { codexDeviceLogin: 1 } });
    fakes.controller.start.mockRejectedValue(new Error('refused'));
  });

  it('registers one executor for route B and removes it on cleanup', async () => {
    const unregister = vi.fn(); fakes.register.mockReturnValue(unregister);
    initializeRouteBSignInRoute();
    expect(fakes.register).toHaveBeenCalledWith('B', ['codex', 'copilot'], expect.objectContaining({ run: expect.any(Function) }));
    expect(fakes.cleanup).toHaveBeenCalledWith(unregister);
  });

  it('only signs in on a connected computer whose own policy allows a Codex device login', async () => {
    const { executor } = await run();
    fakes.nodes.set('pc', { status: 'connected', capabilities: {} });
    expect(await executor.run(target)).toEqual({ outcome: 'failed', reason: 'worker_cannot_sign_in' });
    fakes.nodes.set('pc', { status: 'disconnected', capabilities: { codexDeviceLogin: 1 } });
    expect(await executor.run(target)).toEqual({ outcome: 'failed', reason: 'worker_cannot_sign_in' });
  });

  it('offers only current OpenAI tabs on connected computers, newest first', async () => {
    fakes.nodes.set('gone', { status: 'disconnected', capabilities: {} });
    fakes.tabs.push(
      tab({ targetId: 'old', updatedAt: 1 }), tab({ targetId: 'new', updatedAt: 9 }),
      tab({ targetId: 'other-site', origin: 'https://example.test' }), tab({ targetId: 'suspended', suspendedAt: 5 }),
      tab({ targetId: 'no-node', nodeId: undefined }), tab({ targetId: 'down', nodeId: 'gone' }),
    );
    fakes.controller.start.mockResolvedValue({ handle: 'h', state: 'awaiting_handoff' });
    fakes.controller.fill.mockRejectedValue(new Error('refused'));
    const { executor } = await run();
    await executor.run(target);
    expect(fakes.controller.fill.mock.calls.map(([input]) => input.targetId)).toEqual(['new', 'old']);
  });

  it.each([
    [{ decision: 'requires_user', outcome: 'not_run', data: null }, 'route-b-browser-approval'],
  ])('maps Browser Gateway asking for permission to open the page: %j', async (result, cause) => {
    fakes.findOrOpen.mockResolvedValue(result);
    const { executor } = await run();
    expect(await executor.run(target)).toMatchObject({ outcome: 'needs-you', cause });
    expect(fakes.findOrOpen).toHaveBeenCalledWith({ url: 'https://auth.openai.com/codex/device', nodeId: 'pc' });
  });

  it.each([
    { decision: 'denied', outcome: 'not_run', data: null },
    { decision: 'allowed', outcome: 'failed', data: null },
    { decision: 'allowed', outcome: 'succeeded', data: null },
  ])('treats any other Browser Gateway answer as a failure: %j', async (result) => {
    fakes.findOrOpen.mockResolvedValue(result);
    const { executor } = await run();
    expect(await executor.run(target)).toEqual({ outcome: 'failed', reason: 'browser_unavailable' });
  });

  it('releases its owner when the controller refuses the start', async () => {
    fakes.tabs.push(tab({}));
    const { executor } = await run();
    expect(await executor.run(target)).toEqual({ outcome: 'failed', reason: 'device_login_start_refused' });
    expect(fakes.owner.release).toHaveBeenCalledTimes(1);
  });

  describe('GitHub Copilot', () => {
    const copilot = { ...target, tool: 'copilot' } as const;

    it('needs the computer\'s own Copilot policy, not the Codex one', async () => {
      const { executor } = await run();
      fakes.nodes.set('pc', { status: 'connected', capabilities: { codexDeviceLogin: 1 } });
      expect(await executor.run(copilot)).toEqual({ outcome: 'failed', reason: 'worker_cannot_sign_in' });
      fakes.nodes.set('pc', { status: 'connected', capabilities: { copilotDeviceLogin: 1 } });
      expect(await executor.run(target)).toEqual({ outcome: 'failed', reason: 'worker_cannot_sign_in' });
    });

    it('offers only GitHub tabs for a Copilot sign-in, and only OpenAI tabs for a Codex one', async () => {
      fakes.nodes.set('pc', { status: 'connected', capabilities: { codexDeviceLogin: 1, copilotDeviceLogin: 1 } });
      fakes.tabs.push(tab({ targetId: 'openai' }), tab({ targetId: 'github', origin: 'https://github.com' }));
      fakes.controller.start.mockResolvedValue({ handle: 'h', state: 'awaiting_handoff' });
      fakes.controller.fill.mockRejectedValue(new Error('refused'));
      const { executor } = await run();
      await executor.run(copilot);
      expect(fakes.controller.start.mock.calls[0]![0]).toEqual({ provider: 'copilot', nodeId: 'pc', profileId: 'work' });
      expect(fakes.controller.fill.mock.calls.map(([input]) => input.targetId)).toEqual(['github']);
      fakes.controller.fill.mockClear();
      await executor.run(target);
      expect(fakes.controller.fill.mock.calls.map(([input]) => input.targetId)).toEqual(['openai']);
    });

    it('opens GitHub\'s device page when no GitHub tab is open', async () => {
      fakes.nodes.set('pc', { status: 'connected', capabilities: { copilotDeviceLogin: 1 } });
      fakes.findOrOpen.mockResolvedValue({ decision: 'requires_user', outcome: 'not_run', data: null });
      const { executor } = await run();
      expect(await executor.run(copilot)).toMatchObject({ outcome: 'needs-you', cause: 'route-b-browser-approval' });
      expect(fakes.findOrOpen).toHaveBeenCalledWith({ url: 'https://github.com/login/device?skip_account_picker=true', nodeId: 'pc' });
    });
  });
});
