import { describe, expect, it } from 'vitest';
import { RESUME_COMPOSER_COPY } from './tooltip-copy-resume-composer';

describe('RESUME_COMPOSER_COPY wording', () => {
  it('has no capital ON or OFF in any composer or header hover', () => {
    const offenders = Object.entries(RESUME_COMPOSER_COPY)
      .filter(([, entry]) => /\b(?:ON|OFF|FAST)\b/.test(`${entry.label} ${entry.meaning}`))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  it('says Fast costs more and is not on every model, in the composer and the header', () => {
    for (const key of ['composer.fastOn', 'composer.fastOff', 'header.fastOn', 'header.fastOff'] as const) {
      const text = RESUME_COMPOSER_COPY[key].meaning;
      expect(text, key).toContain('It can cost more and is not available on every model.');
      expect(text, key).not.toMatch(/priority tier|capability cost|Fast Mode/i);
    }
  });
});
