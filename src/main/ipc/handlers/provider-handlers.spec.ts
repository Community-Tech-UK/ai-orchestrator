import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';
import { getUnifiedModelCatalog, UnifiedModelCatalogService } from '../../providers/unified-model-catalog-service';
import { registerProviderHandlers } from './provider-handlers';
import type { WindowManager } from '../../window-manager';

type Handler = (event: unknown, payload: unknown) => { success: boolean };
const handlers = new Map<string, Handler>();
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) } }));
vi.mock('../../providers', () => ({ getProviderInstanceManager: () => ({}) }));
vi.mock('../../providers/provider-login-launcher', () => ({ launchProviderLogin: vi.fn() }));
vi.mock('../../local-models/local-model-inventory-service', () => ({
  LOCAL_MODEL_INVENTORY_UPDATED_EVENT: 'updated', getLocalModelInventoryService: () => ({ on: vi.fn() }),
}));
vi.mock('../../review/local-reviewer-qualification-controller', () => ({ LocalReviewerQualificationController: class {} }));

describe('model lists from the renderer', () => {
  afterEach(() => {
    handlers.clear();
    UnifiedModelCatalogService._resetForTesting();
  });

  it('keeps the live automation tiers under main-process control while accepting both picker producers', () => {
    registerProviderHandlers({ windowManager: { sendToRenderer: vi.fn() } as unknown as WindowManager, ensureAuthorized: () => null });
    const catalog = getUnifiedModelCatalog();
    const push = handlers.get(IPC_CHANNELS.MODELS_CLI_PUSH)!;
    const id = 'new-release';
    catalog.onCliDiscoveryRefreshed('codex', [{ id, name: id, tier: 'fast' }]);
    const models = [{ id, name: id, tier: 'powerful' }];
    for (const provider of ['codex', 'claude', ' CODEX ']) {
      expect(push({}, { provider, models }).success).toBe(false);
    }
    for (const provider of ['copilot', 'cursor']) {
      expect(push({}, { provider, models }).success).toBe(true);
      expect(catalog.getVerifiedModel(provider, id)).toBeUndefined();
    }
    expect(catalog.getVerifiedModel('codex', id)?.tier).toBe('fast');
    expect(catalog.getVerifiedModel('claude', id)).toBeUndefined();
  });
});
