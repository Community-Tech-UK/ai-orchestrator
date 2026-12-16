import { describe, expect, it } from 'vitest';
import { toArchiveEntry } from './archive-entry';

describe('toArchiveEntry', () => {
  it('reads a main-process archive row, which names the session displayName and may carry no tags (LT-1359)', () => {
    // The shape `archive:list` returns (ArchivedSessionMeta).
    const row = {
      id: 'xuuch4omd', displayName: 'lt9-archive-src', createdAt: 1_000, archivedAt: 2_000,
      workingDirectory: 'C:\\work\\lt8-a', agentId: 'build', messageCount: 1, totalTokensUsed: 0, lastActivity: 1_500,
    };
    expect(toArchiveEntry(row)).toEqual({
      id: 'xuuch4omd', name: 'lt9-archive-src', workingDirectory: 'C:\\work\\lt8-a', archivedAt: 2_000, tags: [], messageCount: 1,
    });
  });

  it('keeps saved tags and falls back to the id and creation time', () => {
    expect(toArchiveEntry({ id: 'a1', createdAt: 5, tags: ['keep'] })).toEqual({
      id: 'a1', name: 'a1', workingDirectory: undefined, archivedAt: 5, tags: ['keep'], messageCount: undefined,
    });
  });
});
