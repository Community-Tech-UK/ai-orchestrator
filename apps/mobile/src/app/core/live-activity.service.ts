import { Injectable, effect, inject } from '@angular/core';
import { App } from '@capacitor/app';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { GatewayClient } from './gateway-client.service';
import { HostStore } from './host-store';
import {
  awaitsYou,
  displayStatusLabel,
  displayStatusTone,
  isLiveActivityCandidate,
  liveActivityStatusLabel,
} from './status';
import type { MobileInstanceDto } from './models';

interface LiveActivityPlugin {
  isAvailable(): Promise<{ available: boolean }>;
  start(options: {
    instanceId: string;
    sessionName: string;
    projectName: string;
    /** The short key older widgets colour by (working, waiting, needs approval, looping). */
    status: string;
    /** The exact words to show ("Thinking", "Needs your OK"); a widget that predates it ignores it. */
    displayLabel: string;
    displayTone: string;
    detail: string;
  }): Promise<{ id?: string }>;
  update(options: { status: string; displayLabel: string; displayTone: string; detail: string }): Promise<void>;
  end(): Promise<void>;
  addListener(
    eventName: 'activityPushToken',
    listenerFunc: (data: { instanceId: string; token: string }) => void,
  ): Promise<{ remove: () => Promise<void> }>;
}

const LiveActivity = registerPlugin<LiveActivityPlugin>('LiveActivity');

interface ActivityState {
  instanceId: string;
  status: string;
  displayLabel: string;
  displayTone: string;
  detail: string;
  /** Mid-turn or at a live prompt. The Mac ends the activity itself when a session leaves this state. */
  midTurn: boolean;
}

/**
 * Drives the lock-screen Live Activity for the "hero" session — the busiest /
 * most-recently-active session that's working or waiting on the user. While
 * the app runs it updates the activity directly; the per-activity APNs push
 * token is forwarded to the Mac gateway so status changes keep the lock
 * screen fresh after iOS suspends the app.
 *
 * Requires the HarnessWidgets extension (docs/mobile-app/
 * live-activities-setup.md); until that target exists the plugin rejects and
 * this service disables itself silently.
 */
@Injectable({ providedIn: 'root' })
export class LiveActivityService {
  private readonly gateway = inject(GatewayClient);
  private readonly hostStore = inject(HostStore);

  private enabled = false;
  private current: ActivityState | null = null;
  private busy = false;
  /** The app was in the background, where it cannot see the Mac ending the activity. */
  private mayHaveEnded = false;

  constructor() {
    // Created here (constructor = injection context); inert until init()
    // flips `enabled` after the plugin probe succeeds.
    effect(() => {
      const instances = this.gateway.snapshot()?.instances ?? [];
      if (this.enabled) void this.reconcile(instances);
    });
  }

  async init(): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    try {
      const { available } = await LiveActivity.isAvailable();
      if (!available) return;
      await LiveActivity.addListener('activityPushToken', ({ instanceId, token }) => {
        void this.registerToken(instanceId, token);
      });
      await App.addListener('appStateChange', ({ isActive }) => {
        if (isActive) this.mayHaveEnded = true;
      });
      this.enabled = true;
      void this.reconcile(this.gateway.snapshot()?.instances ?? []);
    } catch {
      // Plugin missing (widget target not added yet) — stay disabled.
    }
  }

  /** Pick the session worth a lock-screen presence, if any. */
  private hero(instances: MobileInstanceDto[]): MobileInstanceDto | null {
    const candidates = instances
      .filter(isLiveActivityCandidate)
      .sort((a, b) => {
        // Needs-you beats working; then most recent activity.
        const attention = Number(awaitsYou(b)) - Number(awaitsYou(a));
        if (attention !== 0) return attention;
        return b.lastActivity - a.lastActivity;
      });
    return candidates[0] ?? null;
  }

  private statusLabel(instance: MobileInstanceDto): string {
    return liveActivityStatusLabel(instance);
  }

  private async reconcile(instances: MobileInstanceDto[]): Promise<void> {
    if (this.busy) return; // effects re-fire on the next snapshot anyway
    this.busy = true;
    try {
      const hero = this.hero(instances);
      if (!hero) {
        if (this.current) {
          this.current = null;
          await LiveActivity.end();
        }
        return;
      }
      const next: ActivityState = {
        instanceId: hero.id,
        status: this.statusLabel(hero),
        displayLabel: displayStatusLabel(hero),
        displayTone: displayStatusTone(hero),
        detail: hero.projectName || '',
        midTurn: hero.attentionLevel === 'working' || hero.attentionLevel === 'blocked',
      };
      const previous = this.current;
      this.current = next;
      const ended = this.mayHaveEnded || (previous?.midTurn === true && !next.midTurn);
      if (!previous || previous.instanceId !== next.instanceId || ended) {
        this.mayHaveEnded = false;
        await LiveActivity.start({
          instanceId: hero.id,
          sessionName: hero.displayName,
          projectName: hero.projectName || '',
          status: next.status,
          displayLabel: next.displayLabel,
          displayTone: next.displayTone,
          detail: next.detail,
        });
      } else if (
        previous.status !== next.status
        || previous.displayLabel !== next.displayLabel
        || previous.displayTone !== next.displayTone
        || previous.detail !== next.detail
      ) {
        await LiveActivity.update({ status: next.status, displayLabel: next.displayLabel, displayTone: next.displayTone, detail: next.detail });
      }
    } catch {
      /* ActivityKit denied (user setting) or transient failure — retry on next change */
    } finally {
      this.busy = false;
    }
  }

  private async registerToken(instanceId: string, token: string): Promise<void> {
    const host = this.hostStore.activeHost();
    if (!host) return;
    try {
      await this.gateway.registerLiveActivityToken(host.id, instanceId, token);
    } catch {
      /* gateway offline — the in-app updates still work */
    }
  }
}
