import { z } from 'zod/v4';
import { PROVIDER_ACCOUNT_PROFILE_ID_PATTERN } from '../../shared/types/provider-account.types';

const receipt = z.strictObject({
  version: z.literal(1),
  nodeId: z.string().min(1).max(128),
  role: z.enum(['live', 'review', 'triage']),
  binding: z.string().min(1).max(256),
  requestId: z.uuid(),
  profileId: z.string().regex(PROVIDER_ACCOUNT_PROFILE_ID_PATTERN),
  model: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}(?:\[1m\])?$/).optional(),
});
export const QueueReadOnlyRequest = receipt.extend({ input: z.string().min(1).max(128_000) });
export const QueueReadOnlyResponse = receipt.extend({ output: z.string().min(1).max(32_000) });
export type ReadOnlyRequest = z.infer<typeof QueueReadOnlyRequest>;
export type ReadOnlyResponse = z.infer<typeof QueueReadOnlyResponse>;
