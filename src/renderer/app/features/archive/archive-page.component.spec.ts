import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { ArchiveIpcService } from '../../core/services/ipc/archive-ipc.service';
import { ConfirmService } from '../../shared/confirm/confirm.service';
import { ArchivePageComponent } from './archive-page.component';
import type { ArchivedSessionRow } from './archive-entry';

const rows: ArchivedSessionRow[] = [
  { id: 'a1', displayName: 'build-fix', workingDirectory: 'C:\\work\\widgets', createdAt: 1, archivedAt: 2, messageCount: 3 },
  { id: 'a2', displayName: 'docs-pass', workingDirectory: 'C:\\work\\handbook', createdAt: 1, archivedAt: 2, messageCount: 1 },
];

async function render(saved = true, list = rows) {
  const archiveList = vi.fn(async () => ({ success: true, data: list }));
  const archiveUpdateTags = vi.fn(async () => ({ success: true, data: { updated: saved } }));
  const archiveDelete = vi.fn(async () => ({ success: true, data: { deleted: false } }));
  TestBed.configureTestingModule({
    imports: [ArchivePageComponent],
    providers: [{ provide: ArchiveIpcService, useValue: { archiveList, archiveDelete, archiveUpdateTags } }],
  });
  const fixture = TestBed.createComponent(ArchivePageComponent);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, archiveList, archiveUpdateTags, archiveDelete };
}

const names = (host: HTMLElement) => [...host.querySelectorAll('.session-id')].map((e) => e.textContent?.trim());

describe('ArchivePageComponent', () => {
  it('lists the archives the main process returns, without a Restore that would do nothing', async () => {
    const { fixture } = await render();
    const host = fixture.nativeElement as HTMLElement;
    expect(names(host)).toEqual(['build-fix', 'docs-pass']);
    const labels = [...host.querySelectorAll('button')].map((b) => b.textContent?.trim());
    expect(labels).toContain('Delete');
    expect(labels).not.toContain('Restore');
  });

  it('searches the loaded list by folder, and clearing the box shows every archive again', async () => {
    const { fixture, archiveList } = await render();
    const host = fixture.nativeElement as HTMLElement;
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Search archives"]')!;

    input.value = 'handbook';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(names(host)).toEqual(['docs-pass']);

    input.value = '';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(names(host)).toEqual(['build-fix', 'docs-pass']);
    expect(archiveList).toHaveBeenCalledTimes(1);
  });

  it('saves a tag through the main process before showing it', async () => {
    const { fixture, archiveUpdateTags } = await render();
    const host = fixture.nativeElement as HTMLElement;
    host.querySelector<HTMLElement>('.archive-card')!.click();
    fixture.detectChanges();
    expect(host.querySelector('.drawer')?.textContent).toContain('C:\\work\\widgets');

    const input = host.querySelector<HTMLInputElement>('input[aria-label="Add tag"]')!;
    input.value = 'keep';
    input.dispatchEvent(new Event('input'));
    await fixture.componentInstance.addTag();
    fixture.detectChanges();

    expect(archiveUpdateTags).toHaveBeenCalledWith('a1', ['keep']);
    expect([...host.querySelectorAll('.drawer .tag-chip')].map((e) => e.textContent?.replace('×', '').trim())).toEqual(['keep']);

    await fixture.componentInstance.removeTag('keep');
    expect(archiveUpdateTags).toHaveBeenLastCalledWith('a1', []);
  });

  it('keeps the old tags and the typed tag, and says so inside the drawer, when the archive was not found', async () => {
    const { fixture } = await render(false);
    const page = fixture.componentInstance;
    page.selectEntry(page.filteredArchives()[0]);
    page.onNewTagInput({ target: { value: 'keep' } } as unknown as Event);
    await page.addTag();
    fixture.detectChanges();
    expect(page.selectedEntry()?.tags).toEqual([]);
    expect(page.newTagInput()).toBe('keep');
    expect((fixture.nativeElement as HTMLElement).querySelector('.drawer [role="alert"]')?.textContent?.trim())
      .toBe('That archive no longer exists. Refresh the list.');
  });

  it('stops filtering by a tag once no archive carries it', async () => {
    const { fixture } = await render(true, [{ ...rows[0], tags: ['keep'] }, rows[1]]);
    const page = fixture.componentInstance;
    page.toggleTagFilter('keep');
    expect(page.filteredArchives().map((entry) => entry.name)).toEqual(['build-fix']);
    page.selectEntry(page.filteredArchives()[0]);
    await page.removeTag('keep');
    expect(page.allTags()).toEqual([]);
    expect(page.filteredArchives().map((entry) => entry.name)).toEqual(['build-fix', 'docs-pass']);
    // Adding the tag to another archive later does not switch the old filter back on.
    page.selectEntry(page.filteredArchives()[1]);
    page.onNewTagInput({ target: { value: 'keep' } } as unknown as Event);
    await page.addTag();
    expect(page.activeTagFilters()).toEqual([]);
    expect(page.filteredArchives().map((entry) => entry.name)).toEqual(['build-fix', 'docs-pass']);
  });

  it('does not report a delete the main process did not make', async () => {
    const { fixture, archiveDelete } = await render();
    const page = fixture.componentInstance;
    const pending = page.deleteEntry(new Event('click'), page.filteredArchives()[0]);
    TestBed.inject(ConfirmService).resolve(true);
    await pending;
    expect(archiveDelete).toHaveBeenCalledWith('a1');
    expect(page.infoMessage()).toBeNull();
    expect(page.errorMessage()).toBe('The archive could not be deleted. Refresh the list and try again.');
  });

  it('opens its drawer below the window title bar and above the startup notice, where the close button can be clicked', () => {
    const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), './archive-page.component.ts'), 'utf8');
    expect(source).toMatch(/\.drawer \{[^}]*top: var\(--title-bar-height, 0px\)/);
    // Above the startup notice (z-index 1001), below the confirm box (1200) that Delete opens.
    expect(source).toMatch(/\.drawer \{[^}]*z-index: 1101;/);
  });

  it('moves focus into the drawer, keeps Escape inside it, and gives focus back to the card', async () => {
    const { fixture } = await render();
    document.body.appendChild(fixture.nativeElement);
    try {
      const host = fixture.nativeElement as HTMLElement;
      const card = host.querySelector<HTMLElement>('.archive-card')!;
      card.focus();
      card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      fixture.detectChanges();
      await fixture.whenStable();
      expect(document.activeElement?.classList.contains('drawer-close')).toBe(true);
      expect(host.querySelector('.drawer')?.getAttribute('role')).toBe('dialog');

      // The close button's hint opens with focus and takes the first Escape, as every hint in the app does.
      const escape = () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      escape();
      fixture.detectChanges();
      expect(host.querySelector('.drawer')).not.toBeNull();
      escape();
      fixture.detectChanges();
      await fixture.whenStable();
      expect(host.querySelector('.drawer')).toBeNull();
      expect(document.activeElement).toBe(card);
    } finally { fixture.nativeElement.remove(); }
  });

  it('clears an earlier page error when a drawer opens, and refuses a 51st tag in plain words', async () => {
    const tags = Array.from({ length: 50 }, (_, i) => `t${i}`);
    const { fixture, archiveUpdateTags } = await render(true, [{ ...rows[0], tags }]);
    const page = fixture.componentInstance;
    page.errorMessage.set('Failed to load archives.');
    page.selectEntry(page.filteredArchives()[0]);
    expect(page.errorMessage()).toBeNull();
    page.onNewTagInput({ target: { value: 'one-more' } } as unknown as Event);
    await page.addTag();
    expect(archiveUpdateTags).not.toHaveBeenCalled();
    expect(page.errorMessage()).toBe('An archive can have up to 50 tags. Remove one first.');
    expect(page.newTagInput()).toBe('one-more');
  });

  it('keeps a click on the drawer\'s text inside the drawer, so Escape cannot reach a focusable Settings page', async () => {
    const { fixture } = await render();
    const settingsPage = document.createElement('div');
    settingsPage.tabIndex = 0;
    const reachedSettings = vi.fn();
    settingsPage.addEventListener('keydown', reachedSettings);
    settingsPage.appendChild(fixture.nativeElement);
    document.body.appendChild(settingsPage);
    try {
      const page = fixture.componentInstance;
      page.selectEntry(page.filteredArchives()[0]);
      fixture.detectChanges();
      await fixture.whenStable();
      const drawer = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('.drawer')!;
      // What a browser focuses for a click on text that cannot take focus itself: the nearest focusable ancestor.
      const label = drawer.querySelector('.detail-label')!;
      let target: Element | null = label;
      while (target && !(target instanceof HTMLElement && target.matches('[tabindex], button, input, a[href]'))) {
        target = target.parentElement;
      }
      expect(target).toBe(drawer);
      drawer.focus();
      drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      fixture.detectChanges();
      expect(page.selectedEntry()).toBeNull();
      expect(reachedSettings).not.toHaveBeenCalled();
    } finally { settingsPage.remove(); }
  });

  it('keeps focus in the drawer after a right click on the dimmed area, so Escape cannot reach a focusable Settings page', async () => {
    const { fixture } = await render();
    const settingsPage = document.createElement('div');
    settingsPage.tabIndex = 0;
    const reachedSettings = vi.fn();
    settingsPage.addEventListener('keydown', reachedSettings);
    settingsPage.appendChild(fixture.nativeElement);
    document.body.appendChild(settingsPage);
    try {
      const page = fixture.componentInstance;
      page.selectEntry(page.filteredArchives()[0]);
      fixture.detectChanges();
      await fixture.whenStable();
      const host = fixture.nativeElement as HTMLElement;
      const overlay = host.querySelector<HTMLElement>('.drawer-overlay')!;
      const focusedBefore = document.activeElement;
      expect(host.querySelector('.drawer')!.contains(focusedBefore)).toBe(true);
      // A press the page does not refuse moves focus to the nearest focusable ancestor: here the Settings page.
      const press = new MouseEvent('mousedown', { button: 2, bubbles: true, cancelable: true });
      overlay.dispatchEvent(press);
      expect(press.defaultPrevented).toBe(true);
      fixture.detectChanges();
      expect(page.selectedEntry()).not.toBeNull();
      (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      fixture.detectChanges();
      expect(page.selectedEntry()).toBeNull();
      expect(reachedSettings).not.toHaveBeenCalled();
    } finally { settingsPage.remove(); }
  });

  it('closes the drawer on Escape once focus has dropped to the page', async () => {
    const { fixture } = await render();
    document.body.appendChild(fixture.nativeElement);
    try {
      const page = fixture.componentInstance;
      page.selectEntry(page.filteredArchives()[0]);
      fixture.detectChanges();
      await fixture.whenStable();
      (document.activeElement as HTMLElement | null)?.blur();
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      fixture.detectChanges();
      expect(page.selectedEntry()).toBeNull();
    } finally { fixture.nativeElement.remove(); }
  });

  it('puts focus in the search box after deleting from the drawer', async () => {
    const { fixture, archiveDelete } = await render();
    archiveDelete.mockResolvedValueOnce({ success: true, data: { deleted: true } });
    document.body.appendChild(fixture.nativeElement);
    try {
      const page = fixture.componentInstance;
      page.selectEntry(page.filteredArchives()[0]);
      fixture.detectChanges();
      await fixture.whenStable();
      const pending = page.deleteEntry(new Event('click'), page.selectedEntry()!);
      TestBed.inject(ConfirmService).resolve(true);
      await pending;
      fixture.detectChanges();
      await fixture.whenStable();
      expect(page.infoMessage()).toBe('Archive deleted.');
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Search archives');
    } finally { fixture.nativeElement.remove(); }
  });

  // Settings hosts this page and closes itself on an Escape that reaches it.
  it('keeps Escape inside the drawer so a hosting Settings page stays open', async () => {
    const { fixture } = await render();
    const host = fixture.nativeElement as HTMLElement;
    const page = fixture.componentInstance;
    page.selectEntry(page.filteredArchives()[0]);
    fixture.detectChanges();
    const reachedSettings = vi.fn();
    host.addEventListener('keydown', reachedSettings);
    host.querySelector('input[aria-label="Add tag"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(page.selectedEntry()).toBeNull();
    expect(reachedSettings).not.toHaveBeenCalled();
  });

  it('leaves Enter on a card\'s Delete button to the button, without opening the drawer', async () => {
    const { fixture } = await render();
    const host = fixture.nativeElement as HTMLElement;
    const del = [...host.querySelectorAll<HTMLButtonElement>('.archive-card button')].find((b) => b.textContent?.trim() === 'Delete')!;
    del.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    fixture.detectChanges();
    expect(fixture.componentInstance.selectedEntry()).toBeNull();
    host.querySelector<HTMLElement>('.archive-card')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(fixture.componentInstance.selectedEntry()?.id).toBe('a1');
  });
});
