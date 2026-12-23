import { Injectable, computed, linkedSignal, inject, signal } from '@angular/core';
import { GatewayClient } from '../../core/gateway-client.service';
import { isOwnerPhone } from '../../core/owner';
import { HostStore } from '../../core/host-store';
import type {
  MobileDocReviewDecisionRequest,
  MobileDocReviewDetailDto,
  MobileDocReviewSummaryDto,
} from '../../core/models';

@Injectable({ providedIn: 'root' })
export class DocReviewStore {
  private readonly gateway = inject(GatewayClient);
  private readonly hosts = inject(HostStore);
  readonly online = this.gateway.online;
  readonly hostName = computed(() => this.hosts.activeHost()?.name ?? '');
  private readonly ownerId = computed(() => isOwnerPhone(this.gateway.snapshot?.()) ? this.hosts.activeHost()?.id : undefined);
  readonly reviews = linkedSignal<MobileDocReviewSummaryDto[]>(() => { this.ownerId(); return []; });
  readonly detail = linkedSignal<MobileDocReviewDetailDto | null>(() => { this.ownerId(); return null; });
  readonly status = signal<'idle' | 'loading' | 'ready' | 'error'>('idle');
  readonly listError = linkedSignal<string | null>(() => { this.ownerId(); return null; });
  readonly error = linkedSignal<string | null>(() => { this.ownerId(); return null; });
  readonly pending = signal(false);

  private listGeneration = 0;
  private detailGeneration = 0;

  async refresh(): Promise<void> {
    const hostId = this.ownerId();
    const generation = ++this.listGeneration;
    const current = () => generation === this.listGeneration && hostId === this.ownerId();
    if (!hostId || !this.gateway.online()) {
      this.status.set('idle');
      return;
    }
    this.status.set(this.reviews().length ? 'ready' : 'loading');
    try {
      const reviews = await this.gateway.docReviews();
      if (!current()) return;
      this.reviews.set(reviews);
      this.status.set('ready');
      this.listError.set(null);
    } catch (error) {
      if (!current()) return;
      this.status.set('error');
      this.listError.set(error instanceof Error ? error.message : 'Reviews could not be loaded');
    }
  }

  async open(id: string): Promise<void> {
    const hostId = this.ownerId();
    const generation = ++this.detailGeneration;
    const current = () => generation === this.detailGeneration && hostId === this.ownerId();
    this.detail.set(null);
    if (!hostId) {
      this.error.set('This review is unavailable.');
      return;
    }
    this.error.set(null);
    try {
      const detail = await this.gateway.docReview(id);
      if (!current()) return;
      this.detail.set(detail);
      this.error.set(null);
    } catch (error) {
      if (current()) this.error.set(error instanceof Error ? error.message : 'Review could not be loaded');
    }
  }

  async submit(id: string, body: MobileDocReviewDecisionRequest): Promise<boolean> {
    const review = this.detail()?.review;
    if (!this.online() || this.pending() || review?.id !== id || review.status !== 'pending') return false;
    this.pending.set(true);
    this.error.set(null);
    try {
      await this.gateway.submitDocReview(id, body);
      if (review !== this.detail()?.review) return false;
      await this.refresh();
      return review === this.detail()?.review;
    } catch (error) {
      if (review === this.detail()?.review) this.error.set(error instanceof Error ? error.message : 'Review could not be submitted');
      return false;
    } finally {
      this.pending.set(false);
    }
  }
}
