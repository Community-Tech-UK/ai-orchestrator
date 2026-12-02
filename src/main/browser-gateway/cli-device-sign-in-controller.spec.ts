import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { BrowserDeviceLoginCapability, setBrowserDeviceLoginCapabilityProvider } from './browser-device-login-capability';
import { composeDeviceLoginControllers, dispatchBrowserDeviceLoginRpc } from './browser-device-login-rpc';
import { createCliDeviceSignInController } from './cli-device-sign-in-controller';
import { createCliDeviceSignInRuntime } from './cli-device-sign-in-runtime';
import type { CliDeviceSignInRunner } from './cli-device-sign-in-runner';
import { createCustodyFixture, EXPECTED_ACCOUNT, FakeSignInProcess, GITHUB_PAGE, OWNER, PLACEHOLDER_CODE, startWithCode } from './cli-device-sign-in.test-helpers';

vi.mock('../logging/logger', () => ({ getLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() }) }));

const REFUSED = 'device_login_request_refused';
const codexHandle = '00000000-0000-4000-8000-0000000000c1';
const fillInput = (loginHandle: string) => ({ loginHandle, profileId: 'browser-profile', targetId: 'tab-1' });

describe('device-login controller for command-line tools', () => {
  it('fills through the gateway with provider-owned bindings and returns a view without the code', async () => {
    const fixture = createCustodyFixture();
    const { handle } = await startWithCode(fixture);
    const fillCode = vi.fn(async (request: Parameters<Parameters<typeof createCliDeviceSignInController>[0]['fillCode']>[0]) => {
      expect(request).toMatchObject({ instanceId: OWNER.sessionId, profileId: 'browser-profile', targetId: 'tab-1' });
      expect(request.inputs).toHaveLength(8);
      expect(request.release(GITHUB_PAGE)).toBe(PLACEHOLDER_CODE);
      return true;
    });
    const controller = createCliDeviceSignInController({ custody: fixture.custody, fillCode });
    const result = await controller.fill(fillInput(handle), OWNER);
    expect(result).toMatchObject({ status: 'submitted', operation: { handle, state: 'awaiting_login' } });
    expect(JSON.stringify(result)).not.toContain('AAAA');
  });

  it('refuses another session and ends the sign-in when a released code was not entered', async () => {
    const fixture = createCustodyFixture();
    const { handle } = await startWithCode(fixture);
    const fillCode = vi.fn(async (request: Parameters<Parameters<typeof createCliDeviceSignInController>[0]['fillCode']>[0]) => {
      request.release(GITHUB_PAGE);
      return false;
    });
    const controller = createCliDeviceSignInController({ custody: fixture.custody, fillCode });
    await expect(controller.fill(fillInput(handle), { ...OWNER, sessionId: 'session-2' })).rejects.toThrow(REFUSED);
    expect(fillCode).not.toHaveBeenCalled();
    await expect(controller.fill(fillInput(handle), OWNER)).rejects.toThrow(REFUSED);
    expect(fixture.process.killed).toBe(true);
    expect((await controller.read(handle, OWNER)).state).toBe('cancelled');
  });

  it('leaves a sign-in alone when the page was refused before any code was released', async () => {
    const fixture = createCustodyFixture();
    const { handle } = await startWithCode(fixture);
    const controller = createCliDeviceSignInController({ custody: fixture.custody, fillCode: async () => false });
    await expect(controller.fill(fillInput(handle), OWNER)).rejects.toThrow(REFUSED);
    expect(fixture.process.killed).toBe(false);
  });
});

describe('one set of device-login tools for Codex and command-line tools', () => {
  async function composed() {
    const fixture = createCustodyFixture();
    const cli = createCliDeviceSignInController({ custody: fixture.custody, fillCode: async () => true });
    const codex = { start: vi.fn(async () => ({ codex: 'start' })), read: vi.fn(async () => ({ codex: 'read' })),
      cancel: vi.fn(async () => ({ codex: 'cancel' })), fill: vi.fn(async () => ({ codex: 'fill' })) };
    const rpc = composeDeviceLoginControllers(codex as never, cli);
    const capabilities = new BrowserDeviceLoginCapability(id => id === OWNER.sessionId);
    setBrowserDeviceLoginCapabilityProvider(capabilities);
    const token = capabilities.mint(OWNER.sessionId)!;
    const call = (method: string, payload: Record<string, unknown>) => dispatchBrowserDeviceLoginRpc(rpc,
      `browser.${method}_device_login`, { instanceId: OWNER.sessionId, deviceLoginCapabilityToken: token, payload });
    return { fixture, codex, call };
  }

  it('starts a command-line sign-in from a provider, and Codex from a node and profile', async () => {
    const { fixture, codex, call } = await composed();
    const started = call('start', { provider: 'github' });
    fixture.process.print(`${PLACEHOLDER_CODE}\n`);
    expect(await started).toMatchObject({ provider: 'github', state: 'awaiting_handoff' });
    expect(codex.start).not.toHaveBeenCalled();
    await expect(call('start', { nodeId: 'worker-1', profileId: 'codex-campaign' })).resolves.toEqual({ codex: 'start' });
    setBrowserDeviceLoginCapabilityProvider(null);
  });

  it('follows a handle to the side that issued it', async () => {
    const { fixture, codex, call } = await composed();
    const started = call('start', { provider: 'github' });
    fixture.process.print(`${PLACEHOLDER_CODE}\n`);
    const { handle } = await started as { handle: string };
    expect(await call('read', { loginHandle: handle })).toMatchObject({ handle, state: 'awaiting_handoff' });
    expect(await call('fill', fillInput(handle))).toMatchObject({ status: 'submitted' });
    await expect(call('read', { loginHandle: codexHandle })).resolves.toEqual({ codex: 'read' });
    await expect(call('cancel', { loginHandle: codexHandle })).resolves.toEqual({ codex: 'cancel' });
    expect(await call('cancel', { loginHandle: handle })).toMatchObject({ state: 'cancelled' });
    expect(codex.read).toHaveBeenCalledTimes(1);
    setBrowserDeviceLoginCapabilityProvider(null);
  });

  it('rejects anything but a named provider: no command, page, account or code from the agent', async () => {
    const { call } = await composed();
    for (const payload of [{ provider: 'gitlab' }, { provider: 'github', command: 'curl' }, { provider: 'github', account: 'x' },
      { provider: 'github', code: PLACEHOLDER_CODE }, { provider: 'github', nodeId: 'worker-1' }]) {
      await expect(call('start', payload)).rejects.toThrow(REFUSED);
    }
    setBrowserDeviceLoginCapabilityProvider(null);
  });
});

describe('device sign-in runtime', () => {
  function runtime(settings: { agentDeviceSignInGithubAccount?: string }) {
    const instances = new EventEmitter();
    const process = new FakeSignInProcess();
    const runner = { start: vi.fn(() => process), run: vi.fn(async () => `${EXPECTED_ACCOUNT}\n`) } as unknown as CliDeviceSignInRunner;
    const built = createCliDeviceSignInRuntime({ instances, runner, audit: { record: vi.fn() as never }, settings: () => settings,
      isOwnerCurrent: () => true, fillCode: async () => true });
    return { instances, process, built };
  }

  it('is off until the account setting is filled in, and trims it', async () => {
    const off = runtime({ agentDeviceSignInGithubAccount: '   ' });
    await expect(off.built.controller.start('github', OWNER)).rejects.toThrow(REFUSED);
    const unset = runtime({});
    await expect(unset.built.controller.start('github', OWNER)).rejects.toThrow(REFUSED);
    const on = runtime({ agentDeviceSignInGithubAccount: ` ${EXPECTED_ACCOUNT} ` });
    const started = on.built.controller.start('github', OWNER);
    on.process.print(`${PLACEHOLDER_CODE}\n`);
    expect(await started).toMatchObject({ state: 'awaiting_handoff' });
  });

  it('cancels a sign-in when its session is removed, and stops listening when stopped', async () => {
    const { instances, process, built } = runtime({ agentDeviceSignInGithubAccount: EXPECTED_ACCOUNT });
    const started = built.controller.start('github', OWNER);
    process.print(`${PLACEHOLDER_CODE}\n`);
    await started;
    instances.emit('instance:removed', OWNER.sessionId);
    expect(process.killed).toBe(true);
    built.stop();
    expect(instances.listenerCount('instance:removed')).toBe(0);
  });
});
