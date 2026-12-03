import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../generated/channels';
import { createSpareTimeDomain } from './spare-time.preload';

describe('spare time preload domain', () => {
  it('sends each call on its own channel, with the payload the handler validates', async () => {
    const invoke = vi.fn().mockResolvedValue({ success: true });
    const api = createSpareTimeDomain({ invoke } as unknown as IpcRenderer, IPC_CHANNELS);
    await api.spareTimeList();
    await api.spareTimeRefresh();
    await api.spareTimeAccounts();
    await api.spareTimeShow({ linearId: 'uuid-1' });
    await api.spareTimeConfirm({ token: 'token-1' });
    await api.spareTimeUnconfirm({ linearId: 'uuid-1' });
    await api.spareTimeStop({ linearId: 'uuid-1' });
    expect(invoke.mock.calls).toEqual([
      ['spare-time:list', {}],
      ['spare-time:refresh', {}],
      ['spare-time:accounts', {}],
      ['spare-time:show', { linearId: 'uuid-1' }],
      ['spare-time:confirm', { token: 'token-1' }],
      ['spare-time:unconfirm', { linearId: 'uuid-1' }],
      ['spare-time:stop', { linearId: 'uuid-1' }],
    ]);
  });

  it('owns the listener cleanup for the changed event', () => {
    let listener: (_event: IpcRendererEvent, payload: { at: number }) => void;
    const renderer = { invoke: vi.fn(), on: vi.fn((_channel: string, callback: typeof listener) => { listener = callback; }), removeListener: vi.fn() };
    const api = createSpareTimeDomain(renderer as unknown as IpcRenderer, IPC_CHANNELS);
    const changed = vi.fn();
    const unsubscribe = api.onSpareTimeChanged(changed);
    expect(renderer.on).toHaveBeenCalledWith('spare-time:changed', expect.any(Function));
    listener!({} as IpcRendererEvent, { at: 5 });
    expect(changed).toHaveBeenCalledWith({ at: 5 });
    unsubscribe();
    expect(renderer.removeListener).toHaveBeenCalledWith('spare-time:changed', listener!);
  });
});
