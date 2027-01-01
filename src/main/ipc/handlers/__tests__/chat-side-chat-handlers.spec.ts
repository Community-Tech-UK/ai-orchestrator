import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type IpcResponse } from '../../../../shared/types/ipc.types';

const electronMocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, payload?: unknown) => Promise<IpcResponse>>(),
}));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, payload?: unknown) => Promise<IpcResponse>) => {
      electronMocks.handlers.set(channel, handler);
    },
  },
}));

const sideChats = vi.hoisted(() => ({
  create: vi.fn(),
  list: vi.fn(),
  send: vi.fn(),
  markRead: vi.fn(),
  attention: vi.fn(),
  attentionForAll: vi.fn(),
  setSelection: vi.fn(),
  discard: vi.fn(),
  permissions: vi.fn(),
}));
const sendMessage = vi.hoisted(() => vi.fn());
vi.mock('../../../chats', () => ({
  getChatService: () => ({
    initialize: vi.fn(),
    events: { on: vi.fn() },
    sideChats,
    sendMessage,
  }),
}));
vi.mock('../../../event-bus/main-event-bus', () => ({
  getMainEventBus: () => ({ emitRendererEvent: vi.fn() }),
}));
vi.mock('../../../hooks/hook-manager', () => ({ getHookManager: () => ({}) }));

import { SideChatError } from '../../../chats/side-chat-service';
import { registerChatHandlers } from '../chat-handlers';

const parent = { kind: 'session', historyThreadId: 'thread-1', originNodeId: null };

async function invoke(channel: string, payload?: unknown): Promise<IpcResponse> {
  const handler = electronMocks.handlers.get(channel);
  if (!handler) throw new Error(`No handler for ${channel}`);
  return handler({}, payload);
}

describe('sidechat IPC handlers', () => {
  beforeAll(() => {
    registerChatHandlers({ instanceManager: {} as never });
  });

  beforeEach(() => {
    for (const mock of Object.values(sideChats)) mock.mockReset();
  });

  it('registers every sidechat channel', () => {
    const sideChannels = Object.entries(IPC_CHANNELS)
      .filter(([key]) => key.startsWith('SIDE_CHAT_'))
      .map(([, value]) => value);
    expect(sideChannels.length).toBeGreaterThanOrEqual(9);
    for (const channel of sideChannels) {
      expect(electronMocks.handlers.has(channel), channel).toBe(true);
    }
  });

  it('creates with the picker selection, keeping "provider default" reasoning distinct from null', async () => {
    sideChats.create.mockResolvedValue({ chat: { id: 'side-1' } });

    const response = await invoke(IPC_CHANNELS.SIDE_CHAT_CREATE, {
      parent, selection: { provider: 'grok', model: 'grok-4' }, currentCwd: '/work',
    });

    expect(response.success).toBe(true);
    expect(sideChats.create).toHaveBeenCalledWith({
      parent,
      name: undefined,
      currentCwd: '/work',
      selection: { provider: 'grok', model: 'grok-4', reasoning: undefined, modelRuntimeTarget: null },
    });
  });

  it('rejects malformed payloads before reaching the service', async () => {
    const response = await invoke(IPC_CHANNELS.SIDE_CHAT_MARK_READ, { chatId: 'side-1', throughSequence: -2 });

    expect(response.success).toBe(false);
    expect(sideChats.markRead).not.toHaveBeenCalled();
  });

  it('returns only active conversations for a parent', async () => {
    sideChats.list.mockResolvedValue([{ chat: { id: 'a' } }]);

    const response = await invoke(IPC_CHANNELS.SIDE_CHAT_LIST, { parent });

    expect(response).toEqual({ success: true, data: { active: [{ chat: { id: 'a' } }] } });
  });

  it('marks what comes from the two on-screen chat boxes as sent by the person', async () => {
    sideChats.send.mockResolvedValue({ ok: true });

    await invoke(IPC_CHANNELS.SIDE_CHAT_SEND, { chatId: 'side-1', text: 'Hi' });
    await invoke(IPC_CHANNELS.CHAT_SEND_MESSAGE, { chatId: 'chat-1', text: 'Hi' });

    expect(sideChats.send).toHaveBeenCalledWith(
      { chatId: 'side-1', text: 'Hi', fromPerson: true }, { allowStaleContext: undefined });
    expect(sendMessage).toHaveBeenCalledWith({ chatId: 'chat-1', text: 'Hi', fromPerson: true });
  });

  it('surfaces a refused send with its stable code and the snapshot hint', async () => {
    sideChats.send.mockResolvedValue({
      ok: false, code: 'parent-unavailable', error: 'Parent gone', lastSnapshotAvailable: true,
    });

    const response = await invoke(IPC_CHANNELS.SIDE_CHAT_SEND, { chatId: 'side-1', text: 'Hi' });

    expect(response).toMatchObject({
      success: false,
      error: { code: 'SIDE_CHAT_PARENT_UNAVAILABLE', message: 'Parent gone' },
      data: { lastSnapshotAvailable: true },
    });
  });

  it('maps a refused operation to its sidechat error code', async () => {
    sideChats.setSelection.mockRejectedValue(new SideChatError('busy', 'Stop the current answer first'));

    const response = await invoke(IPC_CHANNELS.SIDE_CHAT_SET_SELECTION, {
      chatId: 'side-1', selection: { provider: 'codex' },
    });

    expect(response).toMatchObject({ success: false, error: { code: 'SIDE_CHAT_BUSY', message: 'Stop the current answer first' } });
  });

  it('requires explicit confirmation before discarding a sidechat', async () => {
    const missing = await invoke('side-chat:discard', { chatId: 'c1' });
    expect(missing.success).toBe(false);
    expect(sideChats.discard).not.toHaveBeenCalled();

    expect((await invoke('side-chat:discard', { chatId: 'c1', confirmation: 'discard' })).success).toBe(true);
    expect(sideChats.discard).toHaveBeenCalledWith('c1');
  });

  it('routes permissions and global attention', async () => {
    sideChats.permissions.mockResolvedValue({ ok: true, providers: [] });
    sideChats.attentionForAll.mockResolvedValue([]);

    expect((await invoke(IPC_CHANNELS.SIDE_CHAT_PERMISSIONS, { parent })).success).toBe(true);
    expect((await invoke(IPC_CHANNELS.SIDE_CHAT_ATTENTION_ALL)).success).toBe(true);
  });
});
