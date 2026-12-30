import { describe, expect, it } from 'vitest';
import { ACCOUNT_RESEND_FAILED, ACCOUNT_RULES_REFUSED_PREFIX, MISSED_WHILE_OFFLINE, automationRunLabel, isProviderLimitRunError, presentAutomationFailure } from './automation-failure-copy';
import { renderUserMessage } from './user-message';

describe('automation failure copy', () => {
  it.each([
    'Instance entered error', 'Instance entered failed', 'Instance entered terminated', 'Instance entered cancelled', 'Instance entered superseded',
    'Automation requires unattended permission approval', 'Automation requires unattended user input', 'Automation instance was removed',
    'App restarted before automation run completed', ACCOUNT_RESEND_FAILED,
  ])('explains the stored error %s with an action and preserved detail', raw => {
    const copy = presentAutomationFailure(raw);
    expect(copy.next).toBeTruthy();
    expect(copy.detail).toBe(raw);
    expect(renderUserMessage(copy)).not.toMatch(/Instance entered|unattended|superseded/);
  });
  it.each([
    ['Interrupted by an app restart', /Harness restarted/],
    ['Stopped: token cap', /more AI than its limit/],
    ['Stopped after 20 minutes', /reached its 20-minute limit/],
    ['Previous automation run is still active', /previous run was still going/],
    ['Automation run was missed while the app was unavailable', /not running at the scheduled time/],
    [MISSED_WHILE_OFFLINE, /computer running Harness was asleep or offline/],
    ['Automation run was skipped by missed-run policy', /set to skip missed runs/],
    ['The check could not run, so this run stopped.', /check this job makes first/],
    ['Checked at 14:05: nothing changed, so the AI was not started.', /nothing changed/],
    ['Checked at 14:05: no new email, so the AI was not started.', /no new email/],
    ['Email start refused: The email rule that started this job was edited before it began.', /^The email rule that started this job was edited/],
    ['Instance exited with signal SIGKILL', /closed unexpectedly/],
  ])('explains %s in plain words', (raw, words) => {
    expect(presentAutomationFailure(raw)).toMatchObject({ text: expect.stringMatching(words), detail: raw });
  });
  it('shows the account rules sentence as the run error, with the stored text kept in detail', () => {
    const sentence = 'No enabled Claude account is left for this session outside your never-use list. Remove one from that list on the Plan Queue page, or enable an account.';
    const copy = presentAutomationFailure(`${ACCOUNT_RULES_REFUSED_PREFIX}${sentence}`);
    expect(copy).toEqual({ text: sentence, detail: `${ACCOUNT_RULES_REFUSED_PREFIX}${sentence}` });
    expect(renderUserMessage(copy)).toBe(sentence);
  });
  it('explains a usage-limit stop and when a repeating job runs again, keeping the provider notice in detail', () => {
    const raw = "provider_limit: You've hit your 5-hour limit · resets 11pm (Europe/Athens)";
    const copy = presentAutomationFailure(raw);
    expect(copy.detail).toBe(raw);
    expect(renderUserMessage(copy)).toBe('The AI account reached its usage limit and no other account took over, so this run stopped. '
      + 'A repeating job runs again at its next scheduled time.');
    expect(automationRunLabel({ status: 'failed', error: raw })).toBe('Stopped at the usage limit');
    expect(isProviderLimitRunError(raw)).toBe(true);
    expect(isProviderLimitRunError('Stopped after 20 minutes')).toBe(false);
    expect(isProviderLimitRunError(null)).toBe(false);
  });
  it('keeps unknown diagnostics only in detail', () => {
    const copy = presentAutomationFailure('Unknown provider diagnostic');
    expect(copy).toEqual({ text: 'Something went wrong.', detail: 'Unknown provider diagnostic' });
    expect(renderUserMessage(copy)).toBe('Something went wrong.');
  });
  it('uses plain words for every run status', () => {
    expect(['pending', 'running', 'failed', 'succeeded', 'skipped', 'cancelled'].map(status => automationRunLabel({ status: status as Parameters<typeof automationRunLabel>[0]['status'], error: null })))
      .toEqual(['Waiting', 'Running', 'Failed', 'Ran', 'Skipped', 'Cancelled']);
  });
});
