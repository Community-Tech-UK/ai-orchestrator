import { z } from 'zod/v4';
import type { McpServerToolDefinition } from './mcp-server-tools';
import type { OrchestratorToolsRpcClientLike } from './orchestrator-tools-rpc-client';

const SEND_NODE_INPUT_DESCRIPTION =
  'Send one follow-up prompt to an instance you started earlier with run_on_node (for example a second turn on the '
  + 'same remote Codex session). Returns as soon as the turn has started; read the reply with read_node_output and '
  + 'waitMs. A sleeping (hibernated) instance is woken by the send. Refused unless this session started the instance, '
  + 'it is idle or asleep (not working, waiting for an answer or finished), and no earlier send to it is still starting. Interactive user sessions and other sessions\' instances '
  + 'can never receive input this way.';

/** Longest follow-up an agent may send in one call. */
export const SEND_NODE_INPUT_MAX_MESSAGE_CHARS = 20_000;

export const SendNodeInputArgsSchema = z.object({
  instanceId: z.string().trim().min(1).max(200),
  message: z.string().min(1).max(SEND_NODE_INPUT_MAX_MESSAGE_CHARS),
}).strict();

export type SendNodeInputArgs = z.infer<typeof SendNodeInputArgsSchema>;

export interface SendNodeInputResult {
  instanceId: string;
  /** Instance status when the call returned. */
  status: string;
  /** True once the instance left idle to work on the message; false if it was still starting after the bounded wait. */
  started: boolean;
}

export type SendNodeInputFn = (
  args: SendNodeInputArgs & { callerInstanceId: string },
) => Promise<SendNodeInputResult>;

export interface NodeInputToolContext {
  sendNodeInput?: SendNodeInputFn | null;
}

const sendNodeInputSchema = {
  type: 'object',
  properties: {
    instanceId: { type: 'string', description: 'Instance id returned by run_on_node.' },
    message: {
      type: 'string',
      description: `The follow-up prompt (1-${SEND_NODE_INPUT_MAX_MESSAGE_CHARS} characters).`,
    },
  },
  required: ['instanceId', 'message'],
  additionalProperties: false,
};

export function createNodeInputToolDefinitions(
  context: NodeInputToolContext & { instanceId?: string | null },
): McpServerToolDefinition[] {
  return [{
    name: 'send_node_input',
    description: SEND_NODE_INPUT_DESCRIPTION,
    inputSchema: sendNodeInputSchema,
    handler: async (args) => {
      const parsed = SendNodeInputArgsSchema.parse(args);
      if (!context.sendNodeInput) {
        throw new Error('send_node_input is unavailable: remote instance input is not wired in this process');
      }
      if (!context.instanceId) throw new Error('send_node_input needs the calling session');
      return context.sendNodeInput({ ...parsed, callerInstanceId: context.instanceId });
    },
  }];
}

export function createNodeInputForwarderTools(
  client: OrchestratorToolsRpcClientLike,
): McpServerToolDefinition[] {
  return [{
    name: 'send_node_input',
    description: SEND_NODE_INPUT_DESCRIPTION,
    inputSchema: sendNodeInputSchema,
    handler: async (args) => {
      if (!args || typeof args !== 'object' || Array.isArray(args)) {
        throw new Error('send_node_input args must be an object');
      }
      return client.call('orchestrator_tools.send_node_input', args as Record<string, unknown>);
    },
  }];
}
