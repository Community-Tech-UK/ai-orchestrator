import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// A random id saved once in the user-data directory tells two Harnesses apart,
// whether they share a computer or a directory layout on two computers. It is
// stable over restarts and network changes (the hostname was not: a Mac that
// moves network can change it, and its sessions then lost their own tabs).
// The session id travels with its owner, so a command's answer can be credited to the session the extension saw.
const ownerContext = new AsyncLocalStorage<{ owner: string; instanceId: string }>();
const installIds = new Map<string, string>();
const INSTALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function installIdOf(directory: string): string {
  const known = installIds.get(directory);
  if (known) return known;
  const folder = join(directory, 'browser-gateway');
  const file = join(folder, 'session-owner-id');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  let id: string;
  try {
    id = randomUUID();
    writeFileSync(file, id, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    id = readFileSync(file, 'utf8').trim();
    // An empty or damaged file (a crash mid-write) never gave out an owner, so replace it.
    if (!INSTALL_ID.test(id)) {
      id = randomUUID();
      writeFileSync(file, id, { mode: 0o600 });
    }
  }
  installIds.set(directory, id);
  return id;
}

export function withBrowserSession<T>(userDataPath: string, instanceId: string, work: () => T): T {
  const directory = resolve(userDataPath);
  const owner = createHash('sha256').update(installIdOf(directory)).update('\0').update(directory)
    .update('\0').update(instanceId).digest('hex');
  return ownerContext.run({ owner, instanceId }, work);
}

export function currentBrowserSessionOwner(): string | undefined {
  return ownerContext.getStore()?.owner;
}

/** The session whose browser owner the current work carries (the one the extension claims tabs for), if any. */
export function currentBrowserSessionInstanceId(): string | undefined {
  return ownerContext.getStore()?.instanceId;
}

let sessionUserDataPath: (() => string) | undefined;

/** Set once at startup to the same user-data path the RPC server stamps owners with. */
export function setBrowserSessionUserDataPathProvider(provider: (() => string) | undefined): void {
  sessionUserDataPath = provider;
}

/**
 * Run Harness-initiated work (not an RPC call) as one session's browser owner,
 * so the extension treats it as that session's own command on a tab the
 * session holds. Without a provider (unit tests) the work runs owner-less.
 */
export function withBrowserSessionOfInstance<T>(instanceId: string, work: () => T): T {
  return sessionUserDataPath ? withBrowserSession(sessionUserDataPath(), instanceId, work) : work();
}
