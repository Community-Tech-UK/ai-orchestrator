import { describe, expect, it } from 'vitest';
import type { ProviderId, ProviderQuotaSnapshot } from '../../shared/types/provider-quota.types';
import type { ProviderLimitEvent } from '../core/system/provider-limit-ledger';
import { replyShowsClearedLimitsLifted } from './loop-provider-limit-scope';

function ledgerWith(provider: ProviderId, models: (string | null)[]) {
  const rows: ProviderLimitEvent[] = models.map((model, index) => ({
    id: `row-${index}`, provider, model, accountProfileId: null, detectedAt: 1, resumeAt: Date.now() + 3_600_000,
    source: 'provider-limit-signal', instanceId: null,
  }));
  return { listActive: () => rows, getActive: () => null };
}

function reply(provider: ProviderId, ...ids: string[]): ProviderQuotaSnapshot {
  return {
    provider, takenAt: Date.now(), source: 'admin-api', ok: true,
    windows: ids.map((id) => {
      const used = id.endsWith(':spent') ? 100 : 10;
      const windowId = id.replace(/:spent$/, '');
      return { kind: 'rolling-window', id: windowId, label: windowId, unit: 'messages', used, limit: 100, remaining: 100 - used, resetsAt: null };
    }),
  };
}

const scope = { model: null, accountProfileId: null };

describe('replyShowsClearedLimitsLifted (LT-1361)', () => {
  it('needs the model\'s own week for a saved limit under another name of the same model', () => {
    const ledger = ledgerWith('claude', ['opus']);
    expect(replyShowsClearedLimitsLifted(reply('claude', 'claude.weekly'), ledger, 'claude', scope, ['claude-opus-5-5'], false)).toBe(false);
    expect(replyShowsClearedLimitsLifted(reply('claude', 'claude.weekly', 'claude.weekly-opus'), ledger, 'claude', scope, ['claude-opus-5-5'], false)).toBe(true);
  });

  // ClaudeComTech, 26 Dec 2026 (Ultra): the reply lists the all-models week and Fable's, no 5-hour limit and no Opus week.
  it('lets the account\'s windows speak for a model a full reply shows has no week of its own', () => {
    const ledger = ledgerWith('claude', ['opus']);
    const lifted = (snapshot: ProviderQuotaSnapshot) =>
      replyShowsClearedLimitsLifted(snapshot, ledger, 'claude', scope, ['claude-opus-5-5'], false);
    expect(lifted({ ...reply('claude', 'claude.weekly', 'claude.weekly-fable:spent'), noFiveHourLimit: true })).toBe(true);
    expect(lifted(reply('claude', 'claude.5h', 'claude.weekly', 'claude.weekly-fable'))).toBe(true);
    expect(lifted({ ...reply('claude', 'claude.weekly:spent', 'claude.weekly-fable'), noFiveHourLimit: true })).toBe(false);
    // Not a full reply: the 5-hour figure is missing, or no model's own week is listed.
    expect(lifted(reply('claude', 'claude.weekly', 'claude.weekly-fable'))).toBe(false);
    expect(lifted({ ...reply('claude', 'claude.weekly'), noFiveHourLimit: true })).toBe(false);
  });

  it('needs the model\'s own week to have room, not just to be shown', () => {
    const ledger = ledgerWith('claude', ['claude-fable-5-2']);
    expect(replyShowsClearedLimitsLifted(
      reply('claude', 'claude.weekly', 'claude.weekly-fable-5-2:spent'), ledger, 'claude', scope, ['claude-fable-5-2'], false,
    )).toBe(false);
  });

  it('ignores another model\'s saved limit, which the resume keeps', () => {
    const ledger = ledgerWith('claude', ['claude-sonnet-5-5']);
    expect(replyShowsClearedLimitsLifted(reply('claude', 'claude.weekly'), ledger, 'claude', scope, ['claude-fable-5-2'], false)).toBe(true);
  });

  it('needs every saved model\'s week when an unknown model clears every limit', () => {
    const ledger = ledgerWith('claude', ['claude-fable-5-2', 'claude-sonnet-5-5']);
    expect(replyShowsClearedLimitsLifted(reply('claude', 'claude.weekly', 'claude.weekly-fable-5-2'), ledger, 'claude', scope, null, false)).toBe(false);
    expect(replyShowsClearedLimitsLifted(
      reply('claude', 'claude.weekly', 'claude.weekly-fable-5-2', 'claude.weekly-sonnet'), ledger, 'claude', scope, null, false,
    )).toBe(true);
  });

  it('needs both all-models windows for a saved account-wide limit', () => {
    const ledger = ledgerWith('claude', [null]);
    expect(replyShowsClearedLimitsLifted(reply('claude', 'claude.weekly-fable-5-2'), ledger, 'claude', scope, ['claude-fable-5-2'], false)).toBe(false);
    // The saved limit does not say which window set it: five hours alone says nothing about a spent week, and the reverse.
    expect(replyShowsClearedLimitsLifted(reply('claude', 'claude.5h'), ledger, 'claude', scope, ['claude-fable-5-2'], false)).toBe(false);
    expect(replyShowsClearedLimitsLifted(reply('claude', 'claude.weekly'), ledger, 'claude', scope, ['claude-fable-5-2'], false)).toBe(false);
    expect(replyShowsClearedLimitsLifted(reply('claude', 'claude.5h', 'claude.weekly'), ledger, 'claude', scope, ['claude-fable-5-2'], false)).toBe(true);
  });

  it('lets the account\'s windows speak for a model limit on a provider without one-model windows', () => {
    const ledger = ledgerWith('codex', ['gpt-5.5']);
    expect(replyShowsClearedLimitsLifted(reply('codex', 'codex.weekly'), ledger, 'codex', scope, ['gpt-5.5'], false)).toBe(true);
  });
});
