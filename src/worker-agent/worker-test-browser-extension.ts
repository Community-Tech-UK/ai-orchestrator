import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * The extension's third relay bridge connects to this one fixed name. A Windows test browser must not use it (the real
 * workers' registry keys are machine-wide), so its private copy of the extension has this one constant rewritten.
 * The extension opens a connection for every entry in its bridge list, so the copy's list is cut down to that one entry:
 * the installed local and relay hosts are never connected to, polled or sent share events.
 */
const HOME_BASE_HOST_CONSTANT = /^const HOME_BASE_RELAY_HOST_NAME = '(com\.ai_orchestrator\.browser_gateway_relay_home_base)';$/m;
/** The list the extension opens a native-host connection for, one per entry. */
const BRIDGE_DEFINITIONS_LIST = /^const BRIDGE_DEFINITIONS = \[\r?\n(?: {2}\{[^\r\n]*\},\r?\n)+\];$/m;
const TEST_HOST_NAME = /^com\.ai_orchestrator\.browser_gateway_relay_test_[0-9a-f]{12}$/;

/**
 * Copies the unpacked extension to `target`, points its third bridge at `hostName` and drops the other two bridges.
 * Returns undefined on success, or a stable refusal reason. A build with no such bridge (an older one) is refused before anything is copied, so a worker never
 * loads a copy that would silently connect to a real worker's name. The source folder is only read.
 */
export function copyExtensionWithRelayHostName(source: string, target: string, hostName: string): string | undefined {
  if (!TEST_HOST_NAME.test(hostName)) return 'test_browser_host_name_invalid';
  const script = path.join(source, 'background.js');
  let text: string;
  try {
    text = fs.readFileSync(script, 'utf8');
  } catch {
    return 'test_browser_extension_unreadable';
  }
  if (!HOME_BASE_HOST_CONSTANT.test(text) || !BRIDGE_DEFINITIONS_LIST.test(text)) return 'test_browser_extension_has_no_test_bridge';
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(source, target, { recursive: true });
  fs.writeFileSync(
    path.join(target, 'background.js'),
    text
      .replace(HOME_BASE_HOST_CONSTANT, `const HOME_BASE_RELAY_HOST_NAME = '${hostName}';`)
      .replace(BRIDGE_DEFINITIONS_LIST, `const BRIDGE_DEFINITIONS = [\n  { hostName: HOME_BASE_RELAY_HOST_NAME, kind: 'relay' },\n];`),
  );
  return undefined;
}
