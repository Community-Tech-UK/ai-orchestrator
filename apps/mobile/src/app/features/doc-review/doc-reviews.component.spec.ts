import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { GatewayClient } from '../../core/gateway-client.service';
import { HostStore } from '../../core/host-store';
import { DocReviewDetailComponent } from './doc-review-detail.component';
import { DocReviewsComponent } from './doc-reviews.component';

afterEach(() => TestBed.resetTestingModule());

function setup() {
  const review = { id: 'one', title: 'Release notes', status: 'changes_requested' };
  const gateway = {
    online: signal(true), snapshot: signal({ isOwner: true }),
    docReview: vi.fn().mockResolvedValue({ review, items: [] }),
    docReviews: vi.fn().mockResolvedValue([{ ...review, status: 'pending' }]),
  };
  TestBed.configureTestingModule({ providers: [
    { provide: HostStore, useValue: { activeHost: signal({ id: 'a', name: 'Studio' }) } },
    { provide: GatewayClient, useValue: gateway },
  ] });
  return gateway;
}

it('offers retry after a failed review load, then shows the decision without submit controls', async () => {
  const gateway = setup();
  gateway.docReview.mockRejectedValueOnce(new Error('Could not load'));
  const fixture = TestBed.createComponent(DocReviewDetailComponent);
  fixture.componentRef.setInput('id', 'one');
  fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  expect(root.querySelector('[role=alert]')?.textContent).toContain('Could not load');
  [...root.querySelectorAll('button')].find(button => button.textContent === 'Retry')!.click();
  await fixture.whenStable(); fixture.detectChanges();
  expect(root.textContent).toContain('Changes requested');
  expect(root.textContent).not.toContain('Approve all');
});

it('shows pending reviews in plain words and clears them for a restricted profile', async () => {
  const gateway = setup();
  const fixture = TestBed.createComponent(DocReviewsComponent);
  fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
  expect(fixture.nativeElement.textContent).toContain('Release notes · Waiting for your review');
  gateway.snapshot.set({ isOwner: false }); fixture.detectChanges();
  expect(fixture.nativeElement.textContent).not.toContain('Release notes');
});

it('keeps comments editable but does not offer to submit an offline review', async () => {
  const gateway = setup();
  gateway.docReview.mockResolvedValue({ review: { id: 'one', title: 'Notes', status: 'pending' }, items: [] });
  const fixture = TestBed.createComponent(DocReviewDetailComponent);
  fixture.componentRef.setInput('id', 'one');
  fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
  gateway.online.set(false); fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  expect([...root.querySelectorAll<HTMLButtonElement>('.choices button')].map(button => button.disabled)).toEqual([true, true, true]);
  expect(root.querySelector('textarea')?.disabled).toBe(false);
});
