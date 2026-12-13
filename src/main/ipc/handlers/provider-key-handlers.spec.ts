import { beforeEach, describe, expect, it, vi } from 'vitest';

type Reply = { success: boolean; data?: unknown; error?: { code: string; message: string } };
const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<Reply>>();
const logged = vi.hoisted(() => [] as unknown[][]);

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<Reply>) => {
      handlers.set(channel, fn);
    },
  },
}));
vi.mock('../../logging/logger', () => {
  const record = (...args: unknown[]): void => { logged.push(args); };
  return { getLogger: () => ({ info: record, warn: record, error: record, debug: record }) };
});
// The route module reaches the vault and the worker connections; the handler only needs its accessor.
vi.mock('../../providers/account-pool/provider-key-route', () => ({
  getProviderKeyService: () => { throw new Error('The provider key service has not started.'); },
}));

import { IPC_CHANNELS } from '@contracts/channels';
import { registerProviderKeyHandlers } from './provider-key-handlers';
import type { ProviderKeyService } from '../../providers/account-pool/provider-key-service';

const KEY = 'github_pat_' + 'A'.repeat(30);

function fakeService(overrides: Partial<Record<'save' | 'status', ReturnType<typeof vi.fn>>> = {}) {
  return {
    save: overrides.save ?? vi.fn(async () => ({ ok: true, savedAt: 1_800_000_000_000 })),
    status: overrides.status ?? vi.fn(async (tool: string, accountId: string) => ({ tool, accountId, present: true, savedAt: 1_800_000_000_000 })),
  };
}

function call(channel: string, payload: unknown): Promise<Reply> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`No handler for ${channel}`);
  return handler({}, payload);
}

describe('provider key handlers', () => {
  beforeEach(() => {
    handlers.clear();
    logged.length = 0;
  });

  it('registers both channels', () => {
    registerProviderKeyHandlers({ getService: () => fakeService() as unknown as ProviderKeyService });
    expect([...handlers.keys()].sort()).toEqual([IPC_CHANNELS.PROVIDER_KEY_SAVE, IPC_CHANNELS.PROVIDER_KEY_STATUS].sort());
  });

  it('passes a save to the service and returns only its result', async () => {
    const service = fakeService();
    registerProviderKeyHandlers({ getService: () => service as unknown as ProviderKeyService });
    const reply = await call(IPC_CHANNELS.PROVIDER_KEY_SAVE, { tool: 'copilot', accountId: 'work', key: KEY, ipcAuthToken: 'placeholder' });
    expect(reply).toEqual({ success: true, data: { ok: true, savedAt: 1_800_000_000_000 } });
    expect(service.save).toHaveBeenCalledWith('copilot', 'work', KEY);
    expect(JSON.stringify(reply)).not.toContain(KEY);
  });

  it('returns the status without the tool and account echoed back or any key', async () => {
    const service = fakeService();
    registerProviderKeyHandlers({ getService: () => service as unknown as ProviderKeyService });
    const reply = await call(IPC_CHANNELS.PROVIDER_KEY_STATUS, { tool: 'cursor', accountId: 'default' });
    expect(reply).toEqual({ success: true, data: { present: true, savedAt: 1_800_000_000_000 } });
    expect(service.status).toHaveBeenCalledWith('cursor', 'default');
  });

  it('passes a vault problem on a status read through', async () => {
    const status = vi.fn(async () => ({ tool: 'cursor', accountId: 'default', present: false, problem: 'vault_locked' }));
    registerProviderKeyHandlers({ getService: () => fakeService({ status }) as unknown as ProviderKeyService });
    const reply = await call(IPC_CHANNELS.PROVIDER_KEY_STATUS, { tool: 'cursor', accountId: 'default' });
    expect(reply.data).toEqual({ present: false, problem: 'vault_locked' });
  });

  it('says Harness is still starting while the service does not exist', async () => {
    registerProviderKeyHandlers();
    const save = await call(IPC_CHANNELS.PROVIDER_KEY_SAVE, { tool: 'cursor', accountId: 'default', key: KEY });
    expect(save).toEqual({
      success: true,
      data: { ok: false, problem: 'save_failed', message: 'Harness is still starting. Try again in a moment.' },
    });
    const status = await call(IPC_CHANNELS.PROVIDER_KEY_STATUS, { tool: 'cursor', accountId: 'default' });
    expect(status).toEqual({ success: true, data: { present: false } });
  });

  it('refuses a malformed request with fixed wording and no part of the payload, in the reply or the log', async () => {
    const save = vi.fn();
    registerProviderKeyHandlers({ getService: () => ({ save, status: vi.fn() }) as unknown as ProviderKeyService });
    const payloads: unknown[] = [
      { tool: 'copilot', accountId: 'work', key: KEY, [KEY]: true },
      { tool: 'copilot', accountId: 'Not A Slug', key: KEY },
      { tool: 'antigravity', accountId: 'work', key: KEY },
      { tool: 'copilot', accountId: 'work', key: '' },
      { tool: 'copilot', accountId: 'work', key: KEY.padEnd(601, 'A') },
      { tool: 'copilot', accountId: 'work' },
      null,
    ];
    for (const payload of payloads) {
      const reply = await call(IPC_CHANNELS.PROVIDER_KEY_SAVE, payload);
      expect(reply.success).toBe(false);
      expect(reply.error?.code).toBe('VALIDATION_FAILED');
      expect(reply.error?.message).not.toContain('github_pat_');
    }
    expect(save).not.toHaveBeenCalled();
    expect(JSON.stringify(logged)).not.toContain('github_pat_');
    expect(JSON.stringify(logged)).not.toContain('AAAA');
  });

  it('reports a service failure with fixed wording and never logs the error or the key', async () => {
    const save = vi.fn(async () => { throw new Error(`boom ${KEY}`); });
    registerProviderKeyHandlers({ getService: () => fakeService({ save }) as unknown as ProviderKeyService });
    const reply = await call(IPC_CHANNELS.PROVIDER_KEY_SAVE, { tool: 'copilot', accountId: 'work', key: KEY });
    expect(reply).toEqual({
      success: true,
      data: { ok: false, problem: 'save_failed', message: 'The key could not be saved. Try again.' },
    });
    expect(JSON.stringify(reply)).not.toContain('github_pat_');
    expect(JSON.stringify(logged)).not.toContain('github_pat_');
    expect(JSON.stringify(logged)).toContain('work');
  });

  it('refuses an untrusted sender before reading the payload', async () => {
    const save = vi.fn();
    registerProviderKeyHandlers({
      getService: () => ({ save, status: vi.fn() }) as unknown as ProviderKeyService,
      ensureTrustedSender: () => ({ success: false, error: { code: 'IPC_TRUST_FAILED', message: 'no', timestamp: 1 } }),
    });
    const reply = await call(IPC_CHANNELS.PROVIDER_KEY_SAVE, { tool: 'copilot', accountId: 'work', key: KEY });
    expect(reply.error?.code).toBe('IPC_TRUST_FAILED');
    expect(save).not.toHaveBeenCalled();
  });
});
