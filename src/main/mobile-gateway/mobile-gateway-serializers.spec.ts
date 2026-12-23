import { describe, expect, it } from 'vitest';
import { ALL_INSTANCE_STATUSES, attentionLevelForInstanceStatus } from '../../shared/attention/attention-level';
import type { Instance } from '../../shared/types/instance.types';
import { WAITING_STATUSES, WORKING_STATUSES, buildProjects, serializeInstance, serializeInstanceHistorySession } from './mobile-gateway-serializers';

function inst(partial: Partial<Instance>): Instance {
  return {
    id: 'i1',
    displayName: 'Agent',
    status: 'idle',
    provider: 'claude',
    workingDirectory: '/repo/alpha',
    createdAt: 1,
    lastActivity: 1,
    parentId: null,
    contextUsage: { used: 0, total: 0, percentage: 0 },
    outputBuffer: [],
    ...partial,
  } as unknown as Instance;
}

describe('mobile-gateway-serializers WS-C2 attention scale', () => {
  it('WORKING_STATUSES / WAITING_STATUSES are single-sourced from the shared scale (no drift)', () => {
    const expectedWorking = ALL_INSTANCE_STATUSES.filter(
      (status) => attentionLevelForInstanceStatus(status) === 'working',
    );
    const expectedBlocked = ALL_INSTANCE_STATUSES.filter(
      (status) => attentionLevelForInstanceStatus(status) === 'blocked',
    );
    expect([...WORKING_STATUSES].sort()).toEqual([...expectedWorking].sort());
    expect([...WAITING_STATUSES].sort()).toEqual([...expectedBlocked].sort());
    // Pinned exact set so a silent widening/narrowing of either bucket is caught here.
    expect([...WAITING_STATUSES].sort()).toEqual(['waiting_for_input', 'waiting_for_permission']);
  });

  it('names the project here for a Plan Queue job on another computer', () => {
    const job = inst({ workingDirectory: '/Users/tester/.orchestrator/queue-worktrees/queue/item-abc123', metadata: { planQueueWorkspace: '/work/project' } });
    expect(serializeInstance(job)).toMatchObject({ workingDirectory: '/work/project', projectName: 'project' });
  });

  it('serializeInstance carries the same attentionLevel Workboard would compute for this status', () => {
    expect(serializeInstance(inst({ status: 'waiting_for_permission' })).attentionLevel).toBe('blocked');
    expect(serializeInstance(inst({ status: 'error' })).attentionLevel).toBe('failed');
    expect(serializeInstance(inst({ status: 'degraded' })).attentionLevel).toBe('failed');
    expect(serializeInstance(inst({ status: 'failed' })).attentionLevel).toBe('failed');
    expect(serializeInstance(inst({ status: 'busy' })).attentionLevel).toBe('working');
    expect(serializeInstance(inst({ status: 'idle' })).attentionLevel).toBe('idle');
    expect(serializeInstance(inst({ status: 'hibernating' })).attentionLevel).toBe('waiting');
  });

  it('the pendingApprovalCount fallback stays narrow to an answerable prompt (blocked only)', () => {
    // Before WS-C2's attentionLevel field, `degraded`/`error`/`failed` had NO
    // gateway-computed "needs you" signal at all. `pendingApprovalCount`
    // specifically means "how many things can I approve right now", so it
    // correctly stays 0 for a failure with nothing to approve — the closed
    // gap is `attentionLevel` / `needsAttentionCount`, not this field.
    expect(serializeInstance(inst({ status: 'waiting_for_permission' })).pendingApprovalCount).toBe(1);
    expect(serializeInstance(inst({ status: 'error' })).pendingApprovalCount).toBe(0);
    expect(serializeInstance(inst({ status: 'degraded' })).pendingApprovalCount).toBe(0);
    expect(serializeInstance(inst({ status: 'failed' })).pendingApprovalCount).toBe(0);
  });

  describe('buildProjects needsAttentionCount (WS-C2 numeric gap fix)', () => {
    it('counts a failed/degraded/error instance — previously invisible to any mobile rollup', () => {
      const projects = buildProjects([
        serializeInstance(inst({ id: 'a', status: 'error', workingDirectory: '/repo/proj' })),
        serializeInstance(inst({ id: 'b', status: 'degraded', workingDirectory: '/repo/proj' })),
        serializeInstance(inst({ id: 'c', status: 'failed', workingDirectory: '/repo/proj' })),
      ]);
      expect(projects[0]?.needsAttentionCount).toBe(3);
      // The pre-existing narrower field stays 0 for all three — nothing to approve.
      expect(projects[0]?.pendingApprovalCount).toBe(0);
    });

    it('counts a blocked (waiting_for_permission/input) instance', () => {
      const projects = buildProjects([
        serializeInstance(inst({ id: 'a', status: 'waiting_for_input', workingDirectory: '/repo/proj' })),
      ]);
      expect(projects[0]?.needsAttentionCount).toBe(1);
      expect(projects[0]?.pendingApprovalCount).toBe(1);
    });

    it('does not count working, waiting, or idle instances', () => {
      const projects = buildProjects([
        serializeInstance(inst({ id: 'a', status: 'busy', workingDirectory: '/repo/proj' })),
        serializeInstance(inst({ id: 'b', status: 'hibernating', workingDirectory: '/repo/proj' })),
        serializeInstance(inst({ id: 'c', status: 'idle', workingDirectory: '/repo/proj' })),
      ]);
      expect(projects[0]?.needsAttentionCount).toBe(0);
    });
  });
});

/**
 * LT-018 on the mobile surface. `MobileInstanceDto.contextPercentage` is
 * documented as "0–100 context window usage, **when known**", and omitting it is
 * how the phone client is told there is nothing to show. Because
 * `Instance.contextUsage` is seeded at create, sending it unconditionally
 * shipped a confident `0` for every session that had not reported yet — the same
 * defect that was fixed across four desktop surfaces.
 */
describe('serializeInstance contextPercentage (LT-018)', () => {
  it('omits contextPercentage when the provider has not reported occupancy', () => {
    const dto = serializeInstance(
      inst({ contextUsage: { used: 0, total: 200_000, percentage: 0 } }),
    );

    expect(dto.contextPercentage).toBeUndefined();
    expect('contextPercentage' in dto ? dto.contextPercentage : undefined).toBeUndefined();
  });

  it('sends the real percentage once the provider reports', () => {
    const dto = serializeInstance(
      inst({
        contextUsage: {
          used: 50_000, total: 200_000, percentage: 25, occupancyReported: true,
        },
      }),
    );

    expect(dto.contextPercentage).toBe(25);
  });

  it('sends a genuine 0%, because that is a measurement and not an absence', () => {
    const dto = serializeInstance(
      inst({
        contextUsage: { used: 0, total: 200_000, percentage: 0, occupancyReported: true },
      }),
    );

    expect(dto.contextPercentage).toBe(0);
  });
});

/**
 * LT-034 on the mobile surface. `contextPercentage` is defined as context-window
 * occupancy; an aggregate-only provider reports cumulative spend, and the DTO has
 * no field with which the phone could tell the two apart. Omission is the DTO's
 * own "nothing to show" signal, so it is the honest answer here.
 */
describe('serializeInstance contextPercentage for aggregate-only providers (LT-034)', () => {
  it('omits contextPercentage when the number is cumulative spend', () => {
    const dto = serializeInstance(
      inst({
        contextUsage: {
          used: 190_000, total: 200_000, percentage: 95,
          occupancyReported: true, occupancyIsAggregate: true,
        },
      }),
    );

    expect(dto.contextPercentage).toBeUndefined();
  });

  it('still sends the percentage for a provider that reports real occupancy', () => {
    const dto = serializeInstance(
      inst({
        contextUsage: {
          used: 50_000, total: 200_000, percentage: 25, occupancyReported: true,
        },
      }),
    );

    expect(dto.contextPercentage).toBe(25);
  });
});

describe('phone session context', () => {
  const saved = { id: 'saved', originalInstanceId: 'old', parentId: 'parent', historyThreadId: 'thread',
    displayName: 'Helper', workingDirectory: '/project', createdAt: 1, endedAt: 2 };

  it('uses the running setting even with a change queued and preserves thread identity on resume', () => {
    const live = serializeInstance(inst({ id: 'new', historyThreadId: 'thread', yoloMode: false, desiredRuntime: { provider: 'claude', yoloMode: true } }));
    expect(live.autoApprove).toBe(false);
    expect(serializeInstance(inst({ yoloMode: true })).autoApprove).toBe(true);
    expect(serializeInstance(inst({})).autoApprove).toBeUndefined();
    expect(serializeInstanceHistorySession(saved, new Set())).toMatchObject({
      id: 'saved', originalInstanceId: 'old', parentId: 'parent', historyThreadId: live.historyThreadId,
    });
  });

  it('leaves archived, hidden and other people’s history unlinked', () => {
    const member = serializeInstance(inst({ metadata: { mobileProfileId: 'member' }, historyThreadId: 'private', yoloMode: true }));
    expect(member.historyThreadId).toBeUndefined();
    expect(member.autoApprove).toBeUndefined();
    for (const extra of [{ archivedAt: 3 }, { hideFromProjectRail: true }, { mobileProfileId: 'member' }]) {
      const dto = serializeInstanceHistorySession({ ...saved, ...extra }, new Set());
      expect(dto.parentId).toBeUndefined();
      expect(dto.originalInstanceId).toBeUndefined();
      expect(dto.historyThreadId).toBeUndefined();
    }
  });
});
