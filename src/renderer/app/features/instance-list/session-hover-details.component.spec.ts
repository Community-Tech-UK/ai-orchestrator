import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Instance } from '../../core/state/instance/instance.types';
import { PendingRequestStore } from '../../core/state/pending-request.store';
import { SessionHoverDetailsComponent } from './session-hover-details.component';
import { SessionTodoPeekService } from './session-todo-peek.service';

describe('SessionHoverDetailsComponent', () => {
  const peeked: string[] = [];

  beforeEach(() => {
    peeked.length = 0;
    TestBed.configureTestingModule({
      imports: [SessionHoverDetailsComponent],
      providers: [
        { provide: PendingRequestStore, useValue: { forInstance: () => [] } },
        { provide: SessionTodoPeekService, useValue: { peek: (id: string) => { peeked.push(id); return Promise.resolve(null); } } },
      ],
    });
  });

  function statusOf(session: Partial<Instance>): string {
    const fixture = TestBed.createComponent(SessionHoverDetailsComponent);
    fixture.componentRef.setInput('instance', { id: 'i1', sessionId: 's1', displayName: 'Session', status: 'idle', ...session });
    return fixture.componentInstance.status();
  }

  it('says a session waiting on a sign-in is waiting for you, not ready', () => {
    expect(statusOf({ waitReason: { kind: 'auth-required', provider: 'codex', since: 1 } }))
      .toBe('Problem — waiting for you to sign in to Codex');
  });

  it('shows only the label when nothing holds the session', () => {
    expect(statusOf({})).toBe('Ready');
    expect(statusOf({ status: 'busy', pendingApprovalCount: 1 })).toBe('Needs your OK');
  });

  // A provider that assigns its own conversation id (Codex) files the to-do list under it, and only
  // `providerSessionId` follows that change on screen.
  it('asks for the to-do list under the id the provider assigned', () => {
    const fixture = TestBed.createComponent(SessionHoverDetailsComponent);
    fixture.componentRef.setInput('instance', {
      id: 'i1', sessionId: 'from-start', providerSessionId: 'codex-thread', displayName: 'Session', status: 'idle',
    });
    fixture.detectChanges();
    expect(peeked).toEqual(['codex-thread']);
  });
});
