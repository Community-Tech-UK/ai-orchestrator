import { describe, expect, it } from 'vitest';
import type { ConversationHistoryEntry } from '../../../../shared/types/history.types';
import type { Instance } from '../../core/state/instance.store';
import type { InstanceStatus } from '../../../../shared/types/instance.types';
import {
  getHistoryTimeWindowCutoff,
  getHiddenAutomationHistoryIds,
  getHiddenAutomationSessionIds,
  shouldShowHistoryOnlyProject,
} from './history-rail-filtering';

function historyEntry(
  id: string,
  overrides: Partial<ConversationHistoryEntry> = {}
): ConversationHistoryEntry {
  return {
    id,
    displayName: 'Imported task',
    createdAt: 1,
    endedAt: 2,
    workingDirectory: '/Users/me/work/imported-project',
    messageCount: 2,
    firstUserMessage: 'Imported native Claude task',
    lastUserMessage: 'Imported native Claude follow-up',
    status: 'completed',
    originalInstanceId: `imported-${id}`,
    parentId: null,
    sessionId: id,
    provider: 'claude',
    ...overrides,
  };
}

describe('history rail filtering', () => {
  it('resolves activity time-window cutoffs', () => {
    const now = Date.UTC(2026, 4, 2, 12, 0, 0);
    const day = 24 * 60 * 60 * 1000;

    expect(getHistoryTimeWindowCutoff('all', now)).toBeNull();
    expect(getHistoryTimeWindowCutoff('day', now)).toBe(now - day);
    expect(getHistoryTimeWindowCutoff('3-days', now)).toBe(now - 3 * day);
    expect(getHistoryTimeWindowCutoff('week', now)).toBe(now - 7 * day);
    expect(getHistoryTimeWindowCutoff('2-weeks', now)).toBe(now - 14 * day);
    expect(getHistoryTimeWindowCutoff('month', now)).toBe(now - 30 * day);
  });

  it('matches timestamps against the selected activity time window', () => {
    const now = Date.UTC(2026, 4, 2, 12, 0, 0);
    const day = 24 * 60 * 60 * 1000;
    const cutoff = getHistoryTimeWindowCutoff('day', now);

    expect(cutoff).toBe(now - day);
    expect(now - day + 1 >= cutoff!).toBe(true);
    expect(now - day - 1 >= cutoff!).toBe(false);
    expect(getHistoryTimeWindowCutoff('all', now)).toBeNull();
  });

  it('hides native-only history projects in relevant mode', () => {
    expect(
      shouldShowHistoryOnlyProject({
        mode: 'relevant',
        hasTextFilter: false,
        hasDraft: false,
        isPinnedProject: false,
        selectedHistoryEntryId: null,
        pinnedHistoryIds: new Set<string>(),
        historyItems: [
          historyEntry('native-1', { importSource: 'native-claude' }),
          historyEntry('native-2', { importSource: 'native-claude' }),
        ],
      })
    ).toBe(false);
  });

  it('shows native-only history projects when the user searches or switches to all history', () => {
    const historyItems = [historyEntry('native-1', { importSource: 'native-claude' })];

    expect(
      shouldShowHistoryOnlyProject({
        mode: 'relevant',
        hasTextFilter: true,
        hasDraft: false,
        isPinnedProject: false,
        selectedHistoryEntryId: null,
        pinnedHistoryIds: new Set<string>(),
        historyItems,
      })
    ).toBe(true);

    expect(
      shouldShowHistoryOnlyProject({
        mode: 'all',
        hasTextFilter: false,
        hasDraft: false,
        isPinnedProject: false,
        selectedHistoryEntryId: null,
        pinnedHistoryIds: new Set<string>(),
        historyItems,
      })
    ).toBe(true);
  });

  it('keeps native-only history projects when the user pinned or selected them', () => {
    const historyItems = [historyEntry('native-1', { importSource: 'native-claude' })];

    expect(
      shouldShowHistoryOnlyProject({
        mode: 'relevant',
        hasTextFilter: false,
        hasDraft: false,
        isPinnedProject: false,
        selectedHistoryEntryId: null,
        pinnedHistoryIds: new Set<string>(['native-1']),
        historyItems,
      })
    ).toBe(true);

    expect(
      shouldShowHistoryOnlyProject({
        mode: 'relevant',
        hasTextFilter: false,
        hasDraft: false,
        isPinnedProject: false,
        selectedHistoryEntryId: 'native-1',
        pinnedHistoryIds: new Set<string>(),
        historyItems,
      })
    ).toBe(true);
  });

  it('keeps regular orchestrator history projects in relevant mode', () => {
    expect(
      shouldShowHistoryOnlyProject({
        mode: 'relevant',
        hasTextFilter: false,
        hasDraft: false,
        isPinnedProject: false,
        selectedHistoryEntryId: null,
        pinnedHistoryIds: new Set<string>(),
        historyItems: [historyEntry('orchestrator-1')],
      })
    ).toBe(true);
  });
});

describe('hidden automation rail filtering', () => {
  type Session = Pick<Instance, 'id' | 'parentId' | 'status' | 'metadata'>;

  function liveRun(
    status: InstanceStatus,
    metadata: Record<string, unknown> = { automationHidden: true },
  ): Session {
    return { id: 'run', parentId: null, status, metadata };
  }

  function worker(id: string, status: InstanceStatus = 'busy', parentId = 'run'): Session {
    return { id, parentId, status, metadata: { planQueueRole: 'worker' } };
  }

  const isHidden = (sessions: Session[], showHiddenAutomations = false, openSessionId: string | null = null) =>
    getHiddenAutomationSessionIds(sessions, showHiddenAutomations, openSessionId);

  it('hides a healthy hidden automation run', () => {
    expect(isHidden([liveRun('busy')])).toEqual(new Set(['run']));
    expect(isHidden([liveRun('idle')])).toEqual(new Set(['run']));
  });

  it('never hides a session from a visible automation', () => {
    expect(isHidden([liveRun('busy', { automationId: 'a1' }), worker('w1')]).size).toBe(0);
  });

  it('reveals a hidden run that failed', () => {
    for (const status of ['error', 'failed', 'terminated', 'cancelled', 'superseded'] as const) {
      expect(isHidden([liveRun(status)]).size).toBe(0);
    }
  });

  it('reveals a hidden run parked waiting for a human', () => {
    expect(isHidden([liveRun('waiting_for_permission')]).size).toBe(0);
    expect(isHidden([liveRun('waiting_for_input')]).size).toBe(0);
  });

  it('keeps a failed hidden run revealed after the operator restarts it', () => {
    const failed = { automationHidden: true, automationRevealed: true };
    for (const status of ['busy', 'idle', 'hibernated'] as const) {
      expect(isHidden([liveRun(status, failed), worker('w1')]).size).toBe(0);
    }
  });

  it('reveals every hidden run when the toggle is on', () => {
    expect(isHidden([liveRun('busy'), worker('w1')], true).size).toBe(0);
  });

  it('hides every session under a hidden run, however deep', () => {
    expect(isHidden([
      liveRun('hibernated'),
      worker('w1'),
      worker('w1-helper', 'idle', 'w1'),
      worker('unrelated', 'busy', 'someone-else'),
    ])).toEqual(new Set(['run', 'w1', 'w1-helper']));
  });

  it('shows the whole tree when a session under the run fails or waits for a human', () => {
    expect(isHidden([liveRun('idle'), worker('w1'), worker('w2', 'error')]).size).toBe(0);
    expect(isHidden([liveRun('idle'), worker('w1'), worker('w2', 'waiting_for_permission')]).size).toBe(0);
  });

  it('shows the whole tree while one of its sessions is open', () => {
    expect(isHidden([liveRun('idle'), worker('w1'), worker('w2')], false, 'w2').size).toBe(0);
    expect(isHidden([liveRun('idle'), worker('w1')], false, 'run').size).toBe(0);
  });

  it('hides an archived hidden run, and reveals it with the toggle', () => {
    const entry = historyEntry('hidden-1', { isHiddenAutomation: true });
    expect(getHiddenAutomationHistoryIds([entry], new Set(), false)).toEqual(new Set(['hidden-1']));
    expect(getHiddenAutomationHistoryIds([entry], new Set(), true).size).toBe(0);
  });

  it('leaves ordinary archived entries alone', () => {
    expect(getHiddenAutomationHistoryIds([historyEntry('plain-1')], new Set(), false).size).toBe(0);
  });

  it('hides archived sessions under an archived hidden run or a hidden live one', () => {
    const entries = [
      historyEntry('hidden-run', { isHiddenAutomation: true, originalInstanceId: 'old-run' }),
      historyEntry('old-worker', { parentId: 'old-run', originalInstanceId: 'old-worker-id' }),
      historyEntry('old-helper', { parentId: 'old-worker-id' }),
      historyEntry('live-run-worker', { parentId: 'live-run' }),
      historyEntry('other-child', { parentId: 'someone-else' }),
    ];
    expect(getHiddenAutomationHistoryIds(entries, new Set(['live-run']), false))
      .toEqual(new Set(['hidden-run', 'old-worker', 'old-helper', 'live-run-worker']));
    expect(getHiddenAutomationHistoryIds(entries, new Set(['live-run']), true).size).toBe(0);
  });

  it('does not hide an archived run that did not finish cleanly', () => {
    // HistoryManager resolves the outcome at archive time and only sets the
    // flag on a recorded success, so anything else arrives here unflagged.
    // This pins that contract: the rail must not try to second-guess it from
    // `status`, which cannot distinguish a failed run from a clean one.
    const failed = historyEntry('hidden-failed', {
      isHiddenAutomation: undefined,
      status: 'completed',
    });
    expect(getHiddenAutomationHistoryIds([failed], new Set(), false).size).toBe(0);
  });
});
