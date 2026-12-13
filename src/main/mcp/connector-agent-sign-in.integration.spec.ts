import * as http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { defaultDriverFactory } from '../db/better-sqlite3-driver';
import { OrchestratorMcpRepository } from './orchestrator-mcp-repository';
import { McpSecretStorage } from './secret-storage';
import { ConnectorAuthService } from './connector-auth-service';
import { ConnectorAccessRegistry } from './connector-access';
import { dispatchConnectorRpc } from './connector-rpc';
import { ConnectorForwarder } from './connector-forwarder';
import { ConnectorSignInOperations, type ConnectorAuditEvent } from './connector-agent-sign-in';
import { createRemoteSignInBrowser } from './connector-browser-sign-in';
import { BrowserSignInTabs } from '../browser-gateway/browser-sign-in-tabs';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A real MCP server that answers only the access token the fake provider issues. */
async function startConnectorServer(): Promise<string> {
  const server = new Server({ name: 'fixture', version: '1' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'echo', inputSchema: { type: 'object' } }] }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => ({
    content: [{ type: 'text', text: String(req.params.arguments?.['value']) }],
  }));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => 'fixture-session' });
  await server.connect(transport);
  cleanups.push(() => server.close());
  const listener = http.createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer PLACEHOLDER_ACCESS') {
      res.writeHead(401);
      res.end();
      return;
    }
    if (req.method === 'GET') {
      res.writeHead(405);
      res.end();
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined);
  });
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  cleanups.push(async () => {
    listener.closeAllConnections();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  });
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('fixture not listening');
  return `http://127.0.0.1:${address.port}/mcp`;
}

/** Discovery, registration and token answers of an OAuth provider; the MCP server above is the protected resource. */
function fakeProvider(resource: string): typeof fetch {
  return async (input, init) => {
    const url = String(input);
    if (url.includes('oauth-protected-resource')) return Response.json({ resource, authorization_servers: ['https://auth.example.test'] });
    if (url.includes('.well-known')) {
      return Response.json({
        issuer: 'https://auth.example.test',
        authorization_endpoint: 'https://auth.example.test/authorize',
        token_endpoint: 'https://auth.example.test/token',
        registration_endpoint: 'https://auth.example.test/register',
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      });
    }
    if (url.endsWith('/register')) return Response.json({ ...JSON.parse(String(init?.body)), client_id: 'PLACEHOLDER_CLIENT' });
    if (url.endsWith('/token')) {
      expect(new URLSearchParams(String(init?.body)).get('code')).toBe('PLACEHOLDER_CODE');
      return Response.json({ access_token: 'PLACEHOLDER_ACCESS', refresh_token: 'PLACEHOLDER_REFRESH', token_type: 'Bearer', expires_in: 3600 });
    }
    throw new Error(`Unexpected provider request ${url}`);
  };
}

async function until<T>(read: () => T, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out; last value ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('agent connector sign-in on a browser computer', () => {
  it('signs in through the tab address, refuses a wrong state without losing the sign-in, and the same session calls the connector without a restart', async () => {
    const resource = await startConnectorServer();
    const db = defaultDriverFactory(':memory:');
    cleanups.push(() => db.close());
    const secrets = new McpSecretStorage({
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s.split('').reverse().join('')),
        decryptString: (b) => b.toString().split('').reverse().join(''),
      },
    });
    const repo = new OrchestratorMcpRepository(db, secrets);
    const record = repo.upsert({ name: 'linear', transport: 'http', url: resource, authType: 'oauth', autoConnect: true }).record;
    const auth = new ConnectorAuthService({
      db,
      secrets,
      repo,
      openBrowser: async () => {
        throw new Error('An agent sign-in must never open this Mac\'s browser');
      },
      fetch: fakeProvider(resource),
    });
    const access = new ConnectorAccessRegistry();
    access.grant('session-1', [record.id]);
    const forwarder = new ConnectorForwarder('linear', {
      call: async (method, payload) => dispatchConnectorRpc(method, 'session-1', payload, { access, repo, auth }),
    });
    cleanups.push(() => forwarder.close());

    await expect(forwarder.dispatch('tools/call', { name: 'echo', arguments: { value: 'before' } }))
      .rejects.toThrow('The linear connector is signed out. Call connector_sign_in');

    // The browser computer's tab: the provider sends it to the callback once the agent has finished there.
    let tabAddress: string | null = null;
    let opened: { url: string; nodeId: string; newTab: boolean } | undefined;
    const closed: string[] = [];
    const signInTabs = new BrowserSignInTabs();
    const audits: ConnectorAuditEvent[] = [];
    const operations = new ConnectorSignInOperations({
      auth,
      audit: (event) => audits.push(event),
      timeoutMs: 20_000,
      openBrowser: ({ instanceId, connectorName, signal, onOpened }) => createRemoteSignInBrowser({
        instanceId,
        connectorName,
        signal,
        onOpened,
        pollMs: 10,
        gateway: {
          chooseComputer: () => ({ nodeId: 'node-pc', computer: 'windows-pc' }),
          findOrOpen: async (request) => {
            opened = { url: request.url, nodeId: request.nodeId, newTab: request.newTab };
            tabAddress = request.url;
            return { decision: 'allowed', outcome: 'succeeded', data: { profileId: 'profile-1', targetId: 'tab-1' } };
          },
          readTabUrl: () => tabAddress,
          holdTab: (tab, address) => signInTabs.hold(tab, address),
          closeTab: async ({ targetId }) => {
            closed.push(targetId);
          },
        },
      }),
    });

    const started = operations.start('session-1', record);
    const waiting = await until(() => operations.read('session-1', started.handle), (view) => view.computer !== undefined);
    expect(waiting).toMatchObject({ state: 'waiting-for-browser', computer: 'windows-pc', profileId: 'profile-1', targetId: 'tab-1' });
    expect(opened).toMatchObject({ nodeId: 'node-pc', newTab: true });
    expect(signInTabs.classify({ profileId: 'profile-1', targetId: 'tab-1', origin: 'https://other.example.test' })?.hardStop).toBe(true);
    const authorize = new URL(opened!.url);
    const callback = new URL(authorize.searchParams.get('redirect_uri')!);
    expect(callback.hostname).toBe('127.0.0.1');

    // A replayed or forged callback with the wrong state is refused, and the sign-in keeps waiting.
    callback.searchParams.set('state', 'PLACEHOLDER_WRONG_STATE');
    callback.searchParams.set('code', 'PLACEHOLDER_FORGED');
    tabAddress = callback.toString();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(operations.read('session-1', started.handle).state).toBe('waiting-for-browser');

    callback.searchParams.set('state', authorize.searchParams.get('state')!);
    callback.searchParams.set('code', 'PLACEHOLDER_CODE');
    tabAddress = callback.toString();
    const finished = await until(() => operations.read('session-1', started.handle), (view) => view.state !== 'waiting-for-browser');
    expect(finished).toMatchObject({ state: 'signed-in', computer: 'windows-pc' });
    expect(finished.targetId).toBeUndefined();
    await until(() => closed, (tabs) => tabs.length > 0);
    expect(closed).toEqual(['tab-1']);
    await until(() => signInTabs.classify({ profileId: 'profile-1', targetId: 'tab-1', origin: 'https://other.example.test' }), (held) => held === null);

    // The same connector process, not restarted, now reaches the connector.
    expect(await forwarder.dispatch('tools/call', { name: 'echo', arguments: { value: 'after sign-in' } }))
      .toMatchObject({ content: [{ text: 'after sign-in' }] });

    expect(audits).toEqual([expect.objectContaining({ action: 'sign_in', instanceId: 'session-1', connector: 'linear', computer: 'windows-pc', result: 'signed-in' })]);
    const visible = JSON.stringify([started, waiting, finished, audits]);
    for (const secret of ['PLACEHOLDER_CODE', 'PLACEHOLDER_ACCESS', 'PLACEHOLDER_REFRESH', authorize.searchParams.get('state')!]) {
      expect(visible).not.toContain(secret);
    }
  });
});
