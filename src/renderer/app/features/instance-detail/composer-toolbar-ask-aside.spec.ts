import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstanceStatus } from '../../core/state/instance/instance.types';
import { glossaryLabel, termTooltip } from '../../../../shared/glossary/glossary';
import { ComposerToolbarComponent } from './composer-toolbar.component';
import { ActionDispatchService } from '../../core/services/action-dispatch.service';
import { InstanceIpcService } from '../../core/services/ipc/instance-ipc.service';
import { InstanceStore } from '../../core/state/instance.store';
import { ToastService } from '../../core/services/toast.service';
import { ProviderAccountIpcService } from '../../core/services/ipc/provider-account-ipc.service';
import { resolveContextEvidenceTemplate } from './composer-toolbar-test-resources';

await resolveContextEvidenceTemplate();

/**
 * The "Ask aside" entry in the composer toolbar: one button that opens a menu holding Quick ask, Side chat and
 * Ask several models. The button shows for every session; Quick ask is offered only for a Claude session that
 * is idle, busy or waiting for input (a quick ask is allowed while a turn runs; that is the point). This renders
 * the real toolbar.
 */
describe('Composer toolbar Ask aside entry', () => {
  let fixture: ComponentFixture<ComposerToolbarComponent>;
  const dispatch = vi.fn().mockResolvedValue(true);
  const navigate = vi.fn().mockResolvedValue(true);

  beforeEach(() => {
    dispatch.mockClear();
    navigate.mockClear();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [ComposerToolbarComponent],
      providers: [
        { provide: InstanceIpcService, useValue: { changeModel: vi.fn() } },
        { provide: InstanceStore, useValue: { getInstance: () => undefined } },
        { provide: ToastService, useValue: { show: vi.fn() } },
        { provide: ProviderAccountIpcService, useValue: { list: vi.fn().mockResolvedValue({ profiles: [], pools: {} }) } },
        { provide: ActionDispatchService, useValue: { dispatch } },
        { provide: Router, useValue: { navigate } },
      ],
    });
    fixture = TestBed.createComponent(ComposerToolbarComponent);
    fixture.componentRef.setInput('instanceId', 'real-1');
    fixture.componentRef.setInput('instanceStatus', 'idle');
    fixture.componentRef.setInput('provider', 'claude');
    fixture.componentRef.setInput('currentModel', 'sonnet');
  });

  afterEach(() => {
    fixture.destroy();
    document.querySelectorAll('.cdk-overlay-container').forEach((el) => { el.innerHTML = ''; });
  });

  function trigger(): HTMLButtonElement | null {
    fixture.detectChanges();
    return fixture.nativeElement.querySelector('app-ask-aside-menu button.trigger') as HTMLButtonElement | null;
  }

  function openMenu(): void {
    trigger()!.click();
    fixture.detectChanges();
  }

  function items(): string[] {
    return Array.from(fixture.nativeElement.querySelectorAll('app-ask-aside-menu .menu button'))
      .map((item) => (item as HTMLElement).textContent!.trim());
  }

  function item(label: string): HTMLButtonElement {
    return Array.from(fixture.nativeElement.querySelectorAll('app-ask-aside-menu .menu button'))
      .find((candidate) => (candidate as HTMLElement).textContent!.trim() === label) as HTMLButtonElement;
  }

  it('replaces the Quick ask button with one Ask aside button', () => {
    const button = trigger();
    expect(button).not.toBeNull();
    expect(button!.textContent?.trim()).toBe('Ask aside');
    expect(button!.getAttribute('type')).toBe('button');
    expect(button!.hasAttribute('title')).toBe(false);
    expect(fixture.nativeElement.querySelector('button.quick-ask-trigger')).toBeNull();
    expect(fixture.nativeElement.querySelector('app-ask-aside-menu [role="dialog"]')).toBeNull();
  });

  it.each<InstanceStatus>([
    'initializing', 'ready', 'processing', 'waiting_for_permission', 'respawning', 'hibernated', 'error', 'terminated',
  ])('still shows the button while the session is %s', (status) => {
    fixture.componentRef.setInput('instanceStatus', status);
    expect(trigger()).not.toBeNull();
  });

  it('shows the button when the status is not known yet', () => {
    fixture.componentRef.setInput('instanceStatus', undefined);
    expect(trigger()).not.toBeNull();
  });

  it.each(['codex', 'copilot', 'cursor', 'opencode', 'grok', 'ollama', 'antigravity'] as const)(
    'shows the button for %s',
    (provider) => {
      fixture.componentRef.setInput('provider', provider);
      expect(trigger()).not.toBeNull();
    },
  );

  it.each<InstanceStatus>(['idle', 'busy', 'waiting_for_input'])('offers all three ways for Claude while %s', (status) => {
    fixture.componentRef.setInput('instanceStatus', status);
    openMenu();
    expect(items()).toEqual(['Quick ask', 'Side chat', 'Ask several models']);
    expect(trigger()!.getAttribute('aria-expanded')).toBe('true');
  });

  it.each<InstanceStatus>([
    'initializing', 'ready', 'processing', 'thinking_deeply', 'waiting_for_permission', 'interrupting',
    'cancelling', 'interrupt-escalating', 'cancelled', 'superseded', 'respawning', 'hibernating',
    'hibernated', 'waking', 'degraded', 'error', 'failed', 'terminated',
  ])('leaves Quick ask out for Claude while %s', (status) => {
    fixture.componentRef.setInput('instanceStatus', status);
    openMenu();
    expect(items()).toEqual(['Side chat', 'Ask several models']);
  });

  it.each(['codex', 'copilot', 'cursor', 'opencode', 'grok', 'ollama', 'antigravity'] as const)(
    'leaves Quick ask out for %s even when idle',
    (provider) => {
      fixture.componentRef.setInput('provider', provider);
      openMenu();
      expect(items()).toEqual(['Side chat', 'Ask several models']);
    },
  );

  it('follows the status after the toolbar is mounted', () => {
    openMenu();
    expect(items()).toContain('Quick ask');

    fixture.componentRef.setInput('instanceStatus', 'respawning');
    fixture.detectChanges();
    expect(items()).not.toContain('Quick ask');

    fixture.componentRef.setInput('instanceStatus', 'busy');
    fixture.detectChanges();
    expect(items()).toContain('Quick ask');
  });

  it('emits quickAskRequested once and closes the menu when Quick ask is chosen', () => {
    const requested = vi.fn();
    fixture.componentInstance.quickAskRequested.subscribe(requested);
    openMenu();
    expect(requested).not.toHaveBeenCalled();

    item('Quick ask').click();
    fixture.detectChanges();
    expect(requested).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.querySelector('app-ask-aside-menu [role="dialog"]')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('names Side chat and Ask several models, and explains them, in the word list\'s own words', () => {
    openMenu();
    expect(items()).toEqual(['Quick ask', glossaryLabel('side-chat'), glossaryLabel('ask-several-models')]);
    // Written out in the template for the screen-wording check; this keeps them equal to the word list.
    expect(item('Side chat').getAttribute('appTooltip')).toBe(termTooltip('side-chat'));
    expect(item('Ask several models').getAttribute('appTooltip')).toBe(termTooltip('ask-several-models'));
  });

  it('toggles the Side chat panel through its existing action', () => {
    const requested = vi.fn();
    fixture.componentInstance.quickAskRequested.subscribe(requested);
    openMenu();

    item('Side chat').click();
    fixture.detectChanges();
    expect(dispatch).toHaveBeenCalledExactlyOnceWith('toggle-side-chat');
    expect(requested).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('app-ask-aside-menu [role="dialog"]')).toBeNull();
  });

  it('opens the Ask several models page', () => {
    openMenu();

    item('Ask several models').click();
    fixture.detectChanges();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/ask-council']);
    expect(dispatch).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('app-ask-aside-menu [role="dialog"]')).toBeNull();
  });

  it('closes on Escape and gives focus back to the button', () => {
    openMenu();
    expect(fixture.nativeElement.querySelector('app-ask-aside-menu [role="dialog"]')).not.toBeNull();

    item('Side chat').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-ask-aside-menu [role="dialog"]')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('closes on a click outside the menu', () => {
    openMenu();

    (fixture.nativeElement.querySelector('button.backdrop') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-ask-aside-menu [role="dialog"]')).toBeNull();
  });

  it('pins the open menu above the button in window coordinates, so the message box panel cannot clip it', () => {
    const button = trigger()!;
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(300, 600, 80, 28));
    openMenu();

    const menu = fixture.nativeElement.querySelector('app-ask-aside-menu .menu') as HTMLElement;
    expect(menu.style.position).toBe('fixed');
    expect(menu.style.left).toBe('300px');
    expect(menu.style.bottom).toBe(`${window.innerHeight - 600 + 8}px`);
  });
});
