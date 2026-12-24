/** IPC payloads for the "Since you last looked" page. */
import { z } from 'zod';

export const SinceLastLookedMarkPayloadSchema = z.object({ at: z.number().int().positive() });

const IdSchema = z.string().max(500);

/** One entry of the window's Needs you list, as main keeps a copy of it. */
const NeedsYouMirrorEntrySchema = z.object({
  key: IdSchema,
  source: IdSchema,
  kind: z.enum(['answer', 'check', 'applied']),
  title: z.string().max(500),
  detail: z.string().max(2_000).optional(),
  instanceId: IdSchema.optional(),
  /** The sessions a `sidechat` entry stands for. */
  sessionIds: z.array(IdSchema).max(20).optional(),
  since: z.number(),
});

export const SinceLastLookedNeedsYouPayloadSchema = z.object({ entries: z.array(NeedsYouMirrorEntrySchema).max(200) });
