/**
 * Plan Queue questions and triage records, in their own file to keep `plan-queue.schemas.ts` under the size limit.
 * That file exports everything here again, so no import elsewhere changes.
 */
import { z } from 'zod';

const PathSchema = z.string().min(1).max(4000);

/** A recommendation records reasoning, never new permission to take an action. */
export const PlanQueueDecisionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('technical'),
    recommendedOptionId: z.string().min(1).max(50),
    reason: z.string().trim().min(1).max(4000),
    evidence: z.string().trim().min(1).max(8000),
  }).strict(),
  z.object({ kind: z.literal('human-authority'), reason: z.string().trim().min(1).max(4000) }).strict(),
  z.object({ kind: z.literal('human-input'), reason: z.string().trim().min(1).max(4000) }).strict(),
]);

export const PlanQueueQuestionSchema = z.object({
  question: z.string().min(1).max(2000),
  options: z
    .array(z.object({ id: z.string().min(1).max(50), label: z.string().min(1).max(500) }))
    .min(2)
    .max(4),
  /** Absent on legacy questions, which remain manual until investigated. */
  decision: PlanQueueDecisionSchema.optional(),
  /** Only James can answer it, on the Plan Queue page: no session, tool or phone route may (a Linear ticket that changed). */
  jamesOnly: z.boolean().optional(),
}).superRefine((question, ctx) => {
  if (new Set(question.options.map((option) => option.id)).size !== question.options.length) {
    ctx.addIssue({ code: 'custom', path: ['options'], message: 'Question option identifiers must be unique' });
  }
  const decision = question.decision;
  if (decision?.kind === 'technical'
    && (decision.recommendedOptionId === 'skip'
      || !question.options.some((option) => option.id === decision.recommendedOptionId))) {
    ctx.addIssue({
      code: 'custom', path: ['decision', 'recommendedOptionId'],
      message: 'A technical recommendation must select an existing non-skip option',
    });
  }
});

/**
 * Names the work a triage record is about: `documentPath` is the markdown document's path, `sourceRef` the source's own
 * reference for it (the same path for markdown). Either may be given; when both are, `sourceRef` wins.
 */
const TriageRecordRefSchema = { documentPath: PathSchema.optional(), sourceRef: PathSchema.optional() };
const hasTriageRecordRef = (record: { documentPath?: string; sourceRef?: string }): boolean => record.documentPath !== undefined || record.sourceRef !== undefined;

export const PlanQueueTriageRecordSchema = z.discriminatedUnion('disposition', [
  z.object({ ...TriageRecordRefSchema, disposition: z.literal('ready') }),
  z.object({
    ...TriageRecordRefSchema,
    disposition: z.literal('needs-answer'),
    question: PlanQueueQuestionSchema,
  }),
  z.object({
    ...TriageRecordRefSchema,
    disposition: z.literal('skip'),
    reason: z.string().min(1).max(2000),
  }),
  z.object({ ...TriageRecordRefSchema, disposition: z.literal('live-only'), reason: z.string().min(1).max(2000) }),
]).refine(hasTriageRecordRef, { message: 'A triage record needs a documentPath or a sourceRef' });

/** The reference a triage record names, whichever of the two fields it used. */
export function triageRecordRef(record: { documentPath?: string; sourceRef?: string }): string {
  const ref = record.sourceRef ?? record.documentPath;
  if (ref === undefined) throw new Error('A triage record needs a documentPath or a sourceRef');
  return ref;
}
