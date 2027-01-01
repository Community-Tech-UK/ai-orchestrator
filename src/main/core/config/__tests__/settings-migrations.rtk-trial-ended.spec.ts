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

function createStore(initial: Record<string, unknown> = {}): SettingsMigrationStore & { values: Record<string, unknown>; writes: string[] } {
  const values: Record<string, unknown> = { ...initial };
  const writes: string[] = [];
  return {
    values,
    writes,
    get: (key: string) => values[key],
    persistSetting: (key: string, value: unknown) => { values[key] = value; writes.push(key); },
    persistRawSetting: (key: string, value: unknown) => { values[key] = value; },
  };
}

/** The output-compression trial ended in December 2026 with compression left off. */
describe('settings migration — output-compression trial ended', () => {
  beforeEach(() => { home.current = mkdtempSync(join(tmpdir(), 'rtk-scope-migration-')); });
  afterEach(() => { rmSync(home.current, { recursive: true, force: true }); });

  it('turns a stored trial off, once', () => {
    const store = createStore({ rtkAutoApproveScope: 'trial' });
    runSettingsMigrations(store);
    runSettingsMigrations(store);
    expect(store.values['rtkAutoApproveScope']).toBe('off');
    expect(store.writes.filter(key => key === 'rtkAutoApproveScope')).toHaveLength(1);
  });

  it.each(['off', 'on', 'sessions-only'])('leaves a chosen %s alone and writes nothing', (chosen) => {
    const store = createStore({ rtkAutoApproveScope: chosen });
    runSettingsMigrations(store);
    expect(store.values['rtkAutoApproveScope']).toBe(chosen);
    expect(store.writes).not.toContain('rtkAutoApproveScope');
  });
});
