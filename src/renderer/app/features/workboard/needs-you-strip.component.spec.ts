import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, Router } from '@angular/router';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sortNeedsYou, type NeedsYouEntry } from '../../../../shared/attention/needs-you';
import { requestEntries } from './needs-you-sources';
import { NeedsYouStore } from './needs-you.store';
import { NeedsYouStripComponent } from './needs-you-strip.component';
import { InstanceStore } from '../../core/state/instance.store';
import { PendingRequestStore } from '../../core/state/pending-request.store';
import { SessionNavigator } from '../../core/services/session-navigator.service';
import { SideChatStore } from '../../core/state/side-chat.store';

describe('NeedsYouStripComponent', () => {
  const entries = signal<NeedsYouEntry[]>([]), selectedInstanceId = signal<string | null>(null);
  const openSession = vi.fn(), navigateByUrl = vi.fn();
  const router = { events: new Subject<unknown>(), url: '/', navigateByUrl };
  const goTo = (url: string) => { router.url = url; router.events.next(new NavigationEnd(1, url, url)); };
  beforeEach(() => {
    entries.set([]); selectedInstanceId.set(null); router.url = '/'; vi.clearAllMocks();
    TestBed.configureTestingModule({ imports: [NeedsYouStripComponent], providers: [
      { provide: NeedsYouStore, useValue: { answerEntries: entries } },
      { provide: InstanceStore, useValue: { selectedInstanceId } },
      { provide: PendingRequestStore, useValue: { forInstance: () => [{ kind: 'permission', toolName: 'Bash' }] } },
      { provide: SessionNavigator, useValue: { openSession } }, { provide: Router, useValue: router },
    ] });
  });
  afterEach(() => TestBed.resetTestingModule());
  it('opens the parent sidechat panel for an approval instead of selecting its hidden runtime', () => {
    const parent = { kind: 'session' as const, historyThreadId: 'parent-thread', originNodeId: null };
    const requestOpen = vi.fn();
    TestBed.overrideProvider(SideChatStore, { useValue: {
      attentionList: () => [{ parent, targetChatId: 'sidechat' }], requestOpen,
    } });
    entries.set([{ key: 'sidechat:session:parent-thread', source: 'sidechat', title: 'Parent', since: 1, version: '1', kind: 'answer', route: '/work' }]);
    const fixture = TestBed.createComponent(NeedsYouStripComponent); fixture.detectChanges();
    (fixture.nativeElement.querySelector('button') as HTMLButtonElement).click();
    expect(requestOpen).toHaveBeenCalledExactlyOnceWith(parent, 'sidechat');
    expect(navigateByUrl).toHaveBeenCalledWith('/');
    expect(openSession).not.toHaveBeenCalled();
  });
  const entry = (source: NeedsYouEntry['source'], instanceId = 'a'): NeedsYouEntry => ({ key: source, source, instanceId, title: 'Fix login', since: 1, version: '1', kind: 'answer' });
  it('hides with no answers and for every timed banner source', () => {
    const fixture = TestBed.createComponent(NeedsYouStripComponent); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('section')).toBeNull();
    entries.set(['permission-request', 'browser-approval', 'paid-fallback'].map((source) => entry(source as NeedsYouEntry['source'])));
    fixture.detectChanges(); expect(fixture.nativeElement.querySelector('section')).toBeNull();
  });
  it('hides the open session\u2019s own question while that chat is on screen', () => {
    selectedInstanceId.set('a'); entries.set([entry('session')]);
    const fixture = TestBed.createComponent(NeedsYouStripComponent); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('section')).toBeNull();
    goTo('/?from=notification#top'); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('section')).toBeNull();
  });
  it('shows the selected session\u2019s question once the user leaves the chat, and hides it on return', () => {
    // The selection survives leaving the chat, so only the route says whether the chat is in view.
    selectedInstanceId.set('a'); entries.set([entry('session')]);
    const fixture = TestBed.createComponent(NeedsYouStripComponent); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('section')).toBeNull();
    goTo('/settings'); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('\u2018Fix login\u2019 wants permission to use Bash');
    goTo('/plan-queue'); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('section')).not.toBeNull();
    goTo('/'); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('section')).toBeNull();
  });
  it('starts out visible when the component is created while a page other than the chat is open', () => {
    router.url = '/settings'; selectedInstanceId.set('a'); entries.set([entry('session')]);
    const fixture = TestBed.createComponent(NeedsYouStripComponent); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('section')).not.toBeNull();
  });
  it('names the pending permission and opens the session or the complete board', () => {
    entries.set([entry('session')]);
    const fixture = TestBed.createComponent(NeedsYouStripComponent); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('‘Fix login’ wants permission to use Bash');
    const buttons = fixture.nativeElement.querySelectorAll('button'); buttons[0].click(); buttons[1].click();
    expect(openSession).toHaveBeenCalledWith('a'); expect(navigateByUrl).toHaveBeenCalledWith('/work');
  });
  it.each(['plan-queue-question', 'doc-review', 'loop-question', 'tool-loop'] as const)('keeps the %s notice title instead of treating it as a session name', source => {
    entries.set([{ ...entry(source), title: 'Review the proposed change' }]);
    const fixture = TestBed.createComponent(NeedsYouStripComponent); fixture.detectChanges();
    expect(fixture.componentInstance.line()).toBe('Review the proposed change');
    expect(fixture.nativeElement.textContent).not.toContain('wants permission');
  });
  it.each([
    ['sidechat', 'Sidechat'], ['loop-run', 'Loop'], ['automation-run', 'Automation'], ['repo-job', 'Repository job'],
  ] as const)('explains what needs attention when %s supplies a bare name', (source, label) => {
    entries.set([entry(source)]);
    const fixture = TestBed.createComponent(NeedsYouStripComponent); fixture.detectChanges();
    expect(fixture.componentInstance.line()).toBe(`${label} needs you: Fix login`);
    expect(fixture.nativeElement.textContent).not.toContain('wants permission');
  });
  it('puts the older untimed question in front of a newer sidechat after timed banners are excluded', () => {
    entries.set(sortNeedsYou(requestEntries({
      permissions: [{ id: 'timed', instanceId: 'timed-session', description: 'Allow', createdAt: 900, expiresAt: 2_000 }],
      browsers: [], fallbacks: [], plans: [], documents: [], memories: [],
      sidechats: [{ parent: { kind: 'chat', chatId: 'parent' }, parentTitle: 'Sidechat', needsAttention: 1, attentionSince: 500 }],
      outstanding: [{ id: 'older', kind: 'needs-human', status: 'open', riskClass: null, firstSeenRound: 1,
        userResponse: null, text: 'Older question', createdAt: 100, updatedAt: 100, chatId: 'older-session' }],
      toolLoops: [], sessionQuestions: [], automationNotes: [], mail: { faults: [], reviews: 0, reviewsSince: null },
    }, 1_000)));
    const fixture = TestBed.createComponent(NeedsYouStripComponent); fixture.detectChanges();
    expect(fixture.componentInstance.front()?.key).toBe('loop-question:older');
    expect(fixture.componentInstance.eligible().map(item => item.source)).toEqual(['loop-question', 'sidechat']);
    (fixture.nativeElement.querySelector('button') as HTMLButtonElement).click();
    expect(openSession).toHaveBeenCalledWith('older-session');
  });

  it('names its second button Open Work and sends it to the Work page', () => {
    entries.set([{ key: 'sidechat:session:parent-thread', source: 'sidechat', title: 'Parent', since: 1, version: '1', kind: 'answer', route: '/work' }]);
    const fixture = TestBed.createComponent(NeedsYouStripComponent); fixture.detectChanges();
    const buttons = [...fixture.nativeElement.querySelectorAll('button')] as HTMLButtonElement[];
    expect(buttons.map(button => button.textContent?.trim())).toEqual(['Go to it', 'Open Work']);
    buttons[1].click();
    expect(navigateByUrl).toHaveBeenCalledWith('/work');
  });
});
