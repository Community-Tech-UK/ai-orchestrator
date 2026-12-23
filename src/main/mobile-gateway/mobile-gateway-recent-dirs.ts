import type { MobileRecentDirDto } from '../../shared/types/mobile-gateway.types';

interface SavedDirectory extends Pick<MobileRecentDirDto, 'path' | 'displayName' | 'lastAccessed' | 'isPinned'> {
  /** The other computer the folder is on; absent for this one. */
  nodeId?: string;
}

export interface GatewayRecentDirsSource {
  getDirectories(options?: {
    /** The desktop project list's own order; otherwise most recent first. */
    sortBy?: 'manual';
  }): Promise<SavedDirectory[]>;
}

/**
 * Every saved folder, most recent first, each with its place in the desktop project list. Not cut to
 * the latest few: a project can be busy for weeks after its folder was last opened.
 */
export async function listMobileRecentDirs(source: GatewayRecentDirsSource): Promise<MobileRecentDirDto[]> {
  const [recent, projects] = await Promise.all([
    source.getDirectories(),
    source.getDirectories({ sortBy: 'manual' }),
  ]);
  const projectOrder = new Map(projects.map((entry, index) => [entry.path, index]));
  return recent.map(({ path, displayName, lastAccessed, isPinned, nodeId }) => ({
    path, displayName, lastAccessed, isPinned, projectOrder: projectOrder.get(path), onOtherComputer: !!nodeId,
  }));
}
