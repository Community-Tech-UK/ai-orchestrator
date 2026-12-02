import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ElectronIpcService } from './electron-ipc.service';
import { ProviderKeyIpcService } from './provider-key-ipc.service';

const PLACEHOLDER_KEY = 'github_pat_' + 'A'.repeat(30);

const api = {
  saveProviderKey: vi.fn(),
  getProviderKeyStatus: vi.fn(),
};

function service(withApi = true): ProviderKeyIpcService {
  TestBed.configureTestingModule({
    providers: [
      ProviderKeyIpcService,
      { provide: ElectronIpcService, useValue: { getApi: () => (withApi ? api : null) } },
    ],
  });
  return TestBed.inject(ProviderKeyIpcService);
}

beforeEach(() => {
  TestBed.resetTestingModule();
  api.saveProviderKey.mockReset();
  api.getProviderKeyStatus.mockReset();
});

describe('ProviderKeyIpcService', () => {
  it('returns the result main gave for a save', async () => {
    api.saveProviderKey.mockResolvedValue({ success: true, data: { ok: true, savedAt: 5 } });
    await expect(service().save('copilot', 'work', PLACEHOLDER_KEY)).resolves.toEqual({ ok: true, savedAt: 5 });
    expect(api.saveProviderKey).toHaveBeenCalledWith('copilot', 'work', PLACEHOLDER_KEY);
  });

  it('turns a failed call into a plain refusal that does not repeat the error', async () => {
    api.saveProviderKey.mockRejectedValue(new Error(`boom ${PLACEHOLDER_KEY}`));
    const result = await service().save('cursor', 'default', PLACEHOLDER_KEY);
    expect(result).toEqual({ ok: false, problem: 'save_failed', message: 'The key could not be saved. Try again.' });
    expect(JSON.stringify(result)).not.toContain('github_pat_');
  });

  it('turns an unsuccessful response, or no Electron, into the same refusal', async () => {
    api.saveProviderKey.mockResolvedValue({ success: false, error: { message: 'Validation failed' } });
    await expect(service().save('cursor', 'default', PLACEHOLDER_KEY)).resolves.toMatchObject({ ok: false, problem: 'save_failed' });
    TestBed.resetTestingModule();
    await expect(service(false).save('cursor', 'default', PLACEHOLDER_KEY)).resolves.toMatchObject({ ok: false, problem: 'save_failed' });
  });

  it('reads whether a key is saved and when', async () => {
    api.getProviderKeyStatus.mockResolvedValue({ success: true, data: { present: true, savedAt: 9 } });
    await expect(service().status('cursor', 'default')).resolves.toEqual({ present: true, savedAt: 9 });
  });

  it('marks a vault that could not be read, and reports an unanswered status as null', async () => {
    api.getProviderKeyStatus.mockResolvedValueOnce({ success: true, data: { present: false, problem: 'vault_locked' } });
    const found = service();
    await expect(found.status('cursor', 'default')).resolves.toEqual({ present: false, unreadable: true });
    api.getProviderKeyStatus.mockResolvedValueOnce({ success: false });
    await expect(found.status('cursor', 'default')).resolves.toBeNull();
    api.getProviderKeyStatus.mockRejectedValueOnce(new Error('x'));
    await expect(found.status('cursor', 'default')).resolves.toBeNull();
  });
});
