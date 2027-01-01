import { z } from 'zod';
import { InstanceChangeProviderSchema } from '@contracts/schemas/instance';
import { RequiredModelIdSchema } from '@contracts/schemas/common';
import type { McpServerToolDefinition } from './mcp-server-tools';

const nonBlank = z.string().regex(/\S/);
const input = z.strictObject({
  workingDirectory: nonBlank.max(4096).describe('Absolute path to an existing local project folder.'),
  title: nonBlank.max(120).regex(/^[^\r\n]+$/),
  provider: InstanceChangeProviderSchema.optional(),
  model: RequiredModelIdSchema.trim().min(1).optional(),
  // Allow for JSON escaping of every field inside the 256 KiB RPC limit.
  prompt: nonBlank.max(32_768).describe('Write a self-contained opening prompt without secrets or chat history.'),
  requestId: nonBlank.max(128).describe('Unique per intended chat. Keep all fields identical on retry.'),
});

export type StartProjectSession = (callerId: string, args: z.infer<typeof input>) => Promise<unknown>;

export const projectSessionSpec = {
  name: 'start_project_session',
  description: 'Open chats in local project folders only when the user asks to start sessions they can continue. One chat per call, listed under its project unless the folder is temporary. '
    + 'Group plans changing the same site in order. Report each folder separately. Only started confirms acceptance. '
    + 'Retry unchanged. Choose provider/model without a lease. Use $AIO_MCP session send, set-provider, set-account or set-auto-approve for your chat.',
  inputSchema: z.toJSONSchema(input),
};

export function createProjectSessionTools(context: {
  instanceId?: string | null;
  startProjectSession?: StartProjectSession;
}): McpServerToolDefinition[] {
  const { instanceId, startProjectSession } = context;
  if (!instanceId || !startProjectSession) return [];
  return [{
    ...projectSessionSpec,
    handler: async args => startProjectSession(instanceId, input.parse(args)),
  }];
}
