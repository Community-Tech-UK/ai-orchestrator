import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MobileMemberProfile } from '../../../shared/types/mobile-gateway.types';
import type { ExecutionLocation } from '../../../shared/types/worker-node.types';

const members = vi.hoisted(() => new Map<string, MobileMemberProfile>());
const nodeStatus = vi.hoisted(() => ({ value: 'connected' }));

vi.mock('../../mobile-gateway/mobile-device-registry', () => ({
  getMobileDeviceRegistry: () => ({ getMember: (id: string) => members.get(id) }),
}));
vi.mock('./execution-location-resolver', async () => {
  const { ForcedWorkerUnavailableError } = await import('./forced-worker-unavailable-error');
  return {
    resolveExecutionLocation: ({ forceNodeId }: { forceNodeId: string }) => {
      if (nodeStatus.value !== 'connected') throw new ForcedWorkerUnavailableError(`Forced worker node "${forceNodeId}" is unavailable`);
      return { type: 'remote', nodeId: forceNodeId };
    },
  };
});

import { ForcedWorkerUnavailableError } from './forced-worker-unavailable-error';
import { assertMemberSpawnsOnTheirComputer, MEMBER_SESSION_NOT_ON_THEIR_COMPUTER } from './member-session-spawn-guard';

const hers = { metadata: { mobileProfileId: 'member-1' }, workingDirectory: '/home/member/work' };
const herWorker: ExecutionLocation = { type: 'remote', nodeId: 'her-worker' };

describe('assertMemberSpawnsOnTheirComputer', () => {
  beforeEach(() => {
    nodeStatus.value = 'connected';
    members.set('member-1', {
      profileId: 'member-1', name: 'Second person', createdAt: 1,
      session: { workerNodeId: 'her-worker', workingDirectory: '/home/member/work', allowedAccounts: [] },
    });
  });

  it('lets their session start on their computer', () => {
    expect(() => assertMemberSpawnsOnTheirComputer(hers, herWorker)).not.toThrow();
  });

  it.each([
    ['this Mac', { type: 'local' } as ExecutionLocation],
    ['no recorded computer', undefined],
    ['a computer no longer set up for them', { type: 'remote', nodeId: 'old-worker' } as ExecutionLocation],
  ])('refuses %s', (_label, location) => {
    expect(() => assertMemberSpawnsOnTheirComputer(hers, location)).toThrow(MEMBER_SESSION_NOT_ON_THEIR_COMPUTER);
  });

  it('never lets the session of a person since removed start on this Mac', () => {
    members.clear();
    expect(() => assertMemberSpawnsOnTheirComputer(hers, { type: 'local' })).toThrow(MEMBER_SESSION_NOT_ON_THEIR_COMPUTER);
    expect(() => assertMemberSpawnsOnTheirComputer(hers, herWorker)).not.toThrow();
  });

  it('says plainly that their computer is off', () => {
    nodeStatus.value = 'disconnected';
    const start = () => assertMemberSpawnsOnTheirComputer(hers, herWorker);
    expect(start).toThrow(ForcedWorkerUnavailableError);
    expect(start).toThrow('The computer this session has to run on is off or not connected to Harness.');
  });

  it("leaves the owner's sessions alone", () => {
    nodeStatus.value = 'disconnected';
    expect(() => assertMemberSpawnsOnTheirComputer({ workingDirectory: '/repo' }, { type: 'local' })).not.toThrow();
  });
});
