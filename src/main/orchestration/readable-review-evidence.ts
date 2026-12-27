import type { ReviewResult } from '../../shared/types/cross-model-review.types';
import { EVIDENCE_TAIL_MARKER, parseEvidenceTail } from './review-artifact-anchor';

/**
 * Where a note's evidence tail starts: the marker with a JSON object or nothing after it, or the marker alone on its
 * line whatever follows. The completion gate's own parser is stricter (the marker must start a line), so that a
 * doubtful tail never gains the power to block; for reading, a marker the reviewer ran into its sentence still
 * starts a tail. A marker that a sentence only names does not, and that note is left whole.
 */
const TAIL_START = new RegExp(
  `${EVIDENCE_TAIL_MARKER}(?=(?:\\s|\\\\n)*(?:\`\`\`(?:json)?\\s*)?(?:\\{|$))|(?<=(?:^|\\n)[ \\t]*)${EVIDENCE_TAIL_MARKER}(?=[ \\t]*\\r?\\n)`,
);

/**
 * One reviewer note with its evidence tail put into words. The tail is a protocol for the completion gate, which
 * checks the quote against what the reviewer was shown. A chat second opinion is only read, by a person in the
 * review window and by the agent the notes are sent to, and both were getting the raw marker and JSON.
 */
export function readableReviewNote(note: string): string {
  const start = note.search(TAIL_START);
  if (start === -1) return note.trim();
  // A reviewer that escaped its line breaks twice leaves them in the note as text.
  const said = note.slice(0, start).replace(/(?:\s|\\n)+$/, '').trimStart();
  const { anchor } = parseEvidenceTail(note.slice(start));
  if (!anchor) return said;
  const [first, last] = anchor.lineRange ?? [];
  const lines = first === undefined ? undefined : first === last ? `line ${first}` : `lines ${first}–${last}`;
  const where = [anchor.file, lines].filter(Boolean).join(', ');
  // On one line, so a quoted line that starts "- " cannot pass for a note of its own in the list sent to the agent.
  const quoted = `Quoted${where ? ` from ${where}` : ''}: "${anchor.quote}"`.replace(/\s+/g, ' ');
  return said ? `${said}\n  ${quoted}` : quoted;
}

/** A reviewer's result with every note readable, for a review that is shown and sent rather than gated on. */
export function withReadableEvidence(result: ReviewResult): ReviewResult {
  // A note that was only an unreadable tail has nothing left to show.
  const readable = (notes: readonly string[]): string[] => notes.map(readableReviewNote).filter(Boolean);
  const scores = Object.fromEntries(Object.entries(result.scores).map(([dimension, score]) =>
    [dimension, score && { ...score, issues: readable(score.issues) }])) as ReviewResult['scores'];
  return {
    ...result,
    scores,
    ...(result.criticalIssues ? { criticalIssues: readable(result.criticalIssues) } : {}),
    ...(result.integrationRisks ? { integrationRisks: readable(result.integrationRisks) } : {}),
  };
}
