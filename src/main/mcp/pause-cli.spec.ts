import { describe, it, expect, vi } from 'vitest';
import { runPauseCli } from './pause-cli';

/** The environment a Harness session gives its command line. */
const env = { AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET: '/tmp/s.sock', AI_ORCHESTRATOR_INSTANCE_ID: 'session-1', AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_CAPABILITY: 'cap' };
const reply = { phase: 'none' as const, since: null, reason: null, message: 'Nothing is paused.' };

describe('pause CLI in a Harness session (agent path)', () => {
  it.each(['resume', 'discard', 'unknown'])('rejects operator-only or unknown command %s', async command => {
    const call = vi.fn();
    await expect(runPauseCli([command], { client: { call }, env, stdout: vi.fn() })).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });
  it('sends hold through the parent RPC without leaking session notes', async () => {
    const call = vi.fn(async () => ({ phase: 'holding', since: 1000, reason: 'Held by James' }));
    const stdout = vi.fn();
    await runPauseCli(['hold', '--json'], { client: { call }, env, stdout });
    expect(call).toHaveBeenCalledWith('orchestrator_tools.pause.hold', {});
    expect(JSON.parse(stdout.mock.calls[0][0])).toEqual({ phase: 'holding', since: 1000, reason: 'Held by James' });
  });
  it('asks for a safe restart and prints the plain answer', async () => {
    const call = vi.fn(async () => ({ accepted: true, message: 'Restart started. This session will be paused now.' }));
    const stdout = vi.fn();
    await runPauseCli(['restart'], { client: { call }, env, stdout });
    expect(call).toHaveBeenCalledWith('orchestrator_tools.pause.restart', {});
    expect(stdout).toHaveBeenCalledWith('Restart started. This session will be paused now.\n');
  });
  it('passes a refusal from Harness on to the agent', async () => {
    const call = vi.fn(async () => { throw new Error('Safe restart is off.'); });
    await expect(runPauseCli(['restart'], { client: { call }, env, stdout: vi.fn() })).rejects.toThrow('Safe restart is off.');
  });
  it('rejects unexpected options before making a request', async () => {
    const call = vi.fn();
    await expect(runPauseCli(['hold', '--restart'], { client: { call }, env })).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });

  it('never uses the owner channel, so resume is still refused', async () => {
    const requestOwner = vi.fn(async () => reply);
    await expect(runPauseCli(['resume'], { client: { call: vi.fn() }, env, requestOwner, stdout: vi.fn() })).rejects.toThrow('stay with James');
    expect(requestOwner).not.toHaveBeenCalled();
  });
});

describe('pause CLI outside a session (James\'s own command line)', () => {
  it.each(['status', 'pause-for-restart', 'restart', 'resume', 'reload-window'])('sends %s over the owner channel, not the agent RPC', async (command) => {
    const call = vi.fn();
    const requestOwner = vi.fn(async () => reply);
    const stdout = vi.fn();
    await runPauseCli([command, '--data', '/tmp/harness-data'], { client: { call }, env: {}, requestOwner, stdout });
    expect(requestOwner).toHaveBeenCalledWith('/tmp/harness-data', command);
    expect(call).not.toHaveBeenCalled();
    expect(stdout).toHaveBeenCalledWith('Nothing is paused.\n');
  });

  it('uses the Harness data folder from the environment by default and prints JSON on request', async () => {
    const requestOwner = vi.fn(async () => reply);
    const stdout = vi.fn();
    await runPauseCli(['status', '--json'], { env: { AIO_USER_DATA_PATH: '/tmp/aio-data' }, requestOwner, stdout });
    expect(requestOwner).toHaveBeenCalledWith('/tmp/aio-data', 'status');
    expect(JSON.parse(stdout.mock.calls[0][0])).toEqual(reply);
  });

  it('treats a partial session environment as the owner, so stripping one variable gains nothing', async () => {
    const requestOwner = vi.fn(async () => reply);
    const call = vi.fn();
    const { AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_CAPABILITY: _dropped, ...partial } = env;
    await runPauseCli(['restart', '--data', '/tmp/x'], { client: { call }, env: partial, requestOwner, stdout: vi.fn() });
    expect(requestOwner).toHaveBeenCalledWith('/tmp/x', 'restart');
    expect(call).not.toHaveBeenCalled();
  });

  it.each([['hold'], ['discard'], ['status', '--bogus'], ['status', '--data']])('rejects %s before contacting Harness', async (...args) => {
    const requestOwner = vi.fn(async () => reply);
    await expect(runPauseCli(args, { env: {}, requestOwner, stdout: vi.fn() })).rejects.toThrow();
    expect(requestOwner).not.toHaveBeenCalled();
  });
});
