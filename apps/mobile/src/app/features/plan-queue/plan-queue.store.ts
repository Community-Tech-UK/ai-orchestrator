import { Injectable, computed, linkedSignal, effect, inject, signal, untracked } from '@angular/core';
import { GatewayClient } from '../../core/gateway-client.service';
import { isOwnerPhone } from '../../core/owner';
import { HostStore } from '../../core/host-store';
import type { MobilePlanQueueControlRequest, MobilePlanQueueDirectChangeChoice, MobilePlanQueueItemDto, MobilePlanQueueRunDto } from '../../core/models';

@Injectable({ providedIn: 'root' })
export class PlanQueueStore {
  private readonly gateway = inject(GatewayClient);
  private readonly hosts = inject(HostStore);
  readonly online = this.gateway.online;
  readonly hostName = computed(() => this.hosts.activeHost()?.name ?? '');
  private readonly ownerId = computed(() => isOwnerPhone(this.gateway.snapshot?.()) ? this.hosts.activeHost()?.id : undefined);
  private generation = 0;
  readonly runs = linkedSignal<MobilePlanQueueRunDto[]>(() => { this.ownerId(); return []; });
  readonly diffstat = linkedSignal(() => { this.ownerId(); return ''; });
  readonly status = signal<'idle' | 'loading' | 'ready' | 'error'>('idle');
  readonly error = linkedSignal<string | null>(() => { this.ownerId(); return null; });
  readonly pending = signal(false);
  readonly controlsDisabled = computed(() => !this.online() || this.status() !== 'ready' || this.pending());

  constructor() {
    effect(() => {
      this.ownerId();
      this.gateway.online();
      this.gateway.planQueueEvent?.();
      // refresh() reads runs() and writes it after the fetch; tracked, that read would refetch forever (LT-1297).
      untracked(() => void this.refresh());
    });
  }

  item(id: string): MobilePlanQueueItemDto | null {
    for (const run of this.runs()) {
      const item = run.items.find((candidate) => candidate.id === id);
      if (item) return item;
    }
    return null;
  }

  async refresh(): Promise<void> {
    const generation = ++this.generation;
    const hostId = this.ownerId();
    if (typeof this.gateway.planQueue !== 'function' || !hostId || !this.gateway.online()) {
      this.status.set('idle');
      return;
    }
    if (!this.runs().length) this.status.set('loading');
    try {
      const body = await this.gateway.planQueue();
      if (generation !== this.generation || hostId !== this.ownerId()) return;
      this.runs.set(body.runs);
      this.status.set('ready');
      this.error.set(null);
    } catch (error) {
      if (generation !== this.generation || hostId !== this.ownerId()) return;
      this.status.set('error');
      this.error.set(error instanceof Error ? error.message : 'Plan queue could not be loaded');
    }
  }

  async answer(itemId: string, optionId: string): Promise<boolean> {
    return this.act(async () => { await this.gateway.answerPlanQueue(itemId, optionId); });
  }

  async chooseDirectChange(itemId: string, choice: MobilePlanQueueDirectChangeChoice): Promise<boolean> {
    return this.act(async () => { await this.gateway.choosePlanQueueDirectChange(itemId, choice); });
  }

  async control(id: string, action: MobilePlanQueueControlRequest['action']): Promise<boolean> {
    return this.act(async () => { await this.gateway.controlPlanQueue(id, action); });
  }

  private diffGeneration = 0;

  async loadDiffstat(itemId: string): Promise<void> {
    const generation = ++this.diffGeneration;
    const hostId = this.ownerId();
    if (!hostId) return;
    const current = () => generation === this.diffGeneration && hostId === this.ownerId();
    this.diffstat.set('');
    try {
      const body = await this.gateway.planQueueDiffstat(itemId);
      if (current()) this.diffstat.set(body.diffstat);
    } catch (error) {
      if (current()) this.error.set(error instanceof Error ? error.message : 'Diffstat could not be loaded');
    }
  }

  private async act(run: () => Promise<void>): Promise<boolean> {
    const hostId = this.ownerId();
    if (!hostId || this.controlsDisabled()) return false;
    this.pending.set(true);
    this.error.set(null);
    try {
      await run();
      if (hostId !== this.ownerId()) return false;
      await this.refresh();
      return true;
    } catch (error) {
      if (hostId === this.ownerId()) this.error.set(error instanceof Error ? error.message : 'Plan queue action failed');
      return false;
    } finally {
      this.pending.set(false);
    }
  }
}
