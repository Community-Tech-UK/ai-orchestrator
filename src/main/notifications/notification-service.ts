import { BrowserWindow, Notification } from 'electron';
import { getSettingsManager } from '../core/config/settings-manager';
import { resolveSoundMode, shouldBeSilent } from './notification-sound';
import type {
  NotificationDelivery,
  NotificationRecord,
  NotificationTarget,
  NotificationUrgency,
} from '../../shared/types/notification.types';

export type { NotificationDelivery, NotificationRecord, NotificationUrgency } from '../../shared/types/notification.types';

export interface NotificationInput {
  kind: string;
  instanceId?: string;
  title: string;
  body: string;
  urgency?: NotificationUrgency;
  fingerprintFields?: unknown;
  onClick?: () => void;
  resolveKey?: string;
  cooldownKey?: string;
}

export interface DesktopNotificationPort {
  isSupported(): boolean;
  show(input: Pick<NotificationInput, 'title' | 'body' | 'urgency' | 'onClick'>): void;
}

interface NotificationServiceOptions {
  desktop?: DesktopNotificationPort;
  now?: () => number;
  cooldownMs?: number;
  dedupeWindowMs?: number;
  quietHours?: QuietHours;
  policyReader?: () => Partial<NotificationPolicy>;
}

export interface QuietHours {
  enabled: boolean;
  startHour: number;
  endHour: number;
}

export interface NotificationPolicy {
  cooldownMs: number;
  dedupeWindowMs: number;
  quietHours: QuietHours;
}

interface PendingDigest {
  count: number;
  /** Opens the newest notification folded into the digest that has somewhere to go. */
  onClick?: () => void;
  timeout: ReturnType<typeof setTimeout>;
}

const DEFAULT_COOLDOWN_MS = 30_000;
const DEFAULT_DEDUPE_WINDOW_MS = 5 * 60_000;
const MAX_RECORDS = 500;
const MAX_FINGERPRINTS = 2_000;
const MAX_CLICKABLE_NOTIFICATIONS = 200;

/**
 * Electron drops the click handler once the Notification object is garbage collected, which left a click
 * only bringing Harness to the front. A macOS notification stays clickable in Notification Center for hours,
 * so hold each one until it is clicked, dismissed or fails, or until newer ones push it out.
 */
const clickableNotifications = new Set<Notification>();

function holdUntilHandled(notification: Notification): void {
  clickableNotifications.add(notification);
  const release = () => { clickableNotifications.delete(notification); };
  notification.on('click', release);
  notification.on('close', release);
  notification.on('failed', release);
  if (clickableNotifications.size <= MAX_CLICKABLE_NOTIFICATIONS) return;
  const oldest = clickableNotifications.values().next().value;
  if (oldest) clickableNotifications.delete(oldest);
}

const electronDesktopNotificationPort: DesktopNotificationPort = {
  isSupported: () => Notification.isSupported(),
  show: ({ title, body, urgency, onClick }) => {
    // N10: `silent: false` was hardcoded, so every notification made a sound
    // with no way to change it. Focus is read here rather than passed in — the
    // service can ask Electron directly, so callers do not have to thread a
    // window handle they may not have.
    const silent = shouldBeSilent({
      mode: resolveSoundMode(getSettingsManager().get('notificationSoundMode')),
      focused: BrowserWindow.getAllWindows().some((w) => w.isFocused()),
      urgency: urgency === 'critical' ? 'critical' : 'normal',
    });
    const notification = new Notification({
      title,
      body,
      urgency: urgency === 'critical' ? 'critical' : 'normal',
      silent,
    });
    if (onClick) {
      notification.on('click', onClick);
      holdUntilHandled(notification);
    }
    notification.show();
  },
};

/** JSON-compatible stable serialization for notification fingerprint inputs. */
function stableSerialize(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(String(value));
}

export function stableNotificationFingerprint(kind: string, instanceId: string | undefined, fields: unknown = {}): string {
  return stableSerialize({ kind, instanceId: instanceId ?? null, fields });
}

function isWithinQuietHours(now: number, quietHours: QuietHours): boolean {
  if (!quietHours.enabled || quietHours.startHour === quietHours.endHour) return false;
  const hour = new Date(now).getHours();
  if (quietHours.startHour < quietHours.endHour) {
    return hour >= quietHours.startHour && hour < quietHours.endHour;
  }
  return hour >= quietHours.startHour || hour < quietHours.endHour;
}

/** Only agent completions digest under their own title; other kinds must not borrow it. */
function digestTitle(kind: string): string {
  return kind === 'agent-finished' ? 'Agent finished' : 'More Harness notifications';
}

function digestBody(kind: string, count: number): string {
  if (kind === 'agent-finished') return `${count} agents finished`;
  return `${count} ${kind.replace(/-/g, ' ')} notifications`;
}

/**
 * Central notification policy. Repeats fold into an unresolved in-app record;
 * desktop delivery is a best-effort, rate-limited projection of that record.
 */
export class NotificationService {
  private readonly desktop: DesktopNotificationPort;
  private readonly now: () => number;
  private readonly cooldownMs: number;
  private readonly dedupeWindowMs: number;
  private readonly quietHours: QuietHours;
  private readonly policyReader?: () => Partial<NotificationPolicy>;
  private readonly records: NotificationRecord[] = [];
  private readonly fingerprintLastSeen = new Map<string, number>();
  private readonly kindLastDesktopDelivery = new Map<string, number>();
  private readonly pendingDigests = new Map<string, PendingDigest>();
  private readonly listeners = new Set<(record: NotificationRecord) => void>();
  private sequence = 0;
  private openTargetHandler?: (target: NotificationTarget) => void;
  private leadResolver?: (instanceId: string) => string | undefined;

  constructor(options: NotificationServiceOptions = {}) {
    this.desktop = options.desktop ?? electronDesktopNotificationPort;
    this.now = options.now ?? Date.now;
    this.cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.dedupeWindowMs = options.dedupeWindowMs ?? DEFAULT_DEDUPE_WINDOW_MS;
    this.quietHours = options.quietHours ?? { enabled: false, startHour: 22, endHour: 7 };
    this.policyReader = options.policyReader;
  }

  notify(input: NotificationInput): NotificationRecord {
    const now = this.now();
    const policy = this.getPolicy();
    const urgency = input.urgency ?? 'normal';
    const fingerprint = stableNotificationFingerprint(input.kind, input.instanceId, input.fingerprintFields ?? {
      title: input.title,
      body: input.body,
    });
    const existing = [...this.records].reverse().find(record => record.fingerprint === fingerprint && record.resolvedAt === undefined);
    // A problem that comes back is news again: the folded record drops its seen mark, so the unseen count rises.
    const { seenAt: _recurred, ...unseenExisting } = existing ?? {};
    const instanceId = input.instanceId;
    const leadInstanceId = instanceId ? this.leadResolver?.(instanceId) : undefined;
    const target = instanceId ? { instanceId, ...(leadInstanceId ? { leadInstanceId } : {}) } : undefined;
    const record: NotificationRecord = {
      ...unseenExisting,
      id: existing?.id ?? `notification-${now}-${++this.sequence}`,
      kind: input.kind,
      ...target,
      title: input.title,
      body: input.body,
      urgency,
      fingerprint,
      createdAt: existing?.createdAt ?? now,
      delivery: existing?.delivery ?? 'desktop-unavailable',
      ...(existing ? { repeatCount: (existing.repeatCount ?? 1) + 1, updatedAt: now } : {}),
      ...(input.resolveKey ? { resolveKey: input.resolveKey } : {}),
    };

    const lastFingerprint = this.fingerprintLastSeen.get(fingerprint);
    this.fingerprintLastSeen.set(fingerprint, now);
    this.pruneFingerprints(now, policy.dedupeWindowMs);
    if (lastFingerprint !== undefined && now - lastFingerprint < policy.dedupeWindowMs) {
      if (!existing) record.delivery = 'fingerprint-suppressed';
      return this.retainRecord(record);
    }

    if (urgency !== 'critical' && isWithinQuietHours(now, policy.quietHours)) {
      record.delivery = 'quiet-hours';
      return this.retainRecord(record);
    }

    const onClick = input.onClick ?? (target ? () => this.openTargetHandler?.(target) : undefined);

    const cooldownKey = input.cooldownKey ?? input.kind;
    const lastDeliveredAt = this.kindLastDesktopDelivery.get(cooldownKey);
    if (urgency !== 'critical' && lastDeliveredAt !== undefined && now - lastDeliveredAt < policy.cooldownMs) {
      record.delivery = 'cooldown-suppressed';
      this.enqueueDigest(input.kind, policy.cooldownMs - (now - lastDeliveredAt), onClick);
      return this.retainRecord(record);
    }

    record.delivery = this.showDesktop({ ...input, onClick }, urgency);
    if (record.delivery === 'desktop') this.kindLastDesktopDelivery.set(cooldownKey, now);
    return this.retainRecord(record);
  }

  setOpenTargetHandler(handler: (target: NotificationTarget) => void): void {
    this.openTargetHandler = handler;
  }

  /** Read when a notice is raised: by the time it is clicked the helper may have closed and be unknown. */
  setLeadResolver(resolver: (instanceId: string) => string | undefined): void {
    this.leadResolver = resolver;
  }

  markSeen(selection: { ids?: string[]; instanceId?: string }): void {
    const ids = new Set(selection.ids ?? []);
    this.updateMatching(record => record.seenAt === undefined &&
      (ids.has(record.id) || (!!selection.instanceId && record.instanceId === selection.instanceId)), 'seenAt');
  }

  resolve(key: string): void {
    this.updateMatching(record => record.resolveKey === key && record.resolvedAt === undefined, 'resolvedAt');
  }

  private updateMatching(matches: (record: NotificationRecord) => boolean, field: 'seenAt' | 'resolvedAt'): void {
    const now = this.now();
    for (let i = 0; i < this.records.length; i++) {
      if (!matches(this.records[i])) continue;
      const record = { ...this.records[i], [field]: now, updatedAt: now };
      this.records[i] = record;
      if (field === 'resolvedAt') this.fingerprintLastSeen.delete(record.fingerprint);
      this.publish(record);
    }
  }

  list(): readonly NotificationRecord[] {
    return this.records;
  }

  /** Removes a single retained record. Returns whether a record was removed. */
  dismiss(id: string): boolean {
    const index = this.records.findIndex((record) => record.id === id);
    if (index === -1) return false;
    this.records.splice(index, 1);
    return true;
  }

  /** Clears every retained record. Returns how many were removed. */
  clear(): number {
    const removed = this.records.length;
    this.records.length = 0;
    return removed;
  }

  subscribe(listener: (record: NotificationRecord) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private retainRecord(record: NotificationRecord): NotificationRecord {
    const index = this.records.findIndex(existing => existing.id === record.id);
    if (index < 0) this.records.push(record);
    else this.records[index] = record;
    if (this.records.length > MAX_RECORDS) this.records.splice(0, this.records.length - MAX_RECORDS);
    this.publish(record);
    return record;
  }

  private publish(record: NotificationRecord): void {
    for (const listener of this.listeners) {
      try {
        listener(record);
      } catch {
        // A stale renderer bridge must not break notification delivery or other subscribers.
      }
    }
  }

  private getPolicy(): NotificationPolicy {
    const override = this.policyReader?.() ?? {};
    return {
      cooldownMs: Math.max(0, override.cooldownMs ?? this.cooldownMs),
      dedupeWindowMs: Math.max(0, override.dedupeWindowMs ?? this.dedupeWindowMs),
      quietHours: override.quietHours ?? this.quietHours,
    };
  }

  private pruneFingerprints(now: number, retentionMs: number): void {
    for (const [fingerprint, seenAt] of this.fingerprintLastSeen) {
      if (now - seenAt >= retentionMs) this.fingerprintLastSeen.delete(fingerprint);
    }
    while (this.fingerprintLastSeen.size > MAX_FINGERPRINTS) {
      const oldest = this.fingerprintLastSeen.keys().next().value;
      if (oldest === undefined) return;
      this.fingerprintLastSeen.delete(oldest);
    }
  }

  private showDesktop(input: Pick<NotificationInput, 'title' | 'body' | 'onClick'>, urgency: NotificationUrgency): NotificationDelivery {
    try {
      if (!this.desktop.isSupported()) return 'desktop-unavailable';
      this.desktop.show({ ...input, urgency });
      return 'desktop';
    } catch {
      return 'desktop-unavailable';
    }
  }

  private enqueueDigest(kind: string, delayMs: number, onClick: (() => void) | undefined): void {
    const pending = this.pendingDigests.get(kind);
    if (pending) {
      pending.count++;
      pending.onClick = onClick ?? pending.onClick;
      return;
    }

    const timeout = setTimeout(() => {
      const digest = this.pendingDigests.get(kind);
      this.pendingDigests.delete(kind);
      if (!digest) return;
      const now = this.now();
      const policy = this.getPolicy();
      if (isWithinQuietHours(now, policy.quietHours)) return;
      try {
        if (!this.desktop.isSupported()) return;
        this.desktop.show({
          title: digestTitle(kind),
          body: digestBody(kind, digest.count),
          urgency: 'normal',
          onClick: digest.onClick,
        });
        this.kindLastDesktopDelivery.set(kind, now);
      } catch {
        // The in-app records already retain every event; desktop delivery is best effort.
      }
    }, delayMs);
    this.pendingDigests.set(kind, { count: 1, timeout, onClick });
  }

  dispose(): void {
    for (const digest of this.pendingDigests.values()) clearTimeout(digest.timeout);
    this.pendingDigests.clear();
    this.listeners.clear();
  }
}

let notificationServiceInstance: NotificationService | null = null;

export function getNotificationService(): NotificationService {
  notificationServiceInstance ??= new NotificationService({
    policyReader: () => {
      const settings = getSettingsManager().getAll();
      return {
        cooldownMs: settings.notificationCooldownSeconds * 1000,
        quietHours: {
          enabled: settings.notificationQuietHoursEnabled,
          startHour: settings.notificationQuietHoursStartHour,
          endHour: settings.notificationQuietHoursEndHour,
        },
      };
    },
  });
  return notificationServiceInstance;
}

export function resetNotificationService(): void {
  notificationServiceInstance?.dispose();
  notificationServiceInstance = null;
}
