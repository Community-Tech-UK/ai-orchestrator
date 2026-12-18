import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const liveTest = vi.hoisted(() => ({ on: false }));
vi.mock('../../app/live-test-context', () => ({
  isHarnessLiveTest: () => liveTest.on,
  harnessLiveTestDataPath: () => null,
}));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));

import type { OutputMessage } from '../../../shared/types/instance.types';
import { isKnownSendRefusal } from '../../../shared/utils/send-refusal';
import { withMessageDelivery } from '../../instance/message-delivery';
import { CodexCliAdapter } from './codex-cli-adapter';
import type { AdapterInputDispatch } from './base-cli-adapter.types';
import {
  _resetLiveTestCodexStandInFoldersForTesting,
  claimLiveTestCodexStandInFolder,
  LIVE_TEST_CODEX_STAND_IN_REFUSAL,
  liveTestCodexStandInSendStatus,
  noteLiveTestCodexStandInSend,
} from './live-test-codex-stand-in';

const ARMED = '/tmp/aio-lt-refusal-spec/codex-stand-in-armed';
const PLAIN = '/tmp/aio-lt-refusal-spec/codex-stand-in-plain';
const ELSEWHERE = '/tmp/aio-lt-refusal-spec/not-a-stand-in';

function adapterIn(workingDir: string) {
  const adapter = new CodexCliAdapter({ workingDir });
  const impl = vi.spyOn(adapter as unknown as { sendInputImpl: () => Promise<void> }, 'sendInputImpl').mockResolvedValue(undefined);
  return { adapter, impl };
}

describe('a live-test Codex stand-in session started with refuseFirstSend', () => {
  beforeEach(() => {
    _resetLiveTestCodexStandInFoldersForTesting();
    liveTest.on = true;
    claimLiveTestCodexStandInFolder(ARMED, 1, { refuseFirstSend: true });
    claimLiveTestCodexStandInFolder(PLAIN, 2);
  });
  afterEach(() => {
    liveTest.on = false;
    _resetLiveTestCodexStandInFoldersForTesting();
  });

  it('turns the first typed send away once, before anything is dispatched, then accepts the retry and later sends', async () => {
    const { adapter, impl } = adapterIn(ARMED);
    const dispatch = { beforeProviderDispatch: vi.fn() } as unknown as AdapterInputDispatch;

    await expect(adapter.sendInput('same request', undefined, { dispatch })).rejects.toThrow(LIVE_TEST_CODEX_STAND_IN_REFUSAL);
    expect(impl).not.toHaveBeenCalled();
    expect(dispatch.beforeProviderDispatch).not.toHaveBeenCalled();
    expect(liveTestCodexStandInSendStatus(ARMED)).toEqual({ refusalArmed: false, sendAttempts: 1, refused: 1 });

    await adapter.sendInput('same request', undefined, { dispatch });
    await adapter.sendInput('same request', undefined, { dispatch });
    expect(impl).toHaveBeenCalledTimes(2);
    expect(liveTestCodexStandInSendStatus(ARMED)).toEqual({ refusalArmed: false, sendAttempts: 3, refused: 1 });
  });

  it('is a refusal Harness knows is safe to replay, and the bubble reads not-accepted, not uncertain', async () => {
    expect(isKnownSendRefusal(LIVE_TEST_CODEX_STAND_IN_REFUSAL)).toBe(true);
    const bubble = { id: 'logical-send-first', type: 'user', content: 'same request', timestamp: 1 } as OutputMessage;
    const published: OutputMessage[] = [];
    const { adapter } = adapterIn(ARMED);
    await expect(withMessageDelivery('inst', null, bubble, message => published.push(message), () => adapter.sendInput('same request')))
      .rejects.toThrow(LIVE_TEST_CODEX_STAND_IN_REFUSAL);
    expect(published.map(message => message.metadata?.['deliveryState'])).toEqual(['sending', 'not-accepted']);
  });

  it('is not spent by Harness-authored input', async () => {
    const { adapter, impl } = adapterIn(ARMED);
    await adapter.sendInput('context note', undefined, { internalSource: 'context-policy' });
    expect(impl).toHaveBeenCalledTimes(1);
    expect(liveTestCodexStandInSendStatus(ARMED)).toEqual({ refusalArmed: true, sendAttempts: 0, refused: 0 });
    await expect(adapter.sendInput('typed')).rejects.toThrow(LIVE_TEST_CODEX_STAND_IN_REFUSAL);
  });

  it('never refuses a stand-in session that was not armed, but still counts its sends', async () => {
    const { adapter, impl } = adapterIn(PLAIN);
    await adapter.sendInput('hello');
    expect(impl).toHaveBeenCalledTimes(1);
    expect(liveTestCodexStandInSendStatus(PLAIN)).toEqual({ refusalArmed: false, sendAttempts: 1, refused: 0 });
  });

  it('never touches a session outside the claimed folders', async () => {
    const { adapter, impl } = adapterIn(ELSEWHERE);
    await adapter.sendInput('hello');
    expect(impl).toHaveBeenCalledTimes(1);
    expect(liveTestCodexStandInSendStatus(ELSEWHERE)).toBeNull();
    expect(() => noteLiveTestCodexStandInSend(undefined, undefined)).not.toThrow();
  });

  it('does nothing in an app that is not a live-test copy, even for an armed folder', async () => {
    liveTest.on = false;
    const { adapter, impl } = adapterIn(ARMED);
    await adapter.sendInput('hello');
    expect(impl).toHaveBeenCalledTimes(1);
    expect(liveTestCodexStandInSendStatus(ARMED)).toMatchObject({ refusalArmed: true, sendAttempts: 0 });
  });
});
