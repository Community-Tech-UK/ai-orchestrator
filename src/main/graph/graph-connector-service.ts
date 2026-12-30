import { getSettingsManager } from '../core/config/settings-manager';
import { getOperatorDatabase } from '../operator/operator-database';
import { getMcpSecretStorage } from '../mcp/secret-storage';
import { getLogger } from '../logging/logger';
import {
  callGraphConnectorTool,
  listGraphConnectorTools,
  type GraphConnectorDependencies,
} from '../mcp/connector-graph-tools';
import { GraphAuthManager, GraphReauthRequiredError, type GraphAccountStatus } from './graph-auth';
import { GraphClient, type GraphRequestContext } from './graph-client';
import { GraphTokenStore, type GraphAccount } from './graph-token-store';
import { AlwaysAllowedChangesSchema, GRAPH_MUTATION_TOOLS, type AlwaysAllowedChanges } from './graph-settings-rules';

export type GraphMailFolderClient = Pick<GraphClient, 'mailFolderId' | 'listMailFolders' | 'readMailDelta' | 'readMailHeaders'>;

export interface GraphConnectorServiceOptions {
  authManager: Pick<GraphAuthManager, 'connectAccount' | 'listAccounts' | 'removeAccount'>;
  createGraphClient: (context: GraphRequestContext) => NonNullable<GraphConnectorDependencies['graphClient']>;
  /** Header-only folder reads for email watching. */
  createMailFolderClient: (context: GraphRequestContext) => GraphMailFolderClient;
  writableAccountEmails: () => readonly string[];
  updateWritableAccountEmails: (emails: string[]) => void;
  alwaysAllowedChanges: () => AlwaysAllowedChanges;
  updateAlwaysAllowedChanges: (changes: AlwaysAllowedChanges) => void;
  listStoredAccounts: () => readonly GraphAccount[];
}

export class GraphConnectorService {
  private static instance: GraphConnectorService | null = null;

  static getInstance(): GraphConnectorService {
    if (!this.instance) {
      const settings = getSettingsManager();
      const tokenStore = new GraphTokenStore(getOperatorDatabase().db, getMcpSecretStorage());
      const authManager = new GraphAuthManager({
        clientId: settings.get('graphClientId'),
        authority: settings.get('graphAuthority'),
        scopes: parseStringList(settings.get('graphScopesJson')),
        tokenStore,
        deviceCodeCallback: presentDeviceCode,
      });
      this.instance = new GraphConnectorService({
        authManager,
        createGraphClient: (requestContext) => new GraphClient({ tokenProvider: authManager, requestContext }),
        createMailFolderClient: (requestContext) => new GraphClient({ tokenProvider: authManager, requestContext }),
        listStoredAccounts: () => tokenStore.listAccounts(),
        updateWritableAccountEmails: (emails) => settings.set('graphAgentWritableAccountsJson', JSON.stringify(emails)),
        writableAccountEmails: () => {
          // A malformed write policy must fail closed, including while approval is open.
          try { return parseStringList(settings.get('graphAgentWritableAccountsJson')); }
          catch { return []; }
        },
        // Anything malformed reads as "nothing is always allowed", so every change asks again.
        alwaysAllowedChanges: () => AlwaysAllowedChangesSchema.catch({}).parse(settings.get('graphAlwaysAllowedChanges')),
        updateAlwaysAllowedChanges: (changes) => settings.set('graphAlwaysAllowedChanges', changes),
      });
    }
    return this.instance;
  }

  static _resetForTesting(): void {
    this.instance = null;
  }

  constructor(private readonly options: GraphConnectorServiceOptions) {}

  connectAccount(mailEnabled = false): Promise<GraphAccount> {
    return this.options.authManager.connectAccount({ mailEnabled });
  }

  listAccounts(): Promise<GraphAccountStatus[]> {
    return this.options.authManager.listAccounts();
  }

  removeAccount(accountKey: string): Promise<boolean> {
    return this.options.authManager.removeAccount(accountKey);
  }

  async isWritable(accountKey: string): Promise<boolean> {
    const account = (await this.storedAccounts()).find((candidate) => candidate.accountKey === accountKey);
    return Boolean(account && this.options.writableAccountEmails()
      .some((email) => email.trim().toLowerCase() === account.username.toLowerCase()));
  }

  async setWritable(accountKey: string, allowed: boolean): Promise<void> {
    const account = (await this.storedAccounts()).find((candidate) => candidate.accountKey === accountKey);
    if (!account) throw new Error('This Microsoft 365 account is not connected. Sign in again in Settings → Connectors.');
    const username = account.username.trim().toLowerCase();
    const emails = this.options.writableAccountEmails().filter((email) => email.trim().toLowerCase() !== username);
    if (allowed) emails.push(account.username);
    this.options.updateWritableAccountEmails(emails);
  }

  /** The connected account's email, for telling James which account an approval covers. */
  accountEmail(accountKey: string): string | undefined {
    return this.options.listStoredAccounts().find((candidate) => candidate.accountKey === accountKey)?.username;
  }

  /** The emails of every connected account, as stored (the "Always allow" map is keyed by them, lower case). */
  connectedAccountEmails(): string[] {
    return this.options.listStoredAccounts().map((account) => account.username);
  }

  isAlwaysAllowed(accountKey: string, toolName: string): boolean {
    return this.listAlwaysAllowed(accountKey).includes(toolName);
  }

  listAlwaysAllowed(accountKey: string): string[] {
    const email = this.accountEmail(accountKey)?.trim().toLowerCase();
    return email ? this.options.alwaysAllowedChanges()[email] ?? [] : [];
  }

  allowAlways(accountKey: string, toolName: string): void {
    if (!GRAPH_MUTATION_TOOLS.has(toolName)) throw new Error(`Not a Microsoft 365 change: ${toolName}`);
    const email = this.accountEmail(accountKey)?.trim().toLowerCase();
    if (!email) throw new Error('This Microsoft 365 account is not connected. Sign in again in Settings → Connectors.');
    const changes = this.options.alwaysAllowedChanges();
    if (changes[email]?.includes(toolName)) return;
    this.options.updateAlwaysAllowedChanges({ ...changes, [email]: [...(changes[email] ?? []), toolName] });
  }

  /** Every change on this account asks again. */
  forgetAlwaysAllowed(accountKey: string): void {
    const email = this.accountEmail(accountKey)?.trim().toLowerCase();
    if (!email) return;
    const { [email]: _forgotten, ...rest } = this.options.alwaysAllowedChanges();
    this.options.updateAlwaysAllowedChanges(rest);
  }

  mailFolderClient(context: GraphRequestContext): GraphMailFolderClient {
    return this.options.createMailFolderClient(context);
  }

  listTools(accountKey: string, mailEnabled = false) {
    return listGraphConnectorTools(accountKey, this.dependencies(), mailEnabled);
  }

  async testConnection(accountKey: string, mailEnabled = false): Promise<void> {
    if (!(await this.storedAccounts()).some((account) => account.accountKey === accountKey)) {
      throw new GraphReauthRequiredError();
    }
    const client = this.options.createGraphClient({});
    try {
      await client.listCalendars(accountKey);
      if (mailEnabled) await client.listMailFolders(accountKey);
    } catch (error) {
      if (error instanceof Error && /reauth_required|invalid_grant|interaction_required|login_required|graph_api_error:(401|403)/i.test(error.message)) {
        throw new GraphReauthRequiredError();
      }
      throw error;
    }
  }

  callTool(
    accountKey: string,
    toolName: string,
    args: Record<string, unknown>,
    mailEnabled = false,
    authorizeMutation?: GraphConnectorDependencies['authorizeMutation'],
    requestContext: GraphRequestContext = {},
  ): Promise<unknown> {
    const context: GraphRequestContext = {
      beforeMutation: requestContext.beforeMutation,
      signal: requestContext.signal,
      assertActive: () => {
        requestContext.signal?.throwIfAborted();
        requestContext.assertActive?.();
        if (GRAPH_MUTATION_TOOLS.has(toolName)) {
          const account = this.options.listStoredAccounts().find((candidate) => candidate.accountKey === accountKey);
          if (!account || !this.options.writableAccountEmails().some((email) => email.trim().toLowerCase() === account.username.toLowerCase())) {
            throw new Error('Microsoft 365 changes are not permitted for this account.');
          }
        }
      },
    };
    return callGraphConnectorTool(accountKey, toolName, args, this.dependencies(authorizeMutation, context), mailEnabled);
  }

  private storedAccounts(): Promise<readonly GraphAccount[]> {
    // Account resolution must not refresh unrelated accounts' tokens on every call.
    return Promise.resolve(this.options.listStoredAccounts());
  }

  private dependencies(
    authorizeMutation?: GraphConnectorDependencies['authorizeMutation'],
    requestContext: GraphRequestContext = {},
  ): GraphConnectorDependencies {
    const options = this.options;
    return {
      authManager: {
        connectAccount: () => options.authManager.connectAccount(),
        listAccounts: () => this.storedAccounts(),
      },
      graphClient: options.createGraphClient(requestContext),
      assertActive: requestContext.assertActive,
      get writableAccountEmails() { return options.writableAccountEmails(); },
      authorizeMutation,
    };
  }
}

export function getGraphConnectorService(): GraphConnectorService {
  return GraphConnectorService.getInstance();
}

function parseStringList(json: string): string[] {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value) || !value.every((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)) {
    throw new Error('Microsoft 365 account settings must contain a list of nonempty values.');
  }
  return [...new Set(value.map((entry) => entry.trim()))];
}

function presentDeviceCode(message: string): void {
  // The short-lived code belongs in the operator dialog, never in logs.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { dialog } = require('electron') as {
    dialog: { showMessageBox(options: { type: 'info'; title: string; message: string; detail: string; buttons: string[] }): Promise<unknown> };
  };
  void dialog.showMessageBox({
    type: 'info', title: 'Microsoft 365 sign-in',
    message: 'Complete Microsoft sign-in in another browser or device.', detail: message, buttons: ['OK'],
  }).catch(() => {
    getLogger('GraphConnectorService').warn('Unable to display Microsoft device-code sign-in instructions');
  });
}
