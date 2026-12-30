import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { GlobalPauseService } from '../global-pause/global-pause-service';
import type { Instance } from '../../shared/types/instance.types';

const handler = vi.hoisted(() => ({
  maybePark: vi.fn(() => 'switching-account' as string),
  maybeParkKnown: vi.fn(() => 'parked' as string),
  holdAutomatedTurn: vi.fn(() => false),
}));
vi.mock('./instance-provider-limit-handler', () => ({ getInstanceProviderLimitHandler: () => handler }));
vi.mock('../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { createCodexUsageLimitError } from '../cli/adapters/codex/app-server-runtime-errors';
import { createProviderLimitCommunicationCallbacks, holdQueuedInstanceInput, holdRejectedOrchestrationResponse, assertQueuedInputProviderReady } from './instance-provider-limit-runtime';

const parent = { id: 'parent-1', provider: 'codex', currentModel: 'gpt-6.1-sol', accountProfileId: 'comtech' } as unknown as Instance;

beforeEach(() => {
  handler.maybePark.mockReset().mockReturnValue('switching-account');
  handler.holdAutomatedTurn.mockReset().mockReturnValue(false);
});

describe('a send that meets a known limit', () => {
  it('gives the limit no copy of an arrived email\'s prompt, because email watching offers it again', () => {
    const { checkKnownProviderLimitBeforeSend: check } = createProviderLimitCommunicationCallbacks(() => parent);
    const turn = { instanceId: 'parent-1', provider: 'codex' as const, model: null, prompt: 'placeholder prompt' };
    handler.holdAutomatedTurn.mockReturnValue(true);
    const resumeTurn = { message: 'placeholder prompt', internalSource: 'mail-match' as const };
    expect(check!({ ...turn, autoContinuation: true, resumeTurn })).toBe('held');
    expect(handler.holdAutomatedTurn).toHaveBeenCalledWith('parent-1', 'send');
    expect(handler.maybeParkKnown).not.toHaveBeenCalled();
    expect(check!(turn)).toBe('parked');
    // A turn repeated after compaction or a repair has nobody else keeping it.
    expect(check!({ ...turn, resumeTurn })).toBe('parked');
  });
});

describe('holdRejectedOrchestrationResponse', () => {
  it('hands a usage-limit refusal to the park/switch funnel with nothing to re-send', () => {
    const refusal = createCodexUsageLimitError(
      'You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Oct 25th, 2026 1:51 AM. - [codex_error_info: usageLimitExceeded]',
    );
    expect(holdRejectedOrchestrationResponse(parent, {}, refusal)).toBe(true);
    expect(handler.maybePark).toHaveBeenCalledWith(expect.objectContaining({
      instanceId: 'parent-1', provider: 'codex', resumePrompt: null, accountProfileId: 'comtech',
    }));
  });

  it('holds a refusal the funnel would not park (automatic resume off) on the limit it recorded', () => {
    handler.maybePark.mockReturnValue('skipped');
    handler.holdAutomatedTurn.mockReturnValue(true);
    expect(holdRejectedOrchestrationResponse(parent, {}, createCodexUsageLimitError('usage limit reached'))).toBe(true);
    expect(handler.holdAutomatedTurn).toHaveBeenCalledWith('parent-1');
  });

  it('does not hold a refusal when nothing owns the limit', () => {
    handler.maybePark.mockReturnValue('skipped');
    expect(holdRejectedOrchestrationResponse(parent, {}, createCodexUsageLimitError('usage limit reached'))).toBe(false);
  });

  it('holds any other failure only while a switch, park or known limit owns the session', () => {
    const replaced = new Error('Instance adapter changed before orchestration response delivery');
    expect(holdRejectedOrchestrationResponse(parent, {}, replaced)).toBe(false);
    handler.holdAutomatedTurn.mockReturnValue(true);
    expect(holdRejectedOrchestrationResponse(parent, {}, replaced)).toBe(true);
    expect(handler.maybePark).not.toHaveBeenCalled();
  });

  it('fails the response, rather than throwing past its delivery confirmation, when the limit check throws', () => {
    handler.maybePark.mockImplementation(() => { throw new Error('ledger unreadable'); });
    expect(holdRejectedOrchestrationResponse(parent, {}, createCodexUsageLimitError('usage limit reached'))).toBe(false);
  });

  it('never holds for an instance that is gone', () => {
    expect(holdRejectedOrchestrationResponse(undefined, {}, new Error('usage limit'))).toBe(false);
  });
});

describe('holdQueuedInstanceInput', () => {
  it('holds while the handler says the session is limited, parked or switching', () => {
    handler.holdAutomatedTurn.mockReturnValue(true);
    expect(holdQueuedInstanceInput('parent-1')).toBe(true);
    expect(handler.holdAutomatedTurn).toHaveBeenCalledWith('parent-1');
  });

  it('fails open when the limit check throws', () => {
    handler.holdAutomatedTurn.mockImplementation(() => { throw new Error('ledger closed'); });
    expect(holdQueuedInstanceInput('parent-1')).toBe(false);
  });
});


it('waits through a late global Pause instead of reporting a provider-limit refusal', async () => {
  let held = true;
  const pause = Object.assign(new EventEmitter(), { holdsAutomaticInput: () => held, manualInput: vi.fn() });
  const peek = vi.spyOn(GlobalPauseService, 'peek').mockReturnValue(pause as unknown as GlobalPauseService);
  try {
    let settled = false;
    const checking = assertQueuedInputProviderReady('parent-1', { queuedAdmissionId: 'queued-row', automatedInput: true })
      .then(() => { settled = true; return null; }, error => { settled = true; return error; });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(handler.holdAutomatedTurn).not.toHaveBeenCalled();
    held = false; pause.emit('state-changed');
    expect(await checking).toBeNull();
    expect(handler.holdAutomatedTurn).toHaveBeenCalledExactlyOnceWith('parent-1');
    expect(pause.manualInput).not.toHaveBeenCalled();
  } finally { peek.mockRestore(); }
});
