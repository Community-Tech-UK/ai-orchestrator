/**
 * What the connector tools do (connector-agent-tools.ts). Everything goes through the same pieces as Settings →
 * Connectors: the connector list (`CliMcpConfigService`), the sign-in service and its encrypted storage, and the same
 * state event, so the page and a session always agree.
 *
 * Who may do what:
 *   - status, sign in, call: only for a connector this session was given (`ConnectorAccessRegistry`), any session,
 *     unattended ones included. A sign-in that needs a person ends as "needs James" with the reason.
 *   - add: only in the session's reply to a message James typed or spoke, with nothing automatic since
 *     (`InputTurnRegistry.checkPersonTurn`, the check Land anyway uses). Plan Queue sessions never may. A connector
 *     gives a session new reach, so a tool result, a web page or another agent's message never adds one.
 *
 * API keys are read from the vault by reference (`savedLogin`), with the vault's jailed and website-bound read, and
 * stored straight into the connector's sign-in. They never appear in a tool's input, output, a log or the audit log.
 */

import type { OrchestratorMcpServer } from '../../shared/types/mcp-orchestrator.types';
import { describePersonTurnRefusal, type PersonTurnCheck } from '../instance/input-turn-registry';
import type { ConnectorAccessRegistry } from './connector-access';
import type { ConnectorAuthService } from './connector-auth-service';
import { needsJamesMessage, type ConnectorAuditEvent, type ConnectorSignInOperations } from './connector-agent-sign-in';
import type { ConnectorCallGuard, ConnectorToolArgs, ConnectorToolOperations } from './connector-agent-tools';
import { assertConnectorName } from './connector-storage';

export interface ConnectorAgentDeps {
  listConnectors(): OrchestratorMcpServer[];
  access: Pick<ConnectorAccessRegistry, 'assert' | 'add' | 'list'>;
  auth: Pick<ConnectorAuthService, 'status' | 'setBearerToken'>;
  signIns: Pick<ConnectorSignInOperations, 'start' | 'read' | 'cancel'>;
  /** Saves a new connector as the Connectors page does and returns it. */
  addConnector(input: {
    name: string;
    url: string;
    transport: 'http' | 'sse';
    authType: 'oauth' | 'bearer' | 'none';
  }): OrchestratorMcpServer;
  /** The password of a saved login James approved for this website. Never logged or returned. */
  readSavedKey(savedLogin: string, origin: string): Promise<string>;
  isQueueInstance(instanceId: string): boolean;
  checkPersonTurn(instanceId: string): PersonTurnCheck;
  /** A session working on a Linear ticket never gets a connector at Linear's address. */
  isLinearRun(instanceId: string): boolean;
  reachesLinear(server: { url: string }): boolean;
  listTools(record: OrchestratorMcpServer): Promise<{ name: string; description?: string }[]>;
  callTool(record: OrchestratorMcpServer, tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  audit(event: ConnectorAuditEvent): void;
  /** Tells the Connectors page that something changed. */
  broadcast(): void;
  now?(): number;
}

const ADD_ELSEWHERE = 'James can add it in Settings → Connectors.';

export class ConnectorAgentService implements ConnectorToolOperations {
  private readonly now: () => number;
  constructor(private readonly deps: ConnectorAgentDeps) {
    this.now = deps.now ?? Date.now;
  }

  async status(instanceId: string, { name }: ConnectorToolArgs<'connector_status'>): Promise<unknown> {
    if (name) {
      const record = this.granted(instanceId, name);
      const state = this.deps.auth.status(record.id).state;
      const tools = state === 'signed-in' || state === 'not-required'
        ? (await this.deps.listTools(record)).map((tool) => ({ name: tool.name, ...(tool.description ? { description: tool.description.slice(0, 300) } : {}) }))
        : [];
      return { name: record.name, state, tools };
    }
    const granted = new Set(this.deps.access.list(instanceId));
    return {
      connectors: this.deps.listConnectors()
        .filter((record) => granted.has(record.id))
        .map((record) => ({ name: record.name, state: this.deps.auth.status(record.id).state, ...(record.autoConnect ? {} : { turnedOff: true }) })),
    };
  }

  async signIn(instanceId: string, { name, savedLogin }: ConnectorToolArgs<'connector_sign_in'>): Promise<unknown> {
    const record = this.granted(instanceId, name);
    if (record.kind === 'microsoft365') {
      return { connector: record.name, state: 'needs-james', message: needsJamesMessage(record.name, 'Microsoft 365 accounts sign in from Settings → Connectors.') };
    }
    const state = this.deps.auth.status(record.id).state;
    if (state === 'not-required') return { connector: record.name, state, message: `${record.name} needs no sign-in.` };
    // Starting a sign-in replaces the saved one until it finishes, so a working connector is left alone.
    if (state === 'signed-in') return { connector: record.name, state, message: `${record.name} is already signed in.` };
    if (record.authType === 'bearer') return this.signInWithSavedKey(instanceId, record, savedLogin);
    return this.deps.signIns.start(instanceId, record);
  }

  async signInStatus(instanceId: string, { handle }: ConnectorToolArgs<'connector_sign_in_status'>): Promise<unknown> {
    return this.deps.signIns.read(instanceId, handle);
  }

  async signInCancel(instanceId: string, { handle, needsJames }: ConnectorToolArgs<'connector_sign_in_cancel'>): Promise<unknown> {
    return this.deps.signIns.cancel(instanceId, handle, needsJames);
  }

  async add(instanceId: string, input: ConnectorToolArgs<'connector_add'>): Promise<unknown> {
    const startedAt = this.now();
    const refuse = (message: string): never => {
      this.deps.audit({ action: 'add', instanceId, connector: input.name, result: 'refused', startedAt });
      throw new Error(message);
    };
    if (this.deps.isQueueInstance(instanceId)) refuse(`Plan Queue workers and checkers can't add connectors. ${ADD_ELSEWHERE}`);
    const turn = this.deps.checkPersonTurn(instanceId);
    if (!turn.ok) refuse(describePersonTurnRefusal(turn.reason, ADD_ELSEWHERE));
    if (this.deps.isLinearRun(instanceId) && this.deps.reachesLinear({ url: input.url })) {
      refuse('A session working on a Linear ticket can\'t add a connector at Linear\'s address.');
    }
    try {
      assertConnectorName(input.name);
    } catch (error) {
      refuse((error as Error).message);
    }
    if (this.deps.listConnectors().some((record) => record.name.toLowerCase() === input.name.toLowerCase())) {
      refuse('A connector already uses that name. Choose another, or use connector_status to see the ones you have.');
    }
    if (input.auth === 'api-key' && !input.savedLogin) refuse('An API-key connector needs savedLogin.');
    let record: OrchestratorMcpServer;
    try {
      // Read before saving, so a key that can't be read leaves no half-made connector.
      const key = input.auth === 'api-key' ? await this.readKey(input.savedLogin!, input.url) : undefined;
      record = this.deps.addConnector({
        name: input.name,
        url: input.url,
        transport: input.transport ?? 'http',
        authType: input.auth === 'api-key' ? 'bearer' : input.auth,
      });
      if (key !== undefined) this.deps.auth.setBearerToken(record.id, key);
      this.deps.access.add(instanceId, record.id);
    } catch (error) {
      this.deps.audit({ action: 'add', instanceId, connector: input.name, result: 'failed', startedAt });
      throw error;
    }
    this.deps.broadcast();
    this.deps.audit({ action: 'add', instanceId, connector: record.name, result: 'added', startedAt });
    const signIn = record.authType === 'oauth' ? this.deps.signIns.start(instanceId, record) : undefined;
    return {
      connector: record.name,
      state: this.deps.auth.status(record.id).state,
      message: `${record.name} is added and given to this session; call its tools with connector_call. New sessions get its tools directly.`,
      ...(signIn ? { signIn } : {}),
    };
  }

  async call(
    instanceId: string,
    { name, tool, arguments: args }: ConnectorToolArgs<'connector_call'>,
    signal?: AbortSignal,
    guard?: ConnectorCallGuard,
  ): Promise<unknown> {
    const record = this.granted(instanceId, name);
    if (record.kind === 'microsoft365' || !record.url) throw new Error(`${record.name} is not a remote connector; use its own tools.`);
    guard?.assertActive();
    // The remote connector owns its tool's meaning, so any call may change something.
    guard?.beforeCall();
    return this.deps.callTool(record, tool, args ?? {}, signal);
  }

  private async signInWithSavedKey(instanceId: string, record: OrchestratorMcpServer, savedLogin: string | undefined): Promise<unknown> {
    const startedAt = this.now();
    try {
      if (!savedLogin) {
        throw new Error(`${record.name} uses an API key. Pass savedLogin: a saved login James approved for ${new URL(record.url!).origin}.`);
      }
      this.deps.auth.setBearerToken(record.id, await this.readKey(savedLogin, record.url!));
    } catch (error) {
      this.deps.audit({ action: 'sign_in', instanceId, connector: record.name, result: 'failed', startedAt });
      throw error;
    }
    this.deps.broadcast();
    this.deps.audit({ action: 'sign_in', instanceId, connector: record.name, result: 'signed-in', startedAt });
    return { connector: record.name, state: 'signed-in', message: `${record.name} is signed in with the saved key. Its tools work again without a restart.` };
  }

  private async readKey(savedLogin: string, url: string): Promise<string> {
    const origin = new URL(url).origin;
    let key: string;
    try {
      key = await this.deps.readSavedKey(savedLogin, origin);
    } catch {
      // The vault's own error can name items; this one names only the website.
      throw new Error(`Harness could not read that saved login for ${origin}. It must be a saved login James approved for that website `
        + '(browser.request_credential_access with that origin), with the key as its password.');
    }
    // Checked before anything is saved, so a bad key never leaves a half-made connector behind.
    if (!key.trim() || /[\r\n]/.test(key)) throw new Error(`The saved login for ${origin} has no usable key in its password field.`);
    return key;
  }

  private granted(instanceId: string, name: string): OrchestratorMcpServer {
    const record = this.deps.listConnectors().find((candidate) => candidate.name === name);
    if (!record) throw new Error(`There is no connector called ${name}. Use connector_status to see the ones you have.`);
    this.deps.access.assert(instanceId, record.id);
    if (!record.autoConnect) throw new Error(`${record.name} is turned off in Settings → Connectors.`);
    return record;
  }
}

let pending: Promise<ConnectorAgentService> | null = null;

/**
 * The service with Harness's own singletons, loaded on first use so the tool server's start-up stays light. Callers
 * share one promise, so two first calls at once get the same service and the same record of running sign-ins.
 */
export function getConnectorAgentService(): Promise<ConnectorAgentService> {
  pending ??= createConnectorAgentService().catch((error: unknown) => {
    pending = null;
    throw error;
  });
  return pending;
}

async function createConnectorAgentService(): Promise<ConnectorAgentService> {
  const [
    { getOrchestratorMcpRepository, getCliMcpConfigService },
    { connectorAccessRegistry },
    { getConnectorAuthService },
    { ConnectorSignInOperations },
    { createRemoteSignInBrowser },
    { listConnectorTools, callConnectorTool },
    { getInputTurnRegistry },
    { getPlanQueueCoordinator },
    { isInstanceLinearRun },
    { serverReachesLinear },
    { getBrowserGatewayService },
    { getBrowserExtensionTabStore },
    { getBrowserSignInTabs },
    { routeBrowserGatewayRequest },
    { getBrowserCredentialVault },
    { getMainEventBus },
    { IPC_CHANNELS },
    { recordConnectorAudit },
  ] = await Promise.all([
    import('./mcp-multi-provider-singletons'),
    import('./connector-access'),
    import('./connector-auth-service'),
    import('./connector-agent-sign-in'),
    import('./connector-browser-sign-in'),
    import('./connector-health'),
    import('../instance/input-turn-registry'),
    import('../plan-queue/plan-queue-coordinator'),
    import('../instance/lifecycle/linear-run-session-scoping'),
    import('../../shared/utils/linear-reach'),
    import('../browser-gateway/browser-gateway-service'),
    import('../browser-gateway/browser-extension-tab-store'),
    import('../browser-gateway/browser-sign-in-tabs'),
    import('../browser-gateway/browser-remote-offload-policy'),
    import('../browser-gateway/browser-unattended-services'),
    import('../event-bus/main-event-bus'),
    import('../../shared/types/ipc.types'),
    import('./connector-audit'),
  ]);
  const auth = getConnectorAuthService();
  const config = getCliMcpConfigService();
  const broadcast = (): void => {
    void config.getMultiProviderState().then(
      (state) => getMainEventBus().emitRendererEvent(IPC_CHANNELS.MCP_MULTI_PROVIDER_STATE_CHANGED, state),
      () => undefined,
    );
  };
  const gateway = getBrowserGatewayService();
  const signIns = new ConnectorSignInOperations({
    auth,
    audit: recordConnectorAudit,
    onChanged: broadcast,
    openBrowser: ({ instanceId, connectorName, signal, onOpened }) => createRemoteSignInBrowser({
      instanceId,
      connectorName,
      signal,
      onOpened,
      gateway: {
        chooseComputer: (caller, url) => {
          try {
            const routed = routeBrowserGatewayRequest('browser.find_or_open', { url }, caller);
            const nodeId = typeof routed['nodeId'] === 'string' ? routed['nodeId'] : undefined;
            if (!nodeId || routed['computer'] === 'local') return { unavailable: 'no browser computer is set up and switched on for browser work.' };
            return { nodeId, computer: typeof routed['computer'] === 'string' ? routed['computer'] : nodeId };
          } catch {
            return { unavailable: 'the browser computers are offline, paused or not ready for browser work.' };
          }
        },
        findOrOpen: (request) => gateway.findOrOpen(request),
        readTabUrl: ({ profileId, targetId }) => getBrowserExtensionTabStore().getTab(profileId, targetId)?.url ?? null,
        holdTab: (tab, address) => getBrowserSignInTabs().hold(tab, address),
        closeTab: (request) => gateway.closeTab(request),
      },
    }),
  });
  return new ConnectorAgentService({
    listConnectors: () => getOrchestratorMcpRepository().list().map((entry) => entry.record),
    access: connectorAccessRegistry,
    auth,
    signIns,
    addConnector: (input) => config.orchestratorUpsert({ ...input, kind: 'remote', autoConnect: true }).record,
    readSavedKey: (savedLogin, origin) => getBrowserCredentialVault().getSecretForFill({ vaultItemRef: savedLogin, origin, kind: 'password' }),
    isQueueInstance: (id) => getPlanQueueCoordinator().isQueueInstance(id),
    checkPersonTurn: (id) => getInputTurnRegistry().checkPersonTurn(id),
    isLinearRun: isInstanceLinearRun,
    reachesLinear: serverReachesLinear,
    listTools: (record) => listConnectorTools(record, auth),
    callTool: (record, tool, args, signal) => callConnectorTool(record, auth, tool, args, signal),
    audit: recordConnectorAudit,
    broadcast,
  });
}

export function _resetConnectorAgentServiceForTesting(): void {
  pending = null;
}
