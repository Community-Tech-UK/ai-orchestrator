const TEMPORARY_FOLDER = /^(?:\/private)?\/(?:tmp|var\/folders)\/./;

/** The project folder is already resolved. Windows may use a custom temporary directory on any drive. */
export function isInTemporaryFolder(folder: string, systemTemp: string): boolean {
  if (TEMPORARY_FOLDER.test(folder)) return true;
  const windows = systemTemp.includes('\\') || /^[a-z]:\//i.test(systemTemp);
  const normalize = (path: string) => windows ? path.replaceAll('\\', '/').toLowerCase() : path;
  const root = normalize(systemTemp).replace(/\/+$/, '');
  if (!root || /^[a-z]:$/i.test(root)) return false;
  return normalize(folder).startsWith(root + '/') && folder.length > root.length + 1;
}

/**
 * A chat an agent opened in a temporary folder to try something out. Project checks and account trials start
 * `automationHidden`, so it follows the hidden automation rules: out of the project lists while it works
 * normally, back when it fails or waits for a person, and shown for good once the person takes it over.
 * No automation owns it, which is what tells it apart from a hidden automation's own session.
 */
export function isThrowawayChat(metadata: Record<string, unknown> | undefined): boolean {
  return metadata?.['automationHidden'] === true
    && metadata['automationRevealed'] !== true
    && typeof metadata['automationId'] !== 'string';
}
