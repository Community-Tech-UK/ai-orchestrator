import type { ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { handleMobileHistory } from './mobile-gateway-history-handlers';
import type { GatewayInstanceHistoryEntry } from './mobile-gateway-serializers';

describe('Phone history list', () => {
  it('keeps sessions under a hidden automation out of the project lists, while History still lists them', () => {
    const entry = (id: string, parentId: string | null): GatewayInstanceHistoryEntry => ({
      id, displayName: id, workingDirectory: '/repo/aio', createdAt: 1, endedAt: 2, parentId,
    });
    const sendJson = vi.fn();
    handleMobileHistory({
      chatHistory: null,
      instanceHistory: {
        getEntries: () => [entry('nightly-worker', 'nightly'), entry('ordinary', null)],
        loadConversation: async () => null,
      },
      isHiddenAutomationSession: (id) => id === 'nightly',
      messageReplayLimit: 300,
      sendJson,
      logger: { warn: vi.fn() } as never,
    }, {} as ServerResponse);

    const sessions = sendJson.mock.calls[0]![2] as { id: string; hiddenFromProjects?: boolean }[];
    expect(sessions.map((s) => [s.id, s.hiddenFromProjects === true])).toEqual([
      ['inst:nightly-worker', true],
      ['inst:ordinary', false],
    ]);
  });
});
