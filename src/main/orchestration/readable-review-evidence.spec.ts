import { describe, expect, it } from 'vitest';
import type { ReviewResult } from '../../shared/types/cross-model-review.types';
import { readableReviewNote, withReadableEvidence } from './readable-review-evidence';
import { EVIDENCE_TAIL_MARKER } from './review-prompts';

const tail = (json: string): string => `\n${EVIDENCE_TAIL_MARKER}\n${json}`;

describe('readableReviewNote', () => {
  it('puts the quote and where it came from into words', () => {
    expect(readableReviewNote(`The status is never checked.${tail('{"file": "src/api/client.ts", "lines": [42, 44], "quote": "await res.json();"}')}`))
      .toBe('The status is never checked.\n  Quoted from src/api/client.ts, lines 42–44: "await res.json();"');
    expect(readableReviewNote(`One line.${tail('{"file": "src/a.ts", "lines": [7, 7], "quote": "x"}')}`))
      .toBe('One line.\n  Quoted from src/a.ts, line 7: "x"');
  });

  it('keeps a quote that names no file', () => {
    expect(readableReviewNote(`A commit was made without being asked.${tail('{"quote":"You asked me to run the archive"}')}`))
      .toBe('A commit was made without being asked.\n  Quoted: "You asked me to run the archive"');
  });

  it('leaves a note without evidence as it was', () => {
    expect(readableReviewNote('Retry counter never resets')).toBe('Retry counter never resets');
  });

  it('drops a tail that cannot be read, and keeps only the quote of a note that is nothing else', () => {
    expect(readableReviewNote(`Broken evidence.${tail('not json {{{')}`)).toBe('Broken evidence.');
    expect(readableReviewNote(`No quote.${tail('{"file": "src/a.ts"}')}`)).toBe('No quote.');
    expect(readableReviewNote(`${EVIDENCE_TAIL_MARKER}\n{"quote": "const y = 2;"}`)).toBe('Quoted: "const y = 2;"');
    expect(readableReviewNote(`${EVIDENCE_TAIL_MARKER}\n{not json`)).toBe('');
    expect(readableReviewNote(`${EVIDENCE_TAIL_MARKER}\n{"file": "src/a.ts"}`)).toBe('');
  });

  it('reads a marker the reviewer did not put alone on its line', () => {
    const readable = 'Issue text.\n  Quoted: "x"';
    expect(readableReviewNote(`Issue text. ${EVIDENCE_TAIL_MARKER} {"quote":"x"}`)).toBe(readable);
    expect(readableReviewNote(`Issue text.\n  ${EVIDENCE_TAIL_MARKER}\n{"quote":"x"}`)).toBe(readable);
    // A reviewer that escaped its line breaks twice leaves them as text; the marker and JSON still never show raw.
    const twiceEscaped = readableReviewNote(`Issue text.\\n${EVIDENCE_TAIL_MARKER}\\n{"quote":"x"}`);
    expect(twiceEscaped).toBe(readable);
    // The marker named in passing, before the real tail.
    expect(readableReviewNote(`It wrote ${EVIDENCE_TAIL_MARKER} by hand.${tail('{"quote":"x"}')}`))
      .toBe(`It wrote ${EVIDENCE_TAIL_MARKER} by hand.\n  Quoted: "x"`);
    expect(readableReviewNote(`Fenced.${tail('```json\n{"quote":"x"}\n```')}`)).toBe('Fenced.\n  Quoted: "x"');
    expect(readableReviewNote(`Nothing after it.\n${EVIDENCE_TAIL_MARKER}\n`)).toBe('Nothing after it.');
  });

  it('leaves whole a note that only names the marker', () => {
    for (const note of [
      `${EVIDENCE_TAIL_MARKER} tails are never parsed on the chat path, so the agent is sent raw JSON.`,
      `Only the first ${EVIDENCE_TAIL_MARKER} marker is rewritten, so a second one slips through.`,
      `\`${EVIDENCE_TAIL_MARKER}\` is taught in review-prompts.ts but never read here.`,
      `Issue text. ${EVIDENCE_TAIL_MARKER} not json`,
    ]) expect(readableReviewNote(note)).toBe(note);
  });

  it('keeps a quote of several lines on one line', () => {
    expect(readableReviewNote(`Two notes in one.${tail('{"quote": "a();\\n- b();"}')}`)).toBe('Two notes in one.\n  Quoted: "a(); - b();"');
  });
});

describe('withReadableEvidence', () => {
  it('rewrites every list of notes and nothing else', () => {
    const noted = `Bug.${tail('{"quote": "q"}')}`;
    const score = (issues: string[] = []) => ({ reasoning: 'Checked', score: 3, issues });
    const result: ReviewResult = {
      reviewerId: 'codex', source: 'remote', reviewType: 'tiered', overallVerdict: 'CONCERNS', summary: 'One bug', timestamp: 1, durationMs: 2,
      parseSuccess: true, scores: { correctness: score([noted, 'Plain']), completeness: score(), security: score(), consistency: score(),
        feasibility: score([noted]) },
      criticalIssues: [noted, `${EVIDENCE_TAIL_MARKER}\n{not json`], integrationRisks: [noted], assumptions: [{ assumption: 'Kept', severity: 'high' }],
    };
    const readable = 'Bug.\n  Quoted: "q"';

    expect(withReadableEvidence(result)).toEqual({
      ...result,
      scores: { ...result.scores, correctness: score([readable, 'Plain']), feasibility: score([readable]) },
      criticalIssues: [readable], integrationRisks: [readable],
    });
    expect(result.criticalIssues).toHaveLength(2);
  });

  it('adds no lists a structured review did not have', () => {
    const score = { reasoning: 'Checked', score: 4, issues: [] };
    const result: ReviewResult = { reviewerId: 'codex', reviewType: 'structured', overallVerdict: 'APPROVE', summary: 'Fine', timestamp: 1,
      durationMs: 2, parseSuccess: true, scores: { correctness: score, completeness: score, security: score, consistency: score } };

    expect(withReadableEvidence(result)).toEqual(result);
    expect(withReadableEvidence(result)).not.toHaveProperty('criticalIssues');
  });
});
