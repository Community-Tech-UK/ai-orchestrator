import { Injectable, computed, signal } from '@angular/core';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import type { PairedHost } from './models';

const HOSTS_KEY = 'aio.hosts';
const ACTIVE_KEY = 'aio.activeHostId';

interface SecureHostStoragePlugin {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
}

const SecureHostStorage = registerPlugin<SecureHostStoragePlugin>('SecureHostStorage');
const prefersSecureHostStorage = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios';

/**
 * True when the failure indicates the native plugin simply isn't registered in
 * the running binary — e.g. the JS bundle was updated (cap copy/sync) but the
 * app wasn't recompiled in Xcode, so `SecureHostStoragePlugin` isn't present.
 * Capacitor throws `"SecureHostStorage" plugin is not implemented on ios` in
 * that case. We deliberately do NOT treat genuine Keychain errors (read/write
 * failed, encoding failed) as "unavailable": those are real device faults and
 * silently downgrading bearer-token storage to Preferences would be worse than
 * surfacing the error.
 */
function isSecureStorageUnavailable(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /not implemented|not available|unimplemented|unavailable/i.test(message);
}

/**
 * Do two entries describe the same gateway endpoint? Compared case-insensitively
 * because a MagicDNS name can be typed or scanned with any casing, while the
 * numeric port must match exactly.
 */
export function isSameEndpoint(
  a: Pick<PairedHost, 'host' | 'port'>,
  b: Pick<PairedHost, 'host' | 'port'>,
): boolean {
  return a.host.trim().toLowerCase() === b.host.trim().toLowerCase() && a.port === b.port;
}

/**
 * Persisted list of paired hosts + the active selection.
 *
 * On native iOS, the host list (including bearer tokens) is kept in Keychain via
 * a local Capacitor plugin. Existing installs migrate once from Preferences.
 * Browser/dev builds continue to use Preferences so the app stays easy to run locally.
 */
@Injectable({ providedIn: 'root' })
export class HostStore {
  private readonly _hosts = signal<PairedHost[]>([]);
  private readonly _activeId = signal<string | null>(null);
  private readonly _loadFailed = signal(false);
  private loaded = false;
  private loading: Promise<void> | null = null;
  // Starts true on iOS; flips to false (for the session) if the native Keychain
  // plugin turns out to be missing, so reads and writes stay on the same backend.
  private secureStorageUsable = prefersSecureHostStorage;
  private secureFallbackWarned = false;

  readonly hosts = this._hosts.asReadonly();
  readonly activeId = this._activeId.asReadonly();
  /** The saved list could not be read, so an empty `hosts` does not mean nothing is paired. */
  readonly loadFailed = this._loadFailed.asReadonly();
  readonly activeHost = computed(
    () => this._hosts().find((h) => h.id === this._activeId()) ?? null,
  );

  /** Read the saved list once. A failure sets `loadFailed` and leaves the next call free to try again. */
  load(): Promise<void> {
    if (this.loaded) return Promise.resolve();
    this.loading ??= this.read()
      .then(() => {
        this.loaded = true;
        this._loadFailed.set(false);
      })
      .catch((err: unknown) => {
        console.error('[HostStore] Could not read the paired computers', String(err));
        this._loadFailed.set(true);
      })
      .finally(() => { this.loading = null; });
    return this.loading;
  }

  private async read(): Promise<void> {
    const [hostsRaw, active] = await Promise.all([
      this.loadHostsValue(),
      Preferences.get({ key: ACTIVE_KEY }),
    ]);
    if (hostsRaw) {
      try {
        const parsed = JSON.parse(hostsRaw) as PairedHost[];
        if (Array.isArray(parsed)) {
          this._hosts.set(parsed);
        }
      } catch {
        /* ignore corrupt storage */
      }
    }
    this._activeId.set(active.value ?? this._hosts()[0]?.id ?? null);
  }

  /**
   * Add a freshly paired host, superseding any existing entry for the same
   * machine.
   *
   * Every `/pair` mints a brand-new deviceId, so de-duplicating on id alone never
   * recognised a re-pair of the same Mac: the expired entry was left behind and
   * the list filled up with dead hosts. A tailnet address belongs to exactly one
   * machine, so the endpoint is the identity that survives re-pairing.
   *
   * (A host that changes its tailnet address still adds a second entry; that one
   * is genuinely ambiguous, and the list has a Remove control for it.)
   */
  async addHost(host: PairedHost): Promise<void> {
    await this.requireLoaded();
    const current = this._hosts();
    const superseded = current.filter((h) => h.id !== host.id && isSameEndpoint(h, host));
    const supersededIds = new Set(superseded.map((h) => h.id));
    const kept = current.filter((h) => h.id !== host.id && !supersededIds.has(h.id));
    // Keep the earliest pairing date: this is the same host, newly re-paired.
    const addedAt = Math.min(host.addedAt, ...superseded.map((h) => h.addedAt));
    const active = this._activeId();
    await this.apply(
      [...kept, { ...host, addedAt }],
      !active || supersededIds.has(active) ? host.id : active,
    );
  }

  async removeHost(id: string): Promise<void> {
    await this.requireLoaded();
    const kept = this._hosts().filter((h) => h.id !== id);
    const active = this._activeId();
    await this.apply(kept, active === id ? kept[0]?.id ?? null : active);
  }

  async setActive(id: string): Promise<void> {
    await this.requireLoaded();
    await this.apply(this._hosts(), id);
  }

  /** Show a change at once, and take it back if it could not be saved. */
  private async apply(hosts: PairedHost[], activeId: string | null): Promise<void> {
    const previous = { hosts: this._hosts(), activeId: this._activeId() };
    this._hosts.set(hosts);
    this._activeId.set(activeId);
    try {
      await this.persist();
    } catch (err) {
      this._hosts.set(previous.hosts);
      this._activeId.set(previous.activeId);
      throw err;
    }
  }

  /** Saving replaces the whole list, so a list that was never read must not be saved over. */
  private async requireLoaded(): Promise<void> {
    if (!this.loaded) await this.load();
    if (!this.loaded) throw new Error('The paired computers could not be read.');
  }

  private async persist(): Promise<void> {
    await this.saveHostsValue(JSON.stringify(this._hosts()));
    const active = this._activeId();
    if (active) {
      await Preferences.set({ key: ACTIVE_KEY, value: active });
    } else {
      await Preferences.remove({ key: ACTIVE_KEY });
    }
  }

  private async loadHostsValue(): Promise<string | null> {
    if (!this.secureStorageUsable) {
      const stored = await Preferences.get({ key: HOSTS_KEY });
      return stored.value;
    }

    try {
      const secure = await SecureHostStorage.get({ key: HOSTS_KEY });
      if (typeof secure.value === 'string') {
        // Normally already gone. Clears a plain copy whose removal failed after an earlier move.
        await Preferences.remove({ key: HOSTS_KEY }).catch(() => undefined);
        return secure.value;
      }
    } catch (err) {
      if (isSecureStorageUnavailable(err)) {
        this.disableSecureStorage(err);
        const stored = await Preferences.get({ key: HOSTS_KEY });
        return stored.value;
      }
      throw err;
    }

    // First launch on a build with secure storage: migrate any legacy value.
    const legacy = await Preferences.get({ key: HOSTS_KEY });
    if (legacy.value !== null) {
      try {
        await SecureHostStorage.set({ key: HOSTS_KEY, value: legacy.value });
        await Preferences.remove({ key: HOSTS_KEY });
      } catch (err) {
        // The old copy is only removed after a good write, so it is still there to use and move next time.
        console.error('[HostStore] Could not move the paired computers to the Keychain', String(err));
      }
    }
    return legacy.value;
  }

  private async saveHostsValue(value: string): Promise<void> {
    if (!this.secureStorageUsable) {
      await Preferences.set({ key: HOSTS_KEY, value });
      return;
    }

    try {
      await SecureHostStorage.set({ key: HOSTS_KEY, value });
      await Preferences.remove({ key: HOSTS_KEY });
    } catch (err) {
      if (isSecureStorageUnavailable(err)) {
        this.disableSecureStorage(err);
        await Preferences.set({ key: HOSTS_KEY, value });
        return;
      }
      throw err;
    }
  }

  /**
   * Permanently (for this session) route host storage through Preferences after
   * the native Keychain plugin is found to be missing. Warns once so the
   * security downgrade is visible in logs but doesn't spam.
   */
  private disableSecureStorage(err: unknown): void {
    this.secureStorageUsable = false;
    if (!this.secureFallbackWarned) {
      this.secureFallbackWarned = true;
      console.warn(
        '[HostStore] Native SecureHostStorage plugin is unavailable; falling back to ' +
          'Preferences. Paired host tokens will NOT be stored in the iOS Keychain until ' +
          'the app is rebuilt and reinstalled natively (npm run ios).',
        err,
      );
    }
  }
}
