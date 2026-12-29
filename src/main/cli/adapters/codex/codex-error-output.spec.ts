import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../../../security/secret-detector';
import { errorMessageText } from '../../../util/error-utils';
import { CodexAppServerRuntimeError, createCodexUsageLimitError } from './app-server-runtime-errors';
import { codexErrorOutput } from './codex-error-output';
import { runCodexInputSend } from './input-send-lifecycle';
import type { OutputMessage } from '../../../../shared/types/instance.types';

const MODEL_NOT_FOUND = "The 'gpt-nonexistent-lt-probe' model is not supported when using Codex with a ChatGPT account. - [codex_error_info: modelNotFound]";

describe('codexErrorOutput', () => {
  it('names the refused model in a plain sentence, keeps the provider text under Details and offers Try again (LT-1227)', () => {
    const row = codexErrorOutput(new Error(MODEL_NOT_FOUND));
    expect(row.type).toBe('error');
    expect(row.content).toBe("This session's Codex account can't use GPT Nonexistent Lt Probe. What to do: Choose another model or account in the message box, then try again. Your message and the work above are kept.");
    expect(row.content).not.toContain('codex_error_info');
    expect(row.metadata?.['errorPresentation']).toMatchObject({ category: 'model-unavailable', action: 'retry', rawDetail: MODEL_NOT_FOUND });
    expect(errorMessageText({ content: row.content ?? '', ...(row.metadata ? { metadata: row.metadata } : {}) })).toBe(MODEL_NOT_FOUND);
  });

  it('keeps the general sentence for a failure it does not recognise', () => {
    const row = codexErrorOutput(new Error('Selected model is at capacity, not available right now'));
    expect(row.content).toBe("Codex couldn't finish this request. What to do: Check Details, then try again. Your message and the work above are kept.");
  });

  it('passes the kept text through the secret screen', () => {
    const text = 'request failed with token sk-abcdefghijklmnopqrstuvwxyz0123456789ABCD';
    const row = codexErrorOutput(new Error(text));
    expect((row.metadata?.['errorPresentation'] as { rawDetail: string }).rawDetail).toBe(redactSecrets(text));
  });

  it('reads a sign-out as a sign-out', () => {
    const row = codexErrorOutput(new Error('Not logged in. Run `codex login`'));
    expect(row.content).toContain('Signed out of');
    expect(row.metadata?.['errorPresentation']).toMatchObject({ category: 'auth', action: 'sign-in' });
  });

  it('leaves a usage limit and a compaction rejection to their own owners as raw rows', () => {
    const limit = codexErrorOutput(createCodexUsageLimitError('usage limit reached'));
    expect(limit).toMatchObject({ content: 'Codex error: usage limit reached' });
    expect(limit.metadata).toBeUndefined();
    const compact = codexErrorOutput(new Error('failed to submit turn input: ActiveTurnNotSteerable { turn_kind: Compact }'));
    expect(compact.content).toContain('turn_kind: Compact');
    expect(compact.metadata).toBeUndefined();
    expect(new CodexAppServerRuntimeError({ kind: 'turn-failed', recoverability: 'terminal', message: 'x' })).toBeInstanceOf(Error);
  });
});

describe('runCodexInputSend failure row (LT-1227)', () => {
  it('publishes the presented row for a rejected send and still rethrows the raw error', async () => {
    const rows: OutputMessage[] = [];
    const failure = new Error(MODEL_NOT_FOUND);
    await expect(runCodexInputSend({
      isSpawned: () => true, isAppServerMode: () => true, hasAppServerClient: () => true,
      hasActiveTurn: () => false, isProviderCompacting: () => false, isRecoverableTurnError: () => false,
      sendAppServer: () => Promise.reject(failure), sendExec: () => Promise.resolve(),
      emitStatus: () => undefined, emitOutput: (message) => rows.push(message), emitTurnError: () => undefined,
    })).rejects.toBe(failure);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.content).not.toContain('codex_error_info');
    expect(errorMessageText(rows[0]!)).toBe(MODEL_NOT_FOUND);
  });
});
