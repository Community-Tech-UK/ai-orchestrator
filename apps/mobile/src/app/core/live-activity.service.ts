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
  /** Something changed while a call to iOS was still running. */
  private runAgain = false;
  /** The app was in the background, where it cannot see the Mac ending the activity. */
  private mayHaveEnded = false;
  /** iOS only lets an app start an activity while it is on screen. */
  private inForeground = true;
  /** An earlier run of the app may have left its activity on the lock screen. */
  private mayHaveLeftover = true;

  constructor() {
    // Created here (constructor = injection context); inert until init()
    // flips `enabled` after the plugin probe succeeds.
    effect(() => {
      const instances = this.gateway.snapshot()?.instances;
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
        this.inForeground = isActive;
        if (!isActive) return;
        this.mayHaveEnded = true;
        // Whatever was missed or refused is put right from fresh data, never from what the app last
        // saw. With the Mac out of reach nothing changes; reconnecting brings its own snapshot.
        void this.gateway.refreshSnapshot().catch(() => undefined);
      });
      this.enabled = true;
      void this.reconcile(this.gateway.snapshot()?.instances);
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

  /** `instances` is undefined until the Mac has answered. */
  private async reconcile(instances: MobileInstanceDto[] | undefined): Promise<void> {
    if (this.busy) {
      this.runAgain = true;
      return;
    }
    this.busy = true;
    try {
      const hero = this.hero(instances ?? []);
      if (!hero) {
        if (this.current || (instances && this.mayHaveLeftover)) {
          await LiveActivity.end();
          this.current = null;
          this.mayHaveLeftover = false;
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
      const ended = this.mayHaveEnded || (previous?.midTurn === true && !next.midTurn);
      if (!previous || previous.instanceId !== next.instanceId || ended) {
        // Keep the activity on show; coming back to the foreground replaces it.
        if (!this.inForeground) return;
        this.mayHaveEnded = false;
        try {
          await LiveActivity.start({
            instanceId: hero.id,
            sessionName: hero.displayName,
            projectName: hero.projectName || '',
            status: next.status,
            displayLabel: next.displayLabel,
            displayTone: next.displayTone,
            detail: next.detail,
          });
        } catch (error) {
          this.mayHaveEnded = true;
          throw error;
        }
        this.mayHaveLeftover = false;
      } else if (
        previous.status !== next.status
        || previous.displayLabel !== next.displayLabel
        || previous.displayTone !== next.displayTone
        || previous.detail !== next.detail
      ) {
        await LiveActivity.update({ status: next.status, displayLabel: next.displayLabel, displayTone: next.displayTone, detail: next.detail });
      }
      this.current = next;
    } catch {
      /* ActivityKit denied (user setting) or transient failure — retry on next change */
    } finally {
      this.busy = false;
      if (this.runAgain) {
        this.runAgain = false;
        void this.reconcile(this.gateway.snapshot()?.instances);
      }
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
