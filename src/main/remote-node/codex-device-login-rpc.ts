import { z } from 'zod/v4';
import { PROVIDER_ACCOUNT_PROFILE_ID_PATTERN, LEGACY_ACCOUNT_PROFILE_ID } from '../../shared/types/provider-account.types';
import { COPILOT_LEGACY_PROFILE_ID, COPILOT_PROFILE_ID_PATTERN } from '../../shared/types/copilot-account.types';
import { nativeLoginOrigin, type NativeLoginProvider } from '../providers/account-pool/native-login-flows';

/**
 * The private native sign-in messages between the coordinator and a worker, for every tool that has a device sign-in
 * (Codex and Copilot today). The `codexDevice` names on the wire are the original ones and stay so that a worker and a
 * coordinator of different ages still understand each other: a message without a `provider` is a Codex one.
 */

const id = z.string().min(1).max(200);
export const NativeLoginProviderSchema = z.enum(['codex', 'copilot']);
/** Codex accounts are named by email; Copilot accounts by their GitHub login. */
const CodexIdentity = z.email().max(320);
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const CopilotIdentity = z.string().regex(GITHUB_LOGIN);
const AnyIdentity = z.union([CodexIdentity, CopilotIdentity]);
const ProviderField = NativeLoginProviderSchema.default('codex');
const Origins = z.enum([nativeLoginOrigin('codex'), nativeLoginOrigin('copilot')] as [string, string]);

export const CodexDeviceLoginPolicySchema = z.object({ enabled: z.literal(true), expectedIdentity: CodexIdentity }).strict();
export const CopilotDeviceLoginPolicySchema = z.object({ enabled: z.literal(true), expectedIdentity: CopilotIdentity }).strict();
export const CodexDeviceLoginOwnerSchema = z.object({ sessionId: id, generation: id }).strict();
export const CodexDeviceLoginBindingSchema = z.object({
  browserNodeId: id, profileId: id, targetId: id, origin: Origins,
  documentId: id, extensionInstanceId: id, extensionGeneration: id, approvalId: id, expectedIdentity: AnyIdentity,
}).strict();

/** A profile id the provider accepts: never the legacy profile, which keeps its existing login. */
export function isFreshLoginProfileId(provider: NativeLoginProvider, profileId: string): boolean {
  return provider === 'copilot'
    ? COPILOT_PROFILE_ID_PATTERN.test(profileId) && profileId !== COPILOT_LEGACY_PROFILE_ID
    : PROVIDER_ACCOUNT_PROFILE_ID_PATTERN.test(profileId) && profileId !== LEGACY_ACCOUNT_PROFILE_ID;
}

export const CodexDeviceLoginStartParamsSchema = z.object({
  provider: ProviderField,
  profileId: z.string(),
  owner: CodexDeviceLoginOwnerSchema,
}).strict().refine(value => isFreshLoginProfileId(value.provider, value.profileId));
export const CodexDeviceLoginOwnedParamsSchema = z.object({ provider: ProviderField, handle: z.uuid(), owner: CodexDeviceLoginOwnerSchema }).strict();
export const CodexDeviceLoginHandoffParamsSchema = z.object({
  provider: ProviderField, handle: z.uuid(), owner: CodexDeviceLoginOwnerSchema,
  binding: CodexDeviceLoginBindingSchema, transferId: z.uuid(),
}).strict().refine(value => bindingMatchesProvider(value.provider, value.binding));
/** Private socket route only. Never format validation issues or expose this object through a tool. */
export const CodexDeviceLoginDeliverParamsSchema = z.object({
  provider: ProviderField, handle: z.uuid(), owner: CodexDeviceLoginOwnerSchema,
  binding: CodexDeviceLoginBindingSchema, transferId: z.uuid(),
  expiresAt: z.number().int().positive(), code: z.string().regex(/^[A-Z0-9-]{4,64}$/),
}).strict().refine(value => bindingMatchesProvider(value.provider, value.binding));
export const CodexDeviceLoginDeliverAckSchema = z.object({ delivered: z.literal(true) }).strict();
export const CodexDeviceLoginViewSchema = z.object({
  handle: z.uuid(), profileId: id, provider: NativeLoginProviderSchema, nodeId: id, expectedIdentity: AnyIdentity,
  expiresAt: z.number().int().positive(),
  state: z.enum(['starting', 'awaiting_handoff', 'reserved', 'delivering', 'awaiting_login', 'verifying', 'authenticated', 'failed', 'cancelled', 'expired']),
  error: z.enum(['operation_expired', 'unsupported_login_output', 'login_stream_failed', 'login_process_failed',
    'unapproved_completion', 'handoff_failed', 'login_output_limit', 'identity_mismatch', 'identity_probe_failed', 'login_cleanup_failed']).optional(),
}).strict();

/** The code may only go to the provider's own page, and the identity must be the kind that provider names. */
function bindingMatchesProvider(provider: NativeLoginProvider, binding: { origin: string; expectedIdentity: string }): boolean {
  const schema = provider === 'copilot' ? CopilotIdentity : CodexIdentity;
  return binding.origin === nativeLoginOrigin(provider) && schema.safeParse(binding.expectedIdentity).success;
}

export type CodexDeviceLoginPolicy = z.infer<typeof CodexDeviceLoginPolicySchema>;
export type CopilotDeviceLoginPolicy = z.infer<typeof CopilotDeviceLoginPolicySchema>;
export type CodexDeviceLoginOwner = z.infer<typeof CodexDeviceLoginOwnerSchema>;
export type CodexDeviceLoginBinding = z.infer<typeof CodexDeviceLoginBindingSchema>;
export type CodexDeviceLoginStartParams = z.infer<typeof CodexDeviceLoginStartParamsSchema>;
export type CodexDeviceLoginOwnedParams = z.infer<typeof CodexDeviceLoginOwnedParamsSchema>;
export type CodexDeviceLoginHandoffParams = z.infer<typeof CodexDeviceLoginHandoffParamsSchema>;
export type CodexDeviceLoginDeliverParams = z.infer<typeof CodexDeviceLoginDeliverParamsSchema>;
export type CodexDeviceLoginDeliverAck = z.infer<typeof CodexDeviceLoginDeliverAckSchema>;
export type CodexDeviceLoginView = z.infer<typeof CodexDeviceLoginViewSchema>;
