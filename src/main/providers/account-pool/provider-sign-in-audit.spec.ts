import { describe, expect, it, vi } from 'vitest';
import type { SignInUse } from '../../../shared/types/provider-sign-in.types';
import { BrowserAuditEntrySchema } from '@contracts/schemas/browser';

const record = vi.hoisted(() => vi.fn());
vi.mock('../../browser-gateway/browser-audit-store', () => ({ getBrowserAuditStore: () => ({ record }) }));

import { signInUseToAuditEntry, createProviderSignInAudit } from './provider-sign-in-audit';

const base: SignInUse = {
  tool: 'codex', profileId: 'pro-b-s1', computer: 'Test Mac', browserComputer: 'Windows PC', route: 'B',
  startedBy: { kind: 'session', id: 'session-1' }, outcome: 'approved',
};

describe('sign-in audit record', () => {
  it('names the account, tool, computer, route, what started it and the outcome, as a valid audit entry', () => {
    const entry = signInUseToAuditEntry(base);
    expect(BrowserAuditEntrySchema.safeParse({ ...entry, id: 'x', createdAt: 1 }).success).toBe(true);
    expect(entry).toMatchObject({ provider: 'codex', instanceId: 'session-1', toolName: 'provider.sign_in', action: 'sign_in_route_b',
      actionClass: 'credential', decision: 'allowed', outcome: 'succeeded', autonomous: true });
    expect(entry.summary).toBe('Account pro-b-s1 on Test Mac (approved in the browser on Windows PC), route B, started by session session-1: relied on the standing approval.');
  });

  it('records a repair as the starter without claiming a session id, and a failure with its code', () => {
    const entry = signInUseToAuditEntry({ ...base, browserComputer: undefined, startedBy: { kind: 'repair', id: 'repair-1' }, outcome: 'failed', reason: 'login_expired' });
    expect(entry.instanceId).toBeUndefined();
    expect(entry).toMatchObject({ outcome: 'failed', decision: 'allowed', reason: 'login_expired' });
    expect(entry.summary).toBe('Account pro-b-s1 on Test Mac, route B, started by repair repair-1: failed.');
  });

  it('marks a refusal as denied and not run', () => {
    expect(signInUseToAuditEntry({ ...base, outcome: 'refused' })).toMatchObject({ decision: 'denied', outcome: 'not_run' });
  });

  it('refuses anything that is not a plain account id or a short lowercase reason code', () => {
    expect(() => signInUseToAuditEntry({ ...base, profileId: 'user@example.invalid' })).toThrow(/invalid account id/);
    expect(() => signInUseToAuditEntry({ ...base, profileId: '../escape' })).toThrow(/invalid account id/);
    expect(() => signInUseToAuditEntry({ ...base, reason: 'Code: ABCD-1234' })).toThrow(/invalid reason/);
  });

  it('cuts a computer name to plain text, so nothing odd reaches the log', () => {
    const entry = signInUseToAuditEntry({ ...base, computer: 'Mac\n"`x\u0085' + 'y'.repeat(100), browserComputer: undefined });
    expect(entry.summary).not.toMatch(/[\p{Cc}"`]/u);
    expect(entry.summary).toContain('Mac x y');
    expect(entry.summary.length).toBeLessThan(200);
  });

  it('writes through the audit store, and lets a write failure reach the caller', () => {
    createProviderSignInAudit().record(base);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'provider.sign_in', provider: 'codex' }));
    record.mockImplementationOnce(() => { throw new Error('disk full'); });
    expect(() => createProviderSignInAudit().record(base)).toThrow('disk full');
  });
});
