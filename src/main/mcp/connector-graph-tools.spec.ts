import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { callGraphConnectorTool, listGraphConnectorTools, type GraphConnectorDependencies } from './connector-graph-tools';
import { MAIL_ATTACHMENT_MAX_BYTES } from './mail-attachment-file';
import { createOrchestratorToolsForwarderTools } from './orchestrator-tools-mcp-forwarder';

function dependencies(): GraphConnectorDependencies {
  return {
    authManager: {
      connectAccount: vi.fn(),
      listAccounts: async () => [
        { accountKey: 'work-key', username: 'james@communitytech.co.uk' },
        { accountKey: 'other-key', username: 'other@example.test' },
      ],
    },
    graphClient: {
      listCalendars: vi.fn(async (account) => [{ account }]),
      listEvents: vi.fn(async (account) => [{ account }]),
      createEvent: vi.fn(async (account) => ({ account })),
      updateEvent: vi.fn(async (account) => ({ account })),
      deleteEvent: vi.fn(async () => undefined),
      searchMail: vi.fn(async (account) => [{ account }]),
      readMail: vi.fn(async (account) => ({ account })),
      listMailFolders: vi.fn(async (account) => [{ account }]),
      createMailDraft: vi.fn(async (account) => ({ account })),
      createMailReply: vi.fn(async () => ({
        id: 'reply-1', subject: 'RE: Planning', conversationId: 'conversation-1', body: { content: 'QUOTED' },
        toRecipients: [{ emailAddress: { address: 'sender@example.test' } }], ccRecipients: [],
      })),
      sendMailDraft: vi.fn(async () => undefined),
      deleteMailDraft: vi.fn(async () => undefined),
      listMailAttachments: vi.fn(async (account) => [{ account }]),
      getMailAttachment: vi.fn(async () => ({ name: 'targets.xlsx', contentType: 'application/vnd.ms-excel', bytes: Buffer.from('sheet-bytes') })),
    },
    writableAccountEmails: ['james@communitytech.co.uk'],
    authorizeMutation: vi.fn(async () => true),
  };
}

const event = {
  subject: 'Planning',
  start: { dateTime: '2026-10-26T09:00:00', timeZone: 'Europe/London' },
  end: { dateTime: '2026-10-26T10:00:00', timeZone: 'Europe/London' },
};
const draft = {
  subject: 'Planning', body: { contentType: 'text', content: 'Agenda' },
  toRecipients: [{ emailAddress: { address: 'recipient@example.test' } }],
};

describe('Microsoft 365 connector tools', () => {
  it('keeps account-specific calendars out of the always-on Harness tool catalog', () => {
    const tools = createOrchestratorToolsForwarderTools({ call: async () => null });
    expect(tools.filter((tool) => tool.name.startsWith('graph_calendar_'))).toEqual([]);
  });

  it('binds every calendar tool to its connector account and omits cross-account controls', async () => {
    const deps = dependencies();
    const tools = listGraphConnectorTools('other-key', deps);
    expect(tools.map((tool) => tool.name)).toEqual([
      'graph_calendar_list_calendars', 'graph_calendar_list_events', 'graph_calendar_create_event',
      'graph_calendar_update_event', 'graph_calendar_delete_event',
    ]);
    for (const tool of tools) {
      expect(tool.inputSchema['properties']).not.toHaveProperty('account');
      expect(tool.inputSchema['required']).not.toContain('account');
    }
    await expect(callGraphConnectorTool('other-key', 'graph_calendar_list_calendars', {}, deps))
      .resolves.toEqual([{ account: 'other-key' }]);
    await expect(callGraphConnectorTool('other-key', 'graph_calendar_list_calendars', { account: 'work-key' }, deps))
      .rejects.toThrow(/account.*connector/i);
  });

  it('denies calendar writes for a read-only account before asking for approval', async () => {
    const deps = dependencies();
    await expect(callGraphConnectorTool('other-key', 'graph_calendar_create_event', event, deps)).rejects.toThrow(/not permitted/);
    expect(deps.authorizeMutation).not.toHaveBeenCalled();
    expect(deps.graphClient?.createEvent).not.toHaveBeenCalled();
  });

  it('requires operator approval for calendar writes and fails closed without an approval callback', async () => {
    const deps = dependencies();
    deps.authorizeMutation = vi.fn(async () => false);
    await expect(callGraphConnectorTool('work-key', 'graph_calendar_create_event', event, deps)).rejects.toThrow(/approval/);
    expect(deps.graphClient?.createEvent).not.toHaveBeenCalled();
    delete deps.authorizeMutation;
    await expect(callGraphConnectorTool('work-key', 'graph_calendar_create_event', event, deps)).rejects.toThrow(/approval/);
    deps.authorizeMutation = async () => true;
    await expect(callGraphConnectorTool('work-key', 'graph_calendar_create_event', event, deps)).resolves.toEqual({ account: 'work-key' });
  });

  it('offers mail only when enabled and validates schemas before sending requests', async () => {
    const deps = dependencies();
    await expect(callGraphConnectorTool('work-key', 'graph_mail_read', { messageId: 'message-1' }, deps)).rejects.toThrow(/Unknown/);
    const tools = listGraphConnectorTools('work-key', deps, true);
    expect(tools.filter((tool) => tool.name.startsWith('graph_mail_')).map((tool) => tool.name)).toEqual([
      'graph_mail_search', 'graph_mail_read', 'graph_mail_list_attachments', 'graph_mail_save_attachment',
      'graph_mail_list_folders', 'graph_mail_create_draft', 'graph_mail_create_reply', 'graph_mail_send',
      'graph_mail_delete_draft',
    ]);
    await expect(callGraphConnectorTool('work-key', 'graph_mail_create_draft', { ...draft, account: 'other-key' }, deps, true)).rejects.toThrow();
    await expect(callGraphConnectorTool('work-key', 'graph_mail_create_draft', { ...draft, toRecipients: [{ emailAddress: { address: 'invalid' } }] }, deps, true)).rejects.toThrow();
    expect(deps.graphClient?.createMailDraft).not.toHaveBeenCalled();
  });

  it('reads mail from the bound account and denies drafts and sends on read-only accounts', async () => {
    const deps = dependencies();
    await expect(callGraphConnectorTool('other-key', 'graph_mail_read', { messageId: 'message-1' }, deps, true)).resolves.toEqual({ account: 'other-key' });
    await expect(callGraphConnectorTool('other-key', 'graph_mail_create_draft', draft, deps, true)).rejects.toThrow(/not permitted for agents on this Microsoft account/);
    // The refusal must not talk about calendars for a mail write, or show the internal account key.
    const refusal = await callGraphConnectorTool('other-key', 'graph_mail_create_draft', draft, deps, true).catch((error: unknown) => error as Error);
    expect((refusal as Error).message).not.toMatch(/calendar|other-key/i);
    await expect(callGraphConnectorTool('other-key', 'graph_mail_send', { messageId: 'draft-1' }, deps, true)).rejects.toThrow(/not permitted/);
    expect(deps.graphClient?.createMailDraft).not.toHaveBeenCalled();
    expect(deps.graphClient?.sendMailDraft).not.toHaveBeenCalled();
    expect(deps.authorizeMutation).not.toHaveBeenCalled();
  });

  it('allows approved drafts/sends and never returns token fields from Graph responses', async () => {
    const deps = dependencies();
    deps.graphClient!.createMailDraft = async () => ({ id: 'draft-1', accessToken: 'placeholder', nested: { authorization: 'placeholder' } });
    deps.graphClient!.readMail = async () => ({ id: 'draft-1', isDraft: true });
    await expect(callGraphConnectorTool('work-key', 'graph_mail_create_draft', draft, deps, true))
      .resolves.toEqual({ id: 'draft-1', nested: {} });
    await expect(callGraphConnectorTool('work-key', 'graph_mail_send', { messageId: 'draft-1' }, deps, true))
      .resolves.toEqual({ ok: true });
    expect(deps.graphClient?.sendMailDraft).toHaveBeenCalledWith('work-key', 'draft-1');
    expect(deps.authorizeMutation).toHaveBeenCalledTimes(1);
  });

  describe('graph_mail_delete_draft', () => {
    const stored = { id: 'draft-1', isDraft: true, subject: 'Old version', toRecipients: [{ emailAddress: { address: 'to@example.test' } }], ccRecipients: [] };
    const run = (deps: GraphConnectorDependencies, account = 'work-key') =>
      callGraphConnectorTool(account, 'graph_mail_delete_draft', { messageId: 'draft-1' }, deps, true);

    it('deletes an approved draft and shows the approval card its subject and recipients', async () => {
      const deps = dependencies();
      deps.graphClient!.readMail = vi.fn(async () => ({ ...stored, body: { content: 'PRIVATE' } }));
      await expect(run(deps)).resolves.toEqual({ ok: true });
      expect(deps.authorizeMutation).toHaveBeenCalledWith({
        accountKey: 'work-key', toolName: 'graph_mail_delete_draft',
        args: { messageId: 'draft-1', subject: 'Old version', toRecipients: stored.toRecipients, ccRecipients: [] },
      });
      expect(deps.graphClient?.deleteMailDraft).toHaveBeenCalledWith('work-key', 'draft-1');
    });

    it('refuses a message that is not a draft, before raising a card', async () => {
      const deps = dependencies();
      deps.graphClient!.readMail = vi.fn(async () => ({ ...stored, isDraft: false }));
      await expect(run(deps)).rejects.toThrow(/isn't a draft/);
      expect(deps.authorizeMutation).not.toHaveBeenCalled();
      expect(deps.graphClient?.deleteMailDraft).not.toHaveBeenCalled();
    });

    it('refuses a draft that was sent while the approval card was open', async () => {
      const deps = dependencies();
      let sent = false;
      deps.graphClient!.readMail = vi.fn(async () => ({ ...stored, isDraft: !sent }));
      deps.authorizeMutation = vi.fn(async () => { sent = true; return true; });
      await expect(run(deps)).rejects.toThrow(/isn't a draft/);
      expect(deps.graphClient?.deleteMailDraft).not.toHaveBeenCalled();
    });

    it('refuses without approval, and on a read-only account without looking anything up', async () => {
      const deps = dependencies();
      deps.graphClient!.readMail = vi.fn(async () => stored);
      deps.authorizeMutation = vi.fn(async () => false);
      await expect(run(deps)).rejects.toThrow(/approval/);
      expect(deps.graphClient?.deleteMailDraft).not.toHaveBeenCalled();
      const readOnly = dependencies();
      await expect(run(readOnly, 'other-key')).rejects.toThrow(/not permitted/);
      expect(readOnly.graphClient?.readMail).not.toHaveBeenCalled();
    });

    it('gives a plain error, and raises no card, when the draft cannot be found', async () => {
      const deps = dependencies();
      deps.graphClient!.readMail = vi.fn(async () => { throw new Error('graph_api_error:404:The specified object was not found in the store.'); });
      await expect(run(deps)).rejects.toThrow("That draft wasn't found. It may already have been deleted or sent.");
      expect(deps.authorizeMutation).not.toHaveBeenCalled();
    });
  });

  describe('graph_mail_create_reply', () => {
    const args = { messageId: 'message-1', body: { contentType: 'text', content: 'Thanks' } };
    const run = (deps: GraphConnectorDependencies, extra: Record<string, unknown> = {}, account = 'work-key') =>
      callGraphConnectorTool(account, 'graph_mail_create_reply', { ...args, ...extra }, deps, true);
    const received = () => {
      const deps = dependencies();
      deps.graphClient!.readMail = vi.fn(async () => ({ id: 'message-1', isDraft: false }));
      return deps;
    };

    it('creates a reply draft without asking for approval and returns only its addressing', async () => {
      const deps = received();
      const cc = [{ emailAddress: { address: 'cc@example.test' } }];
      await expect(run(deps, { replyAll: true, ccRecipients: cc })).resolves.toEqual({
        id: 'reply-1', subject: 'RE: Planning', conversationId: 'conversation-1',
        toRecipients: [{ emailAddress: { address: 'sender@example.test' } }], ccRecipients: [],
      });
      expect(deps.graphClient?.createMailReply).toHaveBeenCalledWith('work-key', 'message-1',
        { body: args.body, replyAll: true, ccRecipients: cc });
      expect(deps.authorizeMutation).not.toHaveBeenCalled();
      expect(deps.graphClient?.sendMailDraft).not.toHaveBeenCalled();
    });

    it('refuses a read-only account before looking anything up', async () => {
      const deps = received();
      await expect(run(deps, {}, 'other-key')).rejects.toThrow(/not permitted/);
      expect(deps.graphClient?.readMail).not.toHaveBeenCalled();
      expect(deps.graphClient?.createMailReply).not.toHaveBeenCalled();
    });

    it('refuses to reply to an unsent draft', async () => {
      const deps = dependencies();
      deps.graphClient!.readMail = vi.fn(async () => ({ id: 'message-1', isDraft: true }));
      await expect(run(deps)).rejects.toThrow("That email is an unsent draft, so it can't be replied to.");
      expect(deps.graphClient?.createMailReply).not.toHaveBeenCalled();
    });

    it('gives a plain error when the email cannot be found', async () => {
      const deps = dependencies();
      deps.graphClient!.readMail = vi.fn(async () => { throw new Error('graph_api_error:404:The specified object was not found in the store.'); });
      await expect(run(deps)).rejects.toThrow("That email wasn't found in this Microsoft 365 account.");
      expect(deps.graphClient?.createMailReply).not.toHaveBeenCalled();
    });

    it('gives the same plain error when the email is deleted just before the reply is created', async () => {
      const deps = received();
      deps.graphClient!.createMailReply = vi.fn(async () => { throw new Error('graph_api_error:404:The specified object was not found in the store.'); });
      await expect(run(deps)).rejects.toThrow("That email wasn't found in this Microsoft 365 account.");
    });

    it('keeps the delete-the-draft instruction when a created reply draft could not be completed', async () => {
      const deps = received();
      const halfMade = "The reply draft was created but couldn't be completed, so don't send it. "
        + 'Delete it with graph_mail_delete_draft (messageId reply-1). graph_api_error:404:Not found.';
      deps.graphClient!.createMailReply = vi.fn(async () => { throw new Error(halfMade); });
      await expect(run(deps)).rejects.toThrow(halfMade);
    });

    it('accepts only its own arguments, with valid Cc addresses', async () => {
      const deps = received();
      await expect(run(deps, { toRecipients: [{ emailAddress: { address: 'to@example.test' } }] })).rejects.toThrow(/toRecipients/);
      await expect(run(deps, { ccRecipients: [{ emailAddress: { address: 'invalid' } }] })).rejects.toThrow();
      expect(deps.graphClient?.createMailReply).not.toHaveBeenCalled();
    });
  });

  describe('graph_mail_send approval', () => {
    const stored = {
      id: 'draft-1', isDraft: true, subject: 'RE: Planning',
      toRecipients: [{ emailAddress: { address: 'to@example.test' } }],
      ccRecipients: [{ emailAddress: { address: 'cc@example.test' } }], bccRecipients: [],
    };
    const run = (deps: GraphConnectorDependencies) =>
      callGraphConnectorTool('work-key', 'graph_mail_send', { messageId: 'draft-1' }, deps, true);

    it('gives the card the subject and everyone it goes to, never the body', async () => {
      const deps = dependencies();
      deps.graphClient!.readMail = vi.fn(async () => ({ ...stored, body: { content: 'PRIVATE' } }));
      await expect(run(deps)).resolves.toEqual({ ok: true });
      expect(deps.authorizeMutation).toHaveBeenCalledWith({
        accountKey: 'work-key', toolName: 'graph_mail_send',
        args: {
          messageId: 'draft-1', subject: 'RE: Planning', toRecipients: stored.toRecipients,
          ccRecipients: stored.ccRecipients, bccRecipients: [],
        },
      });
      expect(deps.graphClient?.sendMailDraft).toHaveBeenCalledWith('work-key', 'draft-1');
    });

    it('refuses a message that is not a draft, before raising a card', async () => {
      const deps = dependencies();
      deps.graphClient!.readMail = vi.fn(async () => ({ ...stored, isDraft: false }));
      await expect(run(deps)).rejects.toThrow("That message isn't a draft, so it wasn't sent.");
      expect(deps.authorizeMutation).not.toHaveBeenCalled();
      expect(deps.graphClient?.sendMailDraft).not.toHaveBeenCalled();
    });

    it.each([
      ['graph_api_error:404:The specified object was not found in the store.', /That draft wasn't found/],
      ['graph_api_error:503:unavailable', /graph_api_error:503/],
    ])('raises no card and sends nothing when the lookup fails with %s', async (failure, expected) => {
      const deps = dependencies();
      deps.graphClient!.readMail = vi.fn(async () => { throw new Error(failure); });
      await expect(run(deps)).rejects.toThrow(expected);
      expect(deps.authorizeMutation).not.toHaveBeenCalled();
      expect(deps.graphClient?.sendMailDraft).not.toHaveBeenCalled();
    });
  });

  describe('mail attachments', () => {
    const notFound = () => new Error('graph_api_error:404:The specified object was not found in the store.');
    const cleanup: string[] = [];
    afterEach(async () => {
      await Promise.all(cleanup.splice(0).map((entry) => fsp.rm(entry, { recursive: true, force: true })));
    });

    it('lists attachments on a read-only account without asking for approval', async () => {
      const deps = dependencies();
      await expect(callGraphConnectorTool('other-key', 'graph_mail_list_attachments', { messageId: 'message-1' }, deps, true))
        .resolves.toEqual([{ account: 'other-key' }]);
      expect(deps.graphClient?.listMailAttachments).toHaveBeenCalledWith('other-key', 'message-1');
      expect(deps.authorizeMutation).not.toHaveBeenCalled();
    });

    it('saves an attachment on a read-only account to a private file and returns its path, never its contents', async () => {
      const deps = dependencies();
      const result = await callGraphConnectorTool('other-key', 'graph_mail_save_attachment',
        { messageId: 'message-1', attachmentId: 'attachment-1' }, deps, true) as Record<string, unknown>;
      cleanup.push(path.dirname(String(result['path'])));
      expect(result).toEqual({
        path: expect.stringMatching(/aio-mail-attachment-[^/\\]+[/\\]targets\.xlsx$/),
        fileName: 'targets.xlsx', size: 11, contentType: 'application/vnd.ms-excel',
      });
      expect(JSON.stringify(result)).not.toContain('sheet-bytes');
      await expect(fsp.readFile(String(result['path']), 'utf8')).resolves.toBe('sheet-bytes');
      expect(deps.graphClient?.getMailAttachment).toHaveBeenCalledWith('other-key', 'message-1', 'attachment-1', MAIL_ATTACHMENT_MAX_BYTES);
      expect(deps.authorizeMutation).not.toHaveBeenCalled();
    });

    it('does not let the agent choose where the file is written, and downloads nothing when asked to', async () => {
      const deps = dependencies();
      await expect(callGraphConnectorTool('work-key', 'graph_mail_save_attachment',
        { messageId: 'message-1', attachmentId: 'attachment-1', destinationPath: '/Users/someone/Library/LaunchAgents/x.plist' }, deps, true))
        .rejects.toThrow(/destinationPath/);
      expect(deps.graphClient?.getMailAttachment).not.toHaveBeenCalled();
    });

    it('gives plain errors for a missing email and a missing attachment', async () => {
      const deps = dependencies();
      deps.graphClient!.listMailAttachments = vi.fn(async () => { throw notFound(); });
      deps.graphClient!.getMailAttachment = vi.fn(async () => { throw notFound(); });
      await expect(callGraphConnectorTool('work-key', 'graph_mail_list_attachments', { messageId: 'gone' }, deps, true))
        .rejects.toThrow("That email wasn't found in this Microsoft 365 account.");
      await expect(callGraphConnectorTool('work-key', 'graph_mail_save_attachment', { messageId: 'gone', attachmentId: 'a' }, deps, true))
        .rejects.toThrow("That email wasn't found in this Microsoft 365 account.");
      deps.graphClient!.listMailAttachments = vi.fn(async () => []);
      await expect(callGraphConnectorTool('work-key', 'graph_mail_save_attachment', { messageId: 'message-1', attachmentId: 'gone' }, deps, true))
        .rejects.toThrow("That attachment wasn't found on this email.");
    });

    it('passes the client\'s plain refusal of an unsupported attachment straight through', async () => {
      const deps = dependencies();
      deps.graphClient!.getMailAttachment = vi.fn(async () => { throw new Error("That attachment is a link to a file stored online (for example in OneDrive), not a file in the email, so it can't be saved."); });
      await expect(callGraphConnectorTool('work-key', 'graph_mail_save_attachment', { messageId: 'message-1', attachmentId: 'link' }, deps, true))
        .rejects.toThrow(/can't be saved/);
    });
  });

  it('returns a serializable confirmation after deleting an event with an empty Graph response', async () => {
    await expect(callGraphConnectorTool('work-key', 'graph_calendar_delete_event', { eventId: 'event-1' }, dependencies()))
      .resolves.toEqual({ ok: true });
  });
});
