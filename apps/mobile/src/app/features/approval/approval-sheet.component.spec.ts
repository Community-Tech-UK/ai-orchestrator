import { NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { ApprovalDraft } from '../../core/approval-presentation.store';
import type { MobilePromptDto } from '../../core/models';
import { ApprovalSheetComponent } from './approval-sheet.component';

const PROMPT: MobilePromptDto = { id: 'p', instanceId: 's', requestId: 'r', kind: 'permission', title: 'Review action', message: 'A requested action', createdAt: 0 };

function render(prompt: MobilePromptDto, pending = false) {
  // The Vitest transform does not register Angular signal-input metadata. Supply
  // signal values directly, retaining the real component template and handlers.
  // The shared native sheet has independent modal/focus tests.
  TestBed.overrideComponent(ApprovalSheetComponent, { set: { imports: [], schemas: [NO_ERRORS_SCHEMA] } });
  const fixture = TestBed.createComponent(ApprovalSheetComponent);
  const promptValue = signal(prompt);
  const draft = signal<ApprovalDraft>({ scope: 'session', answers: { 0: 'Keep this answer' } });
  const pendingValue = signal(pending);
  const values = { prompt: promptValue, draft, pending: pendingValue, error: signal<string | null>('Decision rejected') };
  for (const [key, value] of Object.entries(values)) Object.defineProperty(fixture.componentInstance, key, { value });
  fixture.detectChanges();
  return { fixture, draft, promptValue, pendingValue, element: fixture.nativeElement as HTMLElement };
}

describe('ApprovalSheetComponent', () => {
  it.each(['file_path', 'path'])('leads with the question and missing Write contents for %s', (field) => {
    const { element } = render({ ...PROMPT, title: 'Allow a file change?', toolName: 'Write', toolInput: { [field]: '/work/example.ts' } });
    expect(element.querySelector('h3')?.textContent).toBe('Allow a file change?');
    expect(element.querySelector('.target')?.textContent).toBe('/work/example.ts');
    expect(element.textContent).toContain('File contents weren’t supplied');
    expect(element.querySelector('details')?.textContent).toContain('/work/example.ts');
    expect(element.querySelector('.diff')).toBeNull();
  });

  it('shows an edit inline and keeps additional parameters available', () => {
    const { element } = render({ ...PROMPT, toolName: 'Edit', toolInput: {
      path: 'preview.ts', old_string: 'before', new_string: 'after', replace_all: true,
    } });
    expect(element.querySelector('.d-del')?.textContent).toContain('before');
    expect(element.querySelector('.d-add')?.textContent).toContain('after');
    expect(element.querySelector('details')?.textContent).toContain('replace_all');
  });

  it('preserves all of a long command and its working folder', () => {
    const command = 'echo ' + 'sample '.repeat(512) + 'end';
    const { element } = render({ ...PROMPT, toolName: 'Bash', toolInput: { command, cwd: '/project' } });
    expect(element.querySelector('h3')?.textContent).toBe('Allow this command?');
    expect(element.querySelector('.cmd')?.textContent).toBe(command);
    expect(element.querySelector('details')?.textContent).toContain('/project');
  });

  it('keeps legacy computer-only decisions off the phone', () => {
    const { element } = render({ ...PROMPT, kind: 'browser', actionClass: 'credential' });
    expect(element.querySelector('.allow, .deny')).toBeNull();
    expect(element.querySelector('h3')?.textContent).toContain('Decide on');
  });
  it.each([
    PROMPT,
    { ...PROMPT, kind: 'user-action' as const, requestType: 'select_option' as const, options: [{ id: 'one', label: 'One' }] },
    { ...PROMPT, kind: 'user-action' as const, requestType: 'ask_questions' as const, questions: ['What next?'] },
    { ...PROMPT, kind: 'user-action' as const, requestType: 'confirm' as const },
  ])('renders scoped failures and Open session for $kind / $requestType', (prompt) => {
    const { element } = render(prompt);
    expect(element.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(element.querySelector('[role="alert"]')?.textContent).toBe('Decision rejected');
    expect(Array.from(element.querySelectorAll('button')).some((button) => button.textContent?.includes('Open session'))).toBe(true);
  });

  it('announces the actual selected scope and emits the unchanged permission scope', () => {
    const { fixture, element } = render(PROMPT);
    const decide = vi.fn();
    fixture.componentInstance.decision.subscribe(decide);
    expect(element.querySelector('[data-scope="session"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(element.querySelector('[data-scope="session"]')?.textContent).toBe('This session');
    element.querySelector<HTMLButtonElement>('.allow')?.click();
    expect(decide).toHaveBeenCalledWith({ action: 'allow', scope: 'session' });
  });

  it('disables submission while sending and retains the answer across snapshots', () => {
    const prompt = { ...PROMPT, kind: 'user-action' as const, requestType: 'ask_questions' as const, questions: ['What next?'] };
    const { fixture, element, promptValue, pendingValue } = render(prompt, true);
    const decide = vi.fn();
    fixture.componentInstance.decision.subscribe(decide);
    const send = element.querySelector<HTMLButtonElement>('.allow');
    expect(send?.disabled).toBe(true);
    expect(element.querySelector('[role="status"]')?.textContent).toContain('Sending');
    send?.click();
    expect(decide).not.toHaveBeenCalled();
    promptValue.set({ ...prompt });
    pendingValue.set(false);
    fixture.detectChanges();
    expect(element.querySelector('textarea')?.value).toBe('Keep this answer');
    send?.click();
    expect(decide).toHaveBeenCalledWith({ action: 'allow', scope: 'once', response: '{"What next?":"Keep this answer"}' });
  });

  it('renders the full supplied change past the bounded preview', () => {
    const content = Array.from({ length: 450 }, (_, index) => `line ${index}`).join('\n');
    const { element } = render({ ...PROMPT, toolName: 'Write', toolInput: { file_path: 'preview.ts', content } });
    const details = element.querySelector('details');
    expect(details?.querySelector('summary')?.textContent).toBe('Full available change');
    expect(details?.querySelector('pre')?.textContent).toBe(content);
    expect(element.querySelector('.diff')?.textContent).not.toContain('line 449');
  });

  it('shows a protected setting change with its exact before and after, and answers once', () => {
    const { fixture, element } = render({
      ...PROMPT, kind: 'protected', title: 'Change to a protected setting',
      message: 'An agent asks to change the protected setting "Plan Queue account rules".',
      protectedDetails: [
        { label: 'Setting', value: 'planQueueAccountRules' },
        { label: 'Before', value: '{"never":[]}' },
        { label: 'After', value: '{"never":["a"]}' },
      ],
    });
    const decide = vi.fn();
    fixture.componentInstance.decision.subscribe(decide);
    expect(element.querySelector('h3')?.textContent).toBe('Change to a protected setting');
    expect(Array.from(element.querySelectorAll('dd')).map((dd) => dd.textContent)).toContain('{"never":["a"]}');
    expect(Array.from(element.querySelectorAll('dt')).map((dt) => dt.textContent)).toEqual(expect.arrayContaining(['Before', 'After']));
    // No "always allow" scope choice: a protected change is approved one operation at a time.
    expect(element.querySelector('.scope')).toBeNull();
    element.querySelector<HTMLButtonElement>('.deny')?.click();
    expect(decide).toHaveBeenCalledWith({ action: 'deny', scope: 'session' });
  });

  it('answers a sign-in request from the phone with the words the Mac sent', () => {
    const { fixture, element } = render({
      ...PROMPT, kind: 'browser', title: 'Wait while you sign in yourself on www.example.test (Windows PC)',
      message: 'Reason: Check the balance.\nApproving only tells the agent to carry on.',
      allowLabel: 'Done, carry on', denyLabel: 'Deny',
    });
    const decide = vi.fn();
    fixture.componentInstance.decision.subscribe(decide);
    expect(element.textContent).not.toContain('Open on your Mac');
    expect(element.querySelector('.msg')?.textContent).toContain('Reason: Check the balance.');
    const allow = element.querySelector<HTMLButtonElement>('.allow');
    expect(allow?.textContent).toBe('Done, carry on');
    allow?.click();
    expect(decide).toHaveBeenCalledWith({ action: 'allow', scope: 'session' });
  });

  it('can only deny a browser request the phone may not allow', () => {
    const { fixture, element } = render({
      ...PROMPT, kind: 'browser', title: 'Click Pay now', message: "You can't allow this one from here.",
      actionClass: 'payment', allowLabel: null, denyLabel: 'Deny',
    });
    const decide = vi.fn();
    fixture.componentInstance.decision.subscribe(decide);
    expect(element.querySelector('.allow')).toBeNull();
    element.querySelector<HTMLButtonElement>('.deny')?.click();
    expect(decide).toHaveBeenCalledWith({ action: 'deny', scope: 'session' });
  });

  it('keeps plain Allow and Deny for a Mac that does not send the button words yet', () => {
    const { element } = render({ ...PROMPT, kind: 'browser', title: 'Click', message: 'click' });
    expect(element.querySelector('.allow')?.textContent).toBe('Allow');
    expect(element.querySelector('.deny')?.textContent).toBe('Deny');
  });
});
