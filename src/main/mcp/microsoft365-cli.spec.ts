import { describe, expect, it, vi } from 'vitest';
import { runMicrosoft365Cli } from './microsoft365-cli';
import { dispatchMicrosoft365CliRpc, isMicrosoft365CliRpcMethod, type Microsoft365CliOperations } from './orchestrator-tools-rpc-microsoft365';
import { isAioMcpSubcommand } from './aio-mcp-dispatcher';

const ADDED = { name: 'm365-example', username: 'person@example.test', mailEnabled: true, agentsMayWrite: false };
const RENAMED = { name: 'm365-new', previousName: 'm365-old', username: 'person@example.test' };
const RENAME = 'orchestrator_tools.microsoft365.rename';

function operations(overrides: Partial<Microsoft365CliOperations> = {}) {
  return {
    assertNameAvailable: vi.fn(),
    findConnectorToRename: vi.fn(() => 'm365-old'),
    requestApproval: vi.fn(async () => true),
    add: vi.fn(async () => ADDED),
    rename: vi.fn(async () => RENAMED),
    ...overrides,
  };
}

describe('aio-mcp microsoft365', () => {
  it('is a registered subcommand', () => {
    expect(isAioMcpSubcommand('microsoft365')).toBe(true);
  });

  it.each([
    [['remove', 'm365-example']],
    [['add']],
    [['add', '--mail']],
    [['add', 'm365_example']],
    [['add', 'm365-example', '--write']],
    [['rename']],
    [['rename', 'm365-old']],
    [['rename', 'm365-old', '--json']],
    [['rename', '--json', 'm365-new']],
    [['rename', 'm365-old', 'm365_new']],
    [['rename', 'm365 old', 'm365-new']],
    [['rename', 'm365-old', 'm365-new', '--mail']],
    [['rename', 'm365-old', 'm365-new', 'extra']],
  ])('rejects %j before making a request', async argv => {
    const call = vi.fn();
    await expect(runMicrosoft365Cli(argv, { client: { call }, stdout: vi.fn() })).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });

  it('asks the parent to add the account and reports read-only access plainly', async () => {
    const call = vi.fn(async () => ADDED);
    const stdout = vi.fn();
    await runMicrosoft365Cli(['add', 'm365-example', '--mail'], { client: { call }, stdout });
    expect(call).toHaveBeenCalledWith('orchestrator_tools.microsoft365.add', { name: 'm365-example', mailEnabled: true }, { signal: expect.any(AbortSignal) });
    expect(stdout.mock.calls[0][0]).toContain('Added m365-example for person@example.test with email');
    expect(stdout.mock.calls[0][0]).toContain('Agents can read only');
  });

  it('explains that a late sign-in still adds the connector when it stops waiting', async () => {
    const deadline = new AbortController();
    const call = vi.fn(async () => { deadline.abort(); throw new Error('orchestrator-tools RPC request cancelled'); });
    await expect(runMicrosoft365Cli(['add', 'm365-example'], { client: { call }, stdout: vi.fn(), deadline: deadline.signal }))
      .rejects.toThrow('the connector appears once he does');
  });

  it('passes other failures through unchanged', async () => {
    const call = vi.fn(async () => { throw new Error('The Microsoft 365 account was not added: the request was not approved in Harness.'); });
    await expect(runMicrosoft365Cli(['add', 'm365-example'], { client: { call }, stdout: vi.fn() })).rejects.toThrow('not approved');
  });

  it('prints JSON on request', async () => {
    const stdout = vi.fn();
    await runMicrosoft365Cli(['add', 'm365-example', '--json'], { client: { call: vi.fn(async () => ADDED) }, stdout });
    expect(JSON.parse(stdout.mock.calls[0][0])).toEqual(ADDED);
  });

  it('lists both commands in its usage', async () => {
    const stdout = vi.fn();
    await runMicrosoft365Cli(['--help'], { stdout });
    expect(stdout.mock.calls[0][0]).toContain('aio-mcp microsoft365 add <connector-name>');
    expect(stdout.mock.calls[0][0]).toContain('aio-mcp microsoft365 rename <current-name> <new-name> [--json]');
    expect(stdout.mock.calls[0][0]).toContain('do not carry over');
  });

  it('asks the parent to rename and says running sessions lose the old name', async () => {
    const call = vi.fn(async () => RENAMED);
    const stdout = vi.fn();
    await runMicrosoft365Cli(['rename', 'm365-old', 'm365-new'], { client: { call }, stdout });
    expect(call).toHaveBeenCalledWith(RENAME, { name: 'm365-old', newName: 'm365-new' }, { signal: expect.any(AbortSignal) });
    const text = stdout.mock.calls[0][0] as string;
    expect(text).toContain('Renamed m365-old to m365-new (person@example.test).');
    expect(text).toContain('The sign-in and write permission are unchanged.');
    expect(text).toContain('New sessions get its tools under the new name; sessions already running lose them.');
  });

  it('leaves the email out when the account is no longer signed in', async () => {
    const stdout = vi.fn();
    await runMicrosoft365Cli(['rename', 'm365-old', 'm365-new'], { client: { call: vi.fn(async () => ({ name: 'm365-new', previousName: 'm365-old' })) }, stdout });
    expect(stdout.mock.calls[0][0]).toContain('Renamed m365-old to m365-new. ');
  });

  it('prints the rename as JSON on request', async () => {
    const stdout = vi.fn();
    await runMicrosoft365Cli(['rename', 'm365-old', 'm365-new', '--json'], { client: { call: vi.fn(async () => RENAMED) }, stdout });
    expect(JSON.parse(stdout.mock.calls[0][0])).toEqual(RENAMED);
  });

  it('says the rename request was withdrawn when it stops waiting', async () => {
    const deadline = new AbortController();
    const call = vi.fn(async () => { deadline.abort(); throw new Error('orchestrator-tools RPC request cancelled'); });
    await expect(runMicrosoft365Cli(['rename', 'm365-old', 'm365-new'], { client: { call }, stdout: vi.fn(), deadline: deadline.signal }))
      .rejects.toThrow('the request was withdrawn');
  });

  it('passes rename refusals through unchanged', async () => {
    const call = vi.fn(async () => { throw new Error('No connector is called m365-old. Check the name on the Connectors screen.'); });
    await expect(runMicrosoft365Cli(['rename', 'm365-old', 'm365-new'], { client: { call }, stdout: vi.fn() })).rejects.toThrow('No connector is called m365-old');
  });
});

describe('microsoft365 RPC', () => {
  it('recognises only its own method', () => {
    expect(isMicrosoft365CliRpcMethod('orchestrator_tools.microsoft365.add')).toBe(true);
    expect(isMicrosoft365CliRpcMethod(RENAME)).toBe(true);
    expect(isMicrosoft365CliRpcMethod('orchestrator_tools.pause.hold')).toBe(false);
  });

  it('checks the name, asks for approval, then signs in', async () => {
    const ops = operations();
    const result = await dispatchMicrosoft365CliRpc('orchestrator_tools.microsoft365.add', 'session-1', { name: 'm365-example', mailEnabled: true }, undefined, ops);
    expect(result).toEqual(ADDED);
    expect(ops.assertNameAvailable).toHaveBeenCalledWith('m365-example');
    expect(ops.requestApproval).toHaveBeenCalledWith('session-1', expect.objectContaining({
      action: 'microsoft365_add_account', details: { connectorName: 'm365-example', mailEnabled: true },
    }), undefined);
    expect(ops.add).toHaveBeenCalledWith({ name: 'm365-example', mailEnabled: true });
    const order = (fn: unknown) => vi.mocked(fn as () => unknown).mock.invocationCallOrder[0];
    expect(order(ops.assertNameAvailable)).toBeLessThan(order(ops.requestApproval));
    expect(order(ops.requestApproval)).toBeLessThan(order(ops.add));
  });

  it('never signs in without approval', async () => {
    const ops = operations({ requestApproval: vi.fn(async () => false) });
    await expect(dispatchMicrosoft365CliRpc('orchestrator_tools.microsoft365.add', 'session-1', { name: 'm365-example', mailEnabled: false }, undefined, ops))
      .rejects.toThrow('not approved');
    expect(ops.add).not.toHaveBeenCalled();
  });

  it('does not ask for approval when the name is taken', async () => {
    const ops = operations({ assertNameAvailable: vi.fn(() => { throw new Error('A connector already uses that name.'); }) });
    await expect(dispatchMicrosoft365CliRpc('orchestrator_tools.microsoft365.add', 'session-1', { name: 'm365-example', mailEnabled: false }, undefined, ops))
      .rejects.toThrow('already uses that name');
    expect(ops.requestApproval).not.toHaveBeenCalled();
    expect(ops.add).not.toHaveBeenCalled();
  });

  it('does not sign in when the agent gives up during approval', async () => {
    const controller = new AbortController();
    const ops = operations({ requestApproval: vi.fn(async () => { controller.abort(); return true; }) });
    await expect(dispatchMicrosoft365CliRpc('orchestrator_tools.microsoft365.add', 'session-1', { name: 'm365-example', mailEnabled: false }, controller.signal, ops))
      .rejects.toThrow();
    expect(ops.add).not.toHaveBeenCalled();
  });

  it('rejects extra fields such as a write grant', async () => {
    const ops = operations();
    await expect(dispatchMicrosoft365CliRpc('orchestrator_tools.microsoft365.add', 'session-1', { name: 'm365-example', mailEnabled: false, agentsMayWrite: true }, undefined, ops))
      .rejects.toThrow();
    expect(ops.requestApproval).not.toHaveBeenCalled();
  });

  it('checks the names, asks for approval naming both, then renames', async () => {
    const ops = operations();
    const result = await dispatchMicrosoft365CliRpc(RENAME, 'session-1', { name: 'M365-OLD', newName: 'm365-new' }, undefined, ops);
    expect(result).toEqual(RENAMED);
    expect(ops.findConnectorToRename).toHaveBeenCalledWith({ name: 'M365-OLD', newName: 'm365-new' });
    expect(ops.requestApproval).toHaveBeenCalledWith('session-1', expect.objectContaining({
      action: 'microsoft365_rename_connector',
      details: { connectorName: 'm365-old', newName: 'm365-new' },
    }), undefined);
    const description = vi.mocked(ops.requestApproval).mock.calls[0][1].description;
    expect(description).toContain('Rename the Microsoft 365 connector m365-old to m365-new?');
    expect(description).toContain('The sign-in and write permission stay as they are.');
    expect(ops.rename).toHaveBeenCalledWith({ name: 'M365-OLD', newName: 'm365-new' });
    expect(ops.add).not.toHaveBeenCalled();
    const order = (fn: unknown) => vi.mocked(fn as () => unknown).mock.invocationCallOrder[0];
    expect(order(ops.findConnectorToRename)).toBeLessThan(order(ops.requestApproval));
    expect(order(ops.requestApproval)).toBeLessThan(order(ops.rename));
  });

  it.each([
    ['No connector is called m365-old. Check the name on the Connectors screen.'],
    ['example is not a Microsoft 365 connector. This command renames Microsoft 365 connectors only.'],
    ['A connector already uses that name. Choose a different name.'],
  ])('does not ask for approval when the rename is refused: %s', async message => {
    const ops = operations({ findConnectorToRename: vi.fn(() => { throw new Error(message); }) });
    await expect(dispatchMicrosoft365CliRpc(RENAME, 'session-1', { name: 'm365-old', newName: 'm365-new' }, undefined, ops)).rejects.toThrow(message);
    expect(ops.requestApproval).not.toHaveBeenCalled();
    expect(ops.rename).not.toHaveBeenCalled();
  });

  it('never renames without approval', async () => {
    const ops = operations({ requestApproval: vi.fn(async () => false) });
    await expect(dispatchMicrosoft365CliRpc(RENAME, 'session-1', { name: 'm365-old', newName: 'm365-new' }, undefined, ops))
      .rejects.toThrow('The connector was not renamed: the request was not approved in Harness.');
    expect(ops.rename).not.toHaveBeenCalled();
  });

  it('does not rename when the agent gives up during approval', async () => {
    const controller = new AbortController();
    const ops = operations({ requestApproval: vi.fn(async () => { controller.abort(); return true; }) });
    await expect(dispatchMicrosoft365CliRpc(RENAME, 'session-1', { name: 'm365-old', newName: 'm365-new' }, controller.signal, ops)).rejects.toThrow();
    expect(ops.rename).not.toHaveBeenCalled();
  });

  it.each([
    [{ name: 'm365-old', newName: 'm365_new' }],
    [{ name: 'm365-old' }],
    [{ name: 'm365-old', newName: 'm365-new', mailEnabled: true }],
  ])('rejects a malformed rename %j before checking anything', async payload => {
    const ops = operations();
    await expect(dispatchMicrosoft365CliRpc(RENAME, 'session-1', payload, undefined, ops)).rejects.toThrow();
    expect(ops.findConnectorToRename).not.toHaveBeenCalled();
    expect(ops.requestApproval).not.toHaveBeenCalled();
  });

  it('rejects unknown methods', async () => {
    const ops = operations();
    await expect(dispatchMicrosoft365CliRpc('orchestrator_tools.microsoft365.remove', 'session-1', {}, undefined, ops)).rejects.toThrow('Unknown microsoft365 command');
  });
});
