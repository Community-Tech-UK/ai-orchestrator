/**
 * Zod schemas for the `provider-key:*` IPC surface: pasting a Copilot or Cursor key and asking whether one is saved.
 *
 * The account id becomes part of a name in the vault, so it is a strict safe slug (the same shape as a provider
 * account profile id). The key itself is only bounded in length here; what a valid key looks like is the main
 * process's business, and its refusal wording never repeats the key.
 */

import { z } from 'zod';

export const ProviderKeyToolSchema = z.enum(['copilot', 'cursor']);

/** Keep in sync with `PROVIDER_ACCOUNT_PROFILE_ID_PATTERN` in src/shared/types/provider-account.types.ts. */
export const ProviderKeyAccountIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'Account id must be a lowercase safe slug');

/** The preload bridge stamps every authenticated invoke with `ipcAuthToken`. */
const ipcAuthTokenField = { ipcAuthToken: z.string().optional() };

export const ProviderKeySavePayloadSchema = z
  .object({
    ...ipcAuthTokenField,
    tool: ProviderKeyToolSchema,
    accountId: ProviderKeyAccountIdSchema,
    key: z.string().min(1).max(600),
  })
  .strict();
export type ProviderKeySavePayload = z.infer<typeof ProviderKeySavePayloadSchema>;

export const ProviderKeyStatusPayloadSchema = z
  .object({
    ...ipcAuthTokenField,
    tool: ProviderKeyToolSchema,
    accountId: ProviderKeyAccountIdSchema,
  })
  .strict();
export type ProviderKeyStatusPayload = z.infer<typeof ProviderKeyStatusPayloadSchema>;
