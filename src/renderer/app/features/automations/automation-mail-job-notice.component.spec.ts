import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { AutomationMailJobNoticeComponent } from './automation-mail-job-notice.component';

describe('AutomationMailJobNoticeComponent', () => {
  function show(provider: 'claude' | 'codex' | undefined) {
    const navigateByUrl = vi.fn(async () => true);
    TestBed.configureTestingModule({ providers: [{ provide: Router, useValue: { navigateByUrl } }] });
    const fixture = TestBed.createComponent(AutomationMailJobNoticeComponent);
    fixture.componentRef.setInput('resolvedProvider', provider);
    fixture.detectChanges();
    return { fixture, page: fixture.nativeElement as HTMLElement, navigateByUrl };
  }

  it('says why each setting is fixed, and closes the form to go to the email rules', () => {
    const { fixture, page, navigateByUrl } = show('claude');
    for (const words of ['It can only read', 'not change them, run commands, browse or use connectors', 'you aren\'t asked', 'Runs wait their turn', 'Auto-approve is off', 'new session on this computer, with Claude', 'no loop, and no check']) expect(page.textContent).toContain(words);
    expect(page.querySelector('[role="alert"]')).toBeNull();
    const left = vi.fn();
    fixture.componentInstance.leave.subscribe(left);
    page.querySelector('button')!.click();
    expect(left).toHaveBeenCalledTimes(1);
    expect(navigateByUrl).toHaveBeenCalledWith('/automations#email');
  });

  it('warns when the job would not use Claude, and not when that isn\'t known', () => {
    expect(show('codex').page.querySelector('[role="alert"]')!.textContent).toContain('this job can\'t start');
    TestBed.resetTestingModule();
    expect(show(undefined).page.querySelector('[role="alert"]')).toBeNull();
  });
});
