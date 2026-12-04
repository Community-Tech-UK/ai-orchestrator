/**
 * 2026-08-29 deliberate widening, authorised by the operator.
 *
 * `browserVaultMasterPasswordFile`, `browserVaultAutoUnlock` and
 * `browserAllowSharedTabCredentialFill` were the complete set of settings
 * standing between an agent and an unattended portal login. The privileged
 * `aio-mcp settings` CLI can write them (and, since 2026-12-04, every other
 * setting); see orchestrator-settings-tools.spec.ts.
 *
 * This spec pins that they remain closed to the safe `set_setting` MCP tool
 * surface.
 */
import { describe, expect, it } from 'vitest';
import {
  coerceRendererSettingValue,
  coerceWritableSettingValue,
  getSettingsToolPolicy,
} from './settings-control-policy';

const WIDENED_KEYS = [
  'browserVaultMasterPasswordFile',
  'browserVaultAutoUnlock',
  'browserAllowSharedTabCredentialFill',
] as const;

describe('browser credential settings: closed to the safe settings tool', () => {
  it('still refuses the safe MCP tool surface for all three', () => {
    // The widening is scoped to the privileged local CLI. An agent calling the
    // ordinary set_setting tool must still be refused, so the boundary moved
    // one step rather than being removed.
    expect(() => coerceWritableSettingValue('browserVaultAutoUnlock', true))
      .toThrow(/read-only/);
    expect(() => coerceWritableSettingValue('browserAllowSharedTabCredentialFill', true))
      .toThrow(/read-only/);
    expect(() => coerceWritableSettingValue('browserVaultMasterPasswordFile', '/tmp/pw'))
      .toThrow(/secret/);
  });

  it('keeps the master password file on the secret tier so its value stays redacted', () => {
    expect(getSettingsToolPolicy('browserVaultMasterPasswordFile').tier).toBe('secret');
    expect(getSettingsToolPolicy('browserVaultAutoUnlock').tier).toBe('read-only');
    expect(getSettingsToolPolicy('browserAllowSharedTabCredentialFill').tier).toBe('read-only');
  });

  it('accepts well-formed privileged writes and rejects malformed ones', () => {
    expect(coerceRendererSettingValue('browserVaultAutoUnlock', true))
      .toEqual({ key: 'browserVaultAutoUnlock', value: true });
    expect(coerceRendererSettingValue('browserAllowSharedTabCredentialFill', false))
      .toEqual({ key: 'browserAllowSharedTabCredentialFill', value: false });
    expect(coerceRendererSettingValue('browserVaultMasterPasswordFile', '/Users/x/pw.txt'))
      .toEqual({ key: 'browserVaultMasterPasswordFile', value: '/Users/x/pw.txt' });

    // Primitive type gate still applies: a boolean key cannot take a string.
    expect(() => coerceRendererSettingValue('browserVaultAutoUnlock', 'yes')).toThrow();
    expect(() => coerceRendererSettingValue('browserVaultMasterPasswordFile', 42)).toThrow();
  });
});
