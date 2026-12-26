import { describe, expect, it } from 'vitest';
import { namesProtectedSecret } from './browser-credential-vault-fields';

describe('namesProtectedSecret', () => {
  it.each([
    'Account', 'Account Number', 'Account No', 'Acct number', 'Bank account no', 'Bank details', 'Bank PIN', 'Sort code', 'SortCode', 'IBAN', 'IBANNumber', 'BIC', 'SWIFT/BIC',
    'Card number', 'Card no', 'Card PIN', 'Card expiry', 'Cardholder name', 'Credit card', 'CVV', 'cvv2', 'Security code',
    'Tax ID', 'Tax reference', 'taxRef', 'UTR', 'PAYE reference', 'VAT registration number', 'VAT reg no', 'VATno', 'CPF',
    'Policy', 'Policy No', 'Policy ref', 'Insurance policy number',
    'Passport', 'Passport number', 'Driving licence number', "Driver's license", 'NINO', 'NI number', 'National Insurance', 'SSN', 'Social security', 'National ID', 'ID number', 'Identity card',
    'Unique Taxpayer Reference', 'Taxpayer ID', 'Acc No', 'Acc number', 'A/C No', 'Nat Ins No', 'VATIN', 'EIN', 'PAYEref', 'SWIFT code',
    '#accountNumber1', '#passport2', '#vat1', '#utr1', '#nino2', '#cvv1', 'Visa number', 'Residence permit number',
    'bankdetails', 'bankaccno', 'swiftcode', 'biccode', 'idnumber', 'ninumber', 'policyreference', 'payeref',
    '#bankAccount', '#bank-account-number', '#account_no', '#acctNo', '#accountnumber', '#sortCode', '#sortcode', '#cc-number', 'input[autocomplete="cc-number"]', '#card_num', '#cardnumber',
    '#passportNo', '#nino', '#vatRegNumber', '#taxRef', 'input[name="id_number"]', 'input[name=iban]',
  ])('refuses %s', (text) => { expect(namesProtectedSecret(text)).toBe(true); });

  it.each([
    'Portal recovery phrase', 'Security answer', 'Security question 2', 'Charity Number', 'Account ID', 'Account notes', 'Account recovery answer', 'Supplier reference', 'Company number',
    'First bicycle', 'Arabic name', 'Neutral phrase', 'Scorecard answer', 'Place of birth', 'Portal PIN', 'Discount number', 'Syntax hint', 'Private key phrase', 'Software licence key', 'Access number', 'Security question 2', 'Work email', 'Accent colour', 'Academic year', 'Swiftly answer', 'Valid number', 'Nation of birth',
    '#userIdentificationAnswer', 'input[id="number"]', 'input[name="answer"]', '#public-answer', 'form > div:nth-child(2) input',
  ])('allows %s', (text) => { expect(namesProtectedSecret(text)).toBe(false); });
});
