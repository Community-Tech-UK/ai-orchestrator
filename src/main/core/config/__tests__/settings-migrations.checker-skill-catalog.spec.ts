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

/** The Codex checker skills-list trial ended in December 2026 with the list shown. */
describe('settings migration — Codex checker skills list trial ended', () => {
  beforeEach(() => { home.current = mkdtempSync(join(tmpdir(), 'checker-catalog-migration-')); });
  afterEach(() => { rmSync(home.current, { recursive: true, force: true }); });

  it('turns a stored trial into the always-shown list', () => {
    const store = createStore({ codexCheckerSkillCatalog: 'trial' });
    runSettingsMigrations(store);
    expect(store.values['codexCheckerSkillCatalog']).toBe('full');
  });

  it.each(['omit', 'full'])('leaves a chosen %s alone and writes nothing', (chosen) => {
    const store = createStore({ codexCheckerSkillCatalog: chosen });
    runSettingsMigrations(store);
    expect(store.values['codexCheckerSkillCatalog']).toBe(chosen);
    expect(store.writes).not.toContain('codexCheckerSkillCatalog');
  });

  it('writes nothing when the setting was never stored, and a second run changes nothing', () => {
    const store = createStore();
    runSettingsMigrations(store);
    expect('codexCheckerSkillCatalog' in store.values).toBe(false);
    const trial = createStore({ codexCheckerSkillCatalog: 'trial' });
    runSettingsMigrations(trial);
    runSettingsMigrations(trial);
    expect(trial.writes.filter(key => key === 'codexCheckerSkillCatalog')).toHaveLength(1);
  });
});
