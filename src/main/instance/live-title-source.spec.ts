import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ClaudeControlChannel,
  type ClaudeControlReply,
  type ClaudeControlWriter,
} from '../cli/adapters/claude-control-channel';

const recordModelCall = vi.hoisted(() => vi.fn());
vi.mock('../core/system/model-call-recorder', () => ({ recordModelCall }));
import { requestLiveTitle } from './live-title-source';
import {
  _resetAdapterLoansForTesting,
  beginAdapterLoan,
  beginRuntimeChange,
} from './lifecycle/adapter-loan-registry';

/**
 * A resident adapter whose `requestControl` runs through a REAL control
 * channel, fed the wire shape Claude Code 2.1.303 actually replies with:
 * `{type:'control_response', response:{subtype:'success', request_id, response:<data>}}`.
 */
function channelAdapter(
  reply: (subtype: string) => { type: 'control_response'; response: Record<string, unknown> } | undefined,
) {
  const channel = new ClaudeControlChannel();
  const writer: ClaudeControlWriter = {
    sendControlRequest: async (subtype, requestId) => {
      const wire = reply(subtype);
      if (!wire) return;
      queueMicrotask(() => {
        wire.response['request_id'] = requestId;
        channel.handleResponse(wire);
      });
    },
  };
  return {
    requestControl: (subtype: string, fields: Record<string, unknown>, timeoutMs: number): Promise<ClaudeControlReply> =>
      channel.request(writer, subtype, fields, { timeoutMs }),
    getAdapterCapabilities: () => ({ residentSession: true }),
  };
}

describe('requestLiveTitle', () => {
  beforeEach(() => recordModelCall.mockClear());

  it('uses the resident channel without persisting to Claude', async () => {
    const requestControl = vi.fn().mockResolvedValue({ ok: true, payload: { title: 'Build pipeline' } });
    const source = { getAdapter: () => ({ requestControl,
      getAdapterCapabilities: () => ({ residentSession: true }) }) };
    expect(await requestLiveTitle(source, 'one', 'build pipeline')).toBe('Build pipeline');
    expect(requestControl).toHaveBeenCalledWith('generate_session_title',
      { description: 'build pipeline', persist: false }, 30_000);
  });

  it('reads the title from the real wire reply (response.response.title)', async () => {
    const adapter = channelAdapter(() => ({
      type: 'control_response',
      response: { subtype: 'success', response: { title: 'Fix the login bug' } },
    }));
    expect(await requestLiveTitle({ getAdapter: () => adapter }, 'one', 'fix login')).toBe('Fix the login bug');
  });

  it('leaves the instant title when the real reply carries no data', async () => {
    const adapter = channelAdapter(() => ({
      type: 'control_response',
      response: { subtype: 'success' },
    }));
    expect(await requestLiveTitle({ getAdapter: () => adapter }, 'one', 'x')).toBeNull();
  });

  it('leaves the instant title when no resident channel or usable answer exists', async () => {
    expect(await requestLiveTitle({ getAdapter: () => undefined }, 'one', 'x')).toBeNull();
    expect(await requestLiveTitle({ getAdapter: () => ({
      getAdapterCapabilities: () => ({ residentSession: false }), requestControl: vi.fn(),
    }) }, 'one', 'x')).toBeNull();
    expect(await requestLiveTitle({ getAdapter: () => ({
      getAdapterCapabilities: () => ({ residentSession: true }),
      requestControl: vi.fn().mockResolvedValue({ ok: true, payload: { title: '  ' } }),
    }) }, 'one', 'x')).toBeNull();
  });

  describe('ledger row', () => {
    it('records a helper/claude success row when the resident session answered', async () => {
      const adapter = channelAdapter(() => ({
        type: 'control_response',
        response: { subtype: 'success', response: { title: 'Fix the login bug' } },
      }));
      await requestLiveTitle({ getAdapter: () => adapter }, 'one', 'x');
      expect(recordModelCall).toHaveBeenCalledOnce();
      expect(recordModelCall).toHaveBeenCalledWith(expect.objectContaining({
        purpose: 'helper', taskType: 'aux:titleGeneration', provider: 'claude',
        instanceId: 'one', outcome: 'success',
      }));
    });

    it('records an error row when a request was made and no title came back', async () => {
      const adapter = channelAdapter(() => ({
        type: 'control_response',
        response: { subtype: 'error', error: 'refused' },
      }));
      expect(await requestLiveTitle({ getAdapter: () => adapter }, 'one', 'x')).toBeNull();
      expect(recordModelCall).toHaveBeenCalledOnce();
      expect(recordModelCall).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'error' }));
    });

    it('records nothing when no request was made (no adapter, non-resident, not running)', async () => {
      await requestLiveTitle({ getAdapter: () => undefined }, 'one', 'x');
      await requestLiveTitle({ getAdapter: () => ({
        getAdapterCapabilities: () => ({ residentSession: false }), requestControl: vi.fn(),
      }) }, 'one', 'x');
      await requestLiveTitle({ getAdapter: () => ({
        getAdapterCapabilities: () => ({ residentSession: true }),
        requestControl: vi.fn().mockResolvedValue({ ok: false, code: 'not-running', message: 'not running' }),
      }) }, 'one', 'x');
      expect(recordModelCall).not.toHaveBeenCalled();
    });
  });
  describe('waiting for a session that is still being created', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    function creating(provider = 'claude') {
      const state = { resident: false, instance: { provider, status: 'initializing', isRenamed: false } as
        { provider: string; status: string; isRenamed: boolean } | undefined };
      const requestControl = vi.fn().mockResolvedValue({ ok: true, payload: { title: 'Late title' } });
      const adapter = { requestControl, getAdapterCapabilities: () => ({ residentSession: state.resident }) };
      return { state, requestControl,
        source: { getAdapter: () => adapter, getInstance: () => state.instance } };
    }

    it('asks as soon as the Claude session becomes resident', async () => {
      const { state, requestControl, source } = creating();
      const pending = requestLiveTitle(source, 'one', 'x');
      await vi.advanceTimersByTimeAsync(3_000);
      expect(requestControl).not.toHaveBeenCalled();
      state.resident = true;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await pending).toBe('Late title');
      expect(requestControl).toHaveBeenCalledTimes(1);
    });

    it('does not wait for a non-Claude session when no Claude session can lend its channel', async () => {
      const { requestControl, source } = creating('codex');
      expect(await requestLiveTitle(source, 'one', 'x')).toBeNull();
      expect(requestControl).not.toHaveBeenCalled();
    });

    it.each(['auto', undefined, ''])('keeps waiting while the provider is unresolved (%j)', async (unresolved) => {
      const { state, requestControl, source } = creating('auto');
      (state.instance as { provider: string | undefined }).provider = unresolved;
      const pending = requestLiveTitle(source, 'one', 'x');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(requestControl).not.toHaveBeenCalled();
      state.instance!.provider = 'claude';
      state.resident = true;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await pending).toBe('Late title');
      expect(requestControl).toHaveBeenCalledTimes(1);
    });

    it('stops once an unresolved provider resolves to a non-Claude CLI', async () => {
      const { state, requestControl, source } = creating('auto');
      let settled = false;
      const pending = requestLiveTitle(source, 'one', 'x').then((title) => { settled = true; return title; });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(settled).toBe(false);
      state.instance!.provider = 'antigravity';
      await vi.advanceTimersByTimeAsync(1_000);
      expect(settled).toBe(true);
      expect(await pending).toBeNull();
      expect(requestControl).not.toHaveBeenCalled();
    });

    it('still stops on end, rename or timeout while the provider is unresolved', async () => {
      const ended = creating('auto');
      const endedPending = requestLiveTitle(ended.source, 'one', 'x');
      await vi.advanceTimersByTimeAsync(1_000);
      ended.state.instance!.status = 'error';
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await endedPending).toBeNull();

      const renamed = creating('auto');
      const renamedPending = requestLiveTitle(renamed.source, 'one', 'x');
      await vi.advanceTimersByTimeAsync(1_000);
      renamed.state.instance!.isRenamed = true;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await renamedPending).toBeNull();

      const stuck = creating('auto');
      const stuckPending = requestLiveTitle(stuck.source, 'one', 'x');
      await vi.advanceTimersByTimeAsync(130_000);
      expect(await stuckPending).toBeNull();

      const vanished = creating('auto');
      const vanishedPending = requestLiveTitle(vanished.source, 'one', 'x');
      await vi.advanceTimersByTimeAsync(1_000);
      vanished.state.instance = undefined;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await vanishedPending).toBeNull();
      for (const run of [ended, renamed, stuck, vanished]) expect(run.requestControl).not.toHaveBeenCalled();
    });

    it('stops waiting when the session ends or is renamed, and sends nothing', async () => {
      const ended = creating();
      const endedPending = requestLiveTitle(ended.source, 'one', 'x');
      await vi.advanceTimersByTimeAsync(1_000);
      ended.state.instance!.status = 'terminated';
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await endedPending).toBeNull();

      const renamed = creating();
      const renamedPending = requestLiveTitle(renamed.source, 'one', 'x');
      await vi.advanceTimersByTimeAsync(1_000);
      renamed.state.instance!.isRenamed = true;
      renamed.state.resident = true;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await renamedPending).toBeNull();
      expect(ended.requestControl).not.toHaveBeenCalled();
      expect(renamed.requestControl).not.toHaveBeenCalled();
      expect(recordModelCall).not.toHaveBeenCalled();
    });

    it('asks the replacement process when an account switch ends the first one mid-request', async () => {
      // Real channels: the first process exits before replying, as when a new
      // session is moved to another account seconds after it starts.
      const firstChannel = new ClaudeControlChannel();
      const first = {
        requestControl: (subtype: string, fields: Record<string, unknown>, timeoutMs: number) =>
          firstChannel.request({ sendControlRequest: async () => {
            queueMicrotask(() => firstChannel.failAll('process-exited'));
          } }, subtype, fields, { timeoutMs }),
        getAdapterCapabilities: () => ({ residentSession: true }),
      };
      const second = channelAdapter(() => ({
        type: 'control_response',
        response: { subtype: 'success', response: { title: 'Busy day planning' } },
      }));
      const state = { adapter: first as unknown, instance: { provider: 'claude', status: 'busy', isRenamed: false } };
      const source = { getAdapter: () => state.adapter, getInstance: () => state.instance };

      const pending = requestLiveTitle(source, 'one', 'x');
      await vi.advanceTimersByTimeAsync(0);
      // The switch removes the old adapter, then installs the new one.
      state.adapter = undefined;
      state.instance.status = 'initializing';
      await vi.advanceTimersByTimeAsync(2_000);
      state.adapter = second;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await pending).toBe('Busy day planning');
      expect(recordModelCall.mock.calls.map(([row]) => row.outcome)).toEqual(['error', 'success']);
    });

    it('does not ask a process that already went away again, and retries only once', async () => {
      const gone = vi.fn().mockResolvedValue({ ok: false, code: 'process-exited', message: 'exited' });
      const stale = { requestControl: gone, getAdapterCapabilities: () => ({ residentSession: true }) };
      const source = { getAdapter: () => stale,
        getInstance: () => ({ provider: 'claude', status: 'busy', isRenamed: false }) };
      const pending = requestLiveTitle(source, 'one', 'x');
      await vi.advanceTimersByTimeAsync(130_000);
      expect(await pending).toBeNull();
      expect(gone).toHaveBeenCalledTimes(1);

      const replacements = Array.from({ length: 3 }, () => ({
        requestControl: vi.fn().mockResolvedValue({ ok: false, code: 'not-running', message: 'not running' }),
        getAdapterCapabilities: () => ({ residentSession: true }),
      }));
      let next = 0;
      const cycling = { getAdapter: () => replacements[Math.min(next++, 2)],
        getInstance: () => ({ provider: 'claude', status: 'busy', isRenamed: false }) };
      const twice = requestLiveTitle(cycling, 'one', 'x');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await twice).toBeNull();
      expect(replacements.filter((adapter) => adapter.requestControl.mock.calls.length > 0)).toHaveLength(2);
    });

    it('gives up after the wait limit', async () => {
      const { requestControl, source } = creating();
      const pending = requestLiveTitle(source, 'one', 'x');
      await vi.advanceTimersByTimeAsync(130_000);
      expect(await pending).toBeNull();
      expect(requestControl).not.toHaveBeenCalled();
    });
  });
  describe('a session on another CLI borrows a running Claude session', () => {
    beforeEach(() => { vi.useFakeTimers(); _resetAdapterLoansForTesting(); });
    afterEach(() => { vi.useRealTimers(); _resetAdapterLoansForTesting(); });

    interface Row { id: string; provider?: string; status?: string; executionLocation?: { type: string } }

    function lender(title = 'Borrowed title') {
      return {
        requestControl: vi.fn().mockResolvedValue({ ok: true, payload: { title } }),
        getAdapterCapabilities: () => ({ residentSession: true }),
      };
    }

    function fleet(named: Row, others: { row: Row; adapter?: unknown }[], keeps?: (provider: string) => boolean) {
      const state = { named, others };
      const adapters = (): Map<string, unknown> =>
        new Map(state.others.map(({ row, adapter }) => [row.id, adapter]));
      return {
        state,
        source: {
          // The session being named runs another CLI: its adapter has no title channel.
          getAdapter: (id: string) => (id === state.named.id ? {} : adapters().get(id)),
          getInstance: (id: string) => (id === state.named.id
            ? { ...state.named, isRenamed: false } : state.others.find(({ row }) => row.id === id)?.row),
          getAllInstances: () => [state.named, ...state.others.map(({ row }) => row)],
          ...(keeps ? { keepsTextWithProvider: keeps } : {}),
        },
      };
    }

    it.each(['codex', 'opencode', 'antigravity'])('names a %s session through a resident local Claude session', async (provider) => {
      const claude = lender();
      const { source } = fleet({ id: 'named', provider, status: 'busy' },
        [{ row: { id: 'c1', provider: 'claude', status: 'idle' }, adapter: claude }]);
      expect(await requestLiveTitle(source, 'named', 'fix the build')).toBe('Borrowed title');
      expect(claude.requestControl).toHaveBeenCalledWith('generate_session_title',
        { description: 'fix the build', persist: false }, 30_000);
      // The ledger row belongs to the session being named, not the lender.
      expect(recordModelCall).toHaveBeenCalledWith(expect.objectContaining({ instanceId: 'named', outcome: 'success' }));
    });

    it('skips remote, ended, on-loan, mid-change and non-resident Claude sessions', async () => {
      const skipped = Array.from({ length: 5 }, () => lender('Wrong lender'));
      const chosen = lender('Right lender');
      beginAdapterLoan('loaned', 'loop-1');
      beginRuntimeChange('changing');
      const { source } = fleet({ id: 'named', provider: 'codex', status: 'busy' }, [
        { row: { id: 'remote', provider: 'claude', status: 'idle', executionLocation: { type: 'remote' } }, adapter: skipped[0] },
        { row: { id: 'ended', provider: 'claude', status: 'terminated' }, adapter: skipped[1] },
        { row: { id: 'loaned', provider: 'claude', status: 'busy' }, adapter: skipped[2] },
        { row: { id: 'changing', provider: 'claude', status: 'busy' }, adapter: skipped[3] },
        { row: { id: 'cold', provider: 'claude', status: 'idle' }, adapter: {
          requestControl: skipped[4].requestControl, getAdapterCapabilities: () => ({ residentSession: false }) } },
        { row: { id: 'other-cli', provider: 'codex', status: 'idle' }, adapter: lender('Not Claude') },
        { row: { id: 'local', provider: 'claude', status: 'idle', executionLocation: { type: 'local' } }, adapter: chosen },
      ]);
      expect(await requestLiveTitle(source, 'named', 'x')).toBe('Right lender');
      for (const adapter of skipped) expect(adapter.requestControl).not.toHaveBeenCalled();
    });

    it('waits for a Claude session to start, then asks it', async () => {
      const { state, source } = fleet({ id: 'named', provider: 'codex', status: 'busy' }, []);
      const pending = requestLiveTitle(source, 'named', 'x');
      await vi.advanceTimersByTimeAsync(10_000);
      const late = lender('Late lender');
      state.others = [{ row: { id: 'c1', provider: 'claude', status: 'idle' }, adapter: late }];
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await pending).toBe('Late lender');
    });

    it('gives up when no Claude session starts within the wait, and records nothing', async () => {
      const { source } = fleet({ id: 'named', provider: 'codex', status: 'busy' }, []);
      const pending = requestLiveTitle(source, 'named', 'x');
      await vi.advanceTimersByTimeAsync(130_000);
      expect(await pending).toBeNull();
      expect(recordModelCall).not.toHaveBeenCalled();
    });

    it('hands a provider whose text stays with it to its own provider, never to a Claude session', async () => {
      const claude = lender();
      const askOwnProvider = vi.fn().mockResolvedValue('Own provider title');
      const { source } = fleet({ id: 'named', provider: 'copilot', status: 'busy' },
        [{ row: { id: 'c1', provider: 'claude', status: 'idle' }, adapter: claude }], (provider) => provider === 'copilot');
      expect(await requestLiveTitle({ ...source, askOwnProvider }, 'named', 'MON-1 client work')).toBe('Own provider title');
      expect(askOwnProvider).toHaveBeenCalledWith('named', 'copilot', 'MON-1 client work');
      expect(claude.requestControl).not.toHaveBeenCalled();
      // The own provider records its own ledger row; none is written here.
      expect(recordModelCall).not.toHaveBeenCalled();
    });

    it('waits for the provider to resolve before handing the session to its own provider', async () => {
      const askOwnProvider = vi.fn().mockResolvedValue('Own provider title');
      const { state, source } = fleet({ id: 'named', provider: 'auto', status: 'initializing' }, [],
        (provider) => provider === 'copilot');
      const pending = requestLiveTitle({ ...source, askOwnProvider }, 'named', 'x');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(askOwnProvider).not.toHaveBeenCalled();
      state.named = { ...state.named, provider: 'copilot' };
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await pending).toBe('Own provider title');
    });

    it('treats a failing own-provider request as no title', async () => {
      const askOwnProvider = vi.fn().mockRejectedValue(new Error('boom'));
      const { source } = fleet({ id: 'named', provider: 'copilot', status: 'busy' }, [], () => true);
      expect(await requestLiveTitle({ ...source, askOwnProvider }, 'named', 'x')).toBeNull();
    });

    it('never sends the text of a provider whose text stays with it', async () => {
      const claude = lender();
      const keeps = vi.fn((provider: string) => provider === 'copilot');
      const { source } = fleet({ id: 'named', provider: 'copilot', status: 'busy' },
        [{ row: { id: 'c1', provider: 'claude', status: 'idle' }, adapter: claude }], keeps);
      expect(await requestLiveTitle(source, 'named', 'MON-1 secret work')).toBeNull();
      expect(keeps).toHaveBeenCalledWith('copilot');
      expect(claude.requestControl).not.toHaveBeenCalled();

      // Another provider still borrows under the same rule.
      const codex = fleet({ id: 'named', provider: 'codex', status: 'busy' },
        [{ row: { id: 'c1', provider: 'claude', status: 'idle' }, adapter: claude }], keeps);
      expect(await requestLiveTitle(codex.source, 'named', 'x')).toBe('Borrowed title');
    });

    it('asks a different lender when the first one goes away before replying', async () => {
      const gone = { requestControl: vi.fn().mockResolvedValue({ ok: false, code: 'process-exited', message: 'exited' }),
        getAdapterCapabilities: () => ({ residentSession: true }) };
      const second = lender('Second lender');
      const { source } = fleet({ id: 'named', provider: 'codex', status: 'busy' }, [
        { row: { id: 'c1', provider: 'claude', status: 'idle' }, adapter: gone },
        { row: { id: 'c2', provider: 'claude', status: 'idle' }, adapter: second },
      ]);
      expect(await requestLiveTitle(source, 'named', 'x')).toBe('Second lender');
      expect(gone.requestControl).toHaveBeenCalledTimes(1);
      expect(second.requestControl).toHaveBeenCalledTimes(1);
    });

    it('does not borrow for a session that is renamed or has ended', async () => {
      const claude = lender();
      const ended = fleet({ id: 'named', provider: 'codex', status: 'terminated' },
        [{ row: { id: 'c1', provider: 'claude', status: 'idle' }, adapter: claude }]);
      expect(await requestLiveTitle(ended.source, 'named', 'x')).toBeNull();
      const renamed = fleet({ id: 'named', provider: 'codex', status: 'busy' },
        [{ row: { id: 'c1', provider: 'claude', status: 'idle' }, adapter: claude }]);
      const renamedSource = { ...renamed.source, getInstance: () => ({ provider: 'codex', status: 'busy', isRenamed: true }) };
      expect(await requestLiveTitle(renamedSource, 'named', 'x')).toBeNull();
      expect(claude.requestControl).not.toHaveBeenCalled();
    });
  });
});
