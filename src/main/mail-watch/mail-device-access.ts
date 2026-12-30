import { randomUUID } from 'node:crypto';
import {
  MAIL_LINK_MAX_WAITS, MAIL_LINK_OPERATIONS, MAIL_LINK_PAGE_ITEMS, MAIL_LINK_TOO_OLD, MAIL_LINK_VERSION, MailWatchRequestSchema,
  type MailLinkOperation, type MailLinkReply, type MailLinkRequest,
} from '@contracts/schemas/mail-watch';
import type { MobileDeviceSummary } from '../../shared/types/mobile-gateway.types';
import { MOBILE_OWNER_PROFILE_ID } from '../../shared/types/mobile-gateway.types';
import type { MailCaller, MailWatchReceipt } from '../../shared/types/mail-watch.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import { getLogger } from '../logging/logger';
import type { MobileDeviceRegistry } from '../mobile-gateway/mobile-device-registry';
import { DELIVERY_DUE, DELIVERY_ITEM, type MailDeliveryItem } from './mail-delivery-store';
import { MailRefusal } from './mail-refusal';
import type { MailWatchHost } from './mail-watch-host';
import type { MailWatchRow } from './mail-watch-rows';

const logger = getLogger('MailDeviceAccess');
/** A wait made while its computer was offline is checked from when it was asked for, up to this long ago. */
const OLDEST_START_MS = 24 * 60 * 60_000;
const READ_TIMEOUT_MS = 12_000;
/** Waits still open, or with something their computer has not yet confirmed. */
const UNFINISHED_WAIT = `w.owner_key = ? AND w.route = 'wait' AND (w.state IN ('pending', 'watching')
  OR EXISTS (SELECT 1 FROM mail_deliveries d WHERE d.watch_id = w.id AND d.state IN ('held', 'pending', 'claimed')))`;

/** A plain refusal that may be sent to the other computer. */
export class MailLinkRefusal extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 | 409 | typeof MAIL_LINK_TOO_OLD | 502) { super(message); }
}

export interface MailDeviceAccessDeps {
  db: SqliteDriver;
  host: Pick<MailWatchHost, 'store' | 'deliveries' | 'service' | 'allowed'>;
  registry: Pick<MobileDeviceRegistry, 'listDevices' | 'onDeviceRevoked'>;
  now?: () => number;
}

/** Another Harness the owner has paired, and the folders it may wait on. */
export interface MailDevice {
  deviceId: string;
  label: string;
  lastSeenAt: number;
  folders: string[];
}

/**
 * Home base side: which paired computers may wait on which folders, and the few things they may ask. The device id
 * always comes from the authenticated connection. Everything a computer owns here is found through it.
 */
export class MailDeviceAccess {
  private unsubscribe: (() => void) | null = null;

  constructor(private readonly deps: MailDeviceAccessDeps) {}

  start(): void {
    this.unsubscribe ??= this.deps.registry.onDeviceRevoked((deviceId) => this.revoke(deviceId));
    // A pairing can lapse, or be removed while email watching was not running.
    const paired = new Set(this.operators().map((device) => device.deviceId));
    for (const { device_id: deviceId } of this.deps.db.prepare('SELECT DISTINCT device_id FROM mail_device_grants').all<{ device_id: string }>()) {
      if (!paired.has(deviceId)) this.revoke(deviceId);
    }
    setActive(this);
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (active === this) setActive(null);
  }

  // ---- For the owner ----

  listDevices(): MailDevice[] {
    const grants = this.deps.db.prepare('SELECT device_id, source_id FROM mail_device_grants ORDER BY granted_at').all<{ device_id: string; source_id: string }>();
    return this.operators().map(({ deviceId, label, lastSeenAt }) => ({
      deviceId, label, lastSeenAt, folders: grants.filter((grant) => grant.device_id === deviceId).map((grant) => grant.source_id),
    }));
  }

  grant(deviceId: string, scopeRef: string): void {
    if (!this.isOperator(deviceId)) throw new MailRefusal('Only another Harness you have paired with this one can be given a mailbox.');
    const source = this.deps.host.store.getSource(scopeRef);
    if (!source) throw new MailRefusal('That mailbox folder has not been approved for watching.');
    if (source.remote_ref !== null) throw new MailRefusal('Another computer reads this mailbox, so access to it is given there.');
    this.deps.db.prepare('INSERT INTO mail_device_grants (device_id, source_id, granted_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(deviceId, scopeRef, this.now());
    logger.info('Gave a paired Harness a mailbox folder', { deviceId, folder: scopeRef });
  }

  /** Takes back one folder, or all of them, with every wait on it and anything not yet handed over. */
  revoke(deviceId: string, scopeRef?: string): void {
    const { db, host } = this.deps;
    const owner = ownerKeyOf(deviceId);
    const now = this.now();
    const removed = db.transaction(() => {
      const grants = db.prepare('DELETE FROM mail_device_grants WHERE device_id = ? AND (? IS NULL OR source_id = ?)').run(deviceId, scopeRef ?? null, scopeRef ?? null).changes;
      host.store.cancelOwnedBy(owner, 'cancelled', now, scopeRef);
      db.prepare(`UPDATE mail_deliveries SET state = 'cancelled', message_enc = NULL, updated_at = ? WHERE state IN ('held', 'pending', 'claimed')
        AND watch_id IN (SELECT id FROM mail_watches WHERE owner_key = ? AND (? IS NULL OR source_id = ?))`).run(now, owner, scopeRef ?? null, scopeRef ?? null);
      return grants;
    })();
    if (removed > 0) logger.info('Took mailbox access back from a paired Harness', { deviceId, folders: removed });
  }

  /** For the host's own permission check, which runs again at every step. */
  allows(caller: MailCaller, scopeRef: string): boolean {
    return caller.kind === 'device' && this.deps.db.prepare(`SELECT 1 AS found FROM mail_device_grants WHERE 'device:' || device_id = ? AND source_id = ?`)
      .get(caller.ownerKey, scopeRef) !== undefined;
  }

  // ---- For the paired computer ----

  async handle(deviceId: string, operation: MailLinkOperation, body: unknown): Promise<MailLinkReply<MailLinkOperation>> {
    if (!this.isOperator(deviceId)) throw new MailLinkRefusal('Only a paired Harness can wait for email here.', 403);
    if ((body as { v?: unknown } | null)?.v !== MAIL_LINK_VERSION) {
      throw new MailLinkRefusal('These two computers have different versions of Harness. Update both to share email waits.', 400);
    }
    const caller: MailCaller = { kind: 'device', ownerKey: ownerKeyOf(deviceId) };
    const v = MAIL_LINK_VERSION;
    switch (operation) {
      case 'folders': read(operation, body); return { v, folders: this.folders(caller) };
      case 'register': return this.register(caller, read(operation, body));
      case 'status': return receiptReply(this.wait(caller, read(operation, body).requestKey));
      case 'cancel': return this.cancel(caller, read(operation, body));
      case 'pull': read(operation, body); return this.pull(caller);
      case 'confirm': return this.confirm(caller, read(operation, body).batchId);
      case 'acknowledge': return this.acknowledge(caller, read(operation, body).items);
      case 'read-match': return this.readMatch(caller, read(operation, body).matchId);
    }
  }

  private folders(caller: MailCaller): MailLinkReply<'folders'>['folders'] {
    return this.deps.host.store.listSources().filter(({ scopeRef }) => this.allows(caller, scopeRef)).slice(0, 100)
      .map(({ scopeRef, label, provider, mode, paused, health, coveredThrough }) => ({
        scopeRef, label: label.slice(0, 200), provider, mode, paused: this.deps.host.service.pausedBy({ paused }) !== null, health, coveredThrough,
      }));
  }

  private register(caller: MailCaller, { v: _v, ...wanted }: MailLinkRequest<'register'>): MailLinkReply<'register'> {
    if (!this.allows(caller, wanted.scopeRef)) throw new MailLinkRefusal('This computer may not use that mailbox.', 404);
    if (!this.find(caller, wanted.requestKey)) {
      if (wanted.startsAt < this.now() - OLDEST_START_MS) throw new MailLinkRefusal('This wait was asked for too long ago to check the time since.', MAIL_LINK_TOO_OLD);
      if (this.unfinished(caller).length >= MAIL_LINK_MAX_WAITS) throw new MailLinkRefusal('This computer already has as many email waits as it may have.', 409);
    }
    const request = MailWatchRequestSchema.safeParse({ ...wanted, route: 'wait' });
    if (!request.success) throw new MailLinkRefusal(NOT_UNDERSTOOD, 400);
    return receiptReply(this.refusing(() => this.deps.host.service.register(caller, request.data)));
  }

  /** A wait this home base never heard of needs no ending, so a repeat or an early cancel is not an error. */
  private cancel(caller: MailCaller, { requestKey, end }: MailLinkRequest<'cancel'>): MailLinkReply<'cancel'> {
    const watch = this.find(caller, requestKey);
    if (watch) this.deps.host.service.cancel(caller, watch.id, end);
    return { v: MAIL_LINK_VERSION };
  }

  /** Everything in one database turn, so a wait missing from the list has truly ended. */
  private pull(caller: MailCaller): MailLinkReply<'pull'> {
    const { db, host } = this.deps;
    return db.transaction((): MailLinkReply<'pull'> => {
      const rows = this.claimedOrNext(caller);
      const items = rows.map((row) => {
        const base = { matchId: row.id, requestKey: host.store.getWatch(row.watch_id)!.request_key };
        return row.purpose !== 'timeout' ? { ...base, kind: 'match' as const, receivedAt: row.received_at }
          : { ...base, kind: 'ended' as const, end: row.end_reason === 'no-match' || row.end_reason === 'incomplete-check' ? row.end_reason : 'permission-lost' as const };
      });
      return {
        v: MAIL_LINK_VERSION, batch: items.length ? { batchId: rows[0].batch_id!, items } : null, more: this.due(caller, 1).length > 0,
        waits: this.unfinished(caller), folders: this.folders(caller),
      };
    })();
  }

  private confirm(caller: MailCaller, batchId: string): MailLinkReply<'confirm'> {
    const items = this.deps.host.deliveries.batchItems(batchId);
    if (items.length === 0 || items.some((item) => item.owner_key !== caller.ownerKey)) throw new MailLinkRefusal(NOT_YOURS, 404);
    this.deps.host.deliveries.confirmReceived(batchId, this.now());
    return { v: MAIL_LINK_VERSION, withdrawn: items.filter((item) => item.state === 'cancelled').map((item) => item.id) };
  }

  private acknowledge(caller: MailCaller, items: MailLinkRequest<'acknowledge'>['items']): MailLinkReply<'acknowledge'> {
    const found = items.map((item) => ({ ...item, state: this.item(caller, item.matchId).state }));
    // A match taken back in the meantime has no outcome left to record.
    this.deps.host.deliveries.settleForSession(caller.ownerKey, found.filter((item) => item.state !== 'cancelled'), this.now());
    return { v: MAIL_LINK_VERSION };
  }

  private async readMatch(caller: MailCaller, matchId: string): Promise<MailLinkReply<'read-match'>> {
    const { source_id: scopeRef } = this.item(caller, matchId);
    const check = () => { if (!this.allows(caller, scopeRef)) throw new MailLinkRefusal('This computer may not use that mailbox.', 404); };
    check();
    const signal = AbortSignal.timeout(READ_TIMEOUT_MS);
    const fields = await this.deps.host.service.readMatch(caller, matchId, signal).catch((error: unknown) => {
      if (error instanceof MailRefusal && !signal.aborted) throw new MailLinkRefusal(error.message, 409);
      throw new MailLinkRefusal('The home base could not open that email just now. Try again shortly.', 502);
    });
    // Access can be taken away while the mailbox answers.
    check();
    const { purpose, receivedAt, reference, buildOutcome } = fields;
    return { v: MAIL_LINK_VERSION, purpose, receivedAt, reference, buildOutcome };
  }

  // ---- Internals ----

  /** What was handed out and never confirmed comes first, unchanged. Only then a new batch. */
  private claimedOrNext(caller: MailCaller): MailDeliveryItem[] {
    const { db, host } = this.deps;
    const claimed = db.prepare(`${DELIVERY_ITEM} WHERE d.state = 'claimed' AND w.owner_key = ? AND w.route = 'wait' ORDER BY d.created_at, d.id LIMIT ${MAIL_LINK_PAGE_ITEMS}`)
      .all<MailDeliveryItem>(caller.ownerKey);
    if (claimed.length > 0) return claimed;
    const next = this.due(caller, MAIL_LINK_PAGE_ITEMS);
    const batchId = randomUUID();
    const claim = db.prepare(`UPDATE mail_deliveries SET state = 'claimed', batch_id = ?, attempt = attempt + 1, updated_at = ? WHERE id = ?`);
    for (const row of next) claim.run(batchId, this.now(), row.id);
    return next.map((row) => host.deliveries.item(row.id)!);
  }

  private due(caller: MailCaller, limit: number): MailDeliveryItem[] {
    return this.deps.db.prepare(`${DELIVERY_ITEM} WHERE ${DELIVERY_DUE} AND w.owner_key = ? AND w.route = 'wait' ORDER BY d.created_at, d.id`)
      .all<MailDeliveryItem>(this.now(), caller.ownerKey)
      .filter((row) => this.allows(caller, row.source_id) && (row.purpose === 'timeout' || this.deps.host.allowed(row.source_id))).slice(0, limit);
  }

  private unfinished(caller: MailCaller): MailLinkReply<'pull'>['waits'] {
    return this.deps.db.prepare(`SELECT w.request_key AS requestKey, w.state FROM mail_watches w WHERE ${UNFINISHED_WAIT} ORDER BY w.created_at LIMIT ${MAIL_LINK_MAX_WAITS}`)
      .all<MailLinkReply<'pull'>['waits'][number]>(caller.ownerKey);
  }

  private find(caller: MailCaller, requestKey: string): MailWatchRow | undefined {
    return this.deps.host.store.findWatch(caller.ownerKey, requestKey);
  }

  private wait(caller: MailCaller, requestKey: string): MailWatchReceipt {
    const watch = this.find(caller, requestKey);
    if (!watch) throw new MailLinkRefusal(NOT_YOURS, 404);
    return this.deps.host.service.status(caller, watch.id);
  }

  private item(caller: MailCaller, matchId: string): MailDeliveryItem {
    const item = this.deps.host.deliveries.item(matchId);
    if (!item || item.owner_key !== caller.ownerKey || item.batch_id === null) throw new MailLinkRefusal(NOT_YOURS, 404);
    return item;
  }

  private refusing<T>(action: () => T): T {
    try { return action(); } catch (error) {
      if (error instanceof MailRefusal) throw new MailLinkRefusal(error.message, 409);
      logger.error('Could not answer a paired Harness', error instanceof Error ? error : undefined);
      throw new MailLinkRefusal('The home base could not do that just now. Try again shortly.', 502);
    }
  }

  private operators(): MobileDeviceSummary[] {
    const now = this.now();
    return this.deps.registry.listDevices().filter((device) => device.role === 'operator' && device.profileId === MOBILE_OWNER_PROFILE_ID && device.expiresAt > now);
  }

  private isOperator(deviceId: string): boolean {
    return this.operators().some((device) => device.deviceId === deviceId);
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }
}

const NOT_YOURS = 'There is no such email wait or match for this computer.';
const NOT_UNDERSTOOD = 'The home base did not understand the request.';

function ownerKeyOf(deviceId: string): string { return `device:${deviceId}`; }

function read<O extends MailLinkOperation>(operation: O, body: unknown): MailLinkRequest<O> {
  const parsed = MAIL_LINK_OPERATIONS[operation].request.safeParse(body);
  if (!parsed.success) throw new MailLinkRefusal(NOT_UNDERSTOOD, 400);
  return parsed.data as MailLinkRequest<O>;
}

function receiptReply({ watchId, state, coveredThrough }: MailWatchReceipt): MailLinkReply<'register'> {
  return { v: MAIL_LINK_VERSION, watchId, state, coveredThrough };
}

let active: MailDeviceAccess | null = null;

function setActive(access: MailDeviceAccess | null): void { active = access; }

/** Null until email watching has started. */
export function getActiveMailDeviceAccess(): MailDeviceAccess | null { return active; }
