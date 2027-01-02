import { z } from 'zod/v4';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const identity = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const proposal = z.strictObject({
  memoryMiB: z.int().min(4096).max(8192),
  diskGiB: z.int().min(64).max(100),
  mediaSha256: digest,
  packageSha256: digest,
  expiresUtc: z.iso.datetime({ precision: 0 }),
});
const target = { node: identity, environment: z.enum(['trial', 'production']) };
const job = { ...target, id: z.uuidv4().toLowerCase() };
export const WindowsJobArgs = z.discriminatedUnion('operation', [
  z.strictObject({ ...target, operation: z.literal('readiness') }),
  z.strictObject({ ...job, operation: z.literal('propose'), proposal }),
  z.strictObject({ ...job, operation: z.enum(['status', 'cancel', 'resume', 'verify']) }),
]);
export const WindowsJobRequest = z.strictObject({ session: identity, request: WindowsJobArgs });
export type WindowsJobRequest = z.infer<typeof WindowsJobRequest>;
export const WindowsJobResult = z.strictObject({
  status: z.enum(['unsupported', 'unavailable', 'unpaired', 'ready', 'checking', 'pending', 'approved', 'running',
    'paused', 'cleaning', 'declined', 'cancelled', 'expired', 'failed', 'succeeded', 'cleanupRequired', 'refused', 'notFound']),
  id: z.uuidv4().optional(),
  mediaSha256: digest.optional(),
  packageSha256: digest.optional(),
  progress: z.string().max(1024).regex(/^[ -~]*$/),
});

export const windowsJobDescription =
  'Hyper-V Windows Server 2025 evaluation pair. Use exact worker id. Check readiness, then propose once with UUID v4, '
  + 'verified hashes and whole-second UTC expiry within 24h. Only the paired Mac approves. Poll status after disconnect. '
  + 'Use the same id to resume, verify recorded checks or cancel with cleanup.';

export const windowsJobInput = {
  type: 'object',
  properties: {
    node: { type: 'string' },
    environment: { type: 'string', enum: ['trial', 'production'] },
    operation: { type: 'string', enum: ['readiness', 'propose', 'status', 'resume', 'cancel', 'verify'] },
    id: { type: 'string', description: 'Job UUID v4, required except for readiness.' },
    proposal: z.toJSONSchema(proposal, {
      override: ({ jsonSchema }) => {
        // The date-time format already describes the field. Keep the full calendar check at dispatch.
        if (jsonSchema.format === 'date-time') delete jsonSchema.pattern;
      },
    }),
  },
  required: ['node', 'environment', 'operation'],
  additionalProperties: false,
};
