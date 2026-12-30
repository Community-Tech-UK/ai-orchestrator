import * as os from 'node:os';
import { z } from 'zod';
import type { MailLinkOperation } from '@contracts/schemas/mail-watch';
import { isTailscaleIpv4Address, isTailscaleIpv6Address } from '../util/network-addresses';
import {
  HOME_BASE_NAME_PATTERN,
  type HomeBaseLink,
  type HomeBaseStore,
  type HomeBaseSummary,
} from './home-base-store';

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_SESSIONS_LISTED = 50;

const PairReplySchema = z.object({ deviceId: z.string(), token: z.string() });
const InstanceSchema = z.object({
  id: z.string(),
  displayName: z.string().optional(),
  status: z.string().optional(),
  workingDirectory: z.string().optional(),
  lastActivity: z.number().optional(),
});
const PhoneCodeReplySchema = z.object({ pairingToken: z.string(), expiresAt: z.number() });

export interface HomeBaseSession {
  instanceId: string;
  displayName: string | null;
  status: string | null;
  workingDirectory: string | null;
  lastActivity: number | null;
}

export interface HomeBaseStartInput {
  workingDirectory: string;
  provider?: string;
  model?: string;
  initialPrompt?: string;
}

export interface HomeBasePhoneCode {
  homeBase: string;
  baseUrl: string;
  pairingToken: string;
  expiresAt: number;
}

export interface HomeBaseServiceDeps {
  store: HomeBaseStore;
  fetch: typeof fetch;
  /** Whether the "Let agents here use my other Harnesses" setting is on. */
  enabled(): boolean;
  logger: {
    info(message: string, data?: Record<string, unknown>): void;
    warn(message: string, data?: Record<string, unknown>): void;
  };
  /** How this Harness introduces itself in the home base's device list. */
  deviceLabel?: string;
}

export interface MailHomeBases {
  /** Those that can be asked. Null when the saved list can't be read, which doesn't mean that they have gone. */
  names: string[] | null;
  /** What stops one from working, and what to do, ready to show. */
  fault: string | null;
  /** Why a paired one is never asked about email, ready to show. */
  note: string | null;
}

/**
 * This Harness acting as a trusted operator on another Harness of the owner's (a home base), through that
 * Harness's phone connection. `actor` on each call names who asked (for example `session:<id>`), for the log only.
 * The home base's device token and one-time codes never appear in a log line, an error or a result.
 */
export class HomeBaseService {
  constructor(private readonly deps: HomeBaseServiceDeps) {}

  list(): HomeBaseSummary[] {
    return this.deps.store.list();
  }

  async pair(input: { name: string; baseUrl: string; code: string; actor: string }): Promise<HomeBaseSummary> {
    this.requireEnabled();
    const name = input.name.trim();
    if (!HOME_BASE_NAME_PATTERN.test(name)) {
      throw new Error('Give the home base a short name using letters, numbers, spaces, dots, dashes or underscores.');
    }
    if (this.deps.store.get(name)) throw new Error(`A home base called ${name} is already paired. Remove it first.`);
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    const code = input.code.trim();
    if (!code) throw new Error('A one-time code from the home base is required.');

    const reply = PairReplySchema.parse(await this.send(baseUrl, '/pair', {
      method: 'POST',
      body: { pairingToken: code, label: this.deps.deviceLabel ?? `Harness on ${os.hostname()}` },
      refusal: 'The home base refused the code. It may be wrong, already used or expired; make a new one on the home base.',
    }));
    const link: HomeBaseLink = { name, baseUrl, deviceId: reply.deviceId, token: reply.token, pairedAt: Date.now() };
    this.deps.store.add(link);
    this.deps.logger.info('Paired with a home base', { homeBase: name, baseUrl, deviceId: link.deviceId, requestedBy: input.actor });
    return { name, baseUrl, deviceId: link.deviceId, pairedAt: link.pairedAt };
  }

  async startSession(name: string, input: HomeBaseStartInput, actor: string): Promise<HomeBaseSession> {
    this.requireEnabled();
    const link = this.requireLink(name);
    const created = InstanceSchema.parse(await this.callLink(link, '/api/instances', { method: 'POST', body: input }));
    this.deps.logger.info('Started a session on a home base', {
      homeBase: link.name,
      instanceId: created.id,
      workingDirectory: input.workingDirectory,
      requestedBy: actor,
    });
    return toSession(created);
  }

  /** One session when `instanceId` is given, otherwise the home base's most recent sessions. */
  async status(name: string, instanceId?: string): Promise<{ homeBase: string; sessions: HomeBaseSession[] }> {
    this.requireEnabled();
    const link = this.requireLink(name);
    const all = z.array(InstanceSchema).parse(await this.callLink(link, '/api/instances', { method: 'GET' }));
    const sessions = instanceId
      ? all.filter((instance) => instance.id === instanceId)
      : [...all].sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0)).slice(0, MAX_SESSIONS_LISTED);
    if (instanceId && sessions.length === 0) throw new Error(`${link.name} has no session with that id.`);
    return { homeBase: link.name, sessions: sessions.map(toSession) };
  }

  /** Always allowed, even with the setting off. Forgets the pairing here and asks the home base to drop it too. */
  async revoke(name: string, actor: string): Promise<{ homeBase: string; revokedOnHomeBase: boolean }> {
    const link = this.requireLink(name);
    let revokedOnHomeBase = false;
    try {
      await this.send(link.baseUrl, '/api/devices/me', { method: 'DELETE', token: this.deps.store.token(link.name) });
      revokedOnHomeBase = true;
    } catch (error) {
      // 401 means the home base already dropped this pairing, which is the outcome we wanted.
      revokedOnHomeBase = error instanceof HomeBaseRevokedError;
    }
    this.deps.store.remove(link.name);
    this.deps.logger.info('Removed a home base pairing', { homeBase: link.name, revokedOnHomeBase, requestedBy: actor });
    return { homeBase: link.name, revokedOnHomeBase };
  }

  /** A one-time code for the owner's phone to pair with this home base (see phone-invitations.ts). */
  async requestPhonePairingCode(name: string, actor: string): Promise<HomeBasePhoneCode> {
    this.requireEnabled();
    const link = this.requireLink(name);
    const reply = PhoneCodeReplySchema.parse(await this.callLink(link, '/api/pairing-codes', { method: 'POST', body: {} }));
    this.deps.logger.info('Asked a home base for a phone pairing code', { homeBase: link.name, requestedBy: actor });
    return { homeBase: link.name, baseUrl: link.baseUrl, ...reply };
  }

  /** Whether `name` is a paired home base, for the invitation checks. */
  has(name: string): boolean {
    return this.deps.store.get(name) !== undefined;
  }

  /** Home bases this Harness may ask about email. None while the setting is off. */
  mailWatchHomeBases(): MailHomeBases {
    if (!this.deps.enabled()) return { names: [], fault: null, note: null };
    try {
      const paired = this.list();
      const usable = paired.filter(mayCarryEmail);
      const unprotected = paired.find((homeBase) => !mayCarryEmail(homeBase));
      return {
        names: usable.map(({ name }) => name),
        fault: usable.map(({ name }) => this.unreadableToken(name)).find((problem) => problem !== null) ?? null,
        note: unprotected ? needsProtection(unprotected) : null,
      };
    } catch (error) {
      return { names: null, fault: (error as Error).message, note: null };
    }
  }

  /** One question about email waits (see mail-watch-link.ts). Refused over a connection others on the network could read. */
  async mailWatch(name: string, operation: MailLinkOperation, body: unknown, signal: AbortSignal): Promise<unknown> {
    this.requireEnabled();
    const link = this.requireLink(name);
    if (!mayCarryEmail(link)) throw new Error(needsProtection(link));
    return this.callLink(link, `/api/mail-watch/${operation}`, { method: 'POST', body, signal, redirect: 'error' });
  }

  private requireEnabled(): void {
    if (!this.deps.enabled()) {
      throw new Error('Using other Harnesses is off. Turn on "Let agents here use my other Harnesses" in Settings first.');
    }
  }

  private unreadableToken(name: string): string | null {
    try {
      this.deps.store.token(name);
      return null;
    } catch (error) {
      return (error as Error).message;
    }
  }

  private requireLink(name: string): HomeBaseSummary {
    const link = this.deps.store.get(name);
    if (!link) throw new Error(`No home base called ${name.trim()} is paired. List them with: aio-mcp home-base list`);
    return link;
  }

  /** A call as the paired operator. A 401 means the home base revoked us, so the saved pairing is dropped. */
  private async callLink(link: HomeBaseSummary, route: string, init: HomeBaseRequest): Promise<unknown> {
    try {
      return await this.send(link.baseUrl, route, { ...init, token: this.deps.store.token(link.name) });
    } catch (error) {
      if (error instanceof HomeBaseRevokedError) {
        this.deps.store.remove(link.name);
        this.deps.logger.warn('A home base removed this pairing', { homeBase: link.name });
        throw new Error(`${link.name} has removed this pairing. Pair again with a new one-time code from ${link.name}.`);
      }
      throw error;
    }
  }

  private async send(
    baseUrl: string,
    route: string,
    init: HomeBaseRequest & { token?: string; refusal?: string },
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await this.deps.fetch(`${baseUrl}${route}`, {
        method: init.method,
        headers: {
          ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        ...(init.redirect ? { redirect: init.redirect } : {}),
        signal: AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...(init.signal ? [init.signal] : [])]),
      });
    } catch {
      throw new Error(`Could not reach the home base at ${baseUrl}. Check that it is on, Harness is running there and Tailscale is connected.`);
    }
    const payload: unknown = await response.json().catch(() => ({}));
    if (response.status === 401 && init.token) throw new HomeBaseRevokedError();
    if (!response.ok) {
      const detail = payload && typeof payload === 'object' && typeof (payload as { error?: unknown }).error === 'string'
        ? (payload as { error: string }).error.slice(0, 200)
        : `status ${response.status}`;
      throw new HomeBaseRefusedError(init.refusal && response.status === 403 ? init.refusal : `The home base refused the request: ${detail}`, response.status);
    }
    return payload;
  }
}

interface HomeBaseRequest { method: string; body?: unknown; signal?: AbortSignal; redirect?: 'error' }

class HomeBaseRevokedError extends Error {}

/** The home base answered and said no, as opposed to not being reached. */
export class HomeBaseRefusedError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

function toSession(instance: z.infer<typeof InstanceSchema>): HomeBaseSession {
  return {
    instanceId: instance.id,
    displayName: instance.displayName ?? null,
    status: instance.status ?? null,
    workingDirectory: instance.workingDirectory ?? null,
    lastActivity: instance.lastActivity ?? null,
  };
}

function normalizeBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('The home base address must look like https://host:4879 or http://host:4879.');
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) {
    throw new Error('The home base address must look like https://host:4879 or http://host:4879.');
  }
  if (!isPrivateHost(url.hostname)) {
    throw new Error('The home base address must be on your own network or Tailscale (a private address, a .local name or a .ts.net name), not a public one.');
  }
  return url.origin;
}

function needsProtection({ name }: HomeBaseSummary): string {
  return `${name} can't read email for this computer, because that needs a protected connection. Remove ${name} from this computer's home bases, then pair it again using its Tailscale or https address.`;
}

function mayCarryEmail({ baseUrl }: HomeBaseSummary): boolean { return isProtected(new URL(baseUrl)); }

/** Encrypted by https or Tailscale, or never leaving this computer. */
function isProtected({ protocol, hostname }: URL): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return protocol === 'https:' || host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host)
    || host.endsWith('.ts.net') || isTailscaleIpv4Address(host) || isTailscaleIpv6Address(host);
}

/** Your own network or tailnet only: an agent must not be able to point a pairing, and then a phone invitation, at the internet. */
function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.ts.net')) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
  }
  // IPv6: loopback, unique-local, link-local and Tailscale's own fd7a: range.
  return host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
}
