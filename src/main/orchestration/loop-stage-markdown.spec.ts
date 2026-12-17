import { describe, expect, it } from 'vitest';
import {
  parseOutstandingSections,
  outstandingHasHumanItems,
  isPlanLikeMarkdown,
  renderOutstandingFile,
} from './loop-stage-markdown';
import { OUTSTANDING_TEMPLATE } from './loop-stage-files';

describe('parseOutstandingSections', () => {
  it('joins wrapped item and recommendation lines and ignores comments and fenced examples', () => {
    const parsed = parseOutstandingSections('<!--\n## Needs human\n- fake\n-->\n```md\n## Needs human\n- fake code\n```\n## Needs human\n- A wrapped\n  question?\n  - Recommendation: use\n    the helper.\n## Decisions applied\n- Date format?\n  - Applied: ISO.\n## For information\n- Checked locally.');
    expect(parsed.needsHuman).toEqual([{ text: 'A wrapped question?', recommendation: 'use the helper.' }]);
    expect(parsed.decisionsApplied).toEqual([{ text: 'Date format?', recommendation: 'ISO.' }]);
    expect(parsed.forInformation).toEqual([{ text: 'Checked locally.', recommendation: null }]);
    expect(parseOutstandingSections(renderOutstandingFile(parsed))).toEqual(parsed);
  });
  it('seeds a template with no real items and holds risky applied choices for review', () => {
    expect(parseOutstandingSections(OUTSTANDING_TEMPLATE).needsHuman).toEqual([]);
    expect(outstandingHasHumanItems('## Decisions applied\n- Buy a paid plan\n  - Applied: Pro.')).toBe(true);
  });
  it('extracts needs-human and open-question bullets under their headings', () => {
    const raw = [
      '# Outstanding',
      '',
      '## Needs human',
      '- Deploy to a physical device and confirm the camera works.',
      '- Run on a machine with a GPU.',
      '',
      '## Open questions',
      '- Should the model be cached between runs?',
      '- What timeout is acceptable?',
    ].join('\n');

    const result = parseOutstandingSections(raw);
    expect(result.needsHuman).toEqual([
      { text: 'Deploy to a physical device and confirm the camera works.', recommendation: null },
      { text: 'Run on a machine with a GPU.', recommendation: null },
    ]);
    expect(result.openQuestions).toEqual([
      { text: 'Should the model be cached between runs?', recommendation: null },
      { text: 'What timeout is acceptable?', recommendation: null },
    ]);
  });

  it('attaches Recommendation sub-bullets to the item they follow', () => {
    const raw = [
      '## Needs human',
      '- Provision the Postgres VPS in the UK region.',
      '  - Recommendation: use the IONOS Coventry VPS with TLS + UFW.',
      '- Sign the release.',
      '',
      '## Open questions',
      '- Should kits cache in Redis?',
      '  - Recommendation: yes, with a TTL fallback.',
    ].join('\n');
    const result = parseOutstandingSections(raw);
    expect(result.needsHuman).toEqual([
      { text: 'Provision the Postgres VPS in the UK region.', recommendation: 'use the IONOS Coventry VPS with TLS + UFW.' },
      { text: 'Sign the release.', recommendation: null },
    ]);
    expect(result.openQuestions).toEqual([
      { text: 'Should kits cache in Redis?', recommendation: 'yes, with a TTL fallback.' },
    ]);
  });

  it('ignores a Recommendation bullet with no preceding item in the section', () => {
    const raw = '## Needs human\n- Recommendation: orphaned, nothing to attach to';
    const result = parseOutstandingSections(raw);
    expect(result.needsHuman).toEqual([]);
  });

  it('does not swallow an item that merely starts with the word recommendation (no colon)', () => {
    const raw = '## Needs human\n- Recommendation from legal is required before launch';
    const result = parseOutstandingSections(raw);
    expect(result.needsHuman).toEqual([
      { text: 'Recommendation from legal is required before launch', recommendation: null },
    ]);
  });

  it('treats placeholder bullets as empty sections', () => {
    const raw = '## Needs human\n- (none)\n\n## Open questions\n- n/a';
    const result = parseOutstandingSections(raw);
    expect(result.needsHuman).toEqual([]);
    expect(result.openQuestions).toEqual([]);
  });

  it('recognises heading synonyms and strips checkboxes + emphasis', () => {
    const raw = [
      '### Requires human review',
      '- [ ] **Sign the release** with the prod key',
      '## Unresolved questions',
      '1. Is `feature-x` in scope?',
    ].join('\n');
    const result = parseOutstandingSections(raw);
    expect(result.needsHuman).toEqual([{ text: 'Sign the release with the prod key', recommendation: null }]);
    expect(result.openQuestions).toEqual([{ text: 'Is feature-x in scope?', recommendation: null }]);
  });

  it('ignores bullets outside of recognised sections', () => {
    const raw = '## Summary\n- not an outstanding item\n## Needs human\n- a real one';
    const result = parseOutstandingSections(raw);
    expect(result.needsHuman).toEqual([{ text: 'a real one', recommendation: null }]);
    expect(result.openQuestions).toEqual([]);
  });

  it('returns empty sections for blank input', () => {
    expect(parseOutstandingSections('')).toEqual({ needsHuman: [], openQuestions: [], decisionsApplied: [], forInformation: [] });
    expect(parseOutstandingSections('   \n  ')).toEqual({ needsHuman: [], openQuestions: [], decisionsApplied: [], forInformation: [] });
  });
});

describe('isPlanLikeMarkdown — exported OUTSTANDING.md guard', () => {
  it('does not treat the consolidated OUTSTANDING.md digest as a plan doc', () => {
    // Regression: the export writes `- [ ]` checkboxes at the workspace root;
    // without the denylist entry a future loop would demand it be renamed.
    expect(isPlanLikeMarkdown('OUTSTANDING.md')).toBe(false);
    expect(isPlanLikeMarkdown('outstanding.md')).toBe(false);
  });

  it('still treats genuine plan files as plan-like', () => {
    expect(isPlanLikeMarkdown('feature-plan.md')).toBe(true);
  });
});

describe('outstandingHasHumanItems (delegates to parser)', () => {
  it('is true only when the needs-human section has a real item', () => {
    expect(outstandingHasHumanItems('## Needs human\n- real item')).toBe(true);
    expect(outstandingHasHumanItems('## Needs human\n- (none)')).toBe(false);
    expect(outstandingHasHumanItems('## Open questions\n- only a question')).toBe(false);
    expect(outstandingHasHumanItems('')).toBe(false);
  });
});

describe('outstandingHasHumanItems holds money written in words (LT-1322)', () => {
  it('cannot finish clean on an applied decision that commits money in words', () => {
    expect(outstandingHasHumanItems('## Decisions applied\n- Assume a paid hosting plan costing 10 pounds a month is acceptable.')).toBe(true);
    expect(outstandingHasHumanItems('## Decisions applied\n- Hosting choice\n  - Applied: Use the plan at five dollars a month.')).toBe(true);
    expect(outstandingHasHumanItems('## Decisions applied\n- Name the helper clearly.')).toBe(false);
    expect(outstandingHasHumanItems('## Decisions applied\n- Added overnight capacity at USD ten per day.')).toBe(true);
    expect(outstandingHasHumanItems('## Decisions applied\n- Added overnight capacity at AUD ten per day.')).toBe(true);
  });
});

describe('outstandingHasHumanItems and production source (LT-1377)', () => {
  it('lets a local change described as a production file finish, and still holds a production system', () => {
    expect(outstandingHasHumanItems('## Decisions applied\n- Fixed the example and no other production file changed.')).toBe(false);
    expect(outstandingHasHumanItems('## Decisions applied\n- Corrected the separator in `src/format.js`.\n  - Applied: the function now joins the two inputs with exactly one space, and no other production file changed.')).toBe(false);
    expect(outstandingHasHumanItems('## Decisions applied\n- Ran the migration on the production database.')).toBe(true);
  });
});
