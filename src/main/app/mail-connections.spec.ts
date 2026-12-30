import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMailConnections } from './mail-connections';

const graph = vi.hoisted(() => ({
  records: [] as Record<string, unknown>[], email: 'me@comtech.test' as string | null,
  listMailFolders: vi.fn(async () => [{ id: 'folder-support', displayName: 'Support' }]), mailFolderId: vi.fn(async (_account: string, folder: string) => `lasting-${folder}`),
}));
vi.mock('../mcp/mcp-multi-provider-singletons', () => ({ getOrchestratorMcpRepository: () => ({ list: () => graph.records.map((record) => ({ record })) }) }));
vi.mock('../graph/graph-connector-service', () => ({ getGraphConnectorService: () => ({ accountEmail: () => graph.email, mailFolderClient: () => graph }) }));

const record = (overrides: Record<string, unknown> = {}) => ({ id: 'c1', name: 'Comtech', kind: 'microsoft365', autoConnect: true, mailEnabled: true, accountId: 'account-1', ...overrides });

describe('mailboxes that can be watched', () => {
  beforeEach(() => { graph.records = [record()]; graph.email = 'me@comtech.test'; vi.clearAllMocks(); });
  const microsoft = { connectorId: 'c1', name: 'Comtech', provider: 'graph' as const };

  it('offers only connections that are on, allow mail and are signed in', async () => {
    graph.records.push(record({ id: 'c2', mailEnabled: false }), record({ id: 'c3', autoConnect: false }), record({ id: 'c4', accountId: null }), record({ id: 'c5', kind: 'other' }));
    expect(await createMailConnections(async () => [{ id: 'fastmail', address: 'me@imap.test' }]).list()).toEqual([
      microsoft, { connectorId: 'imap:fastmail', name: 'fastmail', provider: 'imap' },
    ]);
  });

  it('ties a folder to the account behind the connection and its lasting id', async () => {
    const connections = createMailConnections(async () => []);
    expect(await connections.resolve(microsoft, 'Inbox')).toEqual({ accountKey: 'account-1', mailboxAddress: 'me@comtech.test', folderId: 'lasting-inbox' });
    expect(graph.listMailFolders).not.toHaveBeenCalled();
    expect(await connections.resolve(microsoft, 'support')).toMatchObject({ folderId: 'lasting-folder-support' });
    await expect(connections.resolve(microsoft, 'Missing')).rejects.toThrow('no folder called "Missing"');
    graph.mailFolderId.mockRejectedValueOnce(new Error('graph_api_error:403'));
    await expect(connections.resolve(microsoft, 'Inbox')).rejects.toThrow('Check its connection in Settings');
    graph.email = null;
    await expect(connections.resolve(microsoft, 'Inbox')).rejects.toThrow('needs signing in again');
  });

  it('uses the mail server\'s own accounts, asks for them once in a while, and does without a server that fails', async () => {
    let now = 0;
    const accounts = vi.fn(async () => [{ id: 'fastmail', address: 'me@imap.test' }]);
    const connections = createMailConnections(accounts, () => now);
    const imap = { connectorId: 'imap:fastmail', name: 'fastmail', provider: 'imap' as const };
    expect(await connections.resolve(imap, 'inbox')).toEqual({ accountKey: 'fastmail', mailboxAddress: 'me@imap.test', folderId: 'INBOX' });
    expect(await connections.resolve(imap, 'Alerts/Build')).toMatchObject({ folderId: 'Alerts/Build' });
    expect(accounts).toHaveBeenCalledTimes(1);
    now += 11 * 60_000;
    accounts.mockRejectedValue(new Error('gone'));
    expect(await connections.list()).toEqual([microsoft]);
    await expect(connections.resolve(imap, 'inbox')).rejects.toThrow('did not answer');
    accounts.mockResolvedValue([]);
    await expect(connections.resolve(imap, 'inbox')).rejects.toThrow('no longer set up');
  });
});
