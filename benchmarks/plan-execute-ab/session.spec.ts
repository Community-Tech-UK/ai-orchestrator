import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { appendRunRecord, loadRunRecords, openSession } from './session';
import { emptyUsage, type RunRecord } from './types';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(): { session: ReturnType<typeof openSession>; record: RunRecord } {
  const root = mkdtempSync(join(tmpdir(), 'plan-ex-ab-session-'));
  roots.push(root);
  const session = openSession(root, 'duplicate-cells');
  const record: RunRecord = {
    taskId: 'T-1', armId: 'C1', runNumber: 1,
    startedAt: '2026-10-28T00:00:00Z', completedAt: '2026-10-28T00:01:00Z',
    durationMs: 60_000, workspaceDir: '', planUsed: true,
    plannerUsage: emptyUsage(), coderUsage: emptyUsage(), takeoverUsage: emptyUsage(),
    turns: 1, flags: { looped: false, toolCallErrors: 0, hitTurnCap: false, gaveUp: false },
    patchPath: join(session.patchesDir, 'T-1-C1-run1.patch'),
  };
  return { session, record };
}

describe('experimental run cells', () => {
  it('rejects repeat append without changing the original record or rejecting a new repeat slot', () => {
    const { session, record } = fixture();
    appendRunRecord(session, record);
    const before = readFileSync(session.runsPath, 'utf8');
    expect(() => appendRunRecord(session, { ...record, turns: 99 })).toThrow('duplicate run cell');
    expect(readFileSync(session.runsPath, 'utf8')).toBe(before);
    appendRunRecord(session, { ...record, runNumber: 2 });
    expect(loadRunRecords(session).map((run) => run.runNumber)).toEqual([1, 2]);
  });

  it('reconciles retained duplicate cells to their original record before loading', () => {
    const { session, record } = fixture();
    writeFileSync(session.runsPath, [record, { ...record, turns: 99 }, record]
      .map((run) => JSON.stringify(run)).join('\n') + '\n');
    expect(loadRunRecords(session)).toEqual([record]);
  });
});
