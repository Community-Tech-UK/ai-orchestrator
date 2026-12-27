import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserPermissionGrant } from '@contracts/types/browser';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import { BrowserApprovalStore } from './browser-approval-store';
import { CredentialAuthorizationService, InMemoryCredentialAuthorizationStore } from './browser-credential-authorization-store';
import { CredentialVaultError, type ExistingCredentialInspection } from './browser-credential-vault';
import { BrowserCredentialAccessService } from './browser-credential-access-service';
import { credentialScopeForProfile } from './browser-grant-scope';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';

const rlmTemplate = useSqliteTemplate((db) => {
  createTables(db);
  createMigrationsTable(db);
  runMigrations(db);
});
const closers: (() => void)[] = [];
afterEach(() => { closers.splice(0).forEach((close) => close()); });

function harness() {
  let now = Date.now();
  let target = { origin: 'https://login.example.test', scope: 'node-placeholder', computerName: 'Windows test computer' };
  let session = { instanceId: 'instance-placeholder', taskScope: 'conversation:placeholder', sessionName: 'Test task' };
  const db = rlmTemplate.open(); closers.push(() => db.close());
  const store = new BrowserApprovalStore(db);
  const auth = new CredentialAuthorizationService(new InMemoryCredentialAuthorizationStore(), () => now);
  const grants: BrowserPermissionGrant[] = [];
  const createGrant = vi.fn((input: Omit<BrowserPermissionGrant, 'id' | 'createdAt' | 'revokedAt' | 'consumedAt'>) => {
    const grant = { ...input, id: `grant-${grants.length}`, createdAt: now }; grants.push(grant); return grant;
  });
  const inspect = vi.fn(async (): Promise<ExistingCredentialInspection> => ({ vaultItemRef: 'vault-placeholder', title: 'Saved test login', folderName: 'AIO-Agent', requiresMoveIntoFolder: true, savedOrigins: [] }));
  const enrol = vi.fn(async () => ({ vaultItemRef: 'vault-placeholder', username: 'NON_SECRET_USERNAME_PLACEHOLDER', movedIntoFolder: true }));
  const readTarget = vi.fn(async () => target);
  const notify = vi.fn();
  let preApprove = false;
  const service = new BrowserCredentialAccessService({
    store, authorizations: auth,
    vault: { inspectExistingCredential: inspect, enrolExistingCredential: enrol, folderName: 'AIO-Agent' },
    grants: {
      createGrant,
      getGrant: (id) => grants.find((grant) => grant.id === id) ?? null,
      revokeGrant: () => null,
    },
    resolveSession: (id) => id === session.instanceId ? session : undefined,
    findSession: (scope) => scope === session.taskScope ? session : undefined,
    readTarget, notify,
    preApproveAgentFolderLogins: () => preApprove,
    now: () => now,
    result: (input) => ({ ...input, auditId: 'audit-placeholder' }) as never,
  });
  const input = { profileId: 'profile-placeholder', targetId: 'target-placeholder', item: 'Saved test login', reason: 'Sign in for this task' };
  const context = () => ({ instanceId: session.instanceId, provider: 'codex' });
  return { service, store, auth, inspect, enrol, input, grants, createGrant, context, readTarget, notify,
    setTarget: (next: typeof target) => { target = next; },
    resume: () => { session = { ...session, instanceId: 'resumed-placeholder' }; },
    advance: (ms: number) => { now += ms; },
    setPreApprove: (on: boolean) => { preApprove = on; },
  };
}

describe('saved login access workflow', () => {
  it('creates one visible pending reference and changes no credential permissions', async () => {
    const h = harness();
    const [first, second] = await Promise.all([h.service.request(h.input, h.context()), h.service.request(h.input, h.context())]);
    expect(first).toMatchObject({ decision: 'requires_user', requestId: expect.any(String), data: { status: 'pending', credentialAccess: { itemTitle: 'Saved test login', moveIntoFolder: true, permission: 'task' } } });
    expect(second.data?.requestId).toBe(first.data?.requestId);
    expect(h.store.listRequests({ status: 'pending' })).toHaveLength(1);
    expect(h.enrol).not.toHaveBeenCalled(); expect(h.auth.list()).toHaveLength(0);
  });

  it('approves once and grants only the approved task, item, site, computer and purpose', async () => {
    const h = harness(); const pending = (await h.service.request(h.input, h.context())).data!;
    const [a, b] = await Promise.all([h.service.approve(pending, { permission: 'task' }), h.service.approve(pending, { permission: 'task' })]);
    expect(a).toMatchObject({ decision: 'allowed', outcome: 'succeeded' });
    expect(b).toMatchObject({ decision: 'allowed', outcome: 'succeeded' });
    expect(h.enrol).toHaveBeenCalledOnce(); expect(h.auth.list()).toHaveLength(1); expect(h.grants).toHaveLength(1);
    expect(h.grants[0].userApprovedCredentials).toBe(false);
    const check = { profileId: 'node-placeholder', origin: 'https://login.example.test', purpose: 'login' as const, taskScope: 'conversation:placeholder', vaultItemRef: 'vault-placeholder', computerId: 'node-placeholder' };
    expect(h.auth.check(check).authorized).toBe(true);
    for (const change of [{ profileId: 'other-node' }, { computerId: 'other-node' }, { origin: 'https://other.example.test' }, { taskScope: 'other-task' }, { vaultItemRef: 'other-item' }, { purpose: 'totp' as const }]) expect(h.auth.check({ ...check, ...change }).authorized).toBe(false);
    expect(JSON.stringify(a)).not.toContain('NON_SECRET_USERNAME_PLACEHOLDER');
  });

  it('checks the login only for what was asked, when asked and when approved', async () => {
    const h = harness(); const pending = (await h.service.request({ ...h.input, purposes: ['totp'] }, h.context())).data!;
    expect((await h.service.approve(pending)).decision).toBe('allowed');
    expect(h.inspect).toHaveBeenCalledTimes(2);
    for (const [args] of h.inspect.mock.calls as unknown as [unknown][]) expect(args).toMatchObject({ purposes: ['totp'] });
    expect(h.enrol).toHaveBeenCalledWith(expect.objectContaining({ purposes: ['totp'] }));
  });

  it('tells the session at once when the login cannot do what it asks, with no card to approve', async () => {
    const h = harness(); h.inspect.mockRejectedValueOnce(new CredentialVaultError('no code', 'authenticator_code_not_set_up'));
    expect(await h.service.request({ ...h.input, purposes: ['totp'] }, h.context())).toMatchObject({ decision: 'denied', reason: 'authenticator_code_not_set_up' });
    expect(h.store.listRequests({ status: 'pending' })).toHaveLength(0);
  });

  it('denies and cancels without enrolment or authorisation', async () => {
    const h = harness(); const p = (await h.service.request(h.input, h.context())).data!;
    expect((await h.service.deny(p)).data?.status).toBe('denied');
    expect((await h.service.approve(p)).decision).toBe('denied');
    expect((await h.service.cancel(p.requestId, h.context())).data?.status).toBe('denied');
    expect(h.enrol).not.toHaveBeenCalled(); expect(h.auth.list()).toHaveLength(0);
  });

  it('refuses a changed computer while approval is pending', async () => {
    const h = harness(); const p = (await h.service.request(h.input, h.context())).data!;
    h.setTarget({ origin: 'https://login.example.test', scope: 'other-node', computerName: 'Windows test computer' });
    const result = await h.service.approve(p);
    expect(result.decision).toBe('denied'); expect(h.enrol).not.toHaveBeenCalled(); expect(h.auth.list()).toHaveLength(0);
    expect(h.store.getRequest(p.requestId)?.status).toBe('pending');
  });

  it('approves only the requested site after the tab navigates away', async () => {
    const h = harness(); const p = (await h.service.request(h.input, h.context())).data!;
    h.setTarget({ origin: 'https://app.example.test', scope: 'node-placeholder', computerName: 'Windows test computer' });
    expect(await h.service.approve(p)).toMatchObject({ decision: 'allowed', outcome: 'succeeded' });
    expect(h.enrol).toHaveBeenCalledWith(expect.objectContaining({ origin: 'https://login.example.test' }));
    expect(h.grants[0].allowedOrigins).toEqual([expect.objectContaining({ hostPattern: 'login.example.test' })]);
    const check = { profileId: 'node-placeholder', purpose: 'login' as const, taskScope: 'conversation:placeholder', vaultItemRef: 'vault-placeholder', computerId: 'node-placeholder' };
    expect(h.auth.check({ ...check, origin: 'https://login.example.test' }).authorized).toBe(true);
    expect(h.auth.check({ ...check, origin: 'https://app.example.test' }).authorized).toBe(false);
  });

  it('retains a locked-vault failure visibly without claiming approval', async () => {
    const h = harness(); const p = (await h.service.request(h.input, h.context())).data!;
    h.inspect.mockRejectedValueOnce(new CredentialVaultError('locked', 'vault_locked'));
    expect(await h.service.approve(p)).toMatchObject({ decision: 'denied', reason: 'vault_locked' });
    expect(h.store.getRequest(p.requestId)).toMatchObject({ status: 'pending', credentialAccess: { operationError: 'vault_locked' } });
    expect(h.auth.list()).toHaveLength(0);
  });

  it.each(['before', 'during'] as const)('ends a closed-tab request %s enrolment and lets its owner request a fresh tab', async (when) => {
    const h = harness();
    const pending = (await h.service.request(h.input, h.context())).data!;
    const closed = new Error('target_closed');
    if (when === 'before') h.readTarget.mockRejectedValueOnce(closed);
    else h.enrol.mockImplementationOnce(async () => {
      h.readTarget.mockRejectedValueOnce(closed);
      return { vaultItemRef: 'vault-placeholder', username: 'NON_SECRET_USERNAME_PLACEHOLDER', movedIntoFolder: true };
    });
    expect(await h.service.approve(pending)).toMatchObject({ decision: 'denied', outcome: 'not_run', reason: 'target_closed', data: null });
    expect(h.store.getRequest(pending.requestId)).toMatchObject({ status: 'expired', credentialAccess: { operationError: 'target_closed' } });
    expect(h.store.listRequests({ status: 'pending' })).toHaveLength(0);
    expect(h.auth.list()).toHaveLength(0);
    expect(h.grants).toHaveLength(0);
    expect(h.enrol).toHaveBeenCalledTimes(when === 'before' ? 0 : 1);
    expect(h.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ requestId: pending.requestId, status: 'expired' }));
    expect((await h.service.approve(pending)).decision).toBe('denied');
    const retry = await h.service.request({ ...h.input, targetId: 'fresh-target-placeholder' }, h.context());
    expect(retry).toMatchObject({ decision: 'requires_user', data: { status: 'pending', targetId: 'fresh-target-placeholder' } });
    expect(retry.data!.requestId).not.toBe(pending.requestId);
    expect((await h.service.approve(retry.data!)).decision).toBe('allowed');
  });

  it('keeps a temporary connection failure pending so the same request can be retried', async () => {
    const h = harness();
    const pending = (await h.service.request(h.input, h.context())).data!;
    h.readTarget.mockRejectedValueOnce(new CredentialVaultError('Unavailable', 'target_unavailable'));
    expect(await h.service.approve(pending)).toMatchObject({ decision: 'denied', reason: 'target_unavailable' });
    expect(h.store.getRequest(pending.requestId)?.status).toBe('pending');
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.enrol).not.toHaveBeenCalled();
    expect((await h.service.approve(pending)).decision).toBe('allowed');
  });

  it('does not expire a replacement tab when the old tab closes during approval', async () => {
    const h = harness();
    const pending = (await h.service.request(h.input, h.context())).data!;
    let close!: (error: Error) => void;
    h.readTarget.mockImplementationOnce(() => new Promise((_resolve, reject) => { close = reject; }));
    const approving = h.service.approve(pending);
    const replacement = (await h.service.request({ ...h.input, targetId: 'replacement-target-placeholder' }, h.context())).data!;
    expect(replacement.requestId).toBe(pending.requestId);
    close(new Error('target_closed'));
    expect((await approving).decision).toBe('denied');
    expect(h.store.getRequest(pending.requestId)).toMatchObject({ status: 'pending', targetId: replacement.targetId });
    expect(h.store.getRequest(pending.requestId)!.credentialAccess!.operationError).toBeUndefined();
    expect(h.notify).not.toHaveBeenCalled();
    expect((await h.service.approve(replacement)).decision).toBe('allowed');
  });

  it.each(['inspection', 'enrolment', 'live check'] as const)('preserves a replacement request arriving during %s', async (stage) => {
    const h = harness();
    const pending = (await h.service.request(h.input, h.context())).data!;
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const pause = async () => { entered(); await waiting; };
    if (stage === 'inspection') h.inspect.mockImplementationOnce(async () => {
      await pause();
      return { vaultItemRef: 'vault-placeholder', title: 'Saved test login', folderName: 'AIO-Agent', requiresMoveIntoFolder: true, savedOrigins: [] };
    });
    else if (stage === 'enrolment') h.enrol.mockImplementationOnce(async () => {
      await pause();
      return { vaultItemRef: 'vault-placeholder', username: 'NON_SECRET_USERNAME_PLACEHOLDER', movedIntoFolder: true };
    });
    else {
      const target = { origin: 'https://login.example.test', scope: 'node-placeholder', computerName: 'Windows test computer' };
      h.readTarget.mockResolvedValueOnce(target).mockImplementationOnce(async () => { await pause(); return target; });
    }
    const approving = h.service.approve(pending);
    await started;
    const replacement = (await h.service.request({ ...h.input, targetId: 'replacement-target-placeholder' }, h.context())).data!;
    release();
    expect(await approving).toMatchObject({ decision: 'denied', reason: 'request_target_changed' });
    expect(h.store.getRequest(pending.requestId)).toMatchObject({ status: 'pending', targetId: replacement.targetId });
    expect(h.auth.list()).toHaveLength(0);
    expect(h.grants).toHaveLength(0);
    expect(h.enrol).toHaveBeenCalledTimes(stage === 'inspection' ? 0 : 1);
    expect(h.notify).not.toHaveBeenCalled();
    expect((await h.service.approve(replacement)).decision).toBe('allowed');
  });

  it('expires pending requests and approved permissions truthfully', async () => {
    const h = harness(); const p = (await h.service.request(h.input, h.context())).data!;
    h.advance(31 * 60_000);
    expect((await h.service.status(p.requestId, h.context())).data?.status).toBe('expired');
    expect((await h.service.approve(p)).decision).toBe('denied');
    const next = (await h.service.request(h.input, h.context())).data!;
    await h.service.approve(next);
    h.advance(9 * 60 * 60_000);
    expect((await h.service.status(next.requestId, h.context())).data?.status).toBe('expired');
  });

  it('survives resumption without prompting twice or letting another task read the request', async () => {
    const h = harness(); const p = (await h.service.request(h.input, h.context())).data!;
    h.resume();
    expect((await h.service.status(p.requestId, h.context())).data?.requestId).toBe(p.requestId);
    const retry = (await h.service.request(h.input, h.context())).data!;
    expect(retry.requestId).toBe(p.requestId);
    expect((await h.service.approve(retry)).data?.instanceId).toBe('resumed-placeholder');
    expect((await h.service.status(p.requestId, { instanceId: 'other-session' })).decision).toBe('denied');
  });

  it('remembers only an explicit limited period and respects revocation', async () => {
    const h = harness(); const p = (await h.service.request(h.input, h.context())).data!;
    await h.service.approve(p, { permission: 'remember', rememberForMs: 86_400_000 });
    const auth = h.auth.list()[0]; expect(auth.taskScope).toBeUndefined(); expect(auth.vaultItemRef).toBe('vault-placeholder');
    h.auth.revoke(auth.id);
    expect((await h.service.status(p.requestId, h.context())).data?.status).toBe('expired');
  });

  it('remembers up to one year and refuses anything beyond the lifetime cap', async () => {
    const h = harness(); const p = (await h.service.request(h.input, h.context())).data!;
    expect((await h.service.approve(p, { permission: 'remember', rememberForMs: 365 * 86_400_000 })).decision).toBe('allowed');
    const auth = h.auth.list()[0];
    expect(auth.taskScope).toBeUndefined();
    expect(auth.expiresAt).toBe(auth.createdAt + 365 * 86_400_000);
    const over = (await h.service.request(h.input, h.context())).data!;
    expect((await h.service.approve(over, { permission: 'remember', rememberForMs: 366 * 86_400_000 })).decision).toBe('denied');
  });

  it('does not authorise after cancellation while enrolment is waiting', async () => {
    const h = harness(); const p = (await h.service.request(h.input, h.context())).data!;
    let finish!: () => void;
    let started!: () => void;
    const begun = new Promise<void>((resolve) => { started = resolve; });
    h.enrol.mockImplementationOnce(async () => {
      started(); await new Promise<void>((resolve) => { finish = resolve; });
      return { vaultItemRef: 'vault-placeholder', username: 'NON_SECRET_USERNAME_PLACEHOLDER', movedIntoFolder: true };
    });
    const approving = h.service.approve(p);
    await begun; await h.service.cancel(p.requestId, h.context()); finish();
    expect((await approving).decision).toBe('denied');
    expect(h.auth.list()).toHaveLength(0); expect(h.grants).toHaveLength(0);
    expect((await h.service.status(p.requestId, h.context())).data?.status).toBe('denied');
  });

  it('finds the original pending request beyond the UI page limit', async () => {
    const h = harness(); const p = (await h.service.request(h.input, h.context())).data!;
    for (let i = 0; i < 105; i++) h.store.createRequest({ ...p, instanceId: 'unrelated-placeholder', credentialAccess: { ...p.credentialAccess!, taskScope: `unrelated-${i}` } });
    expect((await h.service.request(h.input, h.context())).data?.requestId).toBe(p.requestId);
  });

  it('does not prompt again immediately after a denial', async () => {
    const h = harness(); const p = (await h.service.request(h.input, h.context())).data!;
    await h.service.deny(p);
    expect(await h.service.request(h.input, h.context())).toMatchObject({ decision: 'denied', data: { requestId: p.requestId, status: 'denied' } });
    expect(h.store.listRequests({})).toHaveLength(1);
  });

  it('makes a fresh request after a request that failed was then denied', async () => {
    const h = harness(); const p = (await h.service.request(h.input, h.context())).data!;
    h.readTarget.mockRejectedValueOnce(new CredentialVaultError('Held', 'target_held_by_another_session'));
    expect(await h.service.approve(p)).toMatchObject({ decision: 'denied', reason: 'target_held_by_another_session' });
    expect(h.store.getRequest(p.requestId)).toMatchObject({ status: 'pending', credentialAccess: { operationError: 'target_held_by_another_session' } });
    await h.service.deny(p);
    const retry = await h.service.request(h.input, h.context());
    expect(retry).toMatchObject({ decision: 'requires_user', data: { status: 'pending' } });
    expect(retry.data!.requestId).not.toBe(p.requestId);
    expect(retry.data!.credentialAccess?.operationError).toBeUndefined();
    expect((await h.service.approve(retry.data!)).decision).toBe('allowed');
  });

  it('bounds a changed retry choice after enrolment fails', async () => {
    const h = harness(); const p = (await h.service.request(h.input, h.context())).data!;
    h.enrol.mockRejectedValueOnce(new CredentialVaultError('locked', 'vault_locked'));
    expect((await h.service.approve(p, { permission: 'remember', rememberForMs: 7 * 86_400_000 })).decision).toBe('denied');
    const before = Date.now();
    expect((await h.service.approve(p, { permission: 'task' })).decision).toBe('allowed');
    expect(h.auth.list()[0].taskScope).toBe('conversation:placeholder');
    expect(h.auth.list()[0].expiresAt).toBeLessThanOrEqual(before + 8 * 60 * 60_000);
  });

  it('does not let a retrying approval extend a recorded expiry', async () => {
    const h = harness(); const p = (await h.service.request(h.input, h.context())).data!;
    h.enrol.mockRejectedValueOnce(new CredentialVaultError('locked', 'vault_locked'));
    expect((await h.service.approve(p, { permission: 'remember', rememberForMs: 3_600_000 })).decision).toBe('denied');
    expect((await h.service.approve(p, { permission: 'remember', rememberForMs: 365 * 86_400_000 })).decision).toBe('allowed');
    const auth = h.auth.list()[0];
    expect(auth.taskScope).toBeUndefined();
    expect(auth.expiresAt).toBe(auth.createdAt + 3_600_000);
  });

  it('expires a rolled-back request so a fresh explicit approval can recover', async () => {
    const h = harness(); const p = (await h.service.request(h.input, h.context())).data!;
    h.createGrant.mockImplementationOnce(() => { throw new Error('grant_write_failed'); });
    expect((await h.service.approve(p)).decision).toBe('denied');
    expect((await h.service.status(p.requestId, h.context())).data?.status).toBe('expired');
    expect(h.auth.list()).toHaveLength(0);
    const next = (await h.service.request(h.input, h.context())).data!;
    expect(next.requestId).not.toBe(p.requestId);
    expect((await h.service.approve(next)).decision).toBe('allowed');
    expect(h.createGrant).toHaveBeenCalledTimes(2);
  });
});

describe('saved login access for emailed sign-in codes', () => {
  const emailInput = (h: ReturnType<typeof harness>, senderDomains?: string[]) => ({
    ...h.input, purposes: ['login' as const, 'email_code' as const], ...(senderDomains ? { senderDomains } : {}),
  });
  const codeCheck = { profileId: 'node-placeholder', origin: 'https://login.example.test', purpose: 'email_code' as const,
    taskScope: 'conversation:placeholder', vaultItemRef: 'vault-placeholder', computerId: 'node-placeholder' };

  it('shows the declared senders and grants exactly them on approval', async () => {
    const h = harness();
    const pending = (await h.service.request(emailInput(h, ['Mailer.Example.org', 'mailer.example.org']), h.context())).data!;

    expect(pending.credentialAccess).toMatchObject({ purposes: ['email_code', 'login'], senderDomains: ['mailer.example.org'] });
    expect(await h.service.approve(pending)).toMatchObject({ decision: 'allowed', outcome: 'succeeded' });
    expect(h.auth.check(codeCheck)).toMatchObject({ authorized: true, allowedSenderDomains: ['mailer.example.org'] });
  });

  it('grants email codes without extra senders when none are declared', async () => {
    const h = harness();
    const pending = (await h.service.request(emailInput(h), h.context())).data!;
    await h.service.approve(pending);

    const decision = h.auth.check(codeCheck);
    expect(decision.authorized).toBe(true);
    expect(decision.allowedSenderDomains).toBeUndefined();
  });

  it('treats a different sender list as a separate request', async () => {
    const h = harness();
    const first = (await h.service.request(emailInput(h, ['mailer.example.org']), h.context())).data!;
    const second = (await h.service.request(emailInput(h, ['other.example.net']), h.context())).data!;

    expect(second.requestId).not.toBe(first.requestId);
    expect(h.store.listRequests({ status: 'pending' })).toHaveLength(2);
  });

  it('refuses a public suffix as a sender', async () => {
    const h = harness();
    const result = await h.service.request(emailInput(h, ['co.uk']), h.context());

    expect(result).toMatchObject({ decision: 'denied', reason: 'sender_domain_invalid' });
    expect(h.store.listRequests({ status: 'pending' })).toHaveLength(0);
  });

  it('does not reuse standing consent that lacks a requested sender', async () => {
    const h = harness();
    h.inspect.mockResolvedValue({
      vaultItemRef: 'vault-placeholder', title: 'Saved test login', folderName: 'AIO-Agent', requiresMoveIntoFolder: false,
      existingBinding: { origin: 'https://login.example.test', createdAt: 1 }, savedOrigins: [],
    });
    h.auth.create({
      profileId: 'node-placeholder', allowedOrigins: [{ scheme: 'https', hostPattern: 'login.example.test', includeSubdomains: false }],
      purposes: ['login', 'email_code'], vaultFolder: 'AIO-Agent', expiresAt: Date.now() + 86_400_000,
    }, 'standing-placeholder');

    const withoutSender = await h.service.request(emailInput(h), h.context());
    expect(withoutSender).toMatchObject({ decision: 'allowed', reason: 'existing_permission' });

    const withSender = await h.service.request(emailInput(h, ['mailer.example.org']), h.context());
    expect(withSender).toMatchObject({ decision: 'requires_user', reason: 'awaiting_approval' });

    // Once approved, the fill-time check carries the new sender despite the older grant.
    expect(await h.service.approve(withSender.data!)).toMatchObject({ decision: 'allowed' });
    expect(h.auth.check(codeCheck)).toMatchObject({ authorized: true, allowedSenderDomains: ['mailer.example.org'] });
  });
});

describe('saved login access: a standing permission that names senders', () => {
  const standing = (h: ReturnType<typeof harness>) => {
    h.inspect.mockResolvedValue({
      vaultItemRef: 'vault-placeholder', title: 'Saved test login', folderName: 'AIO-Agent', requiresMoveIntoFolder: false,
      existingBinding: { origin: 'https://login.example.test', createdAt: 1 }, savedOrigins: [],
    });
    h.auth.create({
      profileId: 'node-placeholder', allowedOrigins: [{ scheme: 'https', hostPattern: 'login.example.test', includeSubdomains: false }],
      purposes: ['login', 'email_code'], vaultFolder: 'AIO-Agent', expiresAt: Date.now() + 86_400_000,
      allowedSenderDomains: ['mailer.example.org', 'notify.example.net'],
    }, 'standing-placeholder');
  };
  const codeRequest = (h: ReturnType<typeof harness>, senderDomains?: string[]) => ({
    ...h.input, purposes: ['login' as const, 'email_code' as const], ...(senderDomains ? { senderDomains } : {}),
  });

  it('approves a request that names no senders at once and lists the senders the permission names', async () => {
    const h = harness();
    standing(h);

    const result = await h.service.request(codeRequest(h), h.context());

    expect(result).toMatchObject({
      decision: 'allowed', reason: 'existing_permission',
      data: { status: 'approved', credentialAccess: { senderDomains: ['mailer.example.org', 'notify.example.net'] } },
    });
    expect(h.store.listRequests({ status: 'pending' })).toHaveLength(0);
    // The stored request keeps what was asked, so asking again finds it.
    expect(h.store.getRequest(result.data!.requestId)?.credentialAccess?.senderDomains).toBeUndefined();
  });

  it('lists the senders again when the same request is repeated', async () => {
    const h = harness();
    standing(h);
    const first = await h.service.request(codeRequest(h), h.context());

    const again = await h.service.request(codeRequest(h), h.context());

    expect(again.data?.requestId).toBe(first.data?.requestId);
    expect(again).toMatchObject({
      decision: 'allowed', reason: 'existing_permission',
      data: { credentialAccess: { senderDomains: ['mailer.example.org', 'notify.example.net'] } },
    });
  });

  it('approves a request naming a sender the permission lists, and still lists them all', async () => {
    const h = harness();
    standing(h);

    const result = await h.service.request(codeRequest(h, ['notify.example.net']), h.context());

    expect(result).toMatchObject({
      decision: 'allowed', reason: 'existing_permission',
      data: { credentialAccess: { senderDomains: ['mailer.example.org', 'notify.example.net'] } },
    });
  });

  it('still asks when a request names a sender outside the permission', async () => {
    const h = harness();
    standing(h);

    const result = await h.service.request(codeRequest(h, ['other.example.net']), h.context());

    expect(result).toMatchObject({ decision: 'requires_user', reason: 'awaiting_approval', data: { status: 'pending' } });
    expect(h.store.listRequests({ status: 'pending' })).toHaveLength(1);
  });

  it('lists no senders for a login-only request', async () => {
    const h = harness();
    standing(h);

    const result = await h.service.request(h.input, h.context());

    expect(result.data?.credentialAccess?.senderDomains).toBeUndefined();
  });
});

describe('agent-folder pre-approval setting', () => {
  const inFolder = (savedOrigins: string[]) => ({
    vaultItemRef: 'vault-placeholder', title: 'Saved test login', folderName: 'AIO-Agent', requiresMoveIntoFolder: false, savedOrigins,
  });

  it('approves an agent-folder item on one of its own saved sites without a prompt, and records it', async () => {
    const h = harness(); h.setPreApprove(true);
    h.inspect.mockResolvedValue(inFolder(['https://other.example.test', 'https://login.example.test']));
    const result = await h.service.request(h.input, h.context());
    expect(result).toMatchObject({ decision: 'allowed', reason: 'preapproved_by_setting', data: { status: 'approved', credentialAccess: { preApproved: true, permission: 'task' } } });
    expect(h.enrol).toHaveBeenCalledOnce();
    expect(h.grants).toEqual([expect.objectContaining({ reason: 'saved_login_preapproved_by_setting', allowedActionClasses: ['credential'], userApprovedCredentials: false })]);
    expect(h.auth.check({ profileId: 'node-placeholder', origin: 'https://login.example.test', purpose: 'login', taskScope: 'conversation:placeholder', vaultItemRef: 'vault-placeholder', computerId: 'node-placeholder' }).authorized).toBe(true);
    // The agent has its answer already; no wake-up message is sent.
    expect(h.notify).not.toHaveBeenCalled();
  });

  it.each([
    ['the site is not one the item lists', inFolder(['https://login.example.test.evil', 'http://login.example.test'])],
    ['the item is outside the agent folder', { ...inFolder(['https://login.example.test']), requiresMoveIntoFolder: true }],
  ])('still asks when %s', async (_case, inspection) => {
    const h = harness(); h.setPreApprove(true);
    h.inspect.mockResolvedValue(inspection);
    expect(await h.service.request(h.input, h.context())).toMatchObject({ decision: 'requires_user', data: { status: 'pending' } });
    expect(h.enrol).not.toHaveBeenCalled(); expect(h.grants).toHaveLength(0);
  });

  it('still asks for emailed codes, and asks for everything when the setting is off', async () => {
    const h = harness(); h.setPreApprove(true);
    h.inspect.mockResolvedValue(inFolder(['https://login.example.test']));
    expect(await h.service.request({ ...h.input, purposes: ['email_code'], senderDomains: ['example.test'] }, h.context()))
      .toMatchObject({ decision: 'requires_user' });
    h.setPreApprove(false);
    expect(await h.service.request(h.input, h.context())).toMatchObject({ decision: 'requires_user' });
    expect(h.grants).toHaveLength(0);
  });

  it('hides the request from the approval list only while the setting is deciding it', async () => {
    const h = harness(); h.setPreApprove(true);
    h.inspect.mockResolvedValue(inFolder(['https://login.example.test']));
    let firstSeen: boolean | undefined;
    // The setting's first await is the live tab check inside the approval.
    h.readTarget.mockImplementation(async () => {
      const pending = h.store.listRequests({ status: 'pending' })[0];
      if (pending && firstSeen === undefined) firstSeen = h.service.isBeingPreApproved(pending.requestId);
      return { origin: 'https://login.example.test', scope: 'node-placeholder', computerName: 'Windows test computer' };
    });
    const result = await h.service.request(h.input, h.context());
    expect(result).toMatchObject({ decision: 'allowed', reason: 'preapproved_by_setting' });
    expect(firstSeen).toBe(true);
    expect(h.service.isBeingPreApproved(result.data!.requestId)).toBe(false);

    // A failed attempt leaves it visible to James.
    const h2 = harness(); h2.setPreApprove(true);
    h2.inspect.mockResolvedValue(inFolder(['https://login.example.test']));
    h2.enrol.mockRejectedValueOnce(new CredentialVaultError('Locked', 'vault_locked'));
    const failed = await h2.service.request(h2.input, h2.context());
    expect(failed.data?.status).toBe('pending');
    expect(h2.service.isBeingPreApproved(failed.data!.requestId)).toBe(false);
  });

  it('leaves the request pending for James when pre-approval cannot finish', async () => {
    const h = harness(); h.setPreApprove(true);
    h.inspect.mockResolvedValue(inFolder(['https://login.example.test']));
    h.enrol.mockRejectedValueOnce(new CredentialVaultError('Locked', 'vault_locked'));
    const result = await h.service.request(h.input, h.context());
    expect(result).toMatchObject({ decision: 'requires_user', data: { status: 'pending', credentialAccess: { operationError: 'vault_locked' } } });
    expect(h.store.getRequest(result.data!.requestId)?.credentialAccess?.preApproved).toBeUndefined();
    // The attempt does not limit the duration James then picks.
    expect(h.store.getRequest(result.data!.requestId)?.credentialAccess?.permissionExpiresAt).toBeUndefined();
    const yearMs = 365 * 86_400_000;
    expect((await h.service.approve(result.data!, { permission: 'remember', rememberForMs: yearMs })).decision).toBe('allowed');
    expect(h.store.getRequest(result.data!.requestId)?.credentialAccess).toMatchObject({ permission: 'remember', permissionExpiresAt: expect.any(Number) });
    expect(h.store.getRequest(result.data!.requestId)!.credentialAccess!.permissionExpiresAt! - Date.now()).toBeGreaterThan(yearMs - 60_000);
  });

  it('lets the setting answer again after a denial that only followed a failed approval (brief 18 Nov, item 3)', async () => {
    const h = harness(); h.setPreApprove(true);
    h.inspect.mockResolvedValue(inFolder(['https://login.example.test']));
    h.enrol.mockRejectedValueOnce(new CredentialVaultError('Locked', 'vault_locked'));
    const failed = (await h.service.request(h.input, h.context())).data!;
    expect(failed.credentialAccess?.operationError).toBe('vault_locked');
    await h.service.deny(failed);
    const retry = await h.service.request(h.input, h.context());
    expect(retry).toMatchObject({ decision: 'allowed', reason: 'preapproved_by_setting', data: { status: 'approved' } });
    expect(retry.data!.requestId).not.toBe(failed.requestId);
    expect(retry.data!.credentialAccess?.afterDenial).toBeUndefined();
  });

  it('does not treat the agent cancelling its own request as a denial', async () => {
    const h = harness();
    h.inspect.mockResolvedValue(inFolder(['https://login.example.test']));
    const p = (await h.service.request(h.input, h.context())).data!;
    expect((await h.service.cancel(p.requestId, h.context())).data).toMatchObject({ status: 'denied', credentialAccess: { operationError: 'cancelled_by_agent' } });
    // Without the setting: a fresh request at once, not the dead one.
    const fresh = await h.service.request(h.input, h.context());
    expect(fresh).toMatchObject({ decision: 'requires_user', data: { status: 'pending' } });
    expect(fresh.data!.requestId).not.toBe(p.requestId);
    await h.service.cancel(fresh.data!.requestId, h.context());
    // With it: the setting still answers.
    h.setPreApprove(true);
    expect(await h.service.request(h.input, h.context())).toMatchObject({ decision: 'allowed', reason: 'preapproved_by_setting' });
  });

  it('never lets the setting answer this login and site again in the task after James denied it', async () => {
    const h = harness();
    h.inspect.mockResolvedValue(inFolder(['https://login.example.test']));
    const p = (await h.service.request(h.input, h.context())).data!;
    await h.service.deny(p);
    h.setPreApprove(true);
    h.advance(31 * 60_000);
    const later = await h.service.request(h.input, h.context());
    expect(later).toMatchObject({ decision: 'requires_user', data: { status: 'pending', credentialAccess: { afterDenial: true } } });
    expect(await h.service.request(h.input, h.context())).toMatchObject({ decision: 'requires_user' });
    expect(h.grants).toHaveLength(0);
  });

  it.each([
    ['asks for an authenticator code as well', (h: ReturnType<typeof harness>) => ({ ...h.input, purposes: ['login', 'totp'] as ('login' | 'totp')[] })],
    ['uses a tab on another computer', (h: ReturnType<typeof harness>) => {
      h.setTarget({ origin: 'https://login.example.test', scope: 'other-node-placeholder', computerName: 'Other test computer' });
      return h.input;
    }],
  ])('still sends it to James after he denied the login when the agent %s', async (_case, change) => {
    const h = harness();
    h.inspect.mockResolvedValue(inFolder(['https://login.example.test']));
    await h.service.deny((await h.service.request(h.input, h.context())).data!);
    h.setPreApprove(true);
    expect(await h.service.request(change(h), h.context())).toMatchObject({ decision: 'requires_user', data: { status: 'pending', credentialAccess: { afterDenial: true } } });
    expect(h.grants).toHaveLength(0);
  });

  it('does not override a plain denial', async () => {
    const h = harness();
    h.inspect.mockResolvedValue(inFolder(['https://login.example.test']));
    const p = (await h.service.request(h.input, h.context())).data!;
    await h.service.deny(p);
    h.setPreApprove(true);
    expect(await h.service.request(h.input, h.context())).toMatchObject({ decision: 'denied', data: { requestId: p.requestId } });
  });
});

describe('permission to create a new agent-owned login (register)', () => {
  const SHARED_TAB = 'existing-tab:n.node-placeholder:7:42';
  const registerInput = { profileId: SHARED_TAB, targetId: `${SHARED_TAB}:target`, purposes: ['register' as const], reason: 'Create a monitoring account' };
  /** The live readTarget scopes a shared tab exactly so (browser-credential-access-runtime.spec). */
  const sharedTabTarget = { origin: 'https://dashboard.example.test', scope: credentialScopeForProfile(SHARED_TAB), computerName: 'Windows test computer' };

  it('asks without a saved login, on the tab\'s node scope and website, never touching the vault', async () => {
    const h = harness(); h.setTarget(sharedTabTarget);
    const result = await h.service.request(registerInput, h.context());
    expect(sharedTabTarget.scope).toBe('node-placeholder');
    expect(result).toMatchObject({ decision: 'requires_user', data: { status: 'pending', origin: 'https://dashboard.example.test',
      credentialAccess: { purposes: ['register'], scope: 'node-placeholder', computerId: 'node-placeholder', vaultFolder: 'AIO-Agent', moveIntoFolder: false } } });
    expect(result.data!.credentialAccess).not.toHaveProperty('vaultItemRef');
    expect(result.data!.credentialAccess).not.toHaveProperty('itemTitle');
    expect(h.inspect).not.toHaveBeenCalled();
    expect(h.auth.list()).toHaveLength(0);
  });

  it('uses an explicit origin instead of the tab\'s, normalised to the bare website', async () => {
    const h = harness(); h.setTarget(sharedTabTarget);
    const result = await h.service.request({ ...registerInput, origin: 'https://Signup.Example.test/start?x=1' }, h.context());
    expect(result.data).toMatchObject({ origin: 'https://signup.example.test', credentialAccess: { origin: 'https://signup.example.test' } });
  });

  it('on approval grants register only, for that node scope, website, task and computer, with nothing enrolled', async () => {
    const h = harness(); h.setTarget(sharedTabTarget);
    const pending = (await h.service.request(registerInput, h.context())).data!;
    const approved = await h.service.approve(pending, { permission: 'task' });
    expect(approved).toMatchObject({ decision: 'allowed', reason: 'approved' });
    expect(h.inspect).not.toHaveBeenCalled(); expect(h.enrol).not.toHaveBeenCalled();
    expect(h.grants[0]).toMatchObject({ reason: 'agent_login_creation_approved', nodeId: 'node-placeholder', userApprovedCredentials: false });
    const [auth] = h.auth.list();
    expect(auth).toMatchObject({ profileId: 'node-placeholder', purposes: ['register'], vaultFolder: 'AIO-Agent', taskScope: 'conversation:placeholder', computerId: 'node-placeholder' });
    expect(auth).not.toHaveProperty('vaultItemRef');
    // The exact check browser.create_agent_credential makes for this tab.
    const check = { profileId: credentialScopeForProfile(SHARED_TAB), origin: 'https://dashboard.example.test', purpose: 'register' as const, taskScope: 'conversation:placeholder', computerId: 'node-placeholder' };
    expect(h.auth.check(check).authorized).toBe(true);
    for (const change of [{ profileId: SHARED_TAB }, { computerId: 'other-node' }, { origin: 'https://other.example.test' }, { taskScope: 'other-task' }, { purpose: 'login' as const }]) {
      expect(h.auth.check({ ...check, ...change }).authorized).toBe(false);
    }
    expect((await h.service.request(registerInput, h.context()))).toMatchObject({ decision: 'allowed', reason: 'existing_permission' });
  });

  it('ends with its grant: revoking the grant revokes the permission and asks again', async () => {
    const h = harness(); h.setTarget(sharedTabTarget);
    await h.service.approve((await h.service.request(registerInput, h.context())).data!, { permission: 'remember', rememberForMs: 30 * 86_400_000 });
    h.service.revokeForGrant(h.grants[0].id);
    const check = { profileId: 'node-placeholder', origin: 'https://dashboard.example.test', purpose: 'register' as const, taskScope: 'conversation:placeholder', computerId: 'node-placeholder' };
    expect(h.auth.check(check)).toMatchObject({ authorized: false, reason: 'authorization_revoked' });
    expect(await h.service.request(registerInput, h.context())).toMatchObject({ decision: 'requires_user', data: { status: 'pending' } });
  });

  it('is never answered by the agent-folder setting', async () => {
    const h = harness(); h.setTarget(sharedTabTarget); h.setPreApprove(true);
    expect(await h.service.request(registerInput, h.context())).toMatchObject({ decision: 'requires_user', data: { status: 'pending' } });
    expect(h.auth.list()).toHaveLength(0);
  });

  it('stays denied after a no, and only James answers it again', async () => {
    const h = harness(); h.setTarget(sharedTabTarget);
    const pending = (await h.service.request(registerInput, h.context())).data!;
    await h.service.deny(pending);
    expect(await h.service.request(registerInput, h.context())).toMatchObject({ decision: 'denied', reason: 'denied' });
    expect(h.auth.list()).toHaveLength(0);
    // A saved-login denial on the same site is a different question, and so is register on another site.
    expect((await h.service.request(h.input, h.context())).decision).toBe('requires_user');
  });

  it('expires the task permission and ends the approved request', async () => {
    const h = harness(); h.setTarget(sharedTabTarget);
    const pending = (await h.service.request(registerInput, h.context())).data!;
    await h.service.approve(pending, { permission: 'task' });
    h.advance(9 * 60 * 60_000);
    const check = { profileId: 'node-placeholder', origin: 'https://dashboard.example.test', purpose: 'register' as const, taskScope: 'conversation:placeholder', computerId: 'node-placeholder' };
    expect(h.auth.check(check)).toMatchObject({ authorized: false, reason: 'authorization_expired' });
    expect((await h.service.status(pending.requestId, h.context())).data?.status).toBe('expired');
    expect(await h.service.request(registerInput, h.context())).toMatchObject({ decision: 'requires_user', data: { status: 'pending' } });
  });

  it('refuses a request that mixes register with saved-login purposes or names an item', async () => {
    const h = harness();
    expect((await h.service.request({ ...registerInput, purposes: ['register', 'login'] } as never, h.context())).decision).toBe('denied');
    expect((await h.service.request({ ...registerInput, item: 'Saved test login' }, h.context())).decision).toBe('denied');
    expect((await h.service.request({ ...h.input, origin: 'https://other.example.test' }, h.context())).decision).toBe('denied');
    expect(h.store.listRequests({})).toHaveLength(0);
  });
});
