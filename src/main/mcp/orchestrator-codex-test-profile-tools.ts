import { z } from 'zod/v4';
import type { McpServerToolDefinition } from './mcp-server-tools';
import type { OrchestratorToolsRpcClientLike } from './orchestrator-tools-rpc-client';
import {
  CODEX_TEST_PROFILE_DEFAULT_TTL_MINUTES,
  CODEX_TEST_PROFILE_MAX_FIXTURES,
  CODEX_TEST_PROFILE_MAX_TTL_MINUTES,
  type CodexTestProfileOperations,
} from '../../shared/types/codex-test-profile.types';

export const CODEX_TEST_PROFILE_TOOL = 'codex_test_profile';

const DESCRIPTION =
  'Plan Queue live-test workers and checkers only: make, read back and remove a live-test Codex account profile for your queue item; it creates no other account and signs nothing in. '
  + `create {label?,ttlMinutes?} makes one enabled "lt-codex-..." profile for the one approved test identity (fixed in code), allow-routed as the device login needs, no sign-in approval, never picked automatically; refused if the Codex pool's ownership confirmation is missing; max ${CODEX_TEST_PROFILE_MAX_FIXTURES} at once, `
  + `default ${CODEX_TEST_PROFILE_DEFAULT_TTL_MINUTES} min, max ${CODEX_TEST_PROFILE_MAX_TTL_MINUTES}; returns fixtureId and a read-back. `
  + 'status {} reads back your item\'s fixtures (name, identity, enabled, policy, sign-in approval, whether this computer holds a sign-in file, ownedByYou, ownerGone). '
  + 'claim {fixtureId} takes over one of your item\'s fixtures whose owner session has ended. '
  + 'remove {fixtureId} removes the profile and its folder here, only if unchanged and unused. '
  + 'Never touches the existing sign-in or any other account; ends at expiry. Sign in with browser.start_device_login and its normal approvals.';

const FixtureIdSchema = z.string().min(1).max(100);

export const CodexTestProfileArgsSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'),
    label: z.string().trim().min(1).max(24).optional(),
    expectedIdentity: z.string().trim().min(3).max(200).optional(),
    ttlMinutes: z.number().int().min(1).max(CODEX_TEST_PROFILE_MAX_TTL_MINUTES).optional(),
  }).strict(),
  z.object({ action: z.literal('status') }).strict(),
  z.object({ action: z.literal('claim'), fixtureId: FixtureIdSchema }).strict(),
  z.object({ action: z.literal('remove'), fixtureId: FixtureIdSchema }).strict(),
]);

export interface CodexTestProfileToolContext {
  instanceId?: string | null;
  codexTestProfile?: CodexTestProfileOperations | null;
}

const inputSchema = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['create', 'status', 'claim', 'remove'] },
    label: { type: 'string' },
    expectedIdentity: { type: 'string' },
    ttlMinutes: { type: 'integer', minimum: 1, maximum: CODEX_TEST_PROFILE_MAX_TTL_MINUTES },
    fixtureId: { type: 'string' },
  },
  required: ['action'],
  additionalProperties: false,
};

export function createCodexTestProfileToolDefinitions(context: CodexTestProfileToolContext): McpServerToolDefinition[] {
  return [
    {
      name: CODEX_TEST_PROFILE_TOOL,
      description: DESCRIPTION,
      inputSchema,
      handler: async (args) => {
        const parsed = CodexTestProfileArgsSchema.parse(args);
        if (!context.codexTestProfile) {
          throw new Error('codex_test_profile is unavailable: test profile control is not wired in this process');
        }
        if (!context.instanceId) {
          throw new Error('codex_test_profile is unavailable: the calling session could not be identified');
        }
        const owner = context.instanceId;
        const fixtures = context.codexTestProfile;
        switch (parsed.action) {
          case 'create':
            return fixtures.create(owner, {
              ...(parsed.label ? { label: parsed.label } : {}),
              ...(parsed.expectedIdentity ? { expectedIdentity: parsed.expectedIdentity } : {}),
              ...(parsed.ttlMinutes !== undefined ? { ttlMinutes: parsed.ttlMinutes } : {}),
            });
          case 'status':
            return fixtures.status(owner);
          case 'claim':
            return fixtures.claim(owner, parsed.fixtureId);
          case 'remove':
            return fixtures.remove(owner, parsed.fixtureId);
        }
      },
    },
  ];
}

export function createCodexTestProfileForwarderTools(client: OrchestratorToolsRpcClientLike): McpServerToolDefinition[] {
  return [
    {
      name: CODEX_TEST_PROFILE_TOOL,
      description: DESCRIPTION,
      inputSchema,
      handler: async (args) => {
        if (!args || typeof args !== 'object' || Array.isArray(args)) {
          throw new Error('codex_test_profile args must be an object');
        }
        return client.call(`orchestrator_tools.${CODEX_TEST_PROFILE_TOOL}`, args as Record<string, unknown>);
      },
    },
  ];
}
