import { describe, expect, it } from 'vitest';
import { LINEAR_RUN_REMOTE_REFUSAL } from '../../../shared/utils/linear-run-session';
import { assertRemoteLinearRunSupported, REMOTE_LINEAR_RUN_UNSUPPORTED } from './remote-linear-run';

describe('assertRemoteLinearRunSupported', () => {
  it('does nothing for a session that is not a Linear run session, whatever the worker or provider', () => {
    expect(() => assertRemoteLinearRunSupported('codex', {}, undefined)).not.toThrow();
    expect(() => assertRemoteLinearRunSupported('claude', { linearRun: false }, {})).not.toThrow();
  });

  it('accepts Claude on a worker that advertises exactly claudeLinearRun 1', () => {
    expect(() => assertRemoteLinearRunSupported('claude', { linearRun: true }, { claudeLinearRun: 1 })).not.toThrow();
  });

  it.each([undefined, {}, { claudeLinearRun: 2 }, { claudeLinearRun: '1' }])('refuses a worker that advertises %j', (capabilities) => {
    expect(() => assertRemoteLinearRunSupported('claude', { linearRun: true }, capabilities as never)).toThrow(REMOTE_LINEAR_RUN_UNSUPPORTED);
  });

  it.each(['codex', 'gemini', 'copilot', 'cursor', 'opencode', 'grok', 'antigravity', 'ollama'] as const)(
    'refuses %s even on a worker that advertises it',
    (cliType) => {
      expect(() => assertRemoteLinearRunSupported(cliType, { linearRun: true }, { claudeLinearRun: 1 })).toThrow(LINEAR_RUN_REMOTE_REFUSAL);
    },
  );
});
