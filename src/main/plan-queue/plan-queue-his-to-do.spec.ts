import { describe, expect, it } from 'vitest';
import { hisToDo, saysHeDidIt } from './plan-queue-his-to-do';

const SIGN_IN = 'Sign in to the shared test account';
const PAY = 'Pay for the Pro plan';

describe('what only James can do himself', () => {
  it.each([
    SIGN_IN, PAY, 'Approve the use of James\'s credit card', 'Approve use of the company card', 'Approve extra usage on the Claude account',
    'Approve upgrading to the Pro plan', 'Say when you have signed in to the shared account', 'Say once you\'ve logged in', 'Enter the code sent to your phone',
    'Sign a Copilot account in on the machine that runs the probe', 'Sign Copilot in on the computer that runs the dev-app copy', 'Sign a development copy in to the Linear connector with James\'s account',
    'James signs a browser that a test copy can use in to his personal account', 'Know the test account\'s address and have a secure way to sign the worker\'s test browser in to it', 'Install it on the test Mac and sign it in with an account James allows',
    'Log Codex in on the Windows PC', 'Sign Linear into an isolated copy', 'James grants Linear consent for one disposable copy', 'Add credit to the OpenRouter account', 'Enter the shared account\'s credentials',
    'Approve the Touch ID prompt', 'Say whether to renew the licence', 'Approve spending £5',
  ])('is not a question his words alone can settle: %s', (question) => { expect(hisToDo(question)).toBe(true); });

  it.each([
    'Say which colour the button should be', 'Say what the payment page should be called', 'Which account name should the sign-in page show', 'Approve using the shared test tablet for this check',
    'Approve upgrading Angular', 'James approves spending about 2.5 million input tokens of his Antigravity allowance on one test copy', 'James approves running the full suite in order to finish the check',
    'James either accepts the 13 November pass, or approves switching off "Lock shared tabs after a credential fill" for a short retest',
    'May the checker tick the \'every account here is one I personally pay for\' confirmation on your behalf, in throwaway copies only', 'Say which sort order the list should use', 'Log the result in the register',
    'Sign off the change in the register', 'Run the signed app in the test build', 'Choose: let the signed-in check stand for the other one, or close it',
  ])('is one he can simply answer: %s', (question) => { expect(hisToDo(question)).toBe(false); });
});

describe('his words that he has done it', () => {
  it.each([
    [SIGN_IN, 'I\'ve signed in, please carry on'], [SIGN_IN, 'I signed in and you can continue.'], [SIGN_IN, 'Ive signed in'], [SIGN_IN, 'I\u2019ve just signed in'], [SIGN_IN, 'Yes, I\'m signed in now.'],
    [SIGN_IN, 'Signed in.'], [SIGN_IN, 'Done.'], [SIGN_IN, 'Yes, all done now.'], [SIGN_IN, 'It\'s done, carry on.'], [SIGN_IN, 'I\'ve logged back in so you won\'t have to sign in again.'], [SIGN_IN, 'I have already typed the code in.'],
    [PAY, 'I\'ve renewed it, you can carry on'], [PAY, 'I\'ve paid it.'], [PAY, 'Paid it, carry on'], [PAY, 'It\'s all paid now'], [PAY, 'That\'s done.'], [PAY, 'I\'ve bought the plan, so you don\'t need to pay.'],
    [PAY, 'I\'ve made the payment'], [PAY, 'The payment is done, carry on.'], [PAY, 'Payment made.'], [PAY, 'I\'ve paid, the payment has gone through'], [PAY, 'Did it.'], [PAY, 'I did it on my phone this morning'],
    [SIGN_IN, 'It\'s signed in'], [SIGN_IN, 'I\'ve signed Claude in, carry on'], [SIGN_IN, 'I\'ve signed it in'], [SIGN_IN, 'I\'ve logged Codex in on the PC'], [SIGN_IN, 'I signed the shared account in to it.'],
    ['Verify your identity with Apple', 'I\'ve verified it'], ['Check it on a real iPad', 'It works on the iPad'], ['Plug the test phone in', 'It\'s plugged in'], ['Let the tablet use the shared account', 'I\'ve signed in on it'], [SIGN_IN, 'I\'ve done the sign-in, finish the job please'],
    ['Approve the Touch ID prompt', 'I\'ve approved it'], ['Approve the Touch ID prompt', 'I\'ve approved the Touch ID prompt'],
    ['Check it on a real iPad', 'I\'ve tested it on the iPad and it works'], ['Plug the test phone in', 'I\'ve plugged the phone in'],
  ])('to "%s" are taken: %s', (question, words) => { expect(saysHeDidIt(words, question)).toBe(true); });

  it.each([
    [PAY, 'Get it all done.'], [PAY, 'Yes, get it all sorted.'], [PAY, 'Yes, just get it all paid.'], [PAY, 'I\'m finished here, go ahead and pay it.'], [PAY, 'Done, go ahead and pay it.'], [PAY, 'I\'ve finished, get it paid.'],
    [PAY, 'I\'ve done that now pay it'], [PAY, 'I\'ve approved it'], [PAY, 'I\'ve checked the price and it\'s fine'], [PAY, 'I\'ve signed in'], [PAY, 'Paid plan is fine.'], [PAY, 'I\'ve approved it, use the company card.'],
    ['Approve use of the company card', 'I\'ve approved it'], [PAY, 'I\'ve nearly paid it'], [PAY, 'I will have paid it tomorrow'],
    [PAY, 'I\'ve sorted the account, please make the payment'], [PAY, 'I\'ve sorted the account, you make the payment'], [PAY, 'I\'ve done that bit, go ahead with the payment'], [PAY, 'I\'ve done the form, put it on my card'],
    [PAY, 'That\'s done, now do the payment'], [PAY, 'I\'ve done the form'], [SIGN_IN, 'I\'ve done the setup, use my password'], [SIGN_IN, 'I\'ve done that bit'], [SIGN_IN, 'All done, use my password'],
    [PAY, 'I\'ve done the sign-in, you do the rest'], [SIGN_IN, 'I\'ve checked, it\'s the shared one'], [SIGN_IN, 'I\'ve paid it'],
    ['Approve signing in with my password', 'Accepted.'], [SIGN_IN, 'Accepted.'], [SIGN_IN, 'I\'ve accepted that, go ahead'], [SIGN_IN, 'Verified, go ahead'], [SIGN_IN, 'I\'ve logged it in Linear'], [SIGN_IN, 'I\'ve signed off on it'],
    [PAY, 'I paid for the last one, you can do this one'], [PAY, 'ok done, get Pro'],
    [SIGN_IN, 'Yes.'], [SIGN_IN, 'Yes, go ahead and sign in.'], [SIGN_IN, 'I haven\'t signed in'], [SIGN_IN, 'I have not signed in yet'], [SIGN_IN, 'Once I\'ve signed in, carry on'], [SIGN_IN, 'Tell me when that\'s done'],
    [SIGN_IN, 'Have I signed in?'], [SIGN_IN, 'I\'ve signed in, right?'], [SIGN_IN, 'Approve it'], [SIGN_IN, 'I\'ve approved it'], [SIGN_IN, 'Just get it done'], [SIGN_IN, 'If that\'s done, carry on'],
    ['Approve signing in with my password', 'I\'ve approved it'],
  ])('to "%s" are not taken: %s', (question, words) => { expect(saysHeDidIt(words, question)).toBe(false); });
});
