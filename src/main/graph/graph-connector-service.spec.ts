import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { GraphConnectorService } from './graph-connector-service';
import type { GraphConnectorDependencies } from '../mcp/connector-graph-tools';
import { GraphClient } from './graph-client';

function setup() {
  let permitted = ['james@communitytech.co.uk'];
  let alwaysAllowed: Record<string, string[]> = {};
  const accounts = [{ accountKey: 'work-key', username: 'james@communitytech.co.uk', tenant: 'tenant', createdAt: 1, updatedAt: 1, scopes: ['Calendars.ReadWrite'], tokenStatus: 'valid' as const }];
  const authManager = {
    connectAccount: vi.fn(async () => accounts[0]),
    listAccounts: vi.fn(async () => accounts),
    removeAccount: vi.fn(async () => true),
  };
  const graphClient: NonNullable<GraphConnectorDependencies['graphClient']> = {
    listCalendars: async () => [], listEvents: async () => [],
    createEvent: vi.fn(async () => ({ id: 'event-1' })), updateEvent: async () => ({}), deleteEvent: async () => undefined,
    searchMail: async () => [], readMail: async () => ({ isDraft: true }), listMailFolders: async () => [],
    createMailDraft: async () => ({}), createMailReply: async () => ({}), sendMailDraft: vi.fn(async () => undefined),
    deleteMailDraft: vi.fn(async () => undefined),
    listMailAttachments: vi.fn(async () => [{ id: 'attachment-1', name: 'targets.xlsx' }]),
    getMailAttachment: vi.fn(async () => ({ name: 'targets.xlsx', contentType: 'application/octet-stream', bytes: Buffer.from('xlsx') })),
  };
  const service = new GraphConnectorService({ authManager, createGraphClient: () => graphClient, createMailFolderClient: vi.fn(), writableAccountEmails: () => permitted,
    listStoredAccounts: () => accounts,
    updateWritableAccountEmails: (emails) => { permitted = emails; },
    alwaysAllowedChanges: () => alwaysAllowed,
    updateAlwaysAllowedChanges: (changes) => { alwaysAllowed = changes; } });
  return { service, authManager, graphClient, revokeWrites: () => { permitted = []; }, alwaysAllowed: () => alwaysAllowed };
}

describe('GraphConnectorService', () => {
  it('passes the mail consent choice to Graph auth and exposes account status', async () => {
    const { service, authManager } = setup();
    await service.connectAccount(true);
    expect(authManager.connectAccount).toHaveBeenCalledWith({ mailEnabled: true });
    expect(await service.listAccounts()).toEqual(await authManager.listAccounts());
    expect(await service.isWritable('work-key')).toBe(true);
    expect(await service.isWritable('unknown')).toBe(false);
  });

  it('uses the current writable policy and rechecks it after operator approval', async () => {
    const { service, graphClient, revokeWrites } = setup();
    await expect(service.callTool('work-key', 'graph_mail_send', { messageId: 'draft-1' }, true, async () => {
      revokeWrites();
      return true;
    })).rejects.toThrow(/not permitted/);
    expect(graphClient.sendMailDraft).not.toHaveBeenCalled();
    expect(await service.isWritable('work-key')).toBe(false);
  });

  it('accepts "Always allow" for deleting drafts', () => {
    const { service, alwaysAllowed } = setup();
    service.allowAlways('work-key', 'graph_mail_delete_draft');
    expect(alwaysAllowed()).toEqual({ 'james@communitytech.co.uk': ['graph_mail_delete_draft'] });
  });

  it('adds and removes only the selected connected account from the existing write policy', async () => {
    const { service, revokeWrites } = setup();
    revokeWrites();
    await service.setWritable('work-key', true);
    expect(await service.isWritable('work-key')).toBe(true);
    await service.setWritable('work-key', false);
    expect(await service.isWritable('work-key')).toBe(false);
    await expect(service.setWritable('unknown', true)).rejects.toThrow(/not connected/);
  });

  it('refuses writes when the writable-account policy changes during token retrieval', async () => {
    const accounts = [{ accountKey: 'account', username: 'user@example.test', tenant: 'tenant', createdAt: 1, updatedAt: 1 }];
    let permitted = ['user@example.test'];
    // The only request allowed out is the read that fills the approval card, never the send.
    const fetch = vi.fn(async (_url: string | URL, _init?: RequestInit) => new Response(JSON.stringify({ isDraft: true }), { status: 200 }));
    let approved = false;
    const service = new GraphConnectorService({
      authManager: { connectAccount: vi.fn(), listAccounts: vi.fn(), removeAccount: vi.fn() },
      listStoredAccounts: () => accounts,
      writableAccountEmails: () => permitted, updateWritableAccountEmails: vi.fn(),
      alwaysAllowedChanges: () => ({}), updateAlwaysAllowedChanges: vi.fn(),
      createMailFolderClient: vi.fn(),
      createGraphClient: (requestContext) => new GraphClient({
        tokenProvider: { getAccessToken: async () => { if (approved) permitted = []; return 'TOKEN_PLACEHOLDER'; } },
        fetch, requestContext,
      }),
    });
    await expect(service.callTool('account', 'graph_mail_send', { messageId: 'draft-placeholder' }, true, async () => {
      approved = true;
      return true;
    })).rejects.toThrow(/not permitted/);
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['GET']);
  });

  it('stops completing a reply draft once agents may no longer write to the account', async () => {
    const accounts = [{ accountKey: 'account', username: 'user@example.test', tenant: 'tenant', createdAt: 1, updatedAt: 1 }];
    let permitted = ['user@example.test'];
    const methods: string[] = [];
    const fetch = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      methods.push(init?.method ?? 'GET');
      if (init?.method === 'POST') permitted = [];
      return new Response(JSON.stringify({ id: 'reply', isDraft: false, body: { contentType: 'html', content: '' } }), { status: 200 });
    });
    const service = new GraphConnectorService({
      authManager: { connectAccount: vi.fn(), listAccounts: vi.fn(), removeAccount: vi.fn() },
      listStoredAccounts: () => accounts,
      writableAccountEmails: () => permitted, updateWritableAccountEmails: vi.fn(),
      alwaysAllowedChanges: () => ({}), updateAlwaysAllowedChanges: vi.fn(),
      createMailFolderClient: vi.fn(),
      createGraphClient: (requestContext) => new GraphClient({
        tokenProvider: { getAccessToken: async () => 'TOKEN_PLACEHOLDER' }, fetch, requestContext,
      }),
    });
    await expect(service.callTool('account', 'graph_mail_create_reply',
      { messageId: 'message', body: { contentType: 'text', content: 'Example' } }, true))
      .rejects.toThrow(/couldn't be completed.*not permitted/);
    expect(methods).toEqual(['GET', 'POST']);
  });

  it('remembers "Always allow" per account email and change, and forgets it on request', () => {
    const { service, alwaysAllowed } = setup();
    expect(service.isAlwaysAllowed('work-key', 'graph_mail_send')).toBe(false);
    service.allowAlways('work-key', 'graph_mail_send');
    service.allowAlways('work-key', 'graph_mail_send');
    expect(alwaysAllowed()).toEqual({ 'james@communitytech.co.uk': ['graph_mail_send'] });
    expect(service.isAlwaysAllowed('work-key', 'graph_mail_send')).toBe(true);
    expect(service.isAlwaysAllowed('work-key', 'graph_calendar_delete_event')).toBe(false);
    expect(service.listAlwaysAllowed('work-key')).toEqual(['graph_mail_send']);
    service.forgetAlwaysAllowed('work-key');
    expect(alwaysAllowed()).toEqual({});
    expect(service.isAlwaysAllowed('work-key', 'graph_mail_send')).toBe(false);
  });

  it('treats listing and saving attachments as reads that work on an account agents may not write to', async () => {
    const { service, graphClient, revokeWrites } = setup();
    expect(() => service.allowAlways('work-key', 'graph_mail_list_attachments')).toThrow(/Not a Microsoft 365 change/);
    expect(() => service.allowAlways('work-key', 'graph_mail_save_attachment')).toThrow(/Not a Microsoft 365 change/);
    revokeWrites();
    const authorize = vi.fn(async () => false);
    await expect(service.callTool('work-key', 'graph_mail_list_attachments', { messageId: 'message-1' }, true, authorize))
      .resolves.toEqual([{ id: 'attachment-1', name: 'targets.xlsx' }]);
    const saved = await service.callTool('work-key', 'graph_mail_save_attachment',
      { messageId: 'message-1', attachmentId: 'attachment-1' }, true, authorize) as { path: string };
    try {
      await expect(fsp.readFile(saved.path, 'utf8')).resolves.toBe('xlsx');
    } finally {
      await fsp.rm(path.dirname(saved.path), { recursive: true, force: true });
    }
    expect(graphClient.getMailAttachment).toHaveBeenCalledWith('work-key', 'message-1', 'attachment-1', expect.any(Number));
    expect(authorize).not.toHaveBeenCalled();
  });

  it('refuses to remember a read, or a change on an account that is not connected', () => {
    const { service } = setup();
    expect(() => service.allowAlways('work-key', 'graph_mail_read')).toThrow(/Not a Microsoft 365 change/);
    expect(() => service.allowAlways('unknown', 'graph_mail_send')).toThrow(/not connected/);
    expect(service.isAlwaysAllowed('unknown', 'graph_mail_send')).toBe(false);
  });

  it('still refuses an always-allowed change once agents may no longer write to the account', async () => {
    const { service, graphClient, revokeWrites } = setup();
    service.allowAlways('work-key', 'graph_mail_send');
    revokeWrites();
    await expect(service.callTool('work-key', 'graph_mail_send', { messageId: 'draft-1' }, true, async () => true))
      .rejects.toThrow(/not permitted/);
    expect(graphClient.sendMailDraft).not.toHaveBeenCalled();
  });
});
