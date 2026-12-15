import { describe, expect, it } from 'vitest';
import type { ConversationHistoryEntry } from '../types/history.types';
import type { Instance, InstanceStatus } from '../types/instance.types';
import {
  getHiddenAutomationHistoryIds,
  getHiddenAutomationSessionIds,
  isHiddenAutomationSession,
} from './hidden-automation-sessions';

function historyEntry(
  id: string,
  overrides: Partial<ConversationHistoryEntry> = {}
): ConversationHistoryEntry {
  return {
    id,
    displayName: 'Session',
    createdAt: 1,
    endedAt: 2,
    workingDirectory: '/Users/me/work/project',
    messageCount: 2,
    firstUserMessage: 'Task',
    lastUserMessage: 'Follow-up',
    status: 'completed',
    originalInstanceId: `instance-${id}`,
    parentId: null,
    sessionId: id,
    provider: 'claude',
    ...overrides,
  };
}

describe('hidden automation sessions', () => {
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

  it('gives the same answer one session at a time, through parent and child links', () => {
    const cases: Session[][] = [
      [liveRun('hibernated'), worker('w1'), worker('w1-helper', 'idle', 'w1'), worker('unrelated', 'busy', 'someone-else')],
      [liveRun('idle'), worker('w1'), worker('w2', 'waiting_for_permission')],
      [liveRun('busy', { automationHidden: true, automationRevealed: true }), worker('w1')],
      [liveRun('busy', { automationId: 'a1' }), worker('w1')],
    ];
    for (const sessions of cases) {
      const byId = new Map(sessions.map((session) => [session.id, session]));
      const childIdsOf = (session: Session) => sessions.filter((s) => s.parentId === session.id).map((s) => s.id);
      const oneAtATime = sessions
        .filter((session) => isHiddenAutomationSession(session.id, (id) => byId.get(id), childIdsOf))
        .map((session) => session.id);
      expect(new Set(oneAtATime)).toEqual(isHidden(sessions));
    }
  });

  it('never hides a failed session one at a time, even when its parent has dropped it from its children', () => {
    const sessions = [liveRun('idle'), worker('w1'), worker('w2', 'failed'), worker('w2-helper', 'busy', 'w2')];
    const byId = new Map(sessions.map((session) => [session.id, session]));
    // After a replayed restart the automation's child list loses its failed child; the child keeps its parent link.
    const childIdsOf = (session: Session) => session.id === 'run' ? ['w1'] : session.id === 'w2' ? ['w2-helper'] : [];
    const hidden = (id: string) => isHiddenAutomationSession(id, (key) => byId.get(key), childIdsOf);

    expect(hidden('w2')).toBe(false);
    expect(hidden('w2-helper')).toBe(false);
    expect(isHidden(sessions).size).toBe(0);
  });

  it('stops at a parent loop instead of walking forever', () => {
    const looped: Session[] = [
      { id: 'a', parentId: 'b', status: 'busy', metadata: { automationHidden: true } },
      { id: 'b', parentId: 'a', status: 'busy' },
    ];
    const byId = new Map(looped.map((session) => [session.id, session]));
    expect(isHiddenAutomationSession('b', (id) => byId.get(id), (session) => [session.parentId === 'a' ? 'a' : 'b'])).toBe(true);
    expect(isHidden(looped)).toEqual(new Set(['a', 'b']));
  });

  it('hides an archived hidden run, and reveals it with the toggle', () => {
    const entry = historyEntry('hidden-1', { isHiddenAutomation: true });
    expect(getHiddenAutomationHistoryIds([entry], () => false, false)).toEqual(new Set(['hidden-1']));
    expect(getHiddenAutomationHistoryIds([entry], () => false, true).size).toBe(0);
  });

  it('leaves ordinary archived entries alone', () => {
    expect(getHiddenAutomationHistoryIds([historyEntry('plain-1')], () => false, false).size).toBe(0);
  });

  it('hides archived sessions under an archived hidden run or a hidden live one', () => {
    const entries = [
      historyEntry('hidden-run', { isHiddenAutomation: true, originalInstanceId: 'old-run' }),
      historyEntry('old-worker', { parentId: 'old-run', originalInstanceId: 'old-worker-id' }),
      historyEntry('old-helper', { parentId: 'old-worker-id' }),
      historyEntry('live-run-worker', { parentId: 'live-run' }),
      historyEntry('other-child', { parentId: 'someone-else' }),
    ];
    expect(getHiddenAutomationHistoryIds(entries, (id) => id === 'live-run', false))
      .toEqual(new Set(['hidden-run', 'old-worker', 'old-helper', 'live-run-worker']));
    expect(getHiddenAutomationHistoryIds(entries, (id) => id === 'live-run', true).size).toBe(0);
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
    expect(getHiddenAutomationHistoryIds([failed], () => false, false).size).toBe(0);
  });
});
