import { describe, expect, it } from 'vitest';
import { folderIsListed, keepGoingPlan } from './keep-going-plan';

describe('keepGoingPlan', () => {
  it.each([
    'keep going',
    'Keep going on this plan.',
    'please continue with the plan',
    'Carry on!',
    'go on with the live test please',
  ])('accepts %j for a plan file', (text) => {
    expect(keepGoingPlan(text, ['a_plan.md'])).toEqual({ name: 'a_plan.md', kind: 'plans' });
  });

  it('treats a live-check file as the livetests kind, whatever its case', () => {
    expect(keepGoingPlan('keep going', ['b_livetest.md'])).toEqual({ name: 'b_livetest.md', kind: 'livetests' });
    expect(keepGoingPlan('keep going', ['B_PLAN.MD'])).toEqual({ name: 'B_PLAN.MD', kind: 'plans' });
  });

  it('refuses two files, a file not named as a plan, and no files', () => {
    expect(keepGoingPlan('keep going', ['a_plan.md', 'b_plan.md'])).toBeNull();
    expect(keepGoingPlan('keep going', ['notes.md'])).toBeNull();
    expect(keepGoingPlan('keep going', [])).toBeNull();
  });

  it('refuses other words and an empty message', () => {
    expect(keepGoingPlan('keep going and also fix the tests', ['a_plan.md'])).toBeNull();
    expect(keepGoingPlan('', ['a_plan.md'])).toBeNull();
    expect(keepGoingPlan('   ', ['a_plan.md'])).toBeNull();
  });
});

describe('folderIsListed', () => {
  it('matches a saved folder written with a trailing slash', () => {
    expect(folderIsListed('/work/app', ['/work/app/'], [])).toBe(true);
  });

  it('matches a folder linked to Linear', () => {
    expect(folderIsListed('/work/app', [], ['/work/app'])).toBe(true);
  });

  it('rejects a folder on neither list', () => {
    expect(folderIsListed('/work/other', ['/work/app'], ['/work/linked'])).toBe(false);
  });
});
