/**
 * Fresh-eyes completion-gate finding (2026-08-19), same pattern as the WS-B1
 * `allowPrCreation` fix (settings-control-policy.pr-creation.spec.ts):
 * `providersExcludedFromAutomation` is the licence guardrail that keeps an
 * operator-excluded provider (e.g. a work-only Copilot seat) out of every
 * automatic selection path. It is `readOnly()`, which blocks the safe MCP
 * `set_setting` tool. Since 2026-12-04 the privileged `aio-mcp settings set`
 * command can write it when James asks (covered in orchestrator-settings-tools.spec.ts).
 */
import { describe, expect, it } from 'vitest';
import {
  coerceRendererSettingValue,
  coerceWritableSettingValue,
  getSettingsToolPolicy,
} from './settings-control-policy';

describe('providersExcludedFromAutomation settings control policy', () => {
  it('is read-only tier with an explicit array schema', () => {
    const policy = getSettingsToolPolicy('providersExcludedFromAutomation');
    expect(policy.tier).toBe('read-only');
    expect(policy.schema).toBeDefined();
  });

  it('rejects the safe MCP tool surface outright', () => {
    expect(() => coerceWritableSettingValue('providersExcludedFromAutomation', ['copilot']))
      .toThrow(/read-only/);
  });

  it('accepts a well-formed renderer write (Settings UI is the trusted human surface)', () => {
    const result = coerceRendererSettingValue('providersExcludedFromAutomation', ['copilot']);
    expect(result).toEqual({
      key: 'providersExcludedFromAutomation',
      value: ['copilot'],
    });
  });

  it('rejects a malformed renderer write (unknown provider id)', () => {
    expect(() => coerceRendererSettingValue('providersExcludedFromAutomation', ['not-a-real-provider']))
      .toThrow();
  });
});
