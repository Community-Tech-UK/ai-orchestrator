/**
 * RTK rollout policy (A13, Steps 18a/18b).
 *
 * Covers the settings-keyed eligibility memo (not a process-wide cache), the
 * per-scope hook decision, the coverage table, and the env block. The rtk
 * runtime is faked so no test probes a real binary.
 */

import { describe, expect, it, beforeEach, vi } from 'vitest';

const fakeRuntime = vi.hoisted(() => ({
  available: true,
  version: '0.51.0' as string | null,
  hookAvailable: true,
  scope: 'off' as 'off' | 'on' | 'sessions-only',
}));

vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../hooks/hook-path-resolver', () => ({
  ensureRtkDeferHookScript: () => {
    if (!fakeRuntime.hookAvailable) throw new Error('hook missing');
    return '/tmp/rtk-defer-hook.mjs';
  },
}));
vi.mock('../../core/config/settings-manager', () => ({
  getSettingsManager: () => ({
    getAll: () => ({ rtkEnabled: true, rtkBundledOnly: false, rtkAutoApproveScope: fakeRuntime.scope }),
  }),
}));
vi.mock('./rtk-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./rtk-runtime')>();
  return {
    ...actual,
    getRtkRuntime: () => ({
      isAvailable: () => fakeRuntime.available,
      version: () => fakeRuntime.version,
      binaryPath: () => '/bin/rtk',
      binarySource: () => 'bundled' as const,
      supportsRewrite: () => actual.supportsRewriteVersion(fakeRuntime.version),
      rewrite: () => ({ kind: 'passthrough' as const }),
    }),
  };
});

import {
  _resetRtkRolloutForTesting,
  buildClaudeRtkEnv,
  describeRtkCoverage,
  getAutomationRtk,
  isRtkHookEligible,
  resolveRtkSpawnConfig,
  shouldUseRtkYoloHook,
  type RtkRolloutSettings,
} from './rtk-rollout';

describe('isRtkHookEligible', () => {
  beforeEach(() => {
    _resetRtkRolloutForTesting();
    fakeRuntime.available = true;
    fakeRuntime.version = '0.51.0';
    fakeRuntime.hookAvailable = true;
  });

  it('is false when the setting is off and true when on with a rewrite-capable binary', () => {
    expect(isRtkHookEligible({ rtkEnabled: false, rtkBundledOnly: false })).toBe(false);
    expect(isRtkHookEligible({ rtkEnabled: true, rtkBundledOnly: false })).toBe(true);
  });

  it('is recomputed when rtkEnabled flips (not a process-wide cache)', () => {
    expect(isRtkHookEligible({ rtkEnabled: true, rtkBundledOnly: false })).toBe(true);
    expect(isRtkHookEligible({ rtkEnabled: false, rtkBundledOnly: false })).toBe(false);
    expect(isRtkHookEligible({ rtkEnabled: true, rtkBundledOnly: false })).toBe(true);
  });

  it('is false for a binary below the rewrite floor and for an unavailable binary', () => {
    fakeRuntime.version = '0.42.4';
    _resetRtkRolloutForTesting();
    expect(isRtkHookEligible({ rtkEnabled: true, rtkBundledOnly: false })).toBe(false);
    fakeRuntime.version = '0.51.0';
    fakeRuntime.available = false;
    _resetRtkRolloutForTesting();
    expect(isRtkHookEligible({ rtkEnabled: true, rtkBundledOnly: false })).toBe(false);
  });
});

describe('shouldUseRtkYoloHook', () => {
  it('follows the scope and surface', () => {
    expect(shouldUseRtkYoloHook('off', 'session')).toBe(false);
    expect(shouldUseRtkYoloHook('off', 'loop')).toBe(false);
    expect(shouldUseRtkYoloHook('on', 'session')).toBe(true);
    expect(shouldUseRtkYoloHook('on', 'loop')).toBe(true);
    expect(shouldUseRtkYoloHook('sessions-only', 'session')).toBe(true);
    expect(shouldUseRtkYoloHook('sessions-only', 'loop')).toBe(false);
  });
});

describe('resolveRtkSpawnConfig', () => {
  beforeEach(() => {
    _resetRtkRolloutForTesting();
    fakeRuntime.available = true;
    fakeRuntime.version = '0.51.0';
    fakeRuntime.hookAvailable = true;
  });

  const settings = (overrides: Partial<RtkRolloutSettings> = {}): RtkRolloutSettings => ({
    rtkEnabled: true,
    rtkBundledOnly: false,
    rtkAutoApproveScope: 'on',
    ...overrides,
  });

  it('installs the hook only where the scope allows', () => {
    const hooked = { enabled: true, binaryPath: '/bin/rtk', yoloHookPath: '/tmp/rtk-defer-hook.mjs' };
    const unhooked = { enabled: true, binaryPath: '/bin/rtk' };

    expect(resolveRtkSpawnConfig(settings(), 'session')).toEqual(hooked);
    expect(resolveRtkSpawnConfig(settings(), 'loop')).toEqual(hooked);
    expect(resolveRtkSpawnConfig(settings({ rtkAutoApproveScope: 'sessions-only' }), 'session')).toEqual(hooked);
    expect(resolveRtkSpawnConfig(settings({ rtkAutoApproveScope: 'sessions-only' }), 'loop')).toEqual(unhooked);
    expect(resolveRtkSpawnConfig(settings({ rtkAutoApproveScope: 'off' }), 'session')).toEqual(unhooked);
    expect(resolveRtkSpawnConfig(settings({ rtkAutoApproveScope: 'off' }), 'loop')).toEqual(unhooked);
  });

  it('spawns without the hook when the hook script cannot be resolved', () => {
    fakeRuntime.hookAvailable = false;
    expect(resolveRtkSpawnConfig(settings(), 'session')).toEqual({ enabled: true, binaryPath: '/bin/rtk' });
  });

  it('is undefined when the setting is off or the binary cannot speak the protocol', () => {
    expect(resolveRtkSpawnConfig(settings({ rtkEnabled: false }), 'session')).toBeUndefined();
    fakeRuntime.version = '0.42.4';
    _resetRtkRolloutForTesting();
    expect(resolveRtkSpawnConfig(settings(), 'session')).toBeUndefined();
  });

  it('gives a loop a config only when the scope hooks loops', () => {
    fakeRuntime.scope = 'on';
    expect(getAutomationRtk()?.yoloHookPath).toBe('/tmp/rtk-defer-hook.mjs');
    fakeRuntime.scope = 'sessions-only';
    expect(getAutomationRtk()).toBeUndefined();
    fakeRuntime.scope = 'off';
    expect(getAutomationRtk()).toBeUndefined();
  });
});

describe('buildClaudeRtkEnv', () => {
  it('sets the rewrite-only variable only for auto-approve with a hook path', () => {
    const base = { enabled: true, binaryPath: '/bin/rtk' };
    expect(buildClaudeRtkEnv({ yoloMode: true, rtk: { ...base, yoloHookPath: '/h.mjs' } }))
      .toMatchObject({ ORCHESTRATOR_RTK_REWRITE_ONLY: '1' });
    expect(buildClaudeRtkEnv({ yoloMode: false, rtk: { ...base, yoloHookPath: '/h.mjs' } }))
      .not.toHaveProperty('ORCHESTRATOR_RTK_REWRITE_ONLY');
    expect(buildClaudeRtkEnv({ yoloMode: true, rtk: base }))
      .not.toHaveProperty('ORCHESTRATOR_RTK_REWRITE_ONLY');
    expect(buildClaudeRtkEnv({ yoloMode: true, rtk: undefined })).toEqual({});
  });

  it('carries the telemetry opt-out and the binary path', () => {
    const env = buildClaudeRtkEnv({ rtk: { enabled: true, binaryPath: '/bin/rtk' } });
    expect(env).toEqual({
      ORCHESTRATOR_RTK_ENABLED: '1',
      ORCHESTRATOR_RTK_PATH: '/bin/rtk',
      RTK_TELEMETRY_DISABLED: '1',
    });
  });
});

describe('describeRtkCoverage', () => {
  beforeEach(() => {
    _resetRtkRolloutForTesting();
    fakeRuntime.available = true;
    fakeRuntime.version = '0.51.0';
  });

  const settings = (overrides: Partial<RtkRolloutSettings> = {}): RtkRolloutSettings => ({
    rtkEnabled: true,
    rtkBundledOnly: false,
    rtkAutoApproveScope: 'on',
    ...overrides,
  });

  it('has a row for every surface the plan names', () => {
    const rows = describeRtkCoverage(settings());
    expect(rows.map((r) => r.surface)).toEqual([
      'Claude asking for approval',
      'Claude auto-approve',
      'Loops',
      'Codex',
      'Copilot, Cursor, OpenCode, Grok',
      'Antigravity and Gemini',
      'Remote machines',
    ]);
    for (const row of rows) {
      expect(row.note.length).toBeGreaterThan(10);
    }
  });

  it('reports the scope on the two auto-approve surfaces', () => {
    const on = describeRtkCoverage(settings({ rtkAutoApproveScope: 'on' }));
    expect(on.find((r) => r.surface === 'Claude auto-approve')?.mode).toBe('Hook');
    expect(on.find((r) => r.surface === 'Loops')?.mode).toBe('Hook');

    const sessionsOnly = describeRtkCoverage(settings({ rtkAutoApproveScope: 'sessions-only' }));
    expect(sessionsOnly.find((r) => r.surface === 'Claude auto-approve')?.mode).toBe('Hook');
    expect(sessionsOnly.find((r) => r.surface === 'Loops')?.mode).toBe('Off');

    const off = describeRtkCoverage(settings({ rtkAutoApproveScope: 'off' }));
    expect(off.find((r) => r.surface === 'Claude auto-approve')?.mode).toBe('Off');
    expect(off.find((r) => r.surface === 'Loops')?.mode).toBe('Off');
  });

  it('keeps hookless agents on instructions and remote machines off', () => {
    const rows = describeRtkCoverage(settings());
    expect(rows.find((r) => r.surface === 'Codex')?.mode).toBe('Instructions only');
    expect(rows.find((r) => r.surface === 'Remote machines')?.mode).toBe('Off');
    const disabled = describeRtkCoverage(settings({ rtkEnabled: false }));
    expect(disabled.find((r) => r.surface === 'Codex')?.mode).toBe('Off');
  });
});
