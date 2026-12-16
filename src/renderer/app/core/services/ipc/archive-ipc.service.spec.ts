import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ArchiveIpcService } from './archive-ipc.service';
import { ElectronIpcService } from './electron-ipc.service';

describe('ArchiveIpcService', () => {
  const ok = { success: true, data: [] };
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let service: ArchiveIpcService;

  beforeEach(() => {
    api = {
      archiveList: vi.fn(async () => ok),
      archiveDelete: vi.fn(async () => ok),
      archiveUpdateTags: vi.fn(async () => ok),
    };
    TestBed.configureTestingModule({
      providers: [{ provide: ElectronIpcService, useValue: { getApi: () => api } }],
    });
    service = TestBed.inject(ArchiveIpcService);
  });

  it('passes plain arguments to the preload methods, which build the channel payload themselves', async () => {
    // Each preload method wraps its own arguments ({ filter }, { archiveId }, { archiveId, tags }); handing it a
    // ready-made payload wrapped it twice and the main process refused every Archive page call.
    await expect(service.archiveList()).resolves.toBe(ok);
    expect(api['archiveList']).toHaveBeenCalledWith(undefined);

    await service.archiveList({ tags: ['a'] });
    expect(api['archiveList']).toHaveBeenLastCalledWith({ tags: ['a'] });

    await service.archiveDelete('arch-2');
    expect(api['archiveDelete']).toHaveBeenCalledWith('arch-2');

    await service.archiveUpdateTags('arch-3', ['keep']);
    expect(api['archiveUpdateTags']).toHaveBeenCalledWith('arch-3', ['keep']);
  });

  it('answers "Not in Electron" without a bridge', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: ElectronIpcService, useValue: { getApi: () => null } }],
    });
    const offline = TestBed.inject(ArchiveIpcService);
    await expect(offline.archiveDelete('x')).resolves.toEqual({ success: false, error: { message: 'Not in Electron' } });
  });
});
