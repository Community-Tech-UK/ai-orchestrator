import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { SignInApprovalToggleComponent } from './sign-in-approval-toggle.component';

function render(approved: boolean, disabled = false): { fixture: ComponentFixture<SignInApprovalToggleComponent>; choices: boolean[] } {
  const fixture = TestBed.createComponent(SignInApprovalToggleComponent);
  fixture.componentRef.setInput('accountLabel', 'Work');
  fixture.componentRef.setInput('approved', approved);
  fixture.componentRef.setInput('disabled', disabled);
  const choices: boolean[] = [];
  fixture.componentInstance.changed.subscribe((value) => choices.push(value));
  fixture.detectChanges();
  return { fixture, choices };
}
const box = (fixture: ComponentFixture<SignInApprovalToggleComponent>) =>
  (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input[type="checkbox"]')!;

describe('SignInApprovalToggleComponent', () => {
  it('shows the current choice, names the account for screen readers and reports a change', () => {
    const { fixture, choices } = render(false);
    expect(box(fixture).checked).toBe(false);
    expect(box(fixture).getAttribute('aria-label')).toBe('Sign in Work automatically');
    box(fixture).click();
    expect(choices).toEqual([true]);
  });

  it('shows an approved account ticked and reports its withdrawal', () => {
    const { fixture, choices } = render(true);
    expect(box(fixture).checked).toBe(true);
    box(fixture).click();
    expect(choices).toEqual([false]);
  });

  it('cannot be changed while the screen is busy', () => {
    expect(box(render(false, true).fixture).disabled).toBe(true);
  });
});
