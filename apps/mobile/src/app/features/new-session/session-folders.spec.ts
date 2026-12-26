import { describe, expect, it } from 'vitest';
import type { MobileRecentDirDto } from '../../core/models';
import { isOtherComputerFolder, sessionFolders } from './session-folders';

const folder = (path: string, extra: Partial<MobileRecentDirDto> = {}): MobileRecentDirDto =>
  ({ path, displayName: path, lastAccessed: 0, isPinned: false, ...extra });
const kept = (...saved: MobileRecentDirDto[]) => sessionFolders(saved).map(({ path }) => path);

describe('sessionFolders', () => {
  it('checks historical and draft folders without excluding unlisted local projects', () => {
    const saved = [folder('/Users/me/work', { onOtherComputer: false }), folder('/shared', { onOtherComputer: true })];
    expect(isOtherComputerFolder('C:\\Documents\\Work', saved)).toBe(true);
    expect(isOtherComputerFolder('/Users/me/other', saved)).toBe(false);
    expect(isOtherComputerFolder('/shared', saved)).toBe(true);
    expect(isOtherComputerFolder('/shared', [...saved, folder('/shared', { onOtherComputer: false })])).toBe(false);
    expect(isOtherComputerFolder('/work', [folder('C:\\Work')])).toBe(true);
    expect(isOtherComputerFolder('/work', [])).toBe(false);
  });

  it('leaves out temporary and system folders, keeping the order of the rest', () => {
    expect(kept(
      folder('/Users/me/work/shop'),
      folder('/Users/me/.orchestrator/queue-worktrees/queue/capability-4cbb7951'),
      folder('/Users/me/work/shop/.worktrees/queue/item'),
      folder('/Users/me/work/_scratch/demo'),
      folder('/tmp'), folder('/private/tmp'), folder('/private/var/folders/ab/T/x'), folder('/'),
      folder('/Users/me/work/orchestrator'),
      folder('/Users/me/work/tmp'),
      folder('/Users/me'),
    )).toEqual(['/Users/me/work/shop', '/Users/me/work/orchestrator', '/Users/me/work/tmp', '/Users/me']);
  });

  it('keeps a temporary folder that is pinned', () => {
    expect(kept(folder('/Users/me/work/_scratch/demo', { isPinned: true }))).toEqual(['/Users/me/work/_scratch/demo']);
  });

  it('leaves out folders the computer says are elsewhere, even when pinned', () => {
    expect(kept(
      folder('/Users/me/work/shop', { onOtherComputer: false }),
      folder('/Users/me/work/tests', { onOtherComputer: true, isPinned: true }),
    )).toEqual(['/Users/me/work/shop']);
  });

  it('tells Windows and Mac folders apart when an older computer does not say', () => {
    expect(kept(folder('/Users/me/a'), folder('/Users/me/b'), folder('C:\\Users\\me\\Work'))).toEqual(['/Users/me/a', '/Users/me/b']);
    expect(kept(folder('C:\\Users\\me\\a'), folder('C:\\Users\\me\\b'), folder('/Users/me/a'))).toEqual(['C:\\Users\\me\\a', 'C:\\Users\\me\\b']);
    expect(kept(folder('C:\\Users\\me\\a'), folder('C:\\Users\\me\\_scratch\\x'))).toEqual(['C:\\Users\\me\\a']);
  });
});
