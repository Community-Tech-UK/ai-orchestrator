import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const home = { current: '' };

vi.mock('electron', () => ({
  app: { getPath: () => home.current },
}));

vi.mock('../../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

vi.mock('../../../cli/adapters/adapter-spawn-helpers', () => ({
  getCopilotOrchestratorHome: () => join(home.current, 'copilot-cli-home'),
}));

import { runSettingsMigrations, type SettingsMigrationStore } from '../settings-migrations';
import { DEFAULT_SETTINGS } from '../../../../shared/types/settings.types';

const MARKER = '__migration_default_missed_run_policy_run_once_20261207';

function createStore(initial: Record<string, unknown> = {}): SettingsMigrationStore & { values: Record<string, unknown>; writes: string[] } {
  const values: Record<string, unknown> = { ...initial };
  const writes: string[] = [];
  return {
    values,
    writes,
    get: (key: string) => values[key],
    persistSetting: (key: string, value: unknown) => { values[key] = value; writes.push(key); },
    persistRawSetting: (key: string, value: unknown) => { values[key] = value; writes.push(key); },
  };
}

/** New scheduled jobs start as "Run once when back"; a saved old default moves with it. */
describe('settings migration — default missed-run choice', () => {
  beforeEach(() => { home.current = mkdtempSync(join(tmpdir(), 'missed-run-policy-migration-')); });
  afterEach(() => { rmSync(home.current, { recursive: true, force: true }); });

  it('ships "run once" as the default', () => {
    expect(DEFAULT_SETTINGS.defaultMissedRunPolicy).toBe('runOnce');
  });

  it('moves a saved "notify" to "run once" and sets the marker', () => {
    const store = createStore({ defaultMissedRunPolicy: 'notify' });
    runSettingsMigrations(store);
    expect(store.values['defaultMissedRunPolicy']).toBe('runOnce');
    expect(store.values[MARKER]).toBe(true);
  });

  it('keeps a saved "skip"', () => {
    const store = createStore({ defaultMissedRunPolicy: 'skip' });
    runSettingsMigrations(store);
    expect(store.values['defaultMissedRunPolicy']).toBe('skip');
    expect(store.writes).not.toContain('defaultMissedRunPolicy');
    expect(store.values[MARKER]).toBe(true);
  });

  it('keeps a saved "run once"', () => {
    const store = createStore({ defaultMissedRunPolicy: 'runOnce' });
    runSettingsMigrations(store);
    expect(store.values['defaultMissedRunPolicy']).toBe('runOnce');
    expect(store.writes).not.toContain('defaultMissedRunPolicy');
  });

  it('runs once, so a "notify" chosen afterwards stays', () => {
    const store = createStore({ defaultMissedRunPolicy: 'notify', [MARKER]: true });
    runSettingsMigrations(store);
    expect(store.values['defaultMissedRunPolicy']).toBe('notify');
    expect(store.writes).not.toContain('defaultMissedRunPolicy');
  });
});
