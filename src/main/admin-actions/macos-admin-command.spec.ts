import { describe, expect, it } from 'vitest';
import { buildMacosAdminCommand, READBACK_MARKER, suCommand } from './macos-admin-command';

const FOLDER = '/Users/suas/remote-checks';

describe('test Mac administrator commands', () => {
  it('turns automatic macOS update installation and download off, then reads both back', () => {
    const { script, readbackConfirms } = buildMacosAdminCommand({ node: 'ct-test-mac', action: 'macos-auto-updates-off' });
    expect(script).toContain('defaults write /Library/Preferences/com.apple.SoftwareUpdate AutomaticallyInstallMacOSUpdates -bool false');
    expect(script).toContain('defaults write /Library/Preferences/com.apple.SoftwareUpdate AutomaticDownload -bool false');
    expect(script).toContain(READBACK_MARKER);
    expect(readbackConfirms(['0', '0'])).toBe(true);
    expect(readbackConfirms(['0', '1'])).toBe(false);
    expect(readbackConfirms(['0'])).toBe(false);
  });

  it('turns them back on', () => {
    const { script, readbackConfirms } = buildMacosAdminCommand({ node: 'ct-test-mac', action: 'macos-auto-updates-on' });
    expect(script).toContain('AutomaticallyInstallMacOSUpdates -bool true');
    expect(script).toContain('AutomaticDownload -bool true');
    expect(readbackConfirms(['1', '1'])).toBe(true);
    expect(readbackConfirms(['0', '0'])).toBe(false);
  });

  it('adds the folder to the Spotlight Privacy list once, restarts the indexer and reads the list back', () => {
    const { script, readbackConfirms } = buildMacosAdminCommand({ node: 'ct-test-mac', action: 'macos-spotlight-exclude-path', path: FOLDER });
    expect(script).toContain(`/usr/bin/grep -qxF "    ${FOLDER}" || `);
    expect(script).toContain(`/usr/libexec/PlistBuddy -c "Add :Exclusions: string ${FOLDER}" /System/Volumes/Data/.Spotlight-V100/VolumeConfiguration.plist`);
    expect(script).toContain('/usr/bin/killall mds');
    expect(readbackConfirms(['Array {', `    ${FOLDER}`, '}'])).toBe(true);
    expect(readbackConfirms(['Array {', '    /Users/suas/other', '}'])).toBe(false);
  });

  it('runs every privileged step through sudo with a fixed prompt and reads the password from the terminal', () => {
    const scripts = [
      buildMacosAdminCommand({ node: 'ct-test-mac', action: 'macos-auto-updates-off' }).script,
      buildMacosAdminCommand({ node: 'ct-test-mac', action: 'macos-spotlight-exclude-path', path: FOLDER }).script,
    ];
    for (const script of scripts) {
      const privileged = script.match(/\/usr\/bin\/sudo [^|;&]*/g) ?? [];
      expect(privileged.length).toBeGreaterThan(0);
      for (const step of privileged) expect(step).toMatch(/^\/usr\/bin\/sudo -S -p AIOSUDOPROMPT: \//);
      expect(script).not.toMatch(/-A\b|SUDO_ASKPASS/);
    }
  });

  it.each([
    ['macos-auto-updates-off'],
    ['macos-spotlight-exclude-path'],
  ] as const)('builds %s from constants and the folder only, with no single quote and no substitution', (action) => {
    const { script } = buildMacosAdminCommand({ node: 'ct-test-mac', action, ...(action === 'macos-spotlight-exclude-path' ? { path: FOLDER } : {}) });
    expect(script).not.toMatch(/['`\\$<>*?]|\$\(/);
    expect(suCommand(script)).toBe(`/usr/bin/su ctadmin -c '${script}'`);
  });

  it('refuses a folder that did not come through validation', () => {
    expect(() => buildMacosAdminCommand({ node: 'ct-test-mac', action: 'macos-spotlight-exclude-path', path: '/Users/suas/work/x; id' })).toThrow();
    expect(() => buildMacosAdminCommand({ node: 'ct-test-mac', action: 'macos-spotlight-exclude-path' })).toThrow(/folder/);
  });

  it('refuses a Windows action', () => {
    expect(() => buildMacosAdminCommand({ node: 'windows-pc', action: 'windows-create-harnessmonitor' })).toThrow(/does not run on the test Mac/);
  });

  it('refuses to wrap a script that holds a single quote', () => {
    expect(() => suCommand('echo \'x\'')).toThrow();
  });
});
