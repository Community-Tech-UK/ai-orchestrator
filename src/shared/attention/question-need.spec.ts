import { describe, expect, it } from 'vitest';
import { classifyQuestionRisk, countsTowardNeedsYou, attentionLevelForLoopQuestion, loopQuestionNeed } from './question-need';
import type { LoopOutstandingItem } from '../types/loop-outstanding.types';

describe('question risk words', () => {
  it('counts only new unanswered actionable questions and decisions, with waiting risk precedence', () => {
    const item = { kind: 'decision-applied', status: 'open', firstSeenRound: 1, userResponse: null } as LoopOutstandingItem;
    expect(countsTowardNeedsYou(item)).toBe(true);
    expect(attentionLevelForLoopQuestion(item)).toBe('review');
    expect(loopQuestionNeed({ ...item, riskClass: 'money' })).toBe('answer');
    expect(attentionLevelForLoopQuestion({ ...item, riskClass: 'money' })).toBe('blocked');
    expect(countsTowardNeedsYou({ ...item, firstSeenRound: null })).toBe(false);
    expect(countsTowardNeedsYou({ ...item, userResponse: 'yes' })).toBe(false);
    expect(countsTowardNeedsYou({ ...item, kind: 'for-information' })).toBe(false);
  });
  const cases = {
    scope: ['This is out of scope', 'Descope the feature', 'Defer this task', 'Change the acceptance criteria', 'Install a dependency', 'Add a new migration'],
    money: ['Buy the subscription', 'Top up credits', 'Upgrade the Vercel plan to Pro', 'Use a paid API', 'Increase the budget cap', 'Spend £20'],
    deletion: ['Delete old database records', 'Remove that file', 'Purge the backups', 'Run rm -rf on it', 'git reset --hard', 'Rewrite history'],
    shared: ['Publish the release', 'Deploy to staging', 'Update DNS', 'Change global settings in ~/.codex', 'Send an email', 'Use another repository'],
  } as const;
  for (const [risk, texts] of Object.entries(cases)) {
    it.each(texts)('flags %s', (text) => expect(classifyQuestionRisk(text)).toBe(risk));
  }
  it.each([
    'Assume a paid hosting plan costing 10 pounds a month is acceptable.',
    'I will pay £10 a month for the hosting plan',
    'Costs 10 GBP a month', 'GBP 10 a month', 'It is 25 dollars per seat', 'Budget of 1,200 euros',
    'About five quid a month', 'Roughly twenty pounds', 'Hundreds of pounds a year', 'Upgrade costs 2.50 dollars',
    'Subscribe to a paid hosting tier', 'It would cost a few quid', 'Spend 50 pence', 'One pound a month', 'Charge 3k dollars',
    'Added overnight capacity for ten US dollars per day.', 'It costs 5 Canadian dollars', 'Roughly a US dollar a day',
    'Added overnight capacity for ten USD per day.', 'About twenty GBP a month', 'A few hundred EUR',
    'Added overnight capacity at USD ten per day.', 'GBP twenty a month', 'EUR fifty a year',
    'Added overnight capacity at AUD ten per day.', 'Costs 40 CAD a month', 'NZD 15 a seat', 'About CHF twenty a month',
    'Roughly 3000 JPY a month', 'INR 500 per seat', 'Spend ¥2000', 'Costs ₹300 a month', 'About ten Swiss francs a month',
    'Roughly 2000 yen', 'Five hundred rupees a month', 'Twenty euro a day',
  ])('flags amounts written in words as money: %s', (text) => expect(classifyQuestionRisk(text)).toBe('money'));
  it('checks the recommendation field as well as the text', () => {
    expect(classifyQuestionRisk('Pick a hosting option', 'Use the plan at 10 pounds a month')).toBe('money');
  });
  it.each([
    'Show a pound sign before the number', 'Press the pound key', 'One pound-for-pound comparison',
    'Wait 10 seconds', 'Run 5 tests', 'Store 10 percent of items', 'Add 100 rows to the fixture', 'The paid-in-full flag is unused',
    'Keep a couple of items', 'Use a few helpers', 'Print 10 pages',
    'Try 3 times before giving up', 'Run all 5 checks',
  ])('does not mistake ordinary wording for money: %s', (text) => expect(classifyQuestionRisk(text)).toBeNull());
  it.each([
    'Reuse the existing helper', 'Rearrange the tests', 'Name the variable clearly',
    'Right-align the cost column', 'Use a cheaper algorithm', 'Format the usage count',
    'Delete a helper this run added', 'Remove an unused import', 'Remove this duplicate assertion',
    'Use a label that says Server', 'Edit a local config file inside this workspace', 'Rename this component',
  ])('keeps ordinary implementation choices low risk: %s', (text) => expect(classifyQuestionRisk(text)).toBeNull());
  it.each([
    'Fixed the example and no other production file changed.', 'Kept the production code as it was',
    'Only test files changed, no production files', 'The production-code path now joins with one space',
    'No production changes this round', 'Two production modules were tidied',
  ])('keeps local source described as production code low risk (LT-1377): %s', (text) => expect(classifyQuestionRisk(text)).toBeNull());
  it.each([
    'Deploy the fix to production', 'Run the migration on the production database', 'Restart the production server',
    'Point it at the production environment', 'This changes production', 'Use production credentials',
  ])('still holds wording about a production system (LT-1377): %s', (text) => expect(classifyQuestionRisk(text)).toBe('shared'));
});
