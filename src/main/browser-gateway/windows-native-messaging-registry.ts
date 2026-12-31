import { execFileSync as defaultExecFileSync } from 'node:child_process';

const CHROME_NATIVE_MESSAGING_REGISTRY_ROOT =
  'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts';

/**
 * What a host's registry entry holds. `absent` only when Windows said the key or value does not exist; a value of another
 * type (a REG_EXPAND_SZ, say) is `other`, and a query that failed for any other reason is `unreadable`, so a caller that
 * must not register over someone else's entry can tell "nothing there" from "could not tell".
 */
export type WindowsNativeMessagingRegistration =
  | { state: 'absent' }
  | { state: 'path'; path: string }
  | { state: 'other' }
  | { state: 'unreadable' };

export interface WindowsNativeMessagingRegistry {
  readManifestPath(hostName: string): WindowsNativeMessagingRegistration;
  registerHost(hostName: string, manifestPath: string): boolean;
  unregisterHost(hostName: string): boolean;
}

export interface WindowsNativeMessagingRegistryOptions {
  execFileSync?: typeof defaultExecFileSync;
}

export function createWindowsNativeMessagingRegistry(
  options: WindowsNativeMessagingRegistryOptions = {},
): WindowsNativeMessagingRegistry {
  const execFileSync = options.execFileSync ?? defaultExecFileSync;
  return {
    readManifestPath(hostName: string): WindowsNativeMessagingRegistration {
      if (process.platform !== 'win32') {
        return { state: 'absent' };
      }
      let output: string;
      try {
        output = execFileSync('reg', [
          'QUERY',
          windowsNativeMessagingHostRegistryKey(hostName),
          '/ve',
        ], { stdio: 'pipe' }).toString();
      } catch (error) {
        return isMissingKeyOrValue(error) ? { state: 'absent' } : { state: 'unreadable' };
      }
      return parseDefaultRegistryValue(output);
    },
    registerHost(hostName: string, manifestPath: string): boolean {
      if (process.platform !== 'win32') {
        return true;
      }
      try {
        execFileSync('reg', [
          'ADD',
          windowsNativeMessagingHostRegistryKey(hostName),
          '/ve',
          '/t',
          'REG_SZ',
          '/d',
          manifestPath,
          '/f',
        ], { stdio: 'ignore' });
        return true;
      } catch {
        return false;
      }
    },
    unregisterHost(hostName: string): boolean {
      if (process.platform !== 'win32') {
        return true;
      }
      try {
        execFileSync('reg', [
          'DELETE',
          windowsNativeMessagingHostRegistryKey(hostName),
          '/f',
        ], { stdio: 'ignore' });
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function windowsNativeMessagingHostRegistryKey(hostName: string): string {
  return `${CHROME_NATIVE_MESSAGING_REGISTRY_ROOT}\\${hostName}`;
}

function parseDefaultRegistryValue(output: string): WindowsNativeMessagingRegistration {
  const valueLine = output
    .split(/\r?\n/)
    .map((line) => line.trimStart())
    .find((line) => /\bREG_[A-Z_]+\b/.test(line));
  if (!valueLine) {
    return { state: 'unreadable' };
  }
  // The row is the value's name, its type and its data, with four spaces between them and nothing after the data. The type is
  // the first REG_ word: the data is anyone's text and may hold such a word itself, so only the first one says which type the
  // value is. The data is kept exactly as stored, spaces and case included, so a caller deciding whether the value is its own
  // compares the very text Windows holds; a row of any other shape is not read as a path.
  const match = /^(?:.*?\s)?(REG_[A-Z0-9_]+)(?: {4}(.*))?$/.exec(valueLine);
  if (match?.[1] !== 'REG_SZ') {
    return { state: 'other' };
  }
  const value = match[2];
  return value ? { state: 'path', path: value } : { state: 'other' };
}

/**
 * reg.exe exits 1 for every failure and says which only in its message, so only its "unable to find" message (the
 * English text; other display languages read as unreadable, which callers treat as "could not tell") counts as absent.
 */
function isMissingKeyOrValue(error: unknown): boolean {
  const stderr = (error as { stderr?: unknown } | null)?.stderr;
  const text = Buffer.isBuffer(stderr) ? stderr.toString() : typeof stderr === 'string' ? stderr : '';
  return /unable to find the specified registry key or value/i.test(text);
}
