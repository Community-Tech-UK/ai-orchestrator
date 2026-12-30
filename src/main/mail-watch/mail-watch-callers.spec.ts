import { describe, expect, it, vi } from 'vitest';
import type { Instance } from '../../shared/types/instance.types';
import { LINEAR_RUN_SESSION_METADATA } from '../../shared/utils/linear-run-session';
import { MOBILE_PROFILE_METADATA_KEY } from '../../shared/utils/mobile-profile-stamp';
import { createMailCallerResolver } from './mail-watch-callers';

vi.mock('../observation/active-loop-chat', () => ({ isActiveLoopChat: () => false }));
vi.mock('../plan-queue/plan-queue-coordinator', () => ({ getPlanQueueCoordinator: () => ({ isQueueInstance: (id: string) => id === 'queue' }) }));

const chat = (overrides: Partial<Instance> = {}): Instance => ({
  id: 'chat', historyThreadId: 'thread', parentId: null, depth: 0, executionLocation: { type: 'local' }, metadata: {}, ...overrides,
}) as Instance;

describe('who may wait for an email', () => {
  const run = { jobId: 'job', running: true, instanceId: 'chat' as string | null };
  const resolve = (instance: Instance | undefined, record: typeof run | null = run) => createMailCallerResolver({ getInstance: () => instance, run: () => record })(instance?.id ?? 'missing');

  it('is an ordinary chat, under its lasting conversation', () => {
    expect(resolve(chat())).toEqual({ kind: 'session', ownerKey: 'thread', instanceId: 'chat' });
  });

  it('is a scheduled job\'s own running session, under its job', () => {
    const automation = chat({ metadata: { automationRunId: 'run' } });
    expect(resolve(automation)).toEqual({ kind: 'job', ownerKey: 'job', instanceId: 'chat', runId: 'run' });
    expect(resolve(automation, { ...run, instanceId: null })).toMatchObject({ kind: 'job' });
    for (const record of [null, { ...run, running: false }, { ...run, instanceId: 'another' }]) expect(() => resolve(automation, record)).toThrow('already ended');
  });

  it.each<[string, Partial<Instance> | undefined]>([
    ['a session that no longer exists', undefined],
    ['a helper', { parentId: 'parent', depth: 1 }],
    ['a session on another computer', { executionLocation: { type: 'remote', nodeId: 'pc' } as never }],
    ['a session without a lasting conversation', { historyThreadId: undefined }],
    ['a restricted session', { hardened: true } as Partial<Instance>],
    ['a contained session', { containedExecution: true } as Partial<Instance>],
    ['a session with limited tools', { toolPermissionsOverride: {} as never }],
    ['a job bound by its creator\'s limits', { automationAuthority: {} as never }],
    ['a side chat', { metadata: { sideChatId: 'side' } }],
    ['another person\'s session', { metadata: { [MOBILE_PROFILE_METADATA_KEY]: 'member' } }],
    ['a session working on a Linear ticket', { metadata: { [LINEAR_RUN_SESSION_METADATA]: true } }],
    ['a plan queue session', { id: 'queue' }],
  ])('is never %s', (_name, overrides) => {
    expect(() => resolve(overrides && chat(overrides))).toThrow('Only an ordinary chat');
  });
});
