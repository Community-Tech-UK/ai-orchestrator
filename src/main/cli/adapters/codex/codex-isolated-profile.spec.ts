/**
 * A launch on a throwaway profile folder shares `$HOME/.ai-orchestrator/codex` with the everyday app. Its start-up steps must
 * neither count, delete nor add backups there (LT-1402). The profile is chosen by the real `initializeHarnessUserDataPath`.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeHarnessUserDataPath } from '../../../app/user-data-path';
import { getLogger } from '../../../logging/logger';
import { migrateCodexBackupRetention, pruneCodexBackupsAtStartup } from './codex-backup-retention-policy';
import { reconcilePrivateCodexRolloutPaths } from './codex-private-rollout-reconcile';

const NOTHING_PRUNED = { selected: 0, removed: 0, failed: 0, bytesFreed: 0 };

describe('Codex start-up steps and the shared state folder', () => {
  let home: string;
  let backups: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'codex-isolated-profile-'));
    backups = join(home, '.ai-orchestrator', 'codex', 'backups');
    mkdirSync(backups, { recursive: true });
    for (let day = 1; day <= 6; day++) {
      const file = join(backups, `state_5-before-rollout-reconcile-2026010${day}T000000000Z.sqlite`);
      writeFileSync(file, 'x'.repeat(day));
      const old = new Date(1_600_000_000_000 + day * 60_000);
      utimesSync(file, old, old);
    }
    vi.stubEnv('HOME', home);
    for (const name of ['AIO_LIVETEST', 'AIO_LIVETEST_USER_DATA_PATH', 'AIO_LIVETEST_OWNER_FILE', 'AIO_LIVETEST_FAKE_KEYS']) {
      vi.stubEnv(name, undefined);
    }
  });

  afterEach(() => {
    chooseProfile(undefined);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
  });

  function chooseProfile(devProfile: string | undefined, isPackaged = false): void {
    vi.stubEnv('AIO_DEV_USER_DATA_PATH', devProfile);
    initializeHarnessUserDataPath({
      isPackaged, getPath: () => join(home, 'app-data'), setPath: () => undefined, getVersion: () => '0.0.0-test',
    });
  }

  function migratedSettings(): Map<string, unknown> {
    const values = new Map<string, unknown>();
    const save = (key: string, value: unknown) => { values.set(key, value); };
    migrateCodexBackupRetention({ get: key => values.get(key), persistSetting: save, persistRawSetting: save });
    return values;
  }

  it('leaves keep-three off on an isolated profile, however many shared backups there are', () => {
    chooseProfile(join(home, 'throwaway'));
    expect(migratedSettings().size).toBe(0);
  });

  it.each([true, false])('removes no shared backup on an isolated profile (keep-three %s)', keepThree => {
    chooseProfile(join(home, 'throwaway'));
    const info = vi.spyOn(getLogger('CodexBackupRetentionPolicy'), 'info');
    expect(pruneCodexBackupsAtStartup(keepThree)).toEqual(NOTHING_PRUNED);
    expect(readdirSync(backups)).toHaveLength(6);
    expect(info).not.toHaveBeenCalled();
  });

  it('does not open the shared Codex database, so adds no backup, on an isolated profile', () => {
    writeFileSync(join(home, '.ai-orchestrator', 'codex', 'state_5.sqlite'), 'shared');
    chooseProfile(join(home, 'throwaway'));
    const driverFactory = vi.fn(() => { throw new Error('opened the shared database'); });
    expect(reconcilePrivateCodexRolloutPaths({ driverFactory })).toEqual({ status: 'skipped', reason: 'isolated-profile' });
    expect(driverFactory).not.toHaveBeenCalled();
  });

  it('still migrates and prunes for the installed app, which ignores the development override', () => {
    chooseProfile(join(home, 'throwaway'), true);
    expect(migratedSettings().get('codexBackupKeepThree')).toBe(true);
    expect(pruneCodexBackupsAtStartup(true)).toEqual({ selected: 3, removed: 3, failed: 0, bytesFreed: 1 + 2 + 3 });
    expect(readdirSync(backups)).toHaveLength(3);
  });
});
