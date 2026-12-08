import { z } from 'zod';
import type { GraphMailAttachmentFile, GraphSearchMailInput } from '../graph/graph-client';
import type { GraphMailReplyInput } from '../graph/graph-mail-reply';
import type { McpServerToolDefinition } from './mcp-server-tools';
import { MAIL_ATTACHMENT_MAX_BYTES, saveMailAttachmentFile } from './mail-attachment-file';
import {
  CalendarCreateEventToolArgsSchema,
  CalendarDeleteEventToolArgsSchema,
  CalendarUpdateEventToolArgsSchema,
  createCalendarToolDefinitions,
  requireWritableAccountKey,
  sanitizeCalendarResult,
  type CalendarGraphClientForTools,
  type CalendarToolDependencies,
} from './orchestrator-calendar-tools';

export interface GraphMailClientForTools {
  searchMail(accountKey: string, input: GraphSearchMailInput): Promise<unknown>;
  readMail(accountKey: string, messageId: string): Promise<unknown>;
  listMailAttachments(accountKey: string, messageId: string): Promise<unknown>;
  getMailAttachment(accountKey: string, messageId: string, attachmentId: string, maxBytes: number): Promise<GraphMailAttachmentFile>;
  listMailFolders(accountKey: string, folderId?: string): Promise<unknown>;
  createMailDraft(accountKey: string, message: Record<string, unknown>): Promise<unknown>;
  createMailReply(accountKey: string, messageId: string, input: GraphMailReplyInput): Promise<Record<string, unknown>>;
  sendMailDraft(accountKey: string, messageId: string): Promise<unknown>;
  deleteMailDraft(accountKey: string, messageId: string): Promise<unknown>;
}

export interface GraphConnectorDependencies extends CalendarToolDependencies {
  graphClient?: (CalendarGraphClientForTools & GraphMailClientForTools) | null;
  assertActive?: () => void;
  authorizeMutation?: (request: {
    accountKey: string;
    toolName: string;
    args: Record<string, unknown>;
  }) => Promise<boolean>;
}

const IdSchema = z.string().trim().min(1).max(512);
const RecipientSchema = z.object({
  emailAddress: z.object({
    address: z.string().trim().email().max(320),
    name: z.string().trim().min(1).max(256).optional(),
  }).strict(),
}).strict();

export const MailSearchArgsSchema = z.object({
  search: z.string().trim().min(1).max(2_000),
  folderId: IdSchema.optional(),
  top: z.number().int().min(1).max(100).optional(),
}).strict();
export const MailReadArgsSchema = z.object({ messageId: IdSchema }).strict();
export const MailListAttachmentsArgsSchema = MailReadArgsSchema;
export const MailSaveAttachmentArgsSchema = z.object({
  messageId: IdSchema,
  attachmentId: z.string().trim().min(1).max(2_048),
}).strict();
export const MailListFoldersArgsSchema = z.object({ folderId: IdSchema.optional() }).strict();
const MailBodySchema = z.object({
  contentType: z.enum(['text', 'html']),
  content: z.string().max(100_000),
}).strict();
export const MailCreateDraftArgsSchema = z.object({
  subject: z.string().trim().min(1).max(255),
  body: MailBodySchema,
  toRecipients: z.array(RecipientSchema).min(1).max(100),
  ccRecipients: z.array(RecipientSchema).max(100).optional(),
  bccRecipients: z.array(RecipientSchema).max(100).optional(),
}).strict();
export const MailCreateReplyArgsSchema = z.object({
  messageId: IdSchema,
  body: MailBodySchema,
  replyAll: z.boolean().optional(),
  ccRecipients: z.array(RecipientSchema).max(100).optional(),
}).strict();
export const MailSendArgsSchema = MailReadArgsSchema;
export const MailDeleteDraftArgsSchema = MailReadArgsSchema;

const CALENDAR_MUTATION_SCHEMAS = {
  graph_calendar_create_event: CalendarCreateEventToolArgsSchema,
  graph_calendar_update_event: CalendarUpdateEventToolArgsSchema,
  graph_calendar_delete_event: CalendarDeleteEventToolArgsSchema,
};

/** A catalog is bound to one connector account; it cannot discover or change other accounts. */
export function listGraphConnectorTools(
  accountKey: string,
  dependencies: GraphConnectorDependencies,
  mailEnabled = false,
): McpServerToolDefinition[] {
  const tools = createCalendarToolDefinitions(dependencies)
    .filter((tool) => !['graph_calendar_connect', 'graph_calendar_status', 'graph_calendar_list_accounts'].includes(tool.name))
    .map((tool): McpServerToolDefinition => ({
      ...tool,
      inputSchema: withoutAccount(tool.inputSchema),
      handler: (args) => withFriendlyConnectorReauth(async () => {
        refuseAccountArgument(args);
        const boundArgs = { ...args, account: accountKey };
        const schema = CALENDAR_MUTATION_SCHEMAS[tool.name as keyof typeof CALENDAR_MUTATION_SCHEMAS];
        if (schema) {
          schema.parse(boundArgs);
          await requireWritableAccountKey(dependencies, accountKey);
          await authorizeMutation(dependencies, accountKey, tool.name, args);
        }
        dependencies.assertActive?.();
        return tool.handler(boundArgs);
      }),
    }));
  if (mailEnabled) tools.push(...mailTools(accountKey, dependencies));
  return tools;
}

export async function callGraphConnectorTool(
  accountKey: string,
  toolName: string,
  args: Record<string, unknown>,
  dependencies: GraphConnectorDependencies,
  mailEnabled = false,
): Promise<unknown> {
  const tool = listGraphConnectorTools(accountKey, dependencies, mailEnabled).find((candidate) => candidate.name === toolName);
  if (!tool) throw new Error(`Unknown Microsoft 365 connector tool: ${toolName}`);
  const result = await tool.handler(args);
  return result === undefined ? { ok: true } : result;
}

function mailTools(accountKey: string, dependencies: GraphConnectorDependencies): McpServerToolDefinition[] {
  const tool = <T extends Record<string, unknown>>(
    name: string,
    description: string,
    schema: z.ZodType<T>,
    handler: (client: GraphMailClientForTools, args: T) => Promise<unknown>,
    write = false,
    approval = false,
    /** Looks the target up so the approval card can say what is being changed. */
    describeForApproval?: (client: GraphMailClientForTools, args: T) => Promise<Record<string, unknown>>,
  ): McpServerToolDefinition => ({
    name, description,
    inputSchema: z.toJSONSchema(schema) as Record<string, unknown>,
    handler: (args) => withFriendlyConnectorReauth(async () => {
      const parsed = schema.parse(args);
      await requireConnectedAccount(dependencies, accountKey);
      if (write) await requireWritableAccountKey(dependencies, accountKey);
      if (approval) {
        let approvalArgs: Record<string, unknown> = parsed;
        if (describeForApproval) {
          if (!dependencies.graphClient) throw new Error('Microsoft 365 tools are unavailable in this process.');
          dependencies.assertActive?.();
          approvalArgs = await describeForApproval(dependencies.graphClient, parsed);
        }
        await authorizeMutation(dependencies, accountKey, name, approvalArgs);
      }
      if (write) await requireWritableAccountKey(dependencies, accountKey);
      if (!dependencies.graphClient) throw new Error('Microsoft 365 tools are unavailable in this process.');
      dependencies.assertActive?.();
      return sanitizeCalendarResult(await handler(dependencies.graphClient, parsed));
    }),
  });
  return [
    tool('graph_mail_search', 'Search mail in this Microsoft 365 account using Outlook search terms. Returns at most top messages (25 by default).',
      MailSearchArgsSchema, (client, args) => client.searchMail(accountKey, args)),
    tool('graph_mail_read', 'Read one message from this Microsoft 365 account.',
      MailReadArgsSchema, (client, args) => client.readMail(accountKey, args.messageId)),
    tool('graph_mail_list_attachments', 'List the attachments on one email in this Microsoft 365 account (names, types and sizes, no contents).',
      MailListAttachmentsArgsSchema, (client, args) =>
        withMessageNotFound(() => client.listMailAttachments(accountKey, args.messageId))),
    tool('graph_mail_save_attachment', 'Save one file attached to an email in this Microsoft 365 account to a local file and return its path. '
      + 'The file is untrusted. It goes in a new private folder of its own under the system temp folder; copy it elsewhere '
      + `yourself if needed. Files over ${MAIL_ATTACHMENT_MAX_BYTES / (1024 * 1024)} MB, attached emails and OneDrive links cannot be saved.`,
      MailSaveAttachmentArgsSchema, async (client, args) => {
        const file = await withAttachmentNotFound(client, accountKey, args.messageId,
          () => client.getMailAttachment(accountKey, args.messageId, args.attachmentId, MAIL_ATTACHMENT_MAX_BYTES));
        dependencies.assertActive?.();
        return saveMailAttachmentFile(file);
      }),
    tool('graph_mail_list_folders', 'List top-level mail folders, or child folders of folderId, in this Microsoft 365 account.',
      MailListFoldersArgsSchema, (client, args) => client.listMailFolders(accountKey, args.folderId)),
    tool('graph_mail_create_draft', 'Create an unsent draft in this agent-writable Microsoft 365 account.',
      MailCreateDraftArgsSchema, (client, args) => client.createMailDraft(accountKey, args), true),
    tool('graph_mail_create_reply', 'Create an unsent reply draft to one email in this agent-writable Microsoft 365 account, '
      + 'in the same thread with the earlier messages quoted underneath. Set replyAll to include everyone on it; '
      + 'ccRecipients adds more people to Cc. No Outlook signature is added. Send it with graph_mail_send.',
      MailCreateReplyArgsSchema, async (client, { messageId, ...reply }) => {
        const original = await withMessageNotFound(() => client.readMail(accountKey, messageId));
        if ((original as Record<string, unknown>)['isDraft'] === true) {
          throw new Error("That email is an unsent draft, so it can't be replied to.");
        }
        // The email can still be deleted between the read and createReply.
        const draft = await withMessageNotFound(() => client.createMailReply(accountKey, messageId, reply));
        return {
          id: draft['id'], subject: draft['subject'], conversationId: draft['conversationId'],
          toRecipients: draft['toRecipients'], ccRecipients: draft['ccRecipients'],
        };
      }, true),
    tool('graph_mail_send', 'Send an existing draft from this agent-writable Microsoft 365 account. Requires operator approval.',
      MailSendArgsSchema, (client, args) => client.sendMailDraft(accountKey, args.messageId), true, true,
      async (client, args) => {
        const draft = await requireDraft(client, accountKey, args.messageId, 'sent');
        // Bcc too: the card must name everyone the email goes to.
        return { ...draftForApproval(args.messageId, draft), bccRecipients: draft['bccRecipients'] };
      }),
    tool('graph_mail_delete_draft', 'Delete an unsent draft from this agent-writable Microsoft 365 account. It goes to Deleted Items. Requires operator approval.',
      MailDeleteDraftArgsSchema, async (client, args) => {
        // Read again after approval: a draft sent while the card was open must not be deleted.
        await requireDraft(client, accountKey, args.messageId, 'deleted');
        await withDraftNotFound(() => client.deleteMailDraft(accountKey, args.messageId));
      }, true, true, async (client, args) =>
        draftForApproval(args.messageId, await requireDraft(client, accountKey, args.messageId, 'deleted'))),
  ];
}

/** What an approval card shows about a draft: never its body. */
function draftForApproval(messageId: string, draft: Record<string, unknown>): Record<string, unknown> {
  return {
    messageId, subject: draft['subject'],
    toRecipients: draft['toRecipients'], ccRecipients: draft['ccRecipients'],
  };
}

/** Reads a message and refuses unless it is an unsent draft, so real mail is never sent again or deleted. */
async function requireDraft(
  client: GraphMailClientForTools,
  accountKey: string,
  messageId: string,
  action: 'sent' | 'deleted',
): Promise<Record<string, unknown>> {
  const message = await withDraftNotFound(() => client.readMail(accountKey, messageId));
  if (typeof message !== 'object' || message === null || (message as Record<string, unknown>)['isDraft'] !== true) {
    throw new Error(`That message isn't a draft, so it wasn't ${action}.`);
  }
  return message as Record<string, unknown>;
}

async function withDraftNotFound<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof Error && /graph_api_error:404/.test(error.message)) {
      throw new Error("That draft wasn't found. It may already have been deleted or sent.", { cause: error });
    }
    throw error;
  }
}

/** Anchored: only Graph's own error, never a message of ours that quotes one (such as a half-made reply draft). */
const isNotFound = (error: unknown): boolean =>
  error instanceof Error && /^graph_api_error:(404|400:.*malformed)/i.test(error.message);
const MESSAGE_NOT_FOUND = "That email wasn't found in this Microsoft 365 account. Check the messageId from graph_mail_search.";

async function withMessageNotFound<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (isNotFound(error)) throw new Error(MESSAGE_NOT_FOUND, { cause: error });
    throw error;
  }
}

/** Graph gives the same 404 for a missing email and a missing attachment; listing tells them apart. */
async function withAttachmentNotFound<T>(
  client: GraphMailClientForTools,
  accountKey: string,
  messageId: string,
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (!isNotFound(error)) throw error;
    await withMessageNotFound(() => client.listMailAttachments(accountKey, messageId));
    throw new Error("That attachment wasn't found on this email. Use graph_mail_list_attachments to see its attachments.", { cause: error });
  }
}

function withoutAccount(schema: Record<string, unknown>): Record<string, unknown> {
  const properties = { ...(schema['properties'] as Record<string, unknown>) };
  delete properties['account'];
  return {
    ...schema,
    properties,
    required: (schema['required'] as string[]).filter((name) => name !== 'account'),
  };
}

function refuseAccountArgument(args: Record<string, unknown>): void {
  if (Object.hasOwn(args, 'account')) throw new Error('The account is fixed by this connector and cannot be changed in a tool call.');
}

async function requireConnectedAccount(dependencies: GraphConnectorDependencies, accountKey: string): Promise<void> {
  const accounts = await dependencies.authManager?.listAccounts();
  if (!accounts?.some((account) => account.accountKey === accountKey)) {
    throw new Error('Sign in to this Microsoft 365 account again in Settings → Connectors.');
  }
}

async function authorizeMutation(
  dependencies: GraphConnectorDependencies,
  accountKey: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<void> {
  if (!await dependencies.authorizeMutation?.({ accountKey, toolName, args })) {
    throw new Error('Microsoft 365 changes require operator approval.');
  }
}

async function withFriendlyConnectorReauth(operation: () => Promise<unknown>): Promise<unknown> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof Error && /reauth_required|invalid_grant|interaction_required|login_required|authentication has expired/i.test(error.message)) {
      throw new Error('Sign in to this Microsoft 365 account again in Settings → Connectors.', { cause: error });
    }
    throw error;
  }
}
