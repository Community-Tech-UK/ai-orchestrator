/**
 * Standing, human-granted authorizations for agent credential use.
 *
 * The credential hard-stop (classifier) stays intact for arbitrary typed values
 * and for the user's personal accounts. `browser.fill_credential` is the only
 * primitive allowed to bypass it, and only when a live authorization from this
 * store covers (profileId, live origin, purpose).
 *
 * `browser.fill_secret` is checked the same way, for the `secret_fill` purpose.
 *
 * Authorizations are created through the approval dialog or, since 2026-08-29
 * and on the operator's explicit instruction, the privileged `aio-mcp
 * browser-credentials` CLI. Still never through an MCP tool. There is a third
 * writer, `browser-autonomy-config.ts`, which applies the operator's own
 * bootstrap file at app start and in practice mints most real grants.
 *
 * All three apply the origin rules in `browser-credential-origin.ts` and
 * resolve the scope. The expiry cap below is enforced on the two interactive
 * doors; the bootstrap file sets its own lifetime in days and is the
 * operator's own artefact.
 *
 * Scope: agent-owned managed profiles, keyed by the managed profileId. The same
 * record ALSO gates autonomous login on the user's SHARED existing Chrome tabs
 * when the operator opts in (the `browserAllowSharedTabCredentialFill` setting).
 * A shared tab's own profileId is ephemeral (`existing-tab:...:<window>:<tab>`),
 * so for that path the caller keys the check by the tab's NODE scope instead —
 * the remote nodeId, or `'local'` for the coordinator's own Chrome — exactly
 * as shared-tab GRANTS are scoped (see browser-grant-scope.ts). That keeps the
 * consent genuinely standing: one authorization per node, not per tab.
 *
 * This is the standing-consent record; runtime secret resolution + origin/
 * folder jailing live in browser-credential-vault.ts. Both must pass.
 */

import type { SecretFieldKind } from './browser-credential-vault';

export type CredentialPurpose = 'login' | 'register' | 'totp' | 'email_code' | 'secret_fill';

export interface CredentialAuthorizationOrigin {
  scheme: 'https' | 'http';
  /** Host pattern, e.g. 'portal.example.gov.uk' or '*.example.gov.uk'. */
  hostPattern: string;
  includeSubdomains: boolean;
}

export interface CredentialAuthorization {
  id: string;
  profileId: string;
  allowedOrigins: CredentialAuthorizationOrigin[];
  purposes: CredentialPurpose[];
  /**
   * For `secret_fill`: the semantic secret types this authorization permits
   * (bank_account_number, iban, tax_identifier, …). REQUIRED for a secret_fill
   * grant — a purpose match with no permitted type is refused. Ignored for
   * login/register/totp/email_code.
   */
  allowedSecretTypes?: SecretFieldKind[];
  /**
   * Optional selector allowlist. When present and non-empty, a fill is permitted
   * only into one of these selectors — binds the grant to specific controls.
   */
  allowedSelectors?: string[];
  /**
   * For `secret_fill` of an `arbitrary_named_vault_field`: the exact vault field
   * names this authorization permits. When present, even empty, any other name is
   * refused. Absent keeps an operator's own type-wide permission.
   */
  allowedFieldNames?: string[];
  /**
   * For `email_code`: sender domains that may carry this origin's one-time codes
   * even though they are unrelated to it. Needed because many services send
   * codes from a shared platform — a GOV.UK service on `*.gov.uk` has Notify
   * send from `notifications.service.gov.uk`, a different registrable domain, so
   * the default origin-relation rule refuses it. Declaring the sender here is a
   * human act, per origin; it is never inferred from the page or the mail.
   */
  allowedSenderDomains?: string[];
  /** Bitwarden folder this authorization is scoped to (e.g. 'AIO-Agent'). */
  vaultFolder: string;
  /** Trusted logical session identity. Omitted only for standing consent. */
  taskScope?: string;
  /** Exact approved Bitwarden item. Absence retains legacy folder-wide consent. */
  vaultItemRef?: string;
  /** Stable computer identity, including managed profiles that can be moved. */
  computerId?: string;
  createdAt: number;
  /** Weeks/months out — long-lived standing consent, not a 30-min grant. */
  expiresAt: number;
  revokedAt?: number;
  note?: string;
}

export interface CredentialAuthorizationRecordStore {
  insert(auth: CredentialAuthorization): void;
  /**
   * Write `auth`, replacing any row already under that id.
   *
   * The autonomy-config bootstrap derives its id from a content hash, so an
   * expired or revoked grant keeps the same id forever and `insert` hits the
   * primary key. "Re-creates an authorization whose prior copy is expired or
   * revoked" is the documented behaviour and could never actually run.
   */
  replace(auth: CredentialAuthorization): void;
  get(id: string): CredentialAuthorization | undefined;
  list(filter?: { profileId?: string; includeRevoked?: boolean }): CredentialAuthorization[];
  markRevoked(id: string, revokedAt: number): void;
}

export class InMemoryCredentialAuthorizationStore
  implements CredentialAuthorizationRecordStore
{
  private readonly map = new Map<string, CredentialAuthorization>();

  insert(auth: CredentialAuthorization): void {
    this.map.set(auth.id, auth);
  }
  replace(auth: CredentialAuthorization): void {
    this.map.set(auth.id, auth);
  }
  get(id: string): CredentialAuthorization | undefined {
    return this.map.get(id);
  }
  list(filter?: { profileId?: string; includeRevoked?: boolean }): CredentialAuthorization[] {
    return [...this.map.values()].filter((auth) => {
      if (filter?.profileId && auth.profileId !== filter.profileId) {
        return false;
      }
      if (!filter?.includeRevoked && auth.revokedAt) {
        return false;
      }
      return true;
    });
  }
  markRevoked(id: string, revokedAt: number): void {
    const existing = this.map.get(id);
    if (existing) {
      this.map.set(id, { ...existing, revokedAt });
    }
  }
}

export interface AuthorizationCheck {
  profileId: string;
  origin: string;
  purpose: CredentialPurpose;
  taskScope?: string;
  vaultItemRef?: string;
  computerId?: string;
  /** Required for a `secret_fill` check: the semantic secret type being filled. */
  secretType?: SecretFieldKind;
  /** The target selector, checked against an authorization's selector allowlist. */
  selector?: string;
  /** The vault field being filled, checked against an authorization's field-name list. */
  fieldName?: string;
  now?: number;
}

export interface AuthorizationDecision {
  authorized: boolean;
  authorizationId?: string;
  /** Sender domains the matched authorization permits for `email_code`. */
  allowedSenderDomains?: string[];
  reason?:
    | 'no_authorization_for_profile'
    | 'origin_not_authorized'
    | 'purpose_not_authorized'
    | 'secret_type_not_authorized'
    | 'selector_not_authorized'
    | 'field_name_not_authorized'
    | 'task_scope_not_authorized'
    | 'vault_item_not_authorized'
    | 'computer_not_authorized'
    | 'authorization_expired'
    | 'authorization_revoked';
}

export class CredentialAuthorizationService {
  constructor(
    private readonly store: CredentialAuthorizationRecordStore,
    private readonly now: () => number = () => Date.now(),
  ) {}

  create(input: Omit<CredentialAuthorization, 'id' | 'createdAt'>, id: string): CredentialAuthorization {
    const auth: CredentialAuthorization = { ...input, id, createdAt: this.now() };
    this.store.insert(auth);
    return auth;
  }

  /**
   * Create, replacing a stale row already under this id. Only for callers whose
   * id is derived rather than generated, i.e. the autonomy-config bootstrap.
   * Clears `revokedAt`, so it must never be reachable from an agent-callable
   * door: re-minting a grant the operator revoked is their decision to make in
   * their own config file, not one an agent can trigger.
   */
  recreate(
    input: Omit<CredentialAuthorization, 'id' | 'createdAt'>,
    id: string,
  ): CredentialAuthorization {
    // Keep the original creation time. Overwriting it on every renewal erases
    // when the operator first granted this, which is the one field that says
    // how long the access has existed.
    const createdAt = this.store.get(id)?.createdAt ?? this.now();
    const auth: CredentialAuthorization = { ...input, id, createdAt };
    this.store.replace(auth);
    return auth;
  }

  /** Look up by id INCLUDING revoked and expired rows. */
  find(id: string): CredentialAuthorization | undefined {
    return this.store.get(id);
  }

  revoke(id: string): void {
    this.store.markRevoked(id, this.now());
  }

  list(profileId?: string): CredentialAuthorization[] {
    return this.store.list(profileId ? { profileId } : undefined);
  }

  /** Does a live, unrevoked authorization cover this profile+origin+purpose? */
  check(input: AuthorizationCheck): AuthorizationDecision {
    const now = input.now ?? this.now();
    const candidates = this.store.list({ profileId: input.profileId, includeRevoked: true });
    if (candidates.length === 0) {
      return { authorized: false, reason: 'no_authorization_for_profile' };
    }

    let sawOrigin = false;
    let sawPurpose = false;
    let sawSecretType = false;
    let sawSelector = false;
    let sawFieldName = false;
    let sawRevokedMatch = false;
    let sawTaskScope = false;
    let sawVaultItem = false;
    let sawComputer = false;
    const matches: CredentialAuthorization[] = [];
    for (const auth of candidates) {
      const taskScopeOk = auth.taskScope === undefined || (auth.taskScope !== '' && auth.taskScope === input.taskScope);
      const vaultItemOk = auth.vaultItemRef === undefined || (auth.vaultItemRef !== '' && auth.vaultItemRef === input.vaultItemRef);
      const computerOk = auth.computerId === undefined || (auth.computerId !== '' && auth.computerId === input.computerId);
      if (auth.revokedAt) {
        // Remember whether a REVOKED grant would otherwise have covered this, so
        // the refusal can say "revoked" instead of "origin not authorized".
        if (taskScopeOk && vaultItemOk && computerOk && auth.purposes.includes(input.purpose) && auth.allowedOrigins.some((o) => originMatches(o, input.origin))) {
          sawRevokedMatch = true;
        }
        continue;
      }
      const originOk = auth.allowedOrigins.some((o) => originMatches(o, input.origin));
      if (originOk) {
        sawOrigin = true;
      }
      const purposeOk = auth.purposes.includes(input.purpose);
      if (purposeOk) {
        sawPurpose = true;
      }
      // secret_fill additionally binds to the semantic secret type: a purpose
      // match with no permitted type (or the wrong type) is refused, so a
      // 'bank_account_number' grant can never fill an 'iban' field.
      const secretTypeOk =
        input.purpose !== 'secret_fill' ||
        (input.secretType !== undefined && (auth.allowedSecretTypes?.includes(input.secretType) ?? false));
      // Optional selector allowlist: when set, the fill must target one of them.
      const selectorOk =
        !auth.allowedSelectors ||
        auth.allowedSelectors.length === 0 ||
        (input.selector !== undefined && auth.allowedSelectors.includes(input.selector));
      const fieldNameOk =
        !auth.allowedFieldNames ||
        (input.fieldName !== undefined && auth.allowedFieldNames.includes(input.fieldName));
      // Track the *most specific* failure only over candidates that already match
      // origin+purpose (so an unrelated auth can't mask a real secret-type/selector
      // rejection in the reported reason). The authorize/deny decision itself is
      // unaffected — that requires ALL gates on ONE candidate below.
      if (originOk && purposeOk && secretTypeOk) {
        sawSecretType = true;
      }
      if (originOk && purposeOk && secretTypeOk && selectorOk) {
        sawSelector = true;
      }
      if (originOk && purposeOk && secretTypeOk && selectorOk && fieldNameOk) {
        sawFieldName = true;
      }
      if (originOk && purposeOk && secretTypeOk && selectorOk && fieldNameOk && taskScopeOk) {
        sawTaskScope = true;
      }
      if (originOk && purposeOk && secretTypeOk && selectorOk && fieldNameOk && taskScopeOk && vaultItemOk) {
        sawVaultItem = true;
      }
      if (originOk && purposeOk && secretTypeOk && selectorOk && fieldNameOk && taskScopeOk && vaultItemOk && computerOk) {
        sawComputer = true;
      }
      if (!originOk || !purposeOk || !secretTypeOk || !selectorOk || !fieldNameOk || !taskScopeOk || !vaultItemOk || !computerOk) {
        continue;
      }
      if (auth.expiresAt <= now) {
        continue; // an expired-but-otherwise-matching auth is reported below
      }
      matches.push(auth);
    }

    if (matches.length > 0) {
      // Every live match was granted by a human for this exact use, so their
      // declared senders combine. Otherwise an older grant without senders,
      // listed first, would hide a newer one that names the real sender.
      const senders = [...new Set(matches.flatMap((auth) => auth.allowedSenderDomains ?? []))];
      return {
        authorized: true,
        authorizationId: matches[0].id,
        ...(senders.length > 0 ? { allowedSenderDomains: senders } : {}),
      };
    }

    // Nothing fully matched — report the most specific failure reason.
    if (!sawOrigin) {
      // A revoked grant covering this origin is a more useful answer than
      // "origin not authorized", which sends the operator looking for a missing
      // grant rather than a deliberately withdrawn one. `authorization_revoked`
      // was declared but unreachable before this.
      return {
        authorized: false,
        reason: sawRevokedMatch ? 'authorization_revoked' : 'origin_not_authorized',
      };
    }
    if (!sawPurpose) {
      return { authorized: false, reason: 'purpose_not_authorized' };
    }
    if (input.purpose === 'secret_fill' && !sawSecretType) {
      return { authorized: false, reason: 'secret_type_not_authorized' };
    }
    if (!sawSelector) {
      return { authorized: false, reason: 'selector_not_authorized' };
    }
    if (!sawFieldName) {
      return { authorized: false, reason: 'field_name_not_authorized' };
    }
    if (!sawTaskScope) {
      return { authorized: false, reason: 'task_scope_not_authorized' };
    }
    if (!sawVaultItem) {
      return { authorized: false, reason: 'vault_item_not_authorized' };
    }
    if (!sawComputer) {
      return { authorized: false, reason: 'computer_not_authorized' };
    }
    return { authorized: false, reason: 'authorization_expired' };
  }
}

function originMatches(pattern: CredentialAuthorizationOrigin, origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  const scheme = url.protocol.replace(/:$/, '');
  if (scheme !== pattern.scheme) {
    return false;
  }
  const host = url.host.toLowerCase();
  const wanted = pattern.hostPattern.toLowerCase().replace(/^\*\./, '');
  if (host === wanted) {
    return true;
  }
  if (pattern.includeSubdomains || pattern.hostPattern.startsWith('*.')) {
    return host.endsWith(`.${wanted}`);
  }
  return false;
}

/**
 * Standing consent is long-lived but not unbounded: cap at 1 year out.
 *
 * Lives here rather than in a single caller because there are now TWO doors
 * onto authorization creation: the renderer IPC handler
 * (`browser-unattended-handlers.ts`) and the privileged `aio-mcp
 * browser-credentials authorize` CLI. A duplicated bound would silently drift
 * and leave one door able to mint a grant the other refuses.
 */
export const MAX_AUTHORIZATION_LIFETIME_MS = 365 * 24 * 60 * 60 * 1000;

/** Throws unless `expiresAt` is in the future and inside the lifetime cap. */
export function assertAuthorizationExpiry(expiresAt: number, now: number): void {
  if (expiresAt <= now) {
    throw new Error('Authorization expiry must be in the future');
  }
  if (expiresAt > now + MAX_AUTHORIZATION_LIFETIME_MS) {
    throw new Error('Authorization expiry cannot be more than 1 year out');
  }
}
