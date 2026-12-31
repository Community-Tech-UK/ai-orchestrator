import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWindowsNativeMessagingRegistry } from './windows-native-messaging-registry';

const originalPlatform = process.platform;
const HOST = 'com.ai_orchestrator.browser_gateway_relay_test_0123456789ab';

function regError(stderr: string): Error {
  return Object.assign(new Error('Command failed: reg QUERY'), { status: 1, stderr: Buffer.from(stderr) });
}

describe('createWindowsNativeMessagingRegistry readManifestPath', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
  });

  const read = (answer: () => Buffer) => {
    const execFileSync = vi.fn(answer);
    const result = createWindowsNativeMessagingRegistry({ execFileSync: execFileSync as never }).readManifestPath(HOST);
    expect(execFileSync).toHaveBeenCalledWith('reg', ['QUERY', `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST}`, '/ve'], { stdio: 'pipe' });
    return result;
  };

  it('reads a REG_SZ default value as the manifest path', () => {
    expect(read(() => Buffer.from(`\r\nHKEY_CURRENT_USER\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST}\r\n    (Default)    REG_SZ    C:\\Temp\\w\\${HOST}.json\r\n\r\n`)))
      .toEqual({ state: 'path', path: `C:\\Temp\\w\\${HOST}.json` });
  });

  it('keeps the stored text exactly, spaces and case included, so a caller compares what Windows holds', () => {
    expect(read(() => Buffer.from(`\r\n    (Default)    REG_SZ    C:\\Temp\\w\\${HOST}.json \r\n`)))
      .toEqual({ state: 'path', path: `C:\\Temp\\w\\${HOST}.json ` });
    expect(read(() => Buffer.from(`\r\n    (Default)    REG_SZ      C:\\TEMP\\W\\${HOST}.json\r\n`)))
      .toEqual({ state: 'path', path: `  C:\\TEMP\\W\\${HOST}.json` });
  });

  it('calls a value of another type other, not absent', () => {
    expect(read(() => Buffer.from(`\r\n    (Default)    REG_EXPAND_SZ    %TEMP%\\other\\${HOST}.json\r\n`))).toEqual({ state: 'other' });
  });

  it('takes the type from the row\'s type column, never from a REG_ word in the data', () => {
    // Someone else's expandable value whose text ends in what looks like this worker's own manifest path.
    expect(read(() => Buffer.from(`\r\n    (Default)    REG_EXPAND_SZ    %TEMP%\\x REG_SZ C:\\Temp\\w\\${HOST}.json\r\n`)))
      .toEqual({ state: 'other' });
    // And a plain string whose text holds another type's name is still read whole.
    expect(read(() => Buffer.from(`\r\n    (Default)    REG_SZ    C:\\REG_EXPAND_SZ dir\\${HOST}.json\r\n`)))
      .toEqual({ state: 'path', path: `C:\\REG_EXPAND_SZ dir\\${HOST}.json` });
  });

  it('calls only Windows\'s "unable to find" answer absent, and any other failure unreadable', () => {
    expect(read(() => { throw regError('ERROR: The system was unable to find the specified registry key or value.\r\n'); }))
      .toEqual({ state: 'absent' });
    expect(read(() => { throw regError('ERROR: Access is denied.\r\n'); })).toEqual({ state: 'unreadable' });
    expect(read(() => { throw new Error('spawn reg ENOENT'); })).toEqual({ state: 'unreadable' });
    expect(read(() => Buffer.from('\r\n'))).toEqual({ state: 'unreadable' });
  });
});
