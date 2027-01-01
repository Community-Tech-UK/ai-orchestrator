import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcResponse } from '../../../../shared/types/ipc.types';

type IpcHandler = (event: unknown, payload?: unknown) => Promise<IpcResponse>;

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  sendMessage: vi.fn(),
  listMessageableSessions: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => {
      mocks.handlers.set(channel, handler);
    }),
  },
}));

vi.mock('../../../instance/cross-session-messaging', () => ({
  getCrossSessionMessagingService: () => ({
    sendMessage: mocks.sendMessage,
    listMessageableSessions: mocks.listMessageableSessions,
  }),
}));

import { IPC_CHANNELS } from '@contracts/channels';
import { registerInstanceCrossSessionMessagingHandlers } from '../instance-cross-session-messaging-handlers';

describe('registerInstanceCrossSessionMessagingHandlers', () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.sendMessage.mockReset();
    mocks.listMessageableSessions.mockReset();
    registerInstanceCrossSessionMessagingHandlers();
  });

  describe(IPC_CHANNELS.INSTANCE_SEND_CROSS_SESSION_MESSAGE, () => {
    it('validates the payload and returns the discriminated result as data, even for a rejection', async () => {
      mocks.sendMessage.mockResolvedValue({ outcome: 'rejected', reason: 'cross-project-not-allowed' });
      const handler = mocks.handlers.get(IPC_CHANNELS.INSTANCE_SEND_CROSS_SESSION_MESSAGE)!;

      const response = await handler({}, {
        sourceInstanceId: 'src',
        targetNameOrId: 'tgt',
        message: 'hello',
      });

      expect(mocks.sendMessage).toHaveBeenCalledWith({
        sourceInstanceId: 'src',
        targetNameOrId: 'tgt',
        message: 'hello',
      });
      expect(response).toEqual({ success: true, data: { outcome: 'rejected', reason: 'cross-project-not-allowed' } });
    });

    it('rejects a missing message before calling the service', async () => {
      const handler = mocks.handlers.get(IPC_CHANNELS.INSTANCE_SEND_CROSS_SESSION_MESSAGE)!;
      const response = await handler({}, { sourceInstanceId: 'src', targetNameOrId: 'tgt' });
      expect(response.success).toBe(false);
      expect(response.error?.code).toBe('CROSS_SESSION_MESSAGE_SEND_FAILED');
      expect(mocks.sendMessage).not.toHaveBeenCalled();
    });

    it('rejects an oversized message before calling the service', async () => {
      const handler = mocks.handlers.get(IPC_CHANNELS.INSTANCE_SEND_CROSS_SESSION_MESSAGE)!;
      const response = await handler({}, {
        sourceInstanceId: 'src',
        targetNameOrId: 'tgt',
        message: 'x'.repeat(10_001),
      });
      expect(response.success).toBe(false);
      expect(mocks.sendMessage).not.toHaveBeenCalled();
    });

    it('surfaces a thrown error from the service as a structured failure response', async () => {
      mocks.sendMessage.mockRejectedValue(new Error('source not found'));
      const handler = mocks.handlers.get(IPC_CHANNELS.INSTANCE_SEND_CROSS_SESSION_MESSAGE)!;
      const response = await handler({}, { sourceInstanceId: 'src', targetNameOrId: 'tgt', message: 'hi' });
      expect(response).toEqual({
        success: false,
        error: {
          code: 'CROSS_SESSION_MESSAGE_SEND_FAILED',
          message: 'source not found',
          timestamp: expect.any(Number),
        },
      });
    });
  });

  describe(IPC_CHANNELS.INSTANCE_LIST_MESSAGEABLE_SESSIONS, () => {
    it('validates and forwards sourceInstanceId', async () => {
      mocks.listMessageableSessions.mockReturnValue([
        { instanceId: 'tgt', displayName: 'Target', reachable: true, reason: 'reachable' },
      ]);
      const handler = mocks.handlers.get(IPC_CHANNELS.INSTANCE_LIST_MESSAGEABLE_SESSIONS)!;

      const response = await handler({}, { sourceInstanceId: 'src' });

      expect(mocks.listMessageableSessions).toHaveBeenCalledWith('src');
      expect(response.success).toBe(true);
      expect(response.data).toHaveLength(1);
    });

    it('rejects a missing sourceInstanceId', async () => {
      const handler = mocks.handlers.get(IPC_CHANNELS.INSTANCE_LIST_MESSAGEABLE_SESSIONS)!;
      const response = await handler({}, {});
      expect(response.success).toBe(false);
      expect(mocks.listMessageableSessions).not.toHaveBeenCalled();
    });
  });
});
