/**
 * The app's one "Spare time" ticket reader, wired to the real settings, connection and folder links. One reader, so the
 * 15-minute list is shared by every caller. Kept apart from the reader so its tests never load the app's singletons.
 */
import { getSettingsManager } from '../core/config/settings-manager';
import { getLinearConnectionService } from '../plan-queue/linear/linear-connection-singleton';
import { getLinearFolderLinkService } from '../plan-queue/linear/linear-folder-links-singleton';
import { isLinearTeamReady } from '../plan-queue/linear/linear-team-rules-singleton';
import { SpareTimeReader } from './spare-time-reader';

let instance: SpareTimeReader | null = null;

export function getSpareTimeReader(): SpareTimeReader {
  instance ??= new SpareTimeReader({
    connectionReason: () => getLinearConnectionService().reasonToHold(),
    readTeams: () => getSettingsManager().getAll().planQueueLinearTeams ?? [],
    isTeamReady: isLinearTeamReady,
    readLinks: () => getLinearFolderLinkService().readAll(),
    now: () => Date.now(),
  });
  return instance;
}

export function _resetSpareTimeReaderForTesting(): void {
  instance = null;
}
