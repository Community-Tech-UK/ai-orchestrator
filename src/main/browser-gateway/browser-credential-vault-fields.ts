import type { CredentialPurpose } from './browser-credential-authorization-store';
import { CredentialVaultError, type GenericSecretKind } from './browser-credential-vault';

/**
 * Named Bitwarden custom fields: where generic (non-login) secrets live.
 * Nothing here logs, returns or throws a field's value except the matched field
 * itself, which only the vault's main-process fill path reads.
 */

export interface VaultCustomField {
  name?: string | null;
  value?: string | null;
  type?: number;
}

/**
 * Accepted normalized custom-field names per generic kind. Names are normalized
 * (lower-cased, non-alphanumerics stripped) before comparison so a Bitwarden
 * field labelled "Account Number", "account_number" or "accountNumber" all
 * resolve `bank_account_number`.
 */
const GENERIC_FIELD_ALIASES: Record<Exclude<GenericSecretKind, 'arbitrary_named_vault_field'>, string[]> = {
  bank_account_number: ['bankaccountnumber', 'accountnumber', 'account'],
  bank_sort_code: ['sortcode', 'sort'],
  iban: ['iban'],
  bic_swift: ['bicswift', 'swiftbic', 'bic', 'swift'],
  tax_identifier: ['taxidentifier', 'taxid', 'taxnumber', 'utr', 'vatnumber', 'vat'],
  policy_number: ['policynumber', 'policyno', 'policy'],
};

function normalizeFieldName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** The item's field for a fill: a named field by its exact name, any other kind by its accepted names. */
export function findCustomField(
  fields: readonly VaultCustomField[],
  kind: GenericSecretKind,
  fieldName: string | undefined,
): VaultCustomField | undefined {
  if (kind === 'arbitrary_named_vault_field') return requireNamedField(fields, fieldName);
  const aliases = GENERIC_FIELD_ALIASES[kind];
  return fields.find(
    (field) => typeof field.name === 'string' && aliases.includes(normalizeFieldName(field.name)),
  );
}

/**
 * The one filled-in field with exactly this name. A person approves the name, so
 * this runs when they are asked, when they approve and again at the fill: a field
 * renamed, removed or duplicated in between is refused, never swapped for a
 * similar one. No error quotes a value.
 */
export function requireNamedField(fields: readonly VaultCustomField[], fieldName: string | undefined): VaultCustomField {
  const matches = fieldName ? fields.filter((field) => field.name === fieldName) : [];
  if (matches.length > 1) {
    throw new CredentialVaultError('More than one field on the vault item has this name', 'custom_field_ambiguous');
  }
  const [field] = matches;
  if (!field || typeof field.value !== 'string' || field.value === '') {
    throw new CredentialVaultError('The vault item has no filled-in field with this name', 'custom_field_not_found');
  }
  return field;
}

export interface VaultLoginDetails {
  username?: string | null;
  password?: string | null;
  /** The authenticator secret, not a current code. */
  totp?: string | null;
}

/**
 * The saved login holds what these purposes will fill in. A site that signs in
 * with a code has no password to save, so one is needed only when `login` is
 * asked for without a code. An emailed code comes from the mailbox, so it needs
 * nothing here. With no purposes (a person linking a login directly), either a
 * username and password or an authenticator code will do. No error quotes a value.
 */
export function requireSignInDetails(login: VaultLoginDetails | undefined, purposes: readonly CredentialPurpose[] | undefined): void {
  if (purposes === undefined && login?.totp) return;
  const wanted = purposes ?? ['login'];
  if (wanted.includes('totp') && !login?.totp) {
    throw new CredentialVaultError('The saved login has no authenticator code set up', 'authenticator_code_not_set_up');
  }
  if (!wanted.includes('login')) return;
  const usesCode = wanted.includes('totp') || wanted.includes('email_code');
  if (!login?.username || (!usesCode && !login.password)) {
    throw new CredentialVaultError('The saved login has no username or no password', 'secret_field_empty');
  }
}

/** Words that mean bank, card, tax, policy or ID details wherever they appear as a whole word. */
const PROTECTED_WORD = new RegExp(`^(?:${[
  'bank(?:ing|acc.*|details?|name|no|number|pin|sort.*)?', 'iban.*', '(?:bic|swift)(?:bic|swift|code|no|number)?', 'sort', 'sortcode', 'routing',
  'cards?', 'card(?:holder|number|num|no|expiry|pin|cvv|cvc).*', '(?:credit|debit|bank)card.*', 'cc', 'cc(?:number|num|no|csc|exp)', 'cvv2?', 'cvc2?', 'csc',
  'tax', 'tax(?:id|identifier|number|no|ref|reference|code)', 'taxpayer.*', 'utr', 'vat', 'vat(?:id|in|no|num|number|reg).*', 'paye(?:ref|reference|no|number)?', 'tin', 'itin', 'ein', 'cpf', 'cnpj',
  'policy', 'policy(?:number|num|no|ref|reference)', 'insurance',
  'passports?', 'passport(?:number|num|no)', 'nino', 'ssn', '(?:ni|id)(?:number|num|no)', 'nationalid', 'nationalinsurance.*', 'socialsecurity.*', 'driv(?:ing|ers?)licen[cs]e.*',
  'acc(?:t|ount)?(?:number|num|no)',
].join('|')})$`);

/** The same details spelled over several words. */
const PROTECTED_PHRASE = new RegExp(`(?:^| )(?:${[
  '(?:acc(?:t|ount)?|a c) (?:number|num|no|nr)', 'security code', 'ni (?:number|num|no)', 'nat(?:ional)? ins', 'social security',
  'driv(?:ing|er|ers|er s) licen[cs]e', 'national id(?:entity)?', 'visa (?:number|num|no)', '(?:residen(?:ce|cy|t)|work) permit', '(?:id|identity|identification) (?:card|document|number|num|no)',
].join('|')})(?: |$)`);

/**
 * Whether a field name or selector reads as bank, card, tax, policy or ID
 * details. Nothing in Harness can allow an agent to fill those, so an agent
 * cannot ask for one as a "named field" either.
 */
export function namesProtectedSecret(text: string): boolean {
  if (/^(?:account|acct)$/.test(normalizeFieldName(text))) return true;
  // An attribute selector's own `id=` or `name=` says nothing about the box; its value does.
  const named = text.replace(/\[\s*[\w-]+\s*[~|^$*]?=/g, ' ');
  // "SortCode", "sort-code" and "sort_code" must all read the same as "sort code".
  const spaced = named.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2');
  return [named, spaced].some((form) => {
    // "accountNumber1" and "passport2" are the same details as without the number.
    const words = form.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((word) => word.replace(/(?<=\D)\d+$/, ''));
    return words.some((word) => PROTECTED_WORD.test(word)) || PROTECTED_PHRASE.test(words.join(' '));
  });
}
