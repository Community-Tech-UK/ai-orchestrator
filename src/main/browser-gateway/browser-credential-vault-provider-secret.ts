import { organizationPlacement, type VaultOrganization } from './browser-credential-vault-organization';

/**
 * Provider secrets (a long-lived Claude token today) kept in the same Bitwarden vault as the browser logins, but apart
 * from them: each is a login item named by the caller, in the jailed agent folder and the Community Tech organisation
 * and collection, and with no origin binding. `getSecretForFill` refuses an item with no binding, so a token stored
 * here can never be typed into a web page by the browser fill path.
 *
 * Only the main-process code that owns a provider's sign-in reads one back; no tool result, log or error carries it.
 * Failures carry fixed codes, never a body, because a failed `bw` command can echo the item it was given.
 */

/** What a provider secret item holds besides the secret: short plain fields such as a mint date. Never secret. */
export type ProviderSecretFields = Readonly<Record<string, string>>;

export interface ProviderSecretRead {
  secret: string;
  fields: ProviderSecretFields;
}

export type ProviderSecretErrorCode =
  | 'vault_organization_not_configured'
  | 'vault_organization_mismatch'
  | 'provider_secret_ambiguous'
  | 'provider_secret_unreadable';

export class ProviderSecretError extends Error {
  constructor(readonly code: ProviderSecretErrorCode) {
    super(code);
    this.name = 'ProviderSecretError';
  }
}

export interface ProviderSecretDependencies {
  /** The vault's own `bw` runner: session, stale-session recovery and fixed-code failures included. */
  bw(args: string[], input?: string): Promise<string>;
  resolveFolderId(): Promise<string>;
  getOrganization(): VaultOrganization | undefined;
}

interface BwProviderItem {
  id?: string;
  name?: string;
  folderId?: string | null;
  organizationId?: string | null;
  login?: { username?: string | null; password?: string | null } | null;
  fields?: { name?: string | null; value?: string | null; type?: number }[] | null;
}

const NAME_PATTERN = /^aio\/[a-z0-9][a-z0-9/_-]{0,120}$/;

export class ProviderSecretItems {
  constructor(private readonly deps: ProviderSecretDependencies) {}

  /** Create the item, or replace the secret and fields of the one that already carries this name. */
  async save(name: string, username: string, secret: string, fields: ProviderSecretFields): Promise<void> {
    const placement = this.placement(name);
    if (secret === '') throw new ProviderSecretError('provider_secret_unreadable');
    const folderId = await this.deps.resolveFolderId();
    const existing = await this.find(name, folderId, placement.organizationId);
    const body = {
      ...(existing ?? { type: 1, notes: null }),
      name,
      folderId,
      ...placement,
      login: { ...(existing?.login ?? {}), username, password: secret, uris: [] },
      fields: Object.entries(fields).map(([fieldName, value]) => ({ name: fieldName, value, type: 0 })),
    };
    const encoded = Buffer.from(JSON.stringify(body), 'utf-8').toString('base64');
    const written = parse(await this.deps.bw(existing ? ['edit', 'item', existing.id!] : ['create', 'item'], encoded));
    await this.deps.bw(['sync']);
    // An item outside the organisation is never trusted as saved: a token has to be where the team's vault holds it.
    if (written.organizationId !== placement.organizationId) throw new ProviderSecretError('vault_organization_mismatch');
  }

  /** The secret and its plain fields, or null when none is stored under that name. */
  async read(name: string): Promise<ProviderSecretRead | null> {
    const placement = this.placement(name);
    const item = await this.find(name, await this.deps.resolveFolderId(), placement.organizationId);
    if (!item) return null;
    const secret = item.login?.password;
    if (typeof secret !== 'string' || secret === '') throw new ProviderSecretError('provider_secret_unreadable');
    const fields: Record<string, string> = {};
    for (const field of item.fields ?? []) {
      if (typeof field.name === 'string' && typeof field.value === 'string') fields[field.name] = field.value;
    }
    return { secret, fields };
  }

  private placement(name: string): { organizationId: string; collectionIds: [string] } {
    if (!NAME_PATTERN.test(name)) throw new ProviderSecretError('provider_secret_unreadable');
    const placement = organizationPlacement(this.deps.getOrganization());
    if (!placement) throw new ProviderSecretError('vault_organization_not_configured');
    return placement;
  }

  /** Exact name, in the jailed folder and the organisation. A look-alike in the personal vault is never matched. */
  private async find(name: string, folderId: string, organizationId: string): Promise<BwProviderItem | null> {
    const listed = safeJson(await this.deps.bw(['list', 'items', '--search', name, '--folderid', folderId]));
    if (!Array.isArray(listed)) throw new ProviderSecretError('provider_secret_unreadable');
    const matches = (listed as BwProviderItem[]).filter((item) =>
      item.name === name && item.folderId === folderId && item.organizationId === organizationId && typeof item.id === 'string');
    if (matches.length > 1) throw new ProviderSecretError('provider_secret_ambiguous');
    return matches[0] ?? null;
  }
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

function parse(text: string): BwProviderItem {
  const item = safeJson(text) as BwProviderItem | null;
  if (!item || typeof item.id !== 'string') throw new ProviderSecretError('provider_secret_unreadable');
  return item;
}
