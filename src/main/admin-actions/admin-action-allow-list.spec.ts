import { describe, expect, it } from 'vitest';
import {
  ADMIN_ACTIONS,
  SPOTLIGHT_EXCLUDE_ROOTS,
  describeAdminAction,
  parseAdminActionRequest,
  validateSpotlightPath,
} from './admin-action-allow-list';

const REMOTE_CHECKS = '/Users/suas/remote-checks';

describe('the administrator action allow-list', () => {
  it('accepts exactly the seven named actions, each on its own computer', () => {
    expect([...ADMIN_ACTIONS]).toEqual([
      'macos-auto-updates-off',
      'macos-auto-updates-on',
      'macos-spotlight-exclude-path',
      'macos-restart-log',
      'macos-authrestart',
      'windows-create-harnessmonitor',
      'windows-remove-harnessmonitor',
    ]);
    expect(parseAdminActionRequest({ node: 'ct-test-mac', action: 'macos-auto-updates-off' })).toEqual({ node: 'ct-test-mac', action: 'macos-auto-updates-off' });
    expect(parseAdminActionRequest({ node: 'ct-test-mac', action: 'macos-auto-updates-on' }).action).toBe('macos-auto-updates-on');
    expect(parseAdminActionRequest({ node: 'ct-test-mac', action: 'macos-spotlight-exclude-path', path: REMOTE_CHECKS })).toMatchObject({ path: REMOTE_CHECKS });
    expect(parseAdminActionRequest({ node: 'ct-test-mac', action: 'macos-restart-log' }).action).toBe('macos-restart-log');
    expect(parseAdminActionRequest({ node: 'ct-test-mac', action: 'macos-authrestart' }).action).toBe('macos-authrestart');
    expect(parseAdminActionRequest({ node: 'windows-pc', action: 'windows-create-harnessmonitor' }).node).toBe('windows-pc');
    expect(parseAdminActionRequest({ node: 'windows-pc', action: 'windows-remove-harnessmonitor' }).node).toBe('windows-pc');
  });

  it.each([
    ['an unknown action', { node: 'ct-test-mac', action: 'macos-erase-disk' }, /allowed administrator actions/],
    ['a free-form command', { node: 'ct-test-mac', action: 'sudo rm -rf /' }, /allowed administrator actions/],
    ['an unknown computer', { node: 'prod-server', action: 'macos-auto-updates-off' }, /allowed computers/],
    ['a Mac action on the PC', { node: 'windows-pc', action: 'macos-auto-updates-off' }, /runs on ct-test-mac, not on windows-pc/],
    ['a PC action on the Mac', { node: 'ct-test-mac', action: 'windows-create-harnessmonitor' }, /runs on windows-pc, not on ct-test-mac/],
    ['a missing folder', { node: 'ct-test-mac', action: 'macos-spotlight-exclude-path' }, /Give the folder/],
    ['a folder on an action that takes none', { node: 'ct-test-mac', action: 'macos-auto-updates-off', path: REMOTE_CHECKS }, /takes no folder/],
    ['the restart log on the PC', { node: 'windows-pc', action: 'macos-restart-log' }, /runs on ct-test-mac, not on windows-pc/],
    ['the authenticated restart on the PC', { node: 'windows-pc', action: 'macos-authrestart' }, /runs on ct-test-mac, not on windows-pc/],
    ['a folder on the restart log', { node: 'ct-test-mac', action: 'macos-restart-log', path: REMOTE_CHECKS }, /takes no folder/],
    ['a folder on the authenticated restart', { node: 'ct-test-mac', action: 'macos-authrestart', path: REMOTE_CHECKS }, /takes no folder/],
    ['a time window for the restart log', { node: 'ct-test-mac', action: 'macos-restart-log', last: '30d' }, /./],
    ['an extra field', { node: 'ct-test-mac', action: 'macos-auto-updates-off', command: 'id' }, /./],
    ['nothing at all', null, /./],
    ['a non-object', 'macos-auto-updates-off', /./],
  ])('refuses %s', (_label, input, message) => {
    expect(() => parseAdminActionRequest(input)).toThrow(message);
  });

  it('describes every action in plain words for the approval card', () => {
    for (const action of ADMIN_ACTIONS) {
      const node = action.startsWith('macos-') ? 'ct-test-mac' as const : 'windows-pc' as const;
      const { ask, done } = describeAdminAction({ node, action, ...(action === 'macos-spotlight-exclude-path' ? { path: REMOTE_CHECKS } : {}) });
      expect(ask.length).toBeGreaterThan(20);
      expect(done.length).toBeGreaterThan(20);
    }
    expect(describeAdminAction({ node: 'ct-test-mac', action: 'macos-spotlight-exclude-path', path: REMOTE_CHECKS }).ask).toContain(REMOTE_CHECKS);
  });
});

describe('validating the Spotlight folder', () => {
  it.each([...SPOTLIGHT_EXCLUDE_ROOTS, `${REMOTE_CHECKS}/some-run_1.2`, '/Users/suas/work/project/node_modules'])('accepts %s', (path) => {
    expect(validateSpotlightPath(path)).toBe(path);
  });

  it('drops one trailing slash', () => {
    expect(validateSpotlightPath(`${REMOTE_CHECKS}/`)).toBe(REMOTE_CHECKS);
  });

  it.each([
    ['a relative path', 'remote-checks'],
    ['a home shortcut', '~/remote-checks'],
    ['an empty string', ''],
    ['a newline', `${REMOTE_CHECKS}\n/etc`],
    ['a carriage return', `${REMOTE_CHECKS}\r`],
    ['a space', `${REMOTE_CHECKS}/two words`],
    ['a semicolon', `${REMOTE_CHECKS}/a;id`],
    ['an ampersand', `${REMOTE_CHECKS}/a&&id`],
    ['a pipe', `${REMOTE_CHECKS}/a|id`],
    ['a dollar sign', `${REMOTE_CHECKS}/$HOME`],
    ['a command substitution', `${REMOTE_CHECKS}/$(id)`],
    ['a backtick', `${REMOTE_CHECKS}/\`id\``],
    ['a single quote', `${REMOTE_CHECKS}/a'b`],
    ['a double quote', `${REMOTE_CHECKS}/a"b`],
    ['a backslash', `${REMOTE_CHECKS}/a\\b`],
    ['a glob', `${REMOTE_CHECKS}/*`],
    ['a redirect', `${REMOTE_CHECKS}/a>b`],
    ['a parent step', `${REMOTE_CHECKS}/../../etc`],
    ['a dot step', `${REMOTE_CHECKS}/./a`],
    ['a double slash', `${REMOTE_CHECKS}//a`],
    ['the root', '/'],
    ['a folder outside the allowed roots', '/Users/suas/Documents'],
    ['a folder that only starts like an allowed root', '/Users/suas/remote-checks-old'],
    ['a system folder', '/System/Library'],
    ['a very long path', `${REMOTE_CHECKS}/${'a'.repeat(300)}`],
  ])('refuses %s', (_label, path) => {
    expect(() => validateSpotlightPath(path)).toThrow();
    expect(() => parseAdminActionRequest({ node: 'ct-test-mac', action: 'macos-spotlight-exclude-path', path })).toThrow();
  });
});
