/**
 * Orchestrator tools that let a session sign its Harness connectors in again, add a connector James asked for, and
 * call a connector whose own tools the session does not have. The work is done by `ConnectorAgentService`
 * (connector-agent-service.ts), which uses the same sign-in service and connector list as Settings → Connectors.
 *
 * This file is shared with the `aio-mcp` forwarder bundle, so it imports types only.
 */

import { z } from 'zod/v4';
import type { McpServerToolDefinition } from './mcp-server-tools';
import type { OrchestratorToolsRpcClientLike } from './orchestrator-tools-rpc-client';

export const CONNECTOR_TOOL_NAMES = [
  'connector_status',
  'connector_sign_in',
  'connector_sign_in_status',
  'connector_sign_in_cancel',
  'connector_add',
  'connector_call',
] as const;
export type ConnectorToolName = (typeof CONNECTOR_TOOL_NAMES)[number];

const ConnectorNameSchema = z.string().regex(/^[A-Za-z0-9-]{1,64}$/, 'Use the connector name exactly as connector_status shows it.');
const HandleSchema = z.string().uuid();
const SavedLoginSchema = z.string().min(1).max(200);

export const ConnectorToolArgsSchemas = {
  connector_status: z.object({ name: ConnectorNameSchema.optional() }).strict(),
  connector_sign_in: z.object({ name: ConnectorNameSchema, savedLogin: SavedLoginSchema.optional() }).strict(),
  connector_sign_in_status: z.object({ handle: HandleSchema }).strict(),
  connector_sign_in_cancel: z.object({ handle: HandleSchema, needsJames: z.string().min(1).max(300).optional() }).strict(),
  connector_add: z.object({
    name: ConnectorNameSchema,
    url: z.string().url().max(2000).refine((url) => new URL(url).protocol === 'https:', 'Use the connector\'s HTTPS address.'),
    auth: z.enum(['oauth', 'api-key', 'none']),
    transport: z.enum(['http', 'sse']).optional(),
    savedLogin: SavedLoginSchema.optional(),
  }).strict(),
  connector_call: z.object({
    name: ConnectorNameSchema,
    tool: z.string().min(1).max(128),
    arguments: z.record(z.string(), z.unknown()).optional(),
  }).strict(),
} satisfies Record<ConnectorToolName, z.ZodType>;

export type ConnectorToolArgs<T extends ConnectorToolName> = z.infer<(typeof ConnectorToolArgsSchemas)[T]>;

/** What the tools call; implemented by ConnectorAgentService. Every method takes the calling session first. */
export interface ConnectorToolOperations {
  status(instanceId: string, args: ConnectorToolArgs<'connector_status'>): Promise<unknown>;
  signIn(instanceId: string, args: ConnectorToolArgs<'connector_sign_in'>): Promise<unknown>;
  signInStatus(instanceId: string, args: ConnectorToolArgs<'connector_sign_in_status'>): Promise<unknown>;
  signInCancel(instanceId: string, args: ConnectorToolArgs<'connector_sign_in_cancel'>): Promise<unknown>;
  add(instanceId: string, args: ConnectorToolArgs<'connector_add'>, signal?: AbortSignal): Promise<unknown>;
  call(instanceId: string, args: ConnectorToolArgs<'connector_call'>, signal?: AbortSignal, guard?: ConnectorCallGuard): Promise<unknown>;
}

/**
 * The checks the session's own connector process gets (dispatchConnectorRpc), for `connector_call`, which runs a
 * connector's tool from Harness instead: the session must still be the one that asked, and an automation's run is
 * marked as having started an outside change before the tool runs, so a retry never repeats it.
 */
export interface ConnectorCallGuard {
  assertActive(): void;
  beforeCall(): void;
}

const SAVED_LOGIN = 'API-key connectors: savedLogin is a saved login James approved for the connector\'s website '
  + '(browser.request_credential_access); Harness reads the key itself.';

const TOOLS: Record<ConnectorToolName, { description: string; readOnly: boolean; inputSchema: Record<string, unknown> }> = {
  connector_status: {
    description: 'List the Harness connectors (Settings → Connectors) this session was given, with sign-in state: '
      + 'signed-in, signed-out, expired or not-required. With name, also list that connector\'s tools.',
    readOnly: true,
    inputSchema: { name: { type: 'string' } },
  },
  connector_sign_in: {
    description: 'Sign a connector you were given in again. OAuth: opens its sign-in page on a browser computer and returns a '
      + 'handle; finish the login there with the browser tools and follow it with connector_sign_in_status. '
      + `${SAVED_LOGIN} When a step needs a person, report "the <name> connector needs James to sign in: <reason>" and carry on with other work.`,
    readOnly: false,
    inputSchema: { name: { type: 'string' }, savedLogin: { type: 'string' } },
  },
  connector_sign_in_status: {
    description: 'Read a connector sign-in you started: its state and what to do next.',
    readOnly: true,
    inputSchema: { handle: { type: 'string' } },
  },
  connector_sign_in_cancel: {
    description: 'Stop a connector sign-in you started. Pass needsJames (one line) when the provider wants a person, such as consent, '
      + 'two-factor or no saved login on any browser computer; the result is the blocked step to report.',
    readOnly: false,
    inputSchema: { handle: { type: 'string' }, needsJames: { type: 'string' } },
  },
  connector_add: {
    description: 'Add a remote MCP connector, only in your reply to James\'s own message asking for it; anything else is refused. '
      + `auth oauth starts sign-in as connector_sign_in does. ${SAVED_LOGIN} This session can use it at once through connector_call; new sessions get its tools.`,
    readOnly: false,
    inputSchema: {
      name: { type: 'string', description: 'Letters, numbers and hyphens.' },
      url: { type: 'string', description: 'HTTPS address of the MCP server.' },
      auth: { type: 'string', enum: ['oauth', 'api-key', 'none'] },
      transport: { type: 'string', enum: ['http', 'sse'] },
      savedLogin: { type: 'string' },
    },
  },
  connector_call: {
    description: 'Call a tool on a connector you were given whose own tools this session lacks (added, or signed in after the session started).',
    readOnly: false,
    inputSchema: { name: { type: 'string' }, tool: { type: 'string' }, arguments: { type: 'object' } },
  },
};

const REQUIRED: Record<ConnectorToolName, string[]> = {
  connector_status: [],
  connector_sign_in: ['name'],
  connector_sign_in_status: ['handle'],
  connector_sign_in_cancel: ['handle'],
  connector_add: ['name', 'url', 'auth'],
  connector_call: ['name', 'tool'],
};

/** Every connector tool description, for the prompt-size ceiling. */
export const CONNECTOR_TOOL_DESCRIPTIONS = CONNECTOR_TOOL_NAMES.map((name) => TOOLS[name].description);

function definition(name: ConnectorToolName, handler: McpServerToolDefinition['handler']): McpServerToolDefinition {
  const tool = TOOLS[name];
  return {
    name,
    description: tool.description,
    inputSchema: { type: 'object', properties: tool.inputSchema, required: REQUIRED[name], additionalProperties: false },
    // A connector's own tool can change anything; the rest only sign in, add or read.
    annotations: { readOnlyHint: tool.readOnly, destructiveHint: name === 'connector_call', idempotentHint: tool.readOnly, openWorldHint: true },
    handler,
  };
}

export interface ConnectorToolContext {
  instanceId?: string | null;
  abortSignal?: AbortSignal;
  callGuard?: ConnectorCallGuard | null;
  getOperations(): Promise<ConnectorToolOperations>;
}

export function createConnectorToolDefinitions(context: ConnectorToolContext): McpServerToolDefinition[] {
  const run = async <T extends ConnectorToolName>(
    name: T,
    args: unknown,
    call: (operations: ConnectorToolOperations, instanceId: string, parsed: ConnectorToolArgs<T>) => Promise<unknown>,
  ): Promise<unknown> => {
    const parsed = ConnectorToolArgsSchemas[name].parse(args) as ConnectorToolArgs<T>;
    if (!context.instanceId) throw new Error(`${name} is unavailable: the calling session could not be identified`);
    return call(await context.getOperations(), context.instanceId, parsed);
  };
  return [
    definition('connector_status', (args) => run('connector_status', args, (ops, id, parsed) => ops.status(id, parsed))),
    definition('connector_sign_in', (args) => run('connector_sign_in', args, (ops, id, parsed) => ops.signIn(id, parsed))),
    definition('connector_sign_in_status', (args) => run('connector_sign_in_status', args, (ops, id, parsed) => ops.signInStatus(id, parsed))),
    definition('connector_sign_in_cancel', (args) => run('connector_sign_in_cancel', args, (ops, id, parsed) => ops.signInCancel(id, parsed))),
    definition('connector_add', (args) => run('connector_add', args, (ops, id, parsed) => ops.add(id, parsed, context.abortSignal))),
    definition('connector_call', (args) => run('connector_call', args, (ops, id, parsed) => ops.call(id, parsed, context.abortSignal, context.callGuard ?? undefined))),
  ];
}

export function createConnectorForwarderTools(client: OrchestratorToolsRpcClientLike): McpServerToolDefinition[] {
  return CONNECTOR_TOOL_NAMES.map((name) => definition(name, async (args) => {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error(`${name} args must be an object`);
    return client.call(`orchestrator_tools.${name}`, args as Record<string, unknown>);
  }));
}
