import * as path from 'node:path';
import { z } from 'zod/v4';
import type { McpServerToolDefinition } from './mcp-server-tools';
import type { OrchestratorToolsRpcClientLike } from './orchestrator-tools-rpc-client';
import {
  ACCOUNT_TRIAL_DEFAULT_TTL_MINUTES,
  ACCOUNT_TRIAL_MAX_PROFILES,
  ACCOUNT_TRIAL_MAX_SESSIONS,
  ACCOUNT_TRIAL_MAX_TTL_MINUTES,
  ACCOUNT_TRIAL_POLICY,
  type AccountTrialOperations,
} from '../../shared/types/account-trial.types';

export const ACCOUNT_TRIAL_TOOL = 'account_trial';

const DESCRIPTION =
  `Find accounts in get_setting providerAccountProfiles (Claude/Codex defaults share id legacy). reserve {profiles:[{provider,profileId}],ttlMinutes?} sets automation to ${ACCOUNT_TRIAL_POLICY} (max ${ACCOUNT_TRIAL_MAX_PROFILES} accounts, ${ACCOUNT_TRIAL_DEFAULT_TTL_MINUTES} min, max ${ACCOUNT_TRIAL_MAX_TTL_MINUTES}), returns leaseId. `
  + `start_session {leaseId,provider,profileId,prompt,model?,workingDirectory?,name?} on a reserved account returns instanceId when CLI is up, not when the first turn ends (max ${ACCOUNT_TRIAL_MAX_SESSIONS}). `
  + 'send {leaseId,instanceId,message} returns on acceptance, not when it replies. '
  + 'read {leaseId,instanceId,view?,cursor?,limit?} newest first until release, view=activity for tools, cursor=olderCursor. stop {leaseId,instanceId}. '
  + 'release {leaseId}, expiry, caller exit or restart stops chats and restores policies unless edited. status {} lists leases. '
  + 'Never creates, signs in, enables or removes an account. '
  + 'For your trial use $AIO_MCP session set-provider <id> <provider>, session set-account <id> <account> or session set-auto-approve <id> on|off. '
  + 'Switch a user-named ID only when the user asked for that switch, never for reading or diagnosis.';

const ProfileRefSchema = z.object({
  provider: z.enum(['claude', 'codex', 'opencode']),
  profileId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'profileId must be a lowercase safe slug'),
}).strict();

const LeaseIdSchema = z.string().min(1).max(100);
const InstanceIdSchema = z.string().min(1).max(200);

export const AccountTrialArgsSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('reserve'),
    profiles: z.array(ProfileRefSchema).min(1).max(ACCOUNT_TRIAL_MAX_PROFILES),
    ttlMinutes: z.number().int().min(1).max(ACCOUNT_TRIAL_MAX_TTL_MINUTES).optional(),
  }).strict(),
  z.object({
    action: z.literal('start_session'),
    leaseId: LeaseIdSchema,
    provider: z.enum(['claude', 'codex', 'opencode']),
    profileId: ProfileRefSchema.shape.profileId,
    prompt: z.string().min(1).max(50_000),
    model: z.string().trim().min(1).max(200).optional(),
    workingDirectory: z.string().min(1).max(1000)
      .refine((value) => path.isAbsolute(value) || path.win32.isAbsolute(value), { message: 'workingDirectory must be an absolute path' })
      .optional(),
    name: z.string().trim().min(1).max(100).optional(),
  }).strict(),
  z.object({
    action: z.literal('read'),
    leaseId: LeaseIdSchema,
    instanceId: InstanceIdSchema,
    view: z.enum(['messages', 'activity']).optional(),
    cursor: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  }).strict(),
  z.object({
    action: z.literal('send'),
    leaseId: LeaseIdSchema,
    instanceId: InstanceIdSchema,
    message: z.string().min(1).max(50_000),
  }).strict(),
  z.object({ action: z.literal('stop'), leaseId: LeaseIdSchema, instanceId: InstanceIdSchema }).strict(),
  z.object({ action: z.literal('release'), leaseId: LeaseIdSchema }).strict(),
  z.object({ action: z.literal('status') }).strict(),
]);

export type AccountTrialArgs = z.infer<typeof AccountTrialArgsSchema>;

export interface AccountTrialToolContext {
  instanceId?: string | null;
  accountTrial?: AccountTrialOperations | null;
}

const inputSchema = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['reserve', 'start_session', 'read', 'send', 'stop', 'release', 'status'] },
    profiles: {
      type: 'array',
      minItems: 1,
      maxItems: ACCOUNT_TRIAL_MAX_PROFILES,
      
      items: {
        type: 'object',
        properties: {
          provider: { type: 'string', enum: ['claude', 'codex', 'opencode'] },
          profileId: { type: 'string' },
        },
        required: ['provider', 'profileId'],
        additionalProperties: false,
      },
    },
    ttlMinutes: { type: 'integer', minimum: 1, maximum: ACCOUNT_TRIAL_MAX_TTL_MINUTES },
    leaseId: { type: 'string' },
    provider: { type: 'string', enum: ['claude', 'codex', 'opencode'] },
    profileId: { type: 'string' },
    prompt: { type: 'string' },
    model: { type: 'string', description: 'MiMo accounts need a Token Plan model.' },
    workingDirectory: { type: 'string', description: 'Absolute path; defaults to your folder.' },
    name: { type: 'string' },
    instanceId: { type: 'string' },
    message: { type: 'string' },
    view: { type: 'string', enum: ['messages', 'activity'] },
    cursor: { type: 'integer', minimum: 0 },
    limit: { type: 'integer', minimum: 1, maximum: 50 },
  },
  required: ['action'],
  additionalProperties: false,
};

export function createAccountTrialToolDefinitions(context: AccountTrialToolContext): McpServerToolDefinition[] {
  return [
    {
      name: ACCOUNT_TRIAL_TOOL,
      description: DESCRIPTION,
      inputSchema,
      handler: async (args) => {
        const parsed = AccountTrialArgsSchema.parse(args);
        if (!context.accountTrial) {
          throw new Error('account_trial is unavailable: account trial control is not wired in this process');
        }
        if (!context.instanceId) {
          throw new Error('account_trial is unavailable: the calling session could not be identified');
        }
        const owner = context.instanceId;
        const trial = context.accountTrial;
        switch (parsed.action) {
          case 'reserve':
            return trial.reserve(owner, {
              profiles: parsed.profiles,
              ...(parsed.ttlMinutes !== undefined ? { ttlMinutes: parsed.ttlMinutes } : {}),
            });
          case 'start_session':
            return trial.startSession(owner, {
              leaseId: parsed.leaseId,
              provider: parsed.provider,
              profileId: parsed.profileId,
              prompt: parsed.prompt,
              ...(parsed.model ? { model: parsed.model } : {}),
              ...(parsed.workingDirectory ? { workingDirectory: parsed.workingDirectory } : {}),
              ...(parsed.name ? { name: parsed.name } : {}),
            });
          case 'read':
            return trial.readSession(owner, {
              leaseId: parsed.leaseId,
              instanceId: parsed.instanceId,
              ...(parsed.view ? { view: parsed.view } : {}),
              ...(parsed.cursor !== undefined ? { cursor: parsed.cursor } : {}),
              ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
            });
          case 'send':
            return trial.sendMessage(owner, { leaseId: parsed.leaseId, instanceId: parsed.instanceId, message: parsed.message });
          case 'stop':
            return trial.stopSession(owner, { leaseId: parsed.leaseId, instanceId: parsed.instanceId });
          case 'release':
            return trial.release(owner, parsed.leaseId);
          case 'status':
            return trial.status(owner);
        }
      },
    },
  ];
}

export function createAccountTrialForwarderTools(client: OrchestratorToolsRpcClientLike): McpServerToolDefinition[] {
  return [
    {
      name: ACCOUNT_TRIAL_TOOL,
      description: DESCRIPTION,
      inputSchema,
      handler: async (args) => {
        if (!args || typeof args !== 'object' || Array.isArray(args)) {
          throw new Error('account_trial args must be an object');
        }
        return client.call(`orchestrator_tools.${ACCOUNT_TRIAL_TOOL}`, args as Record<string, unknown>);
      },
    },
  ];
}
