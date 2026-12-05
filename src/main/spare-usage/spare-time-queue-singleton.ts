/**
 * The app's one spare-time queue, wired to the real settings, connection and folder links. One queue, so the 15-minute
 * read is shared by every caller. Kept apart from the queue so its tests never load the app's singletons.
 */
import { getSettingsManager } from '../core/config/settings-manager';
import { getLinearConnectionService } from '../plan-queue/linear/linear-connection-singleton';
import { getLinearFolderLinkService } from '../plan-queue/linear/linear-folder-links-singleton';
import { isLinearTeamReady } from '../plan-queue/linear/linear-team-rules-singleton';
import { SpareTimeQueue, type SpareQueue } from './spare-time-queue';

let instance: SpareTimeQueue | null = null;

export function getSpareTimeQueue(): SpareTimeQueue {
  instance ??= new SpareTimeQueue({
    connectionReason: () => getLinearConnectionService().reasonToHold(),
    readTeams: () => getSettingsManager().getAll().planQueueLinearTeams ?? [],
    isTeamReady: isLinearTeamReady,
    readLinks: () => getLinearFolderLinkService().readAll(),
    now: () => Date.now(),
  });
  return instance;
}

/** The queue, kept for 15 minutes; `refresh` reads again. */
export function readSpareQueue(options: { refresh?: boolean } = {}): Promise<SpareQueue> {
  return getSpareTimeQueue().read(options);
}

export function _resetSpareTimeQueueForTesting(): void {
  instance = null;
}
