import { z } from 'zod';

/**
 * Provider Quota — IPC payload schemas.
 *
 * NOTE: The runtime types for snapshots/windows live in
 * `src/shared/types/provider-quota.types.ts`. These schemas cover both request
 * payloads and the main-to-renderer events emitted by the quota service.
 */

// Locally scoped — matches the pattern in session.schemas.ts so we don't have
// to plumb a new export through @contracts/schemas/common.
const IpcAuthTokenSchema = z.string().max(500).optional();

export const ProviderIdSchema = z.enum(['claude', 'codex', 'antigravity', 'copilot', 'cursor', 'grok', 'opencode']);

export const QuotaGetAllPayloadSchema = z
  .object({
    ipcAuthToken: IpcAuthTokenSchema,
  })
  .optional();

export const QuotaGetProviderPayloadSchema = z.object({
  provider: ProviderIdSchema,
  ipcAuthToken: IpcAuthTokenSchema,
});

export const QuotaRefreshPayloadSchema = z.object({
  provider: ProviderIdSchema,
  ipcAuthToken: IpcAuthTokenSchema,
});

export const QuotaRefreshAllPayloadSchema = z
  .object({
    ipcAuthToken: IpcAuthTokenSchema,
  })
  .optional();

export const QuotaSetPollIntervalPayloadSchema = z.object({
  provider: ProviderIdSchema,
  /** 0 disables polling. Cap at 1 day to keep timers sane. */
  intervalMs: z
    .number()
    .int()
    .min(0)
    .max(24 * 60 * 60 * 1000),
  ipcAuthToken: IpcAuthTokenSchema,
});

export const ProviderQuotaWindowSchema = z.object({
  kind: z.enum(['rolling-window', 'calendar-period', 'rate-limit', 'context-window']),
  id: z.string().min(1).max(200),
  label: z.string().min(1).max(500),
  unit: z.enum(['requests', 'messages', 'tokens', 'usd', 'percent']),
  used: z.number().nonnegative(),
  limit: z.number().nonnegative(),
  remaining: z.union([z.number(), z.nan()]),
  resetsAt: z.number().int().nonnegative().nullable(),
  /** Optional: omitted means "infer from unit". See ProviderQuotaWindow. */
  overage: z.boolean().optional(),
}).strict();

export const ProviderQuotaSnapshotEventSchema = z.object({
  provider: ProviderIdSchema,
  takenAt: z.number().int().nonnegative(),
  source: z.enum(['header', 'slash-command', 'cli-result', 'admin-api', 'inferred']),
  ok: z.boolean(),
  error: z.string().max(10_000).optional(),
  needsReauth: z.boolean().optional(),
  cliNotInstalled: z.boolean().optional(),
  /** Replaces a stale snapshot when quota is not applicable under the current config. */
  notApplicable: z.literal(true).optional(),
  /** The account has left the pool: cached views drop its entry. */
  accountRemoved: z.literal(true).optional(),
  windows: z.array(ProviderQuotaWindowSchema).max(100),
  usageAccess: z.object({
    ordinaryUsageAllowed: z.boolean().nullable(),
    creditsAvailable: z.boolean().nullable(),
    observedAt: z.number().int().nonnegative().optional(),
  }).strict().optional(),
  /** The Claude plan has no 5-hour limit (Ultra). */
  noFiveHourLimit: z.literal(true).optional(),
  plan: z.string().max(200).optional(),
  /**
   * Set for account-pool profile snapshots (non-legacy Claude/Codex
   * accounts). Omitted for the provider-level (legacy) snapshot. This field
   * was missing here even though `ProviderQuotaSnapshot` (the runtime type)
   * has always carried it — the `.strict()` schema silently dropped every
   * account-scoped `quota:updated` push event before it reached the
   * renderer, so a second account's quota never appeared in the popover.
   */
  accountProfileId: z.string().max(200).optional(),
}).strict();

export const ProviderQuotaAlertEventSchema = z.object({
  provider: ProviderIdSchema,
  window: ProviderQuotaWindowSchema,
  threshold: z.union([z.literal(50), z.literal(75), z.literal(90), z.literal(100)]),
  timestamp: z.number().int().nonnegative(),
}).strict();

export const ProviderQuotaPacingAlertEventSchema = z.object({
  provider: ProviderIdSchema,
  window: ProviderQuotaWindowSchema,
  utilizationPercent: z.number().nonnegative().finite(),
  elapsedPercent: z.number().nonnegative().finite(),
  utilizationThresholdPercent: z.number().nonnegative().finite(),
  latestElapsedPercent: z.number().nonnegative().finite(),
  timestamp: z.number().int().nonnegative(),
}).strict();

// ============ Live-test Claude usage snapshot ============

const LiveTestPercentSchema = z.number().min(0).max(100);
const LiveTestResetsAtSchema = z.iso.datetime({ offset: true });
const LiveTestUsageBucketSchema = z.object({ utilization: LiveTestPercentSchema, resets_at: LiveTestResetsAtSchema.optional() }).strict();

/**
 * Live-test copy only: the part of Claude's `oauth/usage` reply that decides what a session may start (the five-hour
 * and weekly windows, and one allowance per model). No credits bucket and no account: the snapshot is the provider-level
 * one. Parsed by the probe's own `parseUsagePayload`, so it has the shape of a real reading; `liveTestClaudeSnapshot`
 * refuses two figures that name the same model's allowance (the parser would silently keep only the first).
 */
export const LiveTestClaudeUsageSchema = z.object({
  five_hour: LiveTestUsageBucketSchema.optional(),
  seven_day: LiveTestUsageBucketSchema.optional(),
  seven_day_sonnet: LiveTestUsageBucketSchema.optional(),
  seven_day_opus: LiveTestUsageBucketSchema.optional(),
  limits: z.array(z.object({
    kind: z.literal('weekly_scoped'),
    percent: LiveTestPercentSchema,
    resets_at: LiveTestResetsAtSchema.optional(),
    scope: z.object({ model: z.object({ display_name: z.string().regex(/^[A-Za-z][A-Za-z0-9 .-]{0,39}$/) }).strict() }).strict(),
  }).strict()).max(6).optional(),
}).strict().refine(
  (usage) => Object.values(usage).some((value) => (Array.isArray(value) ? value.length > 0 : value !== undefined)),
  { message: 'Give at least one window' },
);

export const LiveTestQuotaSnapshotPayloadSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('set'), usage: LiveTestClaudeUsageSchema }).strict(),
  z.object({ action: z.literal('status') }).strict(),
  z.object({ action: z.literal('clear') }).strict(),
]);

/**
 * Live-test copy only: manage the stand-in pooled Claude accounts the copy owns. `profileId` must be an id this control
 * made (the handler refuses any other); the label is the account's display name.
 */
export const LiveTestPooledAccountPayloadSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), label: z.string().trim().min(1).max(80) }).strict(),
  z.object({ action: z.literal('set-usage'), profileId: z.string().min(1).max(128), usage: LiveTestClaudeUsageSchema }).strict(),
  z.object({ action: z.literal('remove'), profileId: z.string().min(1).max(128) }).strict(),
  z.object({ action: z.literal('status') }).strict(),
]);

/**
 * Live-test copy only: hold one owned Claude session's next completed-turn usage before it is booked. `holdId` is the id
 * `arm` returned; any other is refused.
 */
export const LiveTestUsageHoldPayloadSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('arm'),
    instanceId: z.string().min(1).max(100),
    timeoutMs: z.number().int().min(1000).max(600000).optional(),
    ipcAuthToken: IpcAuthTokenSchema,
  }).strict(),
  z.object({ action: z.literal('status'), holdId: z.string().uuid(), ipcAuthToken: IpcAuthTokenSchema }).strict(),
  z.object({ action: z.literal('release'), holdId: z.string().uuid(), ipcAuthToken: IpcAuthTokenSchema }).strict(),
  z.object({ action: z.literal('cancel'), holdId: z.string().uuid(), ipcAuthToken: IpcAuthTokenSchema }).strict(),
]);

export type LiveTestClaudeUsage = z.infer<typeof LiveTestClaudeUsageSchema>;
export type LiveTestQuotaSnapshotPayload = z.infer<typeof LiveTestQuotaSnapshotPayloadSchema>;
export type LiveTestPooledAccountPayload = z.infer<typeof LiveTestPooledAccountPayloadSchema>;
