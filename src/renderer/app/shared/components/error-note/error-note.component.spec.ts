import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import type { PresentedError } from '../../../../../shared/present-error';
import { ErrorNoteComponent } from './error-note.component';

describe('ErrorNoteComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

  function mount(inputs: { error?: unknown; action?: string; retryAt?: number; presented?: PresentedError }) {
    const fixture = TestBed.createComponent(ErrorNoteComponent);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('has no alert without an error', () => {
    expect(mount({}).querySelector('[role="alert"]')).toBeNull();
    expect(mount({ error: null }).textContent).toBe('');
  });

  it('shows the failed action and advice, keeping diagnostics in closed Details', () => {
    const host = mount({ error: new Error('Diagnostic text'), action: 'save the folder list' });
    expect(host.querySelector('.error-note[role="alert"] strong')?.textContent).toBe("Couldn't save the folder list.");
    expect(host.querySelector('p')?.textContent).toBe('What to do: Check Details, then try again.');
    expect(host.querySelector('details')?.open).toBe(false);
    expect(host.querySelector('details summary')?.textContent).toBe('Details');
    expect(host.querySelector('details pre')?.textContent).toBe('Diagnostic text');
    expect(host.querySelector('button')).toBeNull();
  });

  it('shows a prepared presentation unchanged and omits empty Details', () => {
    const host = mount({ presented: { category: 'git', headline: 'Custom headline', whatToDo: 'Next step', rawDetail: '' } });
    expect(host.querySelector('strong')?.textContent).toBe('Custom headline');
    expect(host.querySelector('p')?.textContent).toBe('Next step');
    expect(host.querySelector('details')).toBeNull();
  });

  it('shows an explained sentence once outside closed Details, with no advice', () => {
    const message = 'Answer this one on the Plan Queue page.';
    const host = mount({ error: { code: 'explained', message } });
    expect(host.querySelector('strong')?.textContent).toBe(message);
    expect(host.querySelector('p')).toBeNull();
    expect(host.querySelector('details')?.open).toBe(false);
    expect(host.querySelector('details pre')?.textContent).toBe(message);
  });

  it('recognises Git text and shows a scheduled retry', () => {
    const retryAt = Date.now() + 60_000;
    const time = new Date(retryAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
    const host = mount({ error: 'fatal: not a git repository', retryAt });
    expect(host.querySelector('strong')?.textContent).toBe("Git couldn't finish that step.");
    expect(host.querySelector('p')?.textContent).toBe(`No action needed: Harness will try again at ${time}.`);
  });
});
