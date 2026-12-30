import { getGraphConnectorService } from '../graph/graph-connector-service';
import { getLogger } from '../logging/logger';
import type { ImapAccount } from '../mail-watch/imap-mail-source';
import { MailRefusal } from '../mail-watch/mail-refusal';
import type { MailConnections } from '../mail-watch/mail-watch-control';
import { getOrchestratorMcpRepository } from '../mcp/mcp-multi-provider-singletons';

const logger = getLogger('MailConnections');
const IMAP_PREFIX = 'imap:';
const LIST_FOR_MS = 10 * 60_000;
/** Microsoft's own names for these folders work whatever language the mailbox uses. */
const WELL_KNOWN: Record<string, string> = { inbox: 'inbox', junk: 'junkemail', 'junk email': 'junkemail', spam: 'junkemail', archive: 'archive' };

/** The mailboxes James has already connected to Harness on this computer. Lists and names only; no mail is read here. */
export function createMailConnections(imapAccounts: () => Promise<ImapAccount[]>, now: () => number = Date.now): MailConnections {
  let known: { at: number; accounts: ImapAccount[] } | null = null;
  const accounts = async (): Promise<ImapAccount[]> => {
    if (known && now() - known.at < LIST_FOR_MS) return known.accounts;
    const found = await imapAccounts();
    known = { at: now(), accounts: found };
    return found;
  };
  const graphRecords = () => getOrchestratorMcpRepository().list().map(({ record }) => record)
    .filter((record) => record.kind === 'microsoft365' && record.autoConnect && record.mailEnabled === true && record.accountId);

  return {
    async list() {
      return [
        ...graphRecords().map((record) => ({ connectorId: record.id, name: record.name, provider: 'graph' as const })),
        ...(await accounts().catch((error: unknown): ImapAccount[] => {
          logger.warn('The local mail server could not list its mailboxes', { error: error instanceof Error ? error.name : 'unknown' });
          return [];
        })).map(({ id }) => ({ connectorId: `${IMAP_PREFIX}${id}`, name: id, provider: 'imap' as const })),
      ];
    },
    async resolve({ connectorId, provider }, folder) {
      if (provider === 'imap') {
        const account = (await accounts().catch((cause: unknown) => {
          throw new MailRefusal('The mail server on this computer did not answer. Try again in a moment.', { cause });
        })).find(({ id }) => `${IMAP_PREFIX}${id}` === connectorId);
        if (!account) throw new MailRefusal('That mailbox is no longer set up on this computer.');
        return { accountKey: account.id, mailboxAddress: account.address, folderId: folder.toLowerCase() === 'inbox' ? 'INBOX' : folder };
      }
      const accountKey = graphRecords().find((record) => record.id === connectorId)?.accountId;
      const graph = getGraphConnectorService();
      const mailboxAddress = accountKey && graph.accountEmail(accountKey);
      if (!mailboxAddress) throw new MailRefusal('That Microsoft 365 account needs signing in again. Do that in Settings, then add the folder.');
      const client = graph.mailFolderClient({});
      const wanted = folder.toLowerCase();
      const ask = async <T>(call: Promise<T>): Promise<T> => call.catch((cause: unknown) => {
        throw new MailRefusal('Microsoft 365 did not let Harness look at that mailbox. Check its connection in Settings, then try again.', { cause });
      });
      const named = WELL_KNOWN[wanted] ?? (await ask(client.listMailFolders(accountKey))).find((entry) => String(entry['displayName']).toLowerCase() === wanted)?.['id'];
      if (typeof named !== 'string') throw new MailRefusal(`There is no folder called "${folder}" at the top level of that mailbox.`);
      return { accountKey, mailboxAddress, folderId: await ask(client.mailFolderId(accountKey, named)) };
    },
  };
}
