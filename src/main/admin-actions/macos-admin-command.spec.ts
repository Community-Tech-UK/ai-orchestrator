import { describe, expect, it } from 'vitest';
import { buildMacosAdminCommand, FILEVAULT_LOGIN_PROMPT, MAX_OUTPUT_CHARS, READBACK_MARKER, SUDO_PROMPT, suCommand } from './macos-admin-command';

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

  describe('macos-restart-log', () => {
    const build = () => buildMacosAdminCommand({ node: 'ct-test-mac', action: 'macos-restart-log' });

    it('reads boot times and a fixed, bounded window of restart lines from the unified log, and changes nothing', () => {
      const { script } = build();
      expect(script).toContain('BOOT=$(/usr/sbin/sysctl -n kern.boottime | /usr/bin/cut -d " " -f 4 | /usr/bin/tr -d ,) ; '
        + '/usr/bin/sudo -n /usr/bin/log show --style compact --start "$(/bin/date -r $((BOOT-900)) "+%Y-%m-%d %H:%M:%S")" '
        + '--end "$(/bin/date -r $((BOOT+900)) "+%Y-%m-%d %H:%M:%S")" --predicate "');
      expect(script).toContain('process == \\"fdesetup\\"');
      expect(script).toContain('authrestart');
      expect(script).toContain('/usr/bin/last reboot | /usr/bin/head -n 10');
      expect(script).toContain('/usr/sbin/sysctl kern.boottime');
      expect(script).toContain('| /usr/bin/cut -c 1-300 | /usr/bin/tail -n 250');
      expect(script).not.toMatch(/defaults write|killall|usr\/bin\/fdesetup|PlistBuddy|\brm\b/);
      expect(script.indexOf('/usr/bin/sudo -S -p AIOSUDOPROMPT: -v')).toBeLessThan(script.indexOf(READBACK_MARKER));
    });

    it('is a fixed script that fits in one pair of single quotes, and takes no free-form input', () => {
      const { script } = build();
      expect(script).not.toMatch(/['`<>*]/);
      // The only substitutions are the fixed ones that work out the last start time.
      expect(script.match(/\$\(+[^ ]*/g)).toEqual(['$(/usr/sbin/sysctl', '$(/bin/date', '$((BOOT-900))', '$(/bin/date', '$((BOOT+900))']);
      expect(suCommand(script)).toBe(`/usr/bin/su ctadmin -c '${script}'`);
    });

    it('hands back the lines without the sudo prompt or end marker, and confirms only when the script reached its end', () => {
      const { output, readbackConfirms } = build();
      const lines = ['Boot times', `${SUDO_PROMPT}`, 'line one', 'line two', 'AIO-RESTART-LOG-END'];
      expect(readbackConfirms(lines)).toBe(true);
      expect(readbackConfirms(['Boot times', 'line one'])).toBe(false);
      expect(output!(lines)).toBe('Boot times\nline one\nline two');
    });

    it('limits the text it returns, keeping the newest lines', () => {
      const { output } = build();
      const many = Array.from({ length: 5000 }, (_, index) => `${String(index).padStart(5, '0')} ${'x'.repeat(40)}`);
      const text = output!(many);
      expect(text.length).toBeLessThanOrEqual(MAX_OUTPUT_CHARS + 30);
      expect(text.startsWith('[earlier lines cut]')).toBe(true);
      expect(text.endsWith(many.at(-1)!)).toBe(true);
    });

    it('allows longer than a minute for the log to be read', () => {
      expect(build().timeoutMs).toBeGreaterThan(60_000);
    });
  });

  describe('macos-authrestart', () => {
    const build = () => buildMacosAdminCommand({ node: 'ct-test-mac', action: 'macos-authrestart' });

    it('checks support and the FileVault user list as root, and only then restarts, reading the login from stdin', () => {
      const { script } = build();
      expect(script.startsWith('/usr/bin/sudo -S -p AIOSUDOPROMPT: /usr/bin/fdesetup supportsauthrestart | /usr/bin/grep -qx true || '
        + '{ /bin/echo AIO-ADMIN-READBACK ; /bin/echo AIO-REFUSED-NOT-SUPPORTED ; exit 0 ; } ; '
        + '/usr/bin/sudo -S -p AIOSUDOPROMPT: /usr/bin/fdesetup list | /usr/bin/grep -q "^ctadmin," || '
        + '{ /bin/echo AIO-ADMIN-READBACK ; /bin/echo AIO-REFUSED-NOT-FILEVAULT-USER ; exit 0 ; } ; ')).toBe(true);
      expect(script.indexOf('authrestart -inputplist')).toBeGreaterThan(script.indexOf('AIO-REFUSED-NOT-FILEVAULT-USER'));
      expect(script).toContain('/bin/stty -echo ; /bin/echo AIOPLISTREADY: ; read -r LOGIN ; '
        + 'if printf "%s" "$LOGIN" | /usr/bin/sudo -n /usr/bin/fdesetup authrestart -inputplist ; then');
      expect(script.match(/authrestart/g)).toHaveLength(1 + 1); // the supportsauthrestart check and the restart itself
      expect(FILEVAULT_LOGIN_PROMPT).toBe('AIOPLISTREADY:');
    });

    it('puts no password, plist or file in the script, and never exports the login it reads', () => {
      const { script } = build();
      expect(script).not.toMatch(/['`<>*]|Password|<plist|\.plist|\bexport\b|-i?password/i);
      expect(script.match(/\$\w+/g)).toEqual(['$LOGIN']);
      expect(script).not.toContain('-inputplist /');
      expect(suCommand(script)).toBe(`/usr/bin/su ctadmin -c '${script}'`);
    });

    it('turns each refusal into a plain reason, and treats only the restart line as success', () => {
      const { refusal, readbackConfirms, restartsMac, needsFileVaultLogin } = build();
      expect(refusal!(['AIO-REFUSED-NOT-SUPPORTED'])).toMatch(/cannot do an authenticated restart.*not restarted/);
      expect(refusal!(['AIO-REFUSED-NOT-FILEVAULT-USER'])).toMatch(/ctadmin is not on the test Mac's list of FileVault users.*not restarted/);
      expect(refusal!(['AIO-RESTART-REFUSED'])).toMatch(/refused the authenticated restart/);
      expect(refusal!(['AIO-RESTART-REQUESTED'])).toBeNull();
      expect(readbackConfirms(['AIO-RESTART-REQUESTED'])).toBe(true);
      expect(readbackConfirms(['AIO-REFUSED-NOT-SUPPORTED'])).toBe(false);
      expect(readbackConfirms([])).toBe(false);
      expect(restartsMac && needsFileVaultLogin).toBe(true);
    });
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
