import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderKeyIpcService, type ProviderKeyStatusView } from '../../core/services/ipc/provider-key-ipc.service';
import type { ProviderKeySaveResult, ProviderKeyTool } from '../../../../shared/types/provider-key.types';
import { ProviderKeyBoxComponent } from './provider-key-box.component';

const PLACEHOLDER_KEY = 'github_pat_' + 'A'.repeat(30);
// 3 December 2026, midday UTC, so the date reads the same in any time zone.
const SAVED_AT = Date.UTC(2026, 11, 3, 12, 0, 0);

const ipc = {
  status: vi.fn(async (): Promise<ProviderKeyStatusView | null> => ({ present: false })),
  save: vi.fn(async (): Promise<ProviderKeySaveResult> => ({ ok: true, savedAt: SAVED_AT })),
};

async function settle(fixture: ComponentFixture<ProviderKeyBoxComponent>): Promise<void> {
  for (let tick = 0; tick < 4; tick += 1) {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }
}

async function render(tool: ProviderKeyTool = 'copilot', accountId = 'work'): Promise<ComponentFixture<ProviderKeyBoxComponent>> {
  const fixture = TestBed.createComponent(ProviderKeyBoxComponent);
  fixture.componentRef.setInput('tool', tool);
  fixture.componentRef.setInput('accountId', accountId);
  fixture.detectChanges();
  await settle(fixture);
  return fixture;
}

function field(fixture: ComponentFixture<ProviderKeyBoxComponent>): HTMLInputElement {
  return fixture.nativeElement.querySelector('input') as HTMLInputElement;
}

async function paste(fixture: ComponentFixture<ProviderKeyBoxComponent>, value: string): Promise<void> {
  field(fixture).value = value;
  (fixture.nativeElement.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }));
  await settle(fixture);
}

function text(fixture: ComponentFixture<ProviderKeyBoxComponent>): string {
  return (fixture.nativeElement.textContent as string).replace(/\s+/g, ' ');
}

beforeEach(async () => {
  ipc.status.mockReset();
  ipc.status.mockResolvedValue({ present: false });
  ipc.save.mockReset();
  ipc.save.mockResolvedValue({ ok: true, savedAt: SAVED_AT });
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    imports: [ProviderKeyBoxComponent],
    providers: [{ provide: ProviderKeyIpcService, useValue: ipc }],
  }).compileComponents();
});

describe('ProviderKeyBoxComponent', () => {
  it('names the key from the guide and the tool from the shared names', async () => {
    const fixture = await render('copilot');
    expect(text(fixture)).toContain('GitHub Copilot key (fine-grained personal access token)');
    const cursor = await render('cursor', 'default');
    expect(text(cursor)).toContain('Cursor key (user API key)');
  });

  it('asks for the status of its own tool and account when it starts', async () => {
    await render('copilot', 'work');
    expect(ipc.status).toHaveBeenCalledWith('copilot', 'work');
  });

  it('says no key is saved yet when none is', async () => {
    const fixture = await render();
    expect(text(fixture)).toContain('No key saved yet');
  });

  it('shows the date a key was saved', async () => {
    ipc.status.mockResolvedValue({ present: true, savedAt: SAVED_AT });
    const fixture = await render();
    expect(text(fixture)).toContain('Saved on 3 December 2026');
    expect(text(fixture)).toContain('Replace key');
  });

  it('says so when the password vault could not be read, instead of claiming no key', async () => {
    ipc.status.mockResolvedValue({ present: false, unreadable: true });
    const fixture = await render();
    expect(text(fixture)).toContain('could not read the password vault');
    expect(text(fixture)).not.toContain('No key saved yet');
  });

  it('says so when the status could not be had at all', async () => {
    ipc.status.mockResolvedValue(null);
    const fixture = await render();
    expect(text(fixture)).toContain('could not check whether a key is saved');
  });

  it('has a labelled, masked field that is not remembered or spell-checked', async () => {
    const fixture = await render('copilot', 'work');
    const input = field(fixture);
    expect(input.type).toBe('password');
    expect(input.getAttribute('autocomplete')).toBe('off');
    expect(input.getAttribute('spellcheck')).toBe('false');
    const label = fixture.nativeElement.querySelector('label') as HTMLLabelElement;
    expect(label.getAttribute('for')).toBe(input.id);
    expect(input.id).toBe('provider-key-copilot-work');
  });

  it('sends the pasted key once, empties the field and refreshes the status after a save', async () => {
    ipc.status.mockResolvedValueOnce({ present: false }).mockResolvedValue({ present: true, savedAt: SAVED_AT });
    const fixture = await render('copilot', 'work');
    await paste(fixture, `  ${PLACEHOLDER_KEY}  `);
    expect(ipc.save).toHaveBeenCalledTimes(1);
    expect(ipc.save).toHaveBeenCalledWith('copilot', 'work', PLACEHOLDER_KEY);
    expect(field(fixture).value).toBe('');
    expect(ipc.status).toHaveBeenCalledTimes(2);
    expect(text(fixture)).toContain('Key saved in the password vault.');
    expect(text(fixture)).toContain('Saved on 3 December 2026');
  });

  it('shows the plain-words refusal and still empties the field when a save fails', async () => {
    ipc.save.mockResolvedValue({
      ok: false,
      problem: 'classic_github_token',
      message: 'That is an older classic GitHub token, and GitHub Copilot ignores those.',
    });
    const fixture = await render();
    await paste(fixture, PLACEHOLDER_KEY);
    const result = fixture.nativeElement.querySelector('[role="status"]') as HTMLElement;
    expect(result.textContent).toContain('older classic GitHub token');
    expect(result.classList.contains('is-error')).toBe(true);
    expect(field(fixture).value).toBe('');
    expect(ipc.status).toHaveBeenCalledTimes(1);
  });

  it('does not send an empty field', async () => {
    const fixture = await render();
    await paste(fixture, '   ');
    expect(ipc.save).not.toHaveBeenCalled();
    expect(text(fixture)).toContain('Paste the key first.');
  });

  it('keeps the key out of the component state and the page after saving', async () => {
    const fixture = await render();
    await paste(fixture, PLACEHOLDER_KEY);
    const component = fixture.componentInstance;
    expect(JSON.stringify([component.status(), component.result(), component.busy()])).not.toContain('github_pat_');
    expect(fixture.nativeElement.innerHTML).not.toContain(PLACEHOLDER_KEY);
  });

  it('announces the result politely to screen readers', async () => {
    const fixture = await render();
    const result = fixture.nativeElement.querySelector('[role="status"]') as HTMLElement;
    expect(result.getAttribute('aria-live')).toBe('polite');
  });

  it('lists the guide steps and the page to create the key on, behind a collapsible', async () => {
    const fixture = await render('copilot');
    const details = fixture.nativeElement.querySelector('details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toContain('How to create it');
    expect(details.querySelectorAll('li').length).toBe(5);
    expect(details.textContent).toContain('https://github.com/settings/personal-access-tokens/new');
    const link = details.querySelector('a') as HTMLAnchorElement;
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('says a Cursor key cannot be checked against an account, and a Copilot key does not', async () => {
    const cursor = await render('cursor', 'default');
    expect(text(cursor)).toContain('cannot check a Cursor key against an account');
    const copilot = await render('copilot', 'work');
    expect(text(copilot)).not.toContain('cannot check');
  });
});
