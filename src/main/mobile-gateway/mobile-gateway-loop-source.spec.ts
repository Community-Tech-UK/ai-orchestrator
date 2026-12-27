import { describe, expect, it, vi } from 'vitest';
import { defaultLoopConfig, type LoopState } from '../../shared/types/loop.types';
import type { LoopRunSummary } from '../../shared/types/loop-stream.types';
import { MobileGatewayLoopHandlers, projectLoopRun, type GatewayLoopControl, type GatewayLoopRunRecord } from './mobile-gateway-loop-handlers';
import { fromState, fromSummary } from './mobile-gateway-loop-source';

vi.mock('../orchestration/loop-coordinator', () => ({ getLoopCoordinator: vi.fn() }));
vi.mock('../orchestration/loop-resume', () => ({ resumeLoopRun: vi.fn() }));
vi.mock('../orchestration/loop-store-service', () => ({ getLoopStoreService: vi.fn() }));

const state = (over: Partial<LoopState>): LoopState => ({
  id: 'loop', chatId: 'chat', status: 'paused', currentStage: 'IMPLEMENT', totalIterations: 1, startedAt: 1, endedAt: null,
  totalTokens: 0, totalCostCents: 0, pendingInterventions: [], config: defaultLoopConfig('/tmp/ws', 'goal'), ...over,
} as unknown as LoopState);

describe('what the phone is told a paused loop needs', () => {
  it.each<[string, Partial<LoopState>, string | undefined]>([
    ['a finished run waiting for sign-off', { lastCompletionOutcome: 'unverifiable' }, 'Needs your sign-off'],
    ['a failed step', { pauseSignalId: 'STEP_FAILED' }, 'Paused: a step failed'],
    ['a block', { pauseSignalId: 'BLOCKED' }, 'Blocked: the agent asked for help'],
    ['a pause by hand', {}, undefined],
    ['a running loop', { status: 'running' }, undefined],
  ])('%s', (_name, over, label) => {
    expect(projectLoopRun(fromState(state(over))).statusLabel).toBe(label);
  });
});

describe('what the phone is told about a run the person accepted', () => {
  const ended = { status: 'completed-needs-review', endedAt: 2 } as const;
  const accepted = { ...ended, endEvidence: { acceptedUnchecked: true } };
  const summary = (over: object) => fromSummary({ ...state({}), workspaceCwd: '/tmp/ws', endReason: null, ...over } as unknown as LoopRunSummary);

  it('says it is accepted, from the live run and from a saved one', () => {
    expect(projectLoopRun(fromState(state(accepted))).statusLabel).toBe('Finished: you accepted it');
    expect(projectLoopRun(summary(accepted)).statusLabel).toBe('Finished: you accepted it');
    expect(projectLoopRun(summary(ended)).statusLabel).toBeUndefined();
  });

  it.each([['finished', accepted, 'completed'], ['needing a look', ended, 'needs-review']] as const)('alerts the phone to a run %s', (_name, over, kind) => {
    let publish: ((id: string, run: GatewayLoopRunRecord) => void) | undefined;
    const control = {
      list: () => [fromState(state({}))], subscribe: (listener: typeof publish) => { publish = listener; return () => undefined; },
    } as unknown as GatewayLoopControl;
    const sendPush = vi.fn();
    new MobileGatewayLoopHandlers({ getControl: () => control, broadcast: vi.fn(), sendPush }).attach();
    publish?.('loop', fromState(state(over)));
    expect(sendPush).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'loop' }), kind);
  });
});
