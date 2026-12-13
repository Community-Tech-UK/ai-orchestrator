import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../global-pause/safe-restart-runtime', () => ({ getSafeRestartService: () => ({ request: state.request }) }));

import { dispatchPauseCliRpc } from './orchestrator-tools-rpc-pause';

describe('pause restart RPC', () => {
  beforeEach(() => { state.request.mockReset(); });

  it('hands the restart to the safe restart service as the calling session', async () => {
    state.request.mockReturnValue({ accepted: true, message: 'Restart started.' });
    await expect(dispatchPauseCliRpc('orchestrator_tools.pause.restart', {}, 'session-7')).resolves.toEqual({ accepted: true, message: 'Restart started.' });
    expect(state.request).toHaveBeenCalledWith({ kind: 'session', instanceId: 'session-7' });
  });

  it('passes a refusal back to the caller', async () => {
    state.request.mockImplementation(() => { throw new Error('Safe restart is off.'); });
    await expect(dispatchPauseCliRpc('orchestrator_tools.pause.restart', {}, 'session-7')).rejects.toThrow('Safe restart is off.');
  });

  it('accepts no payload', async () => {
    await expect(dispatchPauseCliRpc('orchestrator_tools.pause.restart', { extra: 1 }, 'session-7')).rejects.toThrow();
    expect(state.request).not.toHaveBeenCalled();
  });
});
