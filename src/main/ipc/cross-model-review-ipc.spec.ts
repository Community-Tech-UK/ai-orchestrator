import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../shared/types/ipc.types';

type IpcHandler = (event: unknown, payload?: unknown) => unknown | Promise<unknown>;

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  requestReview: vi.fn().mockResolvedValue({ status: 'started', reviewId: 'review-1' }),
  getStatus: vi.fn(() => ({ enabled: true })),
  getReviewHistory: vi.fn((): unknown[] => []),
  getReviewContext: vi.fn(),
  dismissReview: vi.fn(),
  startDebate: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => {
      mocks.handlers.set(channel, handler);
    }),
  },
}));

vi.mock('../orchestration/cross-model-review-service', () => ({
  getCrossModelReviewService: () => ({
    requestReview: mocks.requestReview,
    getStatus: mocks.getStatus,
    getReviewHistory: mocks.getReviewHistory,
    getReviewContext: mocks.getReviewContext,
    dismissReview: mocks.dismissReview,
  }),
}));

vi.mock('../orchestration/debate-coordinator', () => ({
  getDebateCoordinator: () => ({ startDebate: mocks.startDebate }),
}));

vi.mock('../logging/logger', () => ({
  getLogger: () => ({ debug: vi.fn(), error: vi.fn(), warn: vi.fn() }),
}));

import { registerCrossModelReviewIpcHandlers } from './cross-model-review-ipc';

describe('cross-model review IPC handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    registerCrossModelReviewIpcHandlers();
  });

  it('validates and dispatches a manual request, rejecting blank ids', async () => {
    await expect(invoke(IPC_CHANNELS.CROSS_MODEL_REVIEW_REQUEST, { instanceId: 'instance-1' })).resolves.toEqual({ success: true, data: { status: 'started', reviewId: 'review-1' } });
    expect(mocks.requestReview).toHaveBeenCalledWith('instance-1');
    await expect(invoke(IPC_CHANNELS.CROSS_MODEL_REVIEW_REQUEST, { instanceId: '' })).resolves.toMatchObject({ success: false });
    expect(mocks.requestReview).toHaveBeenCalledOnce();
  });

  it('returns review status in a structured response', async () => {
    await expect(invoke(IPC_CHANNELS.CROSS_MODEL_REVIEW_STATUS)).resolves.toEqual({
      success: true,
      data: { enabled: true },
    });
  });

  it('names the second opinion in a debate started from its panel', async () => {
    mocks.getReviewHistory.mockReturnValueOnce([{ id: 'review-1', outputType: 'code', reviews: [] }]);
    mocks.getReviewContext.mockReturnValueOnce({ taskDescription: 'Check this change', content: 'Example output', primaryProvider: 'codex' });
    mocks.startDebate.mockResolvedValueOnce('debate-1');
    await expect(invoke(IPC_CHANNELS.CROSS_MODEL_REVIEW_ACTION, {
      reviewId: 'review-1', instanceId: 'instance-1', action: 'start-debate',
    })).resolves.toEqual({ success: true, data: { action: 'start-debate', debateId: 'debate-1' } });
    expect(mocks.startDebate).toHaveBeenCalledWith(
      'Should the primary code response be revised based on the findings in the second opinion?',
      expect.stringContaining('Example output'), undefined, { instanceId: 'instance-1', provider: 'codex' },
    );
  });

  it('wraps review actions in a structured response', async () => {
    await expect(invoke(IPC_CHANNELS.CROSS_MODEL_REVIEW_ACTION, {
      reviewId: 'review-1',
      instanceId: 'instance-1',
      action: 'ask-primary',
    })).resolves.toEqual({
      success: true,
      data: { action: 'ask-primary', concerns: [] },
    });
  });

  it('tells the service a review was dismissed, so its concerns are never sent later', async () => {
    await expect(invoke(IPC_CHANNELS.CROSS_MODEL_REVIEW_DISMISS, { reviewId: 'review-1', instanceId: 'instance-1' }))
      .resolves.toEqual({ success: true });
    expect(mocks.dismissReview).toHaveBeenCalledWith('instance-1', 'review-1');
  });

  it('returns structured validation failures', async () => {
    const result = await invoke(IPC_CHANNELS.CROSS_MODEL_REVIEW_DISMISS, {
      reviewId: '',
      instanceId: 'instance-1',
    });

    expect(result).toMatchObject({
      success: false,
      error: expect.objectContaining({ code: 'VALIDATION_FAILED' }),
    });
  });

  it('rejects untrusted senders before reading review state', async () => {
    const trustError = {
      success: false,
      error: { code: 'IPC_TRUST_FAILED', message: 'Untrusted sender', timestamp: 123 },
    };
    const ensureTrustedSender = vi.fn(() => trustError);
    registerCrossModelReviewIpcHandlers({ ensureTrustedSender });

    await expect(invoke(IPC_CHANNELS.CROSS_MODEL_REVIEW_STATUS)).resolves.toEqual(trustError);
    expect(ensureTrustedSender).toHaveBeenCalledWith(
      {},
      IPC_CHANNELS.CROSS_MODEL_REVIEW_STATUS,
    );
    expect(mocks.getStatus).not.toHaveBeenCalled();
  });
});

async function invoke(channel: string, payload?: unknown): Promise<unknown> {
  const handler = mocks.handlers.get(channel);
  if (!handler) {
    throw new Error(`No handler registered for ${channel}`);
  }
  return handler({}, payload);
}
