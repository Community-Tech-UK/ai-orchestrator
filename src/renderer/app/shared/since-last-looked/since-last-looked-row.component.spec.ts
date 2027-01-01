import { ChangeDetectionStrategy, Component, DestroyRef, signal, ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { Router, RouterOutlet, provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AwayRunCard } from '../../../../shared/types/away-recap-summary';
import type { SinceLastLookedSummary } from '../../../../shared/types/since-last-looked.types';
import { NoticeSlotService } from '../../core/notices/notice-slot.service';
import { SinceLastLookedIpcService } from '../../core/services/ipc/since-last-looked-ipc.service';
import { SessionNavigator } from '../../core/services/session-navigator.service';
import { SinceLastLookedPageComponent } from '../../features/since-last-looked/since-last-looked-page.component';
import { NeedsYouStore } from '../../features/workboard/needs-you.store';
import { SinceLastLookedRowComponent } from './since-last-looked-row.component';

// Styles, and the page's own template, which its own spec covers: here the page only reads, and marks as it is left.
await resolveComponentResources(() => Promise.resolve(''));

const NOW = Date.UTC(2026, 11, 23, 9, 0);

function summaryOf(finished: number, lines = 0, loops = 0): SinceLastLookedSummary {
  return {
    since: NOW - 3_600_000,
    now: NOW,
    finished: { total: finished, jobs: [] },
    lines: Array.from({ length: lines }, (_, i) => ({ key: `line-${i}`, text: 'Something happened.', at: NOW })),
    loops: Array.from({ length: loops }, (_, i) => ({ runId: `run-${i}` }) as AwayRunCard),
  };
}

@Component({ standalone: true, template: '', changeDetection: ChangeDetectionStrategy.OnPush })
class BlankComponent {}

/** The row beside the pages, as the app's shell has them. */
@Component({
  standalone: true,
  imports: [RouterOutlet, SinceLastLookedRowComponent],
  template: '<app-since-last-looked-row /><router-outlet />',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class ShellComponent {}

describe('SinceLastLookedRowComponent', () => {
  let fixture: ComponentFixture<ShellComponent>;
  let router: Router;
  /** What main would answer a read with now. */
  let held: SinceLastLookedSummary;
  const get = vi.fn();
  const mark = vi.fn();

  const element = () => fixture.nativeElement as HTMLElement;
  const line = () => element().querySelector('.since-row__line')?.textContent?.trim() ?? null;
  const button = (text: string) =>
    [...element().querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === text)!;

  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };

  const goTo = async (url: string) => {
    await router.navigateByUrl(url);
    await settle();
  };

  const comeToFront = async () => {
    window.dispatchEvent(new Event('focus'));
    await settle();
  };

  const create = async (summary = summaryOf(2)) => {
    held = summary;
    fixture = TestBed.createComponent(ShellComponent);
    await settle();
  };

  beforeEach(async () => {
    get.mockReset().mockImplementation(async () => ({ success: true, data: held }));
    mark.mockReset().mockImplementation(async () => {
      held = summaryOf(0);
      return { success: true };
    });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: '', component: BlankComponent },
          { path: 'since-last-looked', component: SinceLastLookedPageComponent },
        ]),
        { provide: SinceLastLookedIpcService, useValue: { get, mark } },
        { provide: NeedsYouStore, useValue: {} },
        { provide: SessionNavigator, useValue: {} },
      ],
    });
    router = TestBed.inject(Router);
    await router.navigateByUrl('/');
  });

  it('is hidden when nothing has finished and nothing else happened', async () => {
    await create(summaryOf(0));

    expect(element().textContent?.trim()).toBe('');
  });

  it.each([
    [3, 0, 0, 'Since you last looked: 3 finished.'],
    [0, 1, 0, 'Since you last looked: 1 other thing.'],
    [0, 0, 1, 'Since you last looked: 1 other thing.'],
    [0, 2, 1, 'Since you last looked: 3 other things.'],
    [1, 1, 0, 'Since you last looked: 1 finished, 1 other thing.'],
    [41, 1, 1, 'Since you last looked: 41 finished, 2 other things.'],
  ])('words %i finished, %i lines and %i loop runs', async (finished, lines, loops, expected) => {
    await create(summaryOf(finished, lines, loops));

    expect(line()).toBe(expected);
  });

  it('has its two buttons, with Dismiss named for what it dismisses', async () => {
    await create();

    expect([...element().querySelectorAll('button')].map((b) => b.textContent?.trim()))
      .toEqual(['See what happened', 'Dismiss']);
    expect(button('Dismiss').getAttribute('aria-label')).toBe('Dismiss since you last looked');
  });

  it('opens the page, and is hidden while the page is open and once it has been seen', async () => {
    await create();

    button('See what happened').click();
    await settle();
    expect(router.url).toBe('/since-last-looked');
    expect(line()).toBeNull();

    await goTo('/');
    expect(mark.mock.calls).toEqual([[NOW]]);
    expect(line()).toBeNull();
  });

  it.each([
    '/since-last-looked?from=menu#top',
    '/since-last-looked;source=notice',
    '/since-last-looked;source=notice?from=menu#top',
  ])('is hidden on the page reached as %s', async (url) => {
    await create();

    await goTo(url);

    expect(line()).toBeNull();
  });

  it('is hidden from the start when the window opens on the page', async () => {
    await router.navigateByUrl('/since-last-looked;source=notice');

    await create();

    expect(line()).toBeNull();
  });

  it('marks what it showed as looked at when dismissed', async () => {
    await create();

    button('Dismiss').click();
    await settle();

    expect(mark.mock.calls).toEqual([[NOW]]);
    expect(line()).toBeNull();
  });

  it('comes back, when the dismissal could not be saved, the next time Harness comes to the front', async () => {
    mark.mockResolvedValue({ success: false });
    await create();

    button('Dismiss').click();
    await settle();
    expect(line()).toBeNull();

    await comeToFront();
    expect(line()).toBe('Since you last looked: 2 finished.');
  });

  it('shows no stale line as the page is left, while the looked time is still being saved', async () => {
    await create();
    await goTo('/since-last-looked');
    mark.mockReturnValue(new Promise(() => undefined));

    await goTo('/');

    expect(mark).toHaveBeenCalledTimes(1);
    expect(line()).toBeNull();
  });

  /** Every save from now on leaves main holding something newer than what was shown. */
  const somethingElseLands = () => mark.mockImplementation(async () => {
    held = summaryOf(1);
    return { success: true };
  });

  it('does not appear as the page is left for something that landed during the visit', async () => {
    await create();
    await goTo('/since-last-looked');
    somethingElseLands();

    await goTo('/');
    expect(line()).toBeNull();

    await comeToFront();
    expect(line()).toBe('Since you last looked: 1 finished.');
  });

  it('leaves it to the page, when Harness comes to the front there, to show and mark what landed', async () => {
    await create(summaryOf(0));
    await goTo('/since-last-looked');
    held = { ...summaryOf(5), now: NOW + 1 };
    await comeToFront();
    expect(line()).toBeNull();

    await goTo('/');

    expect(mark.mock.calls).toEqual([[NOW + 1]]);
    expect(line()).toBeNull();
  });

  describe('when the page is left without having read anything', () => {
    const PAGE_READS = [
      ['failed', () => Promise.resolve({ success: false, error: { message: 'no' } })],
      ['has not answered', () => new Promise(() => undefined)],
    ] as const;

    it.each(PAGE_READS)('waits for the next time Harness comes to the front (page read %s)', async (_how, pageRead) => {
      await create(summaryOf(0));
      get.mockImplementationOnce(pageRead);
      await goTo('/since-last-looked');
      // Harness comes to the front on the page, where the row does not show. The row, created first, reads first.
      held = summaryOf(2);
      get.mockImplementationOnce(async () => ({ success: true, data: held })).mockImplementationOnce(pageRead);
      await comeToFront();
      expect(line()).toBeNull();

      await goTo('/');
      expect(line()).toBeNull();

      await comeToFront();
      expect(line()).toBe('Since you last looked: 2 finished.');
      expect(mark).not.toHaveBeenCalled();
    });

    it('does the same for a line that was there before the page was opened', async () => {
      await create();
      get.mockImplementationOnce(PAGE_READS[0][1]);
      await goTo('/since-last-looked');

      await goTo('/');
      expect(line()).toBeNull();

      await comeToFront();
      expect(line()).toBe('Since you last looked: 2 finished.');
    });

    it('ignores a read of its own that was still on its way', async () => {
      await create(summaryOf(0));
      get.mockImplementationOnce(PAGE_READS[0][1]);
      await goTo('/since-last-looked');
      let answer: (response: unknown) => void = () => undefined;
      get.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }))
        .mockImplementationOnce(PAGE_READS[0][1]);
      await comeToFront();

      await goTo('/');
      answer({ success: true, data: summaryOf(2) });
      await settle();

      expect(line()).toBeNull();
      expect(mark).not.toHaveBeenCalled();
    });
  });

  it('does not come straight back after Dismiss for something that landed since it was read', async () => {
    await create();
    somethingElseLands();

    button('Dismiss').click();
    await settle();
    expect(line()).toBeNull();

    await comeToFront();
    expect(line()).toBe('Since you last looked: 1 finished.');
  });

  it('reads once at the start and again each time the window comes to the front', async () => {
    await create(summaryOf(0));
    expect(get).toHaveBeenCalledTimes(1);

    held = summaryOf(1);
    await settle();
    expect(line()).toBeNull();

    window.dispatchEvent(new Event('focus'));
    await settle();

    expect(get).toHaveBeenCalledTimes(2);
    expect(line()).toBe('Since you last looked: 1 finished.');
  });

  it('waits behind a decision like every other notice, under its own name', async () => {
    const slots = TestBed.inject(NoticeSlotService);
    const approvalWaiting = signal(true);
    slots.register('permission-approvals', approvalWaiting, TestBed.inject(DestroyRef));
    await create();

    expect(line()).toBeNull();
    expect(slots.hidden().map((notice) => notice.label)).toEqual(['Since you last looked']);

    approvalWaiting.set(false);
    await settle();
    expect(line()).toBe('Since you last looked: 2 finished.');
  });
});
