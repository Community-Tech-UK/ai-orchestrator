import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NewSessionDraftService } from '../../core/services/new-session-draft.service';
import { ScratchDirectoryService } from '../../core/services/scratch-directory.service';
import type { Instance } from '../../core/state/instance.store';
import type { ConversationHistoryEntry } from '../../../../shared/types/history.types';
import { ProjectRailBuilderService, type ProjectRailBuildInput } from './project-rail-builder.service';
import { ProjectRailPathService } from './project-rail-path.service';
import { getProjectKeysWithOpenSessions } from './project-rail-tree.utils';
import { NeedsYouStore } from '../workboard/needs-you.store';
import { ORPHANED_CHILDREN_KEY } from './instance-list.types';

function makeHistoryEntry(
  id: string,
  overrides: Partial<ConversationHistoryEntry> = {},
): ConversationHistoryEntry {
  return {
    id,
    displayName: id,
    createdAt: 1000,
    endedAt: 1000,
    workingDirectory: '/Users/james/work/project',
    messageCount: 2,
    firstUserMessage: id,
    lastUserMessage: id,
    status: 'completed',
    originalInstanceId: `instance-${id}`,
    parentId: null,
    sessionId: `session-${id}`,
    provider: 'codex',
    currentModel: 'gpt-5.5',
    ...overrides,
  };
}

function makeInstance(
  id: string,
  overrides: Partial<Instance> = {},
): Instance {
  return {
    id,
    displayName: id,
    createdAt: 1000,
    historyThreadId: `thread-${id}`,
    parentId: null,
    childrenIds: [],
    agentId: 'build',
    agentMode: 'build',
    provider: 'codex',
    status: 'idle',
    contextUsage: {
      used: 0,
      total: 200000,
      percentage: 0,
    },
    lastActivity: 1000,
    providerSessionId: `session-${id}`,
    sessionId: `session-${id}`,
    restartEpoch: 0,
    workingDirectory: '/Users/james/work/project',
    yoloMode: false,
    launchMode: 'orchestrated',
    outputBuffer: [],
    ...overrides,
  };
}

function buildInput(overrides: Partial<ProjectRailBuildInput> = {}): ProjectRailBuildInput {
  return {
    instances: [],
    historyEntries: [],
    recentDirectories: [],
    filter: '',
    status: 'all',
    location: 'all',
    historyVisibility: 'all',
    historyTimeWindow: 'all',
    selectedId: null,
    selectedHistoryEntryId: null,
    collapsed: new Set<string>(),
    collapsedProjects: new Set<string>(),
    collapsedHistoryParentIds: new Set<string>(),
    historySortMode: 'last-interacted',
    rootInstanceOrder: [],
    showEmptyProjects: false,
    showHiddenAutomations: false,
    ...overrides,
  };
}

describe('ProjectRailBuilderService', () => {
  let service: ProjectRailBuilderService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        ProjectRailBuilderService,
        { provide: NeedsYouStore, useValue: { sessionIds: () => new Set(), entries: () => [], reasonBySession: () => new Map<string, string>() } },
        {
          provide: NewSessionDraftService,
          useValue: {
            hasSavedDraftFor: () => false,
            getDraftUpdatedAt: () => null,
          },
        },
        {
          provide: ScratchDirectoryService,
          useValue: {
            isScratch: () => false,
          },
        },
      ],
    });

    service = TestBed.inject(ProjectRailBuilderService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('does not backfill archived history rows to meet the minimum visible history count', () => {
    const groups = service.buildProjectGroups(buildInput({
      historyEntries: [
        makeHistoryEntry('archived-newer', { endedAt: 3000, archivedAt: 4000 }),
        makeHistoryEntry('active-older', { endedAt: 2000, archivedAt: null }),
      ],
    }));

    expect(groups).toHaveLength(1);
    expect(groups[0]?.historyItems.map((item) => item.entry.id)).toEqual(['active-older']);
  });

  it('shows a crash-recovery session with redacted identities without hiding other live sessions', () => {
    const groups = service.buildProjectGroups(buildInput({
      instances: [
        makeInstance('recovered', {
          historyThreadId: '',
          sessionId: '',
          providerSessionId: '',
          workingDirectory: '/Users/james/work/other-project',
          metadata: { reason: 'crash-recovery' },
        }),
        makeInstance('fresh'),
      ],
    }));

    const liveIds = groups.flatMap((group) => group.liveItems.map((item) => item.instance.id));
    expect(liveIds.sort()).toEqual(['fresh', 'recovered']);
  });

  it('hides live run_on_node worker instances from project folders', () => {
    const groups = service.buildProjectGroups(buildInput({
      instances: [
        makeInstance('remote-worker', {
          metadata: { spawnDepth: 1, spawnParentInstanceId: 'parent-1' },
          executionLocation: { type: 'remote', nodeId: 'windows-pc' },
        }),
        makeInstance('normal-remote', {
          executionLocation: { type: 'remote', nodeId: 'windows-pc' },
        }),
      ],
    }));

    expect(groups).toHaveLength(1);
    expect(groups[0]?.liveItems.map((item) => item.instance.id)).toEqual(['normal-remote']);
    expect(groups[0]?.sessionCount).toBe(1);
  });

  it('hides superseded edit sources from project folders and counts only the replacement', () => {
    const groups = service.buildProjectGroups(buildInput({
      instances: [
        makeInstance('edited-source', {
          status: 'terminated',
          supersededBy: 'edited-replacement',
          cancelledForEdit: true,
        }),
        makeInstance('edited-replacement', {
          displayName: 'Edited replacement',
          lastActivity: 2000,
        }),
      ],
    }));

    expect(groups).toHaveLength(1);
    expect(groups[0]?.liveItems.map((item) => item.instance.id)).toEqual(['edited-replacement']);
    expect(groups[0]?.sessionCount).toBe(1);
  });

  it('hides archived worker calls marked hidden from project folders', () => {
    const groups = service.buildProjectGroups(buildInput({
      historyEntries: [
        makeHistoryEntry('hidden-worker', { hideFromProjectRail: true, endedAt: 3000 }),
        makeHistoryEntry('visible-thread', { endedAt: 2000 }),
      ],
    }));

    expect(groups).toHaveLength(1);
    expect(groups[0]?.historyItems.map((item) => item.entry.id)).toEqual(['visible-thread']);
    expect(groups[0]?.sessionCount).toBe(1);
  });

  describe('the open session', () => {
    it('stays in the rail when it falls outside the activity window', () => {
      const groups = service.buildProjectGroups(buildInput({
        historyTimeWindow: 'day',
        selectedId: 'old-open',
        instances: [
          makeInstance('old-open', { lastActivity: 1000, createdAt: 1000 }),
          makeInstance('old-other', { lastActivity: 1000, createdAt: 1000 }),
        ],
      }));

      expect(groups.flatMap((group) => group.liveItems.map((item) => item.instance.id))).toEqual(['old-open']);
    });

    it('still honours explicit text filters', () => {
      const groups = service.buildProjectGroups(buildInput({
        filter: 'nothing-matches-this',
        selectedId: 'open',
        instances: [makeInstance('open')],
      }));

      expect(groups.flatMap((group) => group.liveItems)).toEqual([]);
    });
  });

  describe('hidden automations', () => {
    it('keeps healthy hidden automation runs out of the rail', () => {
      const groups = service.buildProjectGroups(buildInput({
        instances: [
          makeInstance('hidden-live', {
            status: 'busy',
            metadata: { automationId: 'a1', automationHidden: true },
          }),
          makeInstance('normal-live'),
        ],
        historyEntries: [
          makeHistoryEntry('hidden-archived', { isHiddenAutomation: true }),
          makeHistoryEntry('normal-archived'),
        ],
      }));

      expect(groups[0]?.liveItems.map((item) => item.instance.id)).toEqual(['normal-live']);
      expect(groups[0]?.historyItems.map((item) => item.entry.id)).toEqual(['normal-archived']);
    });

    it('shows a hidden automation run that failed', () => {
      const groups = service.buildProjectGroups(buildInput({
        instances: [
          makeInstance('hidden-failed', {
            status: 'error',
            metadata: { automationId: 'a1', automationHidden: true },
          }),
        ],
      }));

      expect(groups[0]?.liveItems.map((item) => item.instance.id)).toEqual(['hidden-failed']);
    });

    it('shows a hidden automation run parked for permission', () => {
      const groups = service.buildProjectGroups(buildInput({
        instances: [
          makeInstance('hidden-parked', {
            status: 'waiting_for_permission',
            metadata: { automationId: 'a1', automationHidden: true },
          }),
        ],
      }));

      expect(groups[0]?.liveItems.map((item) => item.instance.id)).toEqual(['hidden-parked']);
    });

    it('never drops the open session, even a healthy hidden run', () => {
      const hidden = (id: string) => makeInstance(id, {
        status: 'busy',
        metadata: { automationId: 'a1', automationHidden: true },
      });
      const groups = service.buildProjectGroups(buildInput({
        selectedId: 'hidden-open',
        instances: [hidden('hidden-open'), hidden('hidden-other')],
      }));

      expect(groups[0]?.liveItems.map((item) => item.instance.id)).toEqual(['hidden-open']);
      expect(groups[0]?.hasSelectedInstance).toBe(true);
    });

    it('keeps a revealed hidden run in the rail after it recovers', () => {
      const groups = service.buildProjectGroups(buildInput({
        instances: [
          makeInstance('hidden-revealed', {
            status: 'busy',
            metadata: { automationId: 'a1', automationHidden: true, automationRevealed: true },
          }),
        ],
      }));

      expect(groups[0]?.liveItems.map((item) => item.instance.id)).toEqual(['hidden-revealed']);
    });

    it('reveals hidden runs when the toggle is on', () => {
      const groups = service.buildProjectGroups(buildInput({
        showHiddenAutomations: true,
        instances: [
          makeInstance('hidden-live', {
            status: 'busy',
            metadata: { automationId: 'a1', automationHidden: true },
          }),
        ],
        historyEntries: [makeHistoryEntry('hidden-archived', { isHiddenAutomation: true })],
      }));

      expect(groups[0]?.liveItems.map((item) => item.instance.id)).toEqual(['hidden-live']);
      expect(groups[0]?.historyItems.map((item) => item.entry.id)).toEqual(['hidden-archived']);
    });

    describe('sessions a hidden run started', () => {
      const queueWorktree = '/Users/james/work/project/.worktrees/queue/item-abc123';
      const nightlyRun = (status: Instance['status'] = 'hibernated') => makeInstance('nightly', {
        status,
        metadata: { automationId: 'a1', automationHidden: true },
      });
      const queueSession = (id: string, status: Instance['status'] = 'busy') => makeInstance(id, {
        parentId: 'nightly',
        status,
        workingDirectory: queueWorktree,
        metadata: { planQueueRunId: 'run-1', planQueueRole: 'worker' },
      });
      const liveIdsOf = (groups: ReturnType<ProjectRailBuilderService['buildProjectGroups']>) =>
        groups.flatMap((group) => group.liveItems.flatMap((item) => [
          item.instance.id,
          ...item.children.filter((child) => child.kind === 'live').map((child) => child.instance.id),
        ]));

      it('keeps them out of the rail instead of listing them as unlinked', () => {
        const groups = service.buildProjectGroups(buildInput({
          instances: [nightlyRun(), queueSession('worker'), queueSession('verifier'), makeInstance('normal-live')],
          historyEntries: [makeHistoryEntry('finished-helper', { parentId: 'nightly' })],
        }));

        expect(groups.map((group) => group.key)).not.toContain(ORPHANED_CHILDREN_KEY);
        expect(liveIdsOf(groups)).toEqual(['normal-live']);
        expect(groups.flatMap((group) => group.historyItems)).toEqual([]);
      });

      it('shows them nested under the run once one of them needs attention', () => {
        const groups = service.buildProjectGroups(buildInput({
          instances: [nightlyRun(), queueSession('worker'), queueSession('verifier', 'waiting_for_permission')],
        }));

        expect(groups.map((group) => group.key)).not.toContain(ORPHANED_CHILDREN_KEY);
        expect(groups[0]?.liveItems.map((item) => item.instance.id)).toEqual(['nightly']);
        expect(liveIdsOf(groups)).toEqual(['nightly', 'worker', 'verifier']);
      });

      it('shows them nested under the run while one of them is open', () => {
        const groups = service.buildProjectGroups(buildInput({
          selectedId: 'worker',
          instances: [nightlyRun(), queueSession('worker')],
        }));

        expect(liveIdsOf(groups)).toEqual(['nightly', 'worker']);
        expect(groups[0]?.hasSelectedInstance).toBe(true);
      });

      it('shows them nested under the run when the toggle is on', () => {
        const groups = service.buildProjectGroups(buildInput({
          showHiddenAutomations: true,
          instances: [nightlyRun(), queueSession('worker')],
        }));

        expect(groups.map((group) => group.key)).not.toContain(ORPHANED_CHILDREN_KEY);
        expect(liveIdsOf(groups)).toEqual(['nightly', 'worker']);
      });
    });

    it('does not let the toggle reveal internal hideFromProjectRail sessions', () => {
      const groups = service.buildProjectGroups(buildInput({
        showHiddenAutomations: true,
        instances: [
          makeInstance('probe', { metadata: { hideFromProjectRail: true } }),
          makeInstance('normal-live'),
        ],
        historyEntries: [
          makeHistoryEntry('hidden-worker', { hideFromProjectRail: true }),
          makeHistoryEntry('normal-archived'),
        ],
      }));

      expect(groups[0]?.liveItems.map((item) => item.instance.id)).toEqual(['normal-live']);
      expect(groups[0]?.historyItems.map((item) => item.entry.id)).toEqual(['normal-archived']);
    });
  });

  describe('projects with open sessions', () => {
    const keysOf = (instances: Instance[], showHiddenAutomations = false) => {
      const paths = TestBed.inject(ProjectRailPathService);
      return getProjectKeysWithOpenSessions(instances, showHiddenAutomations,
        (instance) => paths.getProjectKey(paths.getInstanceProjectPath(instance)));
    };

    it('keys a session the way the list groups it, counting sessions the filters hide', () => {
      const session = makeInstance('old-idle', { workingDirectory: '/Users/james/work/project/.worktrees/fix-a', lastActivity: 1 });
      const child = makeInstance('child', { parentId: 'old-idle', workingDirectory: '/Users/james/work/elsewhere' });
      const [group] = service.buildProjectGroups(buildInput({ instances: [session, child] }));

      expect(keysOf([session, child])).toEqual(new Set([group!.key]));
      expect(service.buildProjectGroups(buildInput({ instances: [session], historyTimeWindow: 'day' }))).toEqual([]);
    });

    it('leaves out sessions the list never shows', () => {
      const automation = makeInstance('automation', { metadata: { automationHidden: true } });
      expect(keysOf([
        makeInstance('worker', { metadata: { hideFromProjectRail: true } }),
        makeInstance('edited', { cancelledForEdit: true, supersededBy: 'replacement' }),
        automation,
      ]).size).toBe(0);
      expect(keysOf([automation], true).size).toBe(1);
    });

    it('counts a hidden run once a session it started needs attention', () => {
      const automation = makeInstance('automation', { metadata: { automationHidden: true } });
      const worker = (status: Instance['status']) => makeInstance('worker', { parentId: 'automation', status });
      expect(keysOf([automation, worker('busy')]).size).toBe(0);
      expect(keysOf([automation, worker('error')]).size).toBe(1);
    });
  });

  describe('worktree sessions', () => {
    const repo = '/Users/james/work/project';
    const queueWorktree = `${repo}/.worktrees/queue/item-abc123`;
    const loopWorktree = `${repo}/.worktrees/task-fix-the-build`;

    it('groups sessions in a repository\'s .worktrees checkout under that repository', () => {
      const groups = service.buildProjectGroups(buildInput({
        instances: [
          makeInstance('main', { lastActivity: 3000 }),
          makeInstance('queue-worker', { workingDirectory: queueWorktree, lastActivity: 2000 }),
        ],
        historyEntries: [makeHistoryEntry('loop-session', { workingDirectory: loopWorktree })],
        recentDirectories: [
          { path: repo, displayName: 'project', lastAccessed: 1000, accessCount: 1, isPinned: false },
          { path: queueWorktree, displayName: 'item-abc123', lastAccessed: 5000, accessCount: 1, isPinned: false },
        ],
      }));

      expect(groups.map((group) => [group.key, group.title, group.path])).toEqual([
        [repo.toLowerCase(), 'project', repo],
      ]);
      expect(groups[0]?.liveItems.map((item) => item.instance.id)).toEqual(['main', 'queue-worker']);
      expect(groups[0]?.historyItems.map((item) => item.entry.id)).toEqual(['loop-session']);
    });

    it('puts history-only worktree sessions under the repository and hides stale worktree projects', () => {
      const groups = service.buildProjectGroups(buildInput({
        historyEntries: [makeHistoryEntry('loop-session', { workingDirectory: loopWorktree })],
        recentDirectories: [
          { path: `${repo}/.worktrees/queue/old-item`, displayName: 'old-item', lastAccessed: 5000, accessCount: 1, isPinned: false },
        ],
        showEmptyProjects: true,
      }));

      expect(groups.map((group) => [group.key, group.title, group.path])).toEqual([
        [repo.toLowerCase(), 'project', repo],
      ]);
    });

    it('keeps finished parentless Plan Queue sessions out of the rail, as nested ones already are', () => {
      const groups = service.buildProjectGroups(buildInput({
        instances: [makeInstance('queue-verifier-live', { workingDirectory: queueWorktree })],
        historyEntries: [
          makeHistoryEntry('queue-verifier-finished', { workingDirectory: queueWorktree }),
          makeHistoryEntry('project-session'),
        ],
      }));

      expect(groups).toHaveLength(1);
      expect(groups[0]?.liveItems.map((item) => item.instance.id)).toEqual(['queue-verifier-live']);
      expect(groups[0]?.historyItems.map((item) => item.entry.id)).toEqual(['project-session']);
    });

    it.each([
      ['a Mac', '/Users/tester/.orchestrator/queue-worktrees/queue/item-abc123'],
      ['Windows', 'C:\\Users\\tester\\.orchestrator\\queue-worktrees\\queue\\item-abc123'],
    ])('lists a Plan Queue job on another computer (%s) under its project here, and drops it once finished', (_name, folder) => {
      const remote = { type: 'remote' as const, nodeId: 'other' };
      const live = makeInstance('remote-worker', { workingDirectory: folder, executionLocation: remote, metadata: { planQueueWorkspace: repo } });
      const input = {
        historyEntries: [
          makeHistoryEntry('remote-finished', { workingDirectory: folder, executionLocation: remote }),
          makeHistoryEntry('project-session'),
        ],
        recentDirectories: [{ path: folder, displayName: 'item-abc123', lastAccessed: 5000, accessCount: 1, isPinned: false }],
        showEmptyProjects: true,
      };

      const running = service.buildProjectGroups(buildInput({ ...input, instances: [live] }));
      expect(running.map((group) => [group.key, group.path])).toEqual([[repo.toLowerCase(), repo]]);
      expect(running[0]?.liveItems.map((item) => item.instance.id)).toEqual(['remote-worker']);
      expect(running[0]?.historyItems.map((item) => item.entry.id)).toEqual(['project-session']);

      const finished = service.buildProjectGroups(buildInput(input));
      expect(finished.map((group) => group.key)).toEqual([repo.toLowerCase()]);
      expect(finished[0]?.historyItems.map((item) => item.entry.id)).toEqual(['project-session']);
    });
  });
});
