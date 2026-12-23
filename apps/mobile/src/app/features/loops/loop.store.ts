import { Injectable, computed, linkedSignal, effect, inject, signal, untracked } from '@angular/core';
import { GatewayClient } from '../../core/gateway-client.service';
import { isOwnerPhone } from '../../core/owner';
import { HostStore } from '../../core/host-store';
import type { MobileLoopDetailDto, MobileLoopRunDto } from '../../core/models';

@Injectable({ providedIn: 'root' })
export class LoopStore {
  private readonly gateway = inject(GatewayClient);
  private readonly hosts = inject(HostStore);
  readonly online = this.gateway.online;
  readonly hostName = computed(() => this.hosts.activeHost()?.name ?? '');
  private readonly ownerId = computed(() => isOwnerPhone(this.gateway.snapshot?.()) ? this.hosts.activeHost()?.id : undefined);
  private generation = 0;
  private detailGeneration = 0;
  readonly runs = linkedSignal<MobileLoopRunDto[]>(() => { this.ownerId(); return []; });
  readonly detail = linkedSignal<MobileLoopDetailDto | null>(() => { this.ownerId(); return null; });
  readonly status = signal<'idle' | 'loading' | 'ready' | 'error'>('idle');
  readonly listError = linkedSignal<string | null>(() => { this.ownerId(); return null; });
  readonly error = linkedSignal<string | null>(() => { this.ownerId(); return null; });
  readonly pendingId = signal<string | null>(null);

  constructor() {
    effect(() => {
      this.ownerId();
      this.gateway.online();
      this.gateway.loopEvent?.();
      // refresh() reads runs() and writes it after the fetch; tracked, that read would refetch forever (LT-1297).
      untracked(() => void this.refresh());
    });
  }

  private readonly sessionNames = computed(() => new Map(
    this.gateway.snapshot?.()?.instances?.map(item => [item.id, item.displayName]),
  ));

  title(run: MobileLoopRunDto): string {
    return this.sessionNames().get(run.chatId) || run.workspaceCwd?.split(/[\\/]/).filter(Boolean).at(-1) || 'Loop';
  }

  async refresh(): Promise<void> {
    const generation = ++this.generation;
    const hostId = this.ownerId();
    if (typeof this.gateway.loops !== 'function' || !hostId || !this.gateway.online()) {
      this.status.set('idle');
      return;
    }
    this.status.set(this.runs().length ? 'ready' : 'loading');
    try {
      const runs = await this.gateway.loops();
      if (generation !== this.generation || hostId !== this.ownerId()) return;
      this.runs.set(runs);
      const detail = this.detail();
      const current = detail && runs.find(run => run.id === detail.run.id);
      if (detail && current) this.detail.set({ ...detail, run: current });
      this.status.set('ready');
      this.listError.set(null);
    } catch (error) {
      if (generation !== this.generation || hostId !== this.ownerId()) return;
      this.status.set('error');
      this.listError.set(error instanceof Error ? error.message : 'Loops could not be loaded');
    }
  }

  async open(id: string): Promise<void> {
    // Its own counter: a list refresh (every loop event) must not discard the detail being loaded.
    const generation = ++this.detailGeneration;
    const hostId = this.ownerId();
    const current = () => generation === this.detailGeneration && hostId === this.ownerId();
    this.detail.set(null);
    if (!hostId) {
      this.error.set('This loop is unavailable.');
      return;
    }
    this.error.set(null);
    try {
      const detail = await this.gateway.loop(id);
      if (!current()) return;
      this.detail.set(detail);
    } catch (error) {
      if (!current()) return;
      this.error.set(error instanceof Error ? error.message : 'Loop could not be loaded');
    }
  }

  async control(id: string, action: 'pause' | 'resume' | 'stop'): Promise<boolean> {
    const hostId = this.ownerId();
    if (!hostId || !this.online() || this.pendingId() || this.detail()?.run.id !== id) return false;
    this.pendingId.set(id);
    this.error.set(null);
    try {
      const outcome = await this.gateway.controlLoop(id, action);
      if (hostId !== this.ownerId()) return false;
      await this.refresh();
      if (this.detail()?.run.id === id) await this.open(id);
      // After the reload, which clears old errors, so a refusal's reason stays on screen.
      if (!outcome.ok && hostId === this.ownerId()) this.error.set(outcome.error);
      return outcome.ok;
    } catch (error) {
      if (hostId === this.ownerId()) this.error.set(error instanceof Error ? error.message : 'Loop control failed');
      return false;
    } finally {
      this.pendingId.set(null);
    }
  }
}
