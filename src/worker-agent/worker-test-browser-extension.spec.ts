import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyExtensionWithRelayHostName } from './worker-test-browser-extension';

const REAL_BACKGROUND = path.resolve(__dirname, '../../resources/browser-extension/background.js');
const HOME_BASE = 'com.ai_orchestrator.browser_gateway_relay_home_base';
const TEST_HOST = 'com.ai_orchestrator.browser_gateway_relay_test_0123456789ab';
let scratch: string;
let source: string;
let target: string;

beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-copy-'));
  source = path.join(scratch, 'source');
  target = path.join(scratch, 'target');
  fs.mkdirSync(path.join(source, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(source, 'manifest.json'), '{"key":"AAAA"}');
  fs.writeFileSync(path.join(source, 'nested', 'popup.js'), 'popup');
});
afterEach(() => fs.rmSync(scratch, { recursive: true, force: true }));

const LIST = `const BRIDGE_DEFINITIONS = [\n  { hostName: 'a.local', kind: 'local' },\n  { hostName: 'a.relay', kind: 'relay' },\n  { hostName: HOME_BASE_RELAY_HOST_NAME, kind: 'relay' },\n];\n`;
const writeBackground = (text: string) => fs.writeFileSync(path.join(source, 'background.js'), text);

describe('copyExtensionWithRelayHostName', () => {
  it('copies the whole folder and rewrites only the third bridge name', () => {
    writeBackground(`const RELAY_HOST_NAME = 'x';\nconst HOME_BASE_RELAY_HOST_NAME = '${HOME_BASE}';\n${LIST}const more = 1;\n`);
    expect(copyExtensionWithRelayHostName(source, target, TEST_HOST)).toBeUndefined();
    expect(fs.readFileSync(path.join(target, 'background.js'), 'utf8'))
      .toBe(`const RELAY_HOST_NAME = 'x';\nconst HOME_BASE_RELAY_HOST_NAME = '${TEST_HOST}';\nconst BRIDGE_DEFINITIONS = [\n  { hostName: HOME_BASE_RELAY_HOST_NAME, kind: 'relay' },\n];\nconst more = 1;\n`);
    expect(fs.readFileSync(path.join(target, 'manifest.json'), 'utf8')).toBe('{"key":"AAAA"}');
    expect(fs.readFileSync(path.join(target, 'nested', 'popup.js'), 'utf8')).toBe('popup');
    expect(fs.readFileSync(path.join(source, 'background.js'), 'utf8')).toContain(HOME_BASE);
  });

  it('replaces an earlier copy instead of merging into it', () => {
    writeBackground(`const HOME_BASE_RELAY_HOST_NAME = '${HOME_BASE}';\n${LIST}`);
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'stale.js'), 'old');
    expect(copyExtensionWithRelayHostName(source, target, TEST_HOST)).toBeUndefined();
    expect(fs.existsSync(path.join(target, 'stale.js'))).toBe(false);
  });

  it('refuses a build with no such bridge, or one already pointing elsewhere, and makes no copy', () => {
    writeBackground(`const HOME_BASE_RELAY_HOST_NAME = 'com.example.somewhere_else';\n`);
    expect(copyExtensionWithRelayHostName(source, target, TEST_HOST)).toBe('test_browser_extension_has_no_test_bridge');
    writeBackground('const nothing = 1;\n');
    expect(copyExtensionWithRelayHostName(source, target, TEST_HOST)).toBe('test_browser_extension_has_no_test_bridge');
    writeBackground(`const HOME_BASE_RELAY_HOST_NAME = '${HOME_BASE}';\nconst BRIDGE_DEFINITIONS = bridges();\n`);
    expect(copyExtensionWithRelayHostName(source, target, TEST_HOST)).toBe('test_browser_extension_has_no_test_bridge');
    expect(fs.existsSync(target)).toBe(false);
  });

  it('refuses a missing script and any host name that is not a test name', () => {
    expect(copyExtensionWithRelayHostName(source, target, TEST_HOST)).toBe('test_browser_extension_unreadable');
    writeBackground(`const HOME_BASE_RELAY_HOST_NAME = '${HOME_BASE}';\n${LIST}`);
    for (const name of [HOME_BASE, 'com.ai_orchestrator.browser_gateway_relay', 'com.ai_orchestrator.browser_gateway_relay_test_XYZ', `${TEST_HOST}'; evil()`]) {
      expect(copyExtensionWithRelayHostName(source, target, name)).toBe('test_browser_host_name_invalid');
    }
    expect(fs.existsSync(target)).toBe(false);
  });

  it('leaves the shipped extension connecting to the test host only, never an installed one', () => {
    fs.rmSync(path.join(source, 'manifest.json'));
    fs.writeFileSync(path.join(source, 'background.js'), fs.readFileSync(REAL_BACKGROUND, 'utf8'));
    expect(copyExtensionWithRelayHostName(source, target, TEST_HOST)).toBeUndefined();
    const copied = fs.readFileSync(path.join(target, 'background.js'), 'utf8');
    const names = [...copied.matchAll(/^const (\w+) = '(com\.ai_orchestrator\.browser_gateway[\w.]*)';$/gm)];
    const definitions = /^const BRIDGE_DEFINITIONS = \[([\s\S]*?)^\];$/m.exec(copied)?.[1] ?? '';
    const used = names.filter(([, constant]) => new RegExp(`hostName: ${constant}\\b`).test(definitions));
    expect(used.map(([, , host]) => host)).toEqual([TEST_HOST]);
    expect(definitions.match(/hostName:/g)).toHaveLength(1);
  });
});
