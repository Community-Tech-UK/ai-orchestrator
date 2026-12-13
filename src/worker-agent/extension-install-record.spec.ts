import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  _resetExtensionInstallRecordCacheForTesting,
  chromeUserDataDir,
  getCachedExtensionInstallRecord,
  parseExtensionInstallRecord,
  readExtensionInstallRecord,
} from './extension-install-record';
import { WorkerNodeExtensionInstallRecordSchema } from '../main/remote-node/node-control-rpc-schemas';

const WIN_FOLDER = 'C:\\Users\\tester\\Work\\ai-orchestrator\\resources\\browser-extension';
const POSIX_FOLDER = '/work/ai-orchestrator/resources/browser-extension';
const ID = 'abcdefghijklmnopabcdefghijklmnop';
const OTHER_ID = 'ponmlkjihgfedcbaponmlkjihgfedcba';
const API = ['activeTab', 'storage', 'tabs', 'webRequest', 'webRequestAuthProvider'];

function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    path: WIN_FOLDER,
    location: 4,
    active_permissions: { api: API, explicit_host: ['https://secret.example/*'], manifest_permissions: [] },
    granted_permissions: { api: API, explicit_host: ['<all_urls>'] },
    first_install_time: '13300000000000000',
    ...overrides,
  };
}

function secure(settings: Record<string, unknown>, ui?: Record<string, unknown>): unknown {
  return { extensions: { settings, ...(ui ? { ui } : {}) }, account_info: [{ email: 'person@example.com' }] };
}

const NOW = 1_800_000_000_000;

describe('parseExtensionInstallRecord', () => {
  it('reports an enabled unpacked extension with its API permission names only', () => {
    const record = parseExtensionInstallRecord({
      extensionFolder: WIN_FOLDER,
      platform: 'win32',
      checkedAt: NOW,
      profiles: [{
        profile: 'Default',
        preferences: { extensions: {} },
        securePreferences: secure({ [ID]: entry() }, { developer_mode: true }),
      }],
    });

    expect(record).toEqual({
      checkedAt: NOW,
      profiles: [{
        profile: 'Default',
        extensionId: ID,
        location: 'unpacked',
        enabled: true,
        disableReasons: [],
        reapprovalRequired: false,
        developerMode: true,
        activePermissions: API,
        grantedPermissions: API,
      }],
    });
    expect(WorkerNodeExtensionInstallRecordSchema.safeParse(record).success).toBe(true);
    const serialised = JSON.stringify(record);
    for (const leaked of ['secret.example', 'all_urls', 'person@example.com', 'first_install_time']) {
      expect(serialised).not.toContain(leaked);
    }
  });

  it('matches the folder whatever the slash style, case or trailing separator on Windows', () => {
    const record = parseExtensionInstallRecord({
      extensionFolder: WIN_FOLDER,
      platform: 'win32',
      checkedAt: NOW,
      profiles: [{
        profile: 'Profile 2',
        preferences: {},
        securePreferences: secure({ [ID]: entry({ path: 'c:/users/TESTER/work/ai-orchestrator/resources/browser-extension/' }) }),
      }],
    });
    expect(record.profiles.map((p) => p.profile)).toEqual(['Profile 2']);
  });

  it('is case sensitive on Linux', () => {
    const profiles = [{
      profile: 'Default',
      preferences: {},
      securePreferences: secure({ [ID]: entry({ path: POSIX_FOLDER.toUpperCase() }) }),
    }];
    expect(parseExtensionInstallRecord({ extensionFolder: POSIX_FOLDER, platform: 'linux', checkedAt: NOW, profiles }).profiles).toEqual([]);
  });

  it('flags a permissions-increase disable as needing re-approval', () => {
    const [profile] = parseExtensionInstallRecord({
      extensionFolder: WIN_FOLDER,
      platform: 'win32',
      checkedAt: NOW,
      profiles: [{ profile: 'Default', preferences: {}, securePreferences: secure({ [ID]: entry({ disable_reasons: [1, 2] }) }) }],
    }).profiles;
    expect(profile).toMatchObject({ enabled: false, disableReasons: [1, 2], reapprovalRequired: true });
  });

  it('reads the older bitmask disable_reasons and the legacy state 0', () => {
    const [masked] = parseExtensionInstallRecord({
      extensionFolder: WIN_FOLDER, platform: 'win32', checkedAt: NOW,
      profiles: [{ profile: 'Default', preferences: secure({ [ID]: entry({ disable_reasons: 6 }) }), securePreferences: {} }],
    }).profiles;
    expect(masked).toMatchObject({ enabled: false, disableReasons: [2, 4], reapprovalRequired: true });

    const [legacy] = parseExtensionInstallRecord({
      extensionFolder: WIN_FOLDER, platform: 'win32', checkedAt: NOW,
      profiles: [{ profile: 'Default', preferences: {}, securePreferences: secure({ [ID]: entry({ state: 0 }) }) }],
    }).profiles;
    expect(legacy).toMatchObject({ enabled: false, disableReasons: [], reapprovalRequired: false });
  });

  it('ignores other extensions and extensions at another path', () => {
    const record = parseExtensionInstallRecord({
      extensionFolder: WIN_FOLDER,
      platform: 'win32',
      checkedAt: NOW,
      profiles: [{
        profile: 'Default',
        preferences: {},
        securePreferences: secure({ [OTHER_ID]: entry({ path: 'C:\\Users\\tester\\Other\\browser-extension' }), 'not-an-id': entry() }),
      }],
    });
    expect(record).toEqual({ checkedAt: NOW, profiles: [] });
  });

  it('reports a different install location rather than calling it unpacked', () => {
    const [profile] = parseExtensionInstallRecord({
      extensionFolder: WIN_FOLDER, platform: 'win32', checkedAt: NOW,
      profiles: [{ profile: 'Default', preferences: {}, securePreferences: secure({ [ID]: entry({ location: 1 }) }) }],
    }).profiles;
    expect(profile?.location).toBe('other');
  });

  it('drops permission names that are not plain API names', () => {
    const [profile] = parseExtensionInstallRecord({
      extensionFolder: WIN_FOLDER, platform: 'win32', checkedAt: NOW,
      profiles: [{
        profile: 'Default', preferences: {},
        securePreferences: secure({ [ID]: entry({ active_permissions: { api: ['tabs', 'https://x.example/*', 7, 'a b'] } }) }),
      }],
    }).profiles;
    expect(profile?.activePermissions).toEqual(['tabs']);
  });

  it('says so when Chrome stores disable_reasons in a shape it does not recognise', () => {
    const record = parseExtensionInstallRecord({
      extensionFolder: WIN_FOLDER, platform: 'win32', checkedAt: NOW,
      profiles: [{ profile: 'Default', preferences: {}, securePreferences: secure({ [ID]: entry({ disable_reasons: 'maybe' }) }) }],
    });
    expect(record).toEqual({ checkedAt: NOW, error: 'unrecognised_chrome_format', profiles: [] });
  });
});

describe('readExtensionInstallRecord', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-ext-record-'));
    _resetExtensionInstallRecordCacheForTesting();
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function writeProfile(name: string, prefs: unknown, securePrefs: unknown): void {
    fs.mkdirSync(path.join(root, name), { recursive: true });
    fs.writeFileSync(path.join(root, name, 'Preferences'), JSON.stringify(prefs));
    fs.writeFileSync(path.join(root, name, 'Secure Preferences'), JSON.stringify(securePrefs));
  }

  it('reads the allowed profile folders and ignores every other folder', async () => {
    writeProfile('Default', {}, secure({ [ID]: entry({ path: POSIX_FOLDER }) }));
    writeProfile('Profile 1', {}, secure({}));
    // Same extension entry in folders that are not Chrome profiles: must never be opened.
    writeProfile('System Profile', {}, secure({ [ID]: entry({ path: POSIX_FOLDER }) }));
    writeProfile('Guest Profile', {}, secure({ [ID]: entry({ path: POSIX_FOLDER }) }));
    fs.writeFileSync(path.join(root, 'Local State'), '{"profile":{"info_cache":{"Default":{"name":"Private Name"}}}}');

    const record = await readExtensionInstallRecord({ extensionFolder: POSIX_FOLDER, platform: 'linux', userDataDir: root, now: () => NOW });

    expect(record.error).toBeUndefined();
    expect(record.profiles.map((p) => p.profile)).toEqual(['Default']);
    expect(JSON.stringify(record)).not.toContain('Private Name');
  });

  it('prefers Secure Preferences and falls back to Preferences', async () => {
    writeProfile('Default', secure({ [ID]: entry({ path: POSIX_FOLDER }) }), {});
    const record = await readExtensionInstallRecord({ extensionFolder: POSIX_FOLDER, platform: 'linux', userDataDir: root, now: () => NOW });
    expect(record.profiles[0]?.extensionId).toBe(ID);
  });

  it('tolerates a corrupt profile file and still reads the others', async () => {
    writeProfile('Default', {}, secure({ [ID]: entry({ path: POSIX_FOLDER }) }));
    fs.mkdirSync(path.join(root, 'Profile 1'));
    fs.writeFileSync(path.join(root, 'Profile 1', 'Secure Preferences'), '{not json');
    const record = await readExtensionInstallRecord({ extensionFolder: POSIX_FOLDER, platform: 'linux', userDataDir: root, now: () => NOW });
    expect(record.profiles.map((p) => p.profile)).toEqual(['Default']);
  });

  it('reports a missing Chrome folder as an error, not as "not installed"', async () => {
    const record = await readExtensionInstallRecord({
      extensionFolder: POSIX_FOLDER, platform: 'linux', userDataDir: path.join(root, 'absent'), now: () => NOW,
    });
    expect(record).toEqual({ checkedAt: NOW, error: 'chrome_user_data_not_found', profiles: [] });
  });

  it('reports a Chrome folder that cannot be listed as unreadable, not as missing', async () => {
    // A regular file where the folder should be: readdir fails with ENOTDIR, on every platform.
    const notAFolder = path.join(root, 'not-a-folder');
    fs.writeFileSync(notAFolder, '');
    const record = await readExtensionInstallRecord({
      extensionFolder: POSIX_FOLDER, platform: 'linux', userDataDir: notAFolder, now: () => NOW,
    });
    expect(record).toEqual({ checkedAt: NOW, error: 'chrome_user_data_unreadable', profiles: [] });
    expect(WorkerNodeExtensionInstallRecordSchema.safeParse(record).success).toBe(true);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports a Chrome folder without read permission (EACCES) as unreadable',
    async () => {
      const locked = path.join(root, 'locked');
      fs.mkdirSync(locked);
      writeProfile('locked/Default', {}, secure({ [ID]: entry({ path: POSIX_FOLDER }) }));
      fs.chmodSync(locked, 0o000);
      try {
        const record = await readExtensionInstallRecord({
          extensionFolder: POSIX_FOLDER, platform: 'linux', userDataDir: locked, now: () => NOW,
        });
        expect(record).toEqual({ checkedAt: NOW, error: 'chrome_user_data_unreadable', profiles: [] });
      } finally {
        fs.chmodSync(locked, 0o700);
      }
    },
  );

  it('reports "not installed" as no error and no profiles', async () => {
    writeProfile('Default', {}, secure({}));
    const record = await readExtensionInstallRecord({ extensionFolder: POSIX_FOLDER, platform: 'linux', userDataDir: root, now: () => NOW });
    expect(record).toEqual({ checkedAt: NOW, profiles: [] });
  });

  it('caches for a minute and then reads again', async () => {
    writeProfile('Default', {}, secure({ [ID]: entry({ path: POSIX_FOLDER }) }));
    let clock = NOW;
    // The cached wrapper reads the real platform folder, so only its caching is checked here.
    const first = await getCachedExtensionInstallRecord(POSIX_FOLDER, () => clock);
    clock += 30_000;
    expect(await getCachedExtensionInstallRecord(POSIX_FOLDER, () => clock)).toBe(first);
    clock += 31_000;
    expect(await getCachedExtensionInstallRecord(POSIX_FOLDER, () => clock)).not.toBe(first);
  });
});

describe('chromeUserDataDir', () => {
  it('uses LOCALAPPDATA on Windows and nothing when it is unset', () => {
    expect(chromeUserDataDir('win32', { LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local' })).toBe('C:\\Users\\t\\AppData\\Local\\Google\\Chrome\\User Data');
    expect(chromeUserDataDir('win32', {})).toBeUndefined();
  });
});
