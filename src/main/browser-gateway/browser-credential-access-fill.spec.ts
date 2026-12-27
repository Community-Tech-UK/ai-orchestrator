import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserPermissionGrant } from '@contracts/types/browser';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import { BrowserApprovalStore } from './browser-approval-store';
import { BrowserCredentialAccessService } from './browser-credential-access-service';
import { CredentialAuthorizationService, InMemoryCredentialAuthorizationStore } from './browser-credential-authorization-store';
import { CredentialVaultError } from './browser-credential-vault';
import { BrowserGatewayService } from './browser-gateway-service';
import { BrowserGatewayResultRecorder } from './browser-gateway-result';
import { makeService } from './browser-gateway-service.test-helpers';
import type { BrowserGatewayFillCredentialRequest } from './browser-gateway-service-types';
import {
  findCredentialAccessSession,
  resetCredentialAccessSessionResolverForTesting,
  resolveCredentialAccessSession,
  setCredentialAccessSessionResolver,
} from './browser-credential-access-session';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';

// The test browser is makeService's isolated driver; its trusted registry
// boundary mirrors that driver's exact target and computer identity.
const computer = vi.hoisted(() => ({ id: 'test-computer', connected: true }));
vi.mock('./browser-target-registry', async (importOriginal) => ({
  ...await importOriginal<typeof import('./browser-target-registry')>(),
  getBrowserTargetRegistry: () => ({ listTargets: () => [{ id: 'target-1', profileId: 'profile-1', status: 'available' }] }),
}));
vi.mock('./browser-profile-store', async (importOriginal) => ({
  ...await importOriginal<typeof import('./browser-profile-store')>(),
  getBrowserProfileStore: () => ({ getProfile: () => ({ status: 'running', executionNodeId: computer.id }) }),
}));
vi.mock('../remote-node/remote-node-roster-service', async (importOriginal) => ({
  ...await importOriginal<typeof import('../remote-node/remote-node-roster-service')>(),
  getRemoteNodeRosterService: () => ({ get: () => ({ connected: computer.connected, status: computer.connected ? 'connected' : 'disconnected' }) }),
}));

const rlmTemplate = useSqliteTemplate((db) => {
  createTables(db);
  createMigrationsTable(db);
  runMigrations(db);
});
const closers: (() => void)[] = [];
afterEach(() => {
  closers.splice(0).forEach((close) => close());
  resetCredentialAccessSessionResolverForTesting();
  BrowserGatewayService._resetForTesting();
});

function harness() {
  let now = Date.now();
  computer.id = 'test-computer';
  computer.connected = true;
  const origin = 'http://localhost:4567';
  let primary = { instanceId: 'instance-1', taskScope: 'test-task', sessionName: 'Test task' };
  const other = { instanceId: 'instance-2', taskScope: 'other-task', sessionName: 'Other task' };
  const copies: typeof primary[] = [];
  setCredentialAccessSessionResolver(
    (id) => [primary, other, ...copies].find((session) => session.instanceId === id),
    () => [primary, other, ...copies],
  );
  const db = rlmTemplate.open();
  closers.push(() => db.close());
  const store = new BrowserApprovalStore(db);
  const authorizations = new CredentialAuthorizationService(new InMemoryCredentialAuthorizationStore(), () => now);
  const vault = {
    inspectExistingCredential: vi.fn(async () => ({ vaultItemRef: 'item-placeholder', title: 'Saved test login', folderName: 'AIO-Agent', requiresMoveIntoFolder: true, savedOrigins: [] as string[] })),
    enrolExistingCredential: vi.fn(async () => ({ vaultItemRef: 'item-placeholder', username: 'TEST_ONLY_USERNAME_PLACEHOLDER', movedIntoFolder: true })),
    getSecretForFill: vi.fn(async () => 'TEST_ONLY_PASSWORD_PLACEHOLDER'),
    createAgentCredential: vi.fn(async (input: { origin: string; username: string }) => ({ vaultItemRef: 'new-item-placeholder', username: input.username })),
    getGenericSecretForFill: vi.fn(),
    folderName: 'AIO-Agent',
  };
  const gateway = makeService({ credentialVault: vault, credentialAuthorizations: authorizations });
  const recorder = new BrowserGatewayResultRecorder(gateway.auditStore);
  const grants: BrowserPermissionGrant[] = [];
  const access = new BrowserCredentialAccessService({
    store, authorizations, vault, now: () => now,
    resolveSession: resolveCredentialAccessSession, findSession: findCredentialAccessSession,
    readTarget: async () => ({ origin, scope: 'profile-1', computerName: 'Test computer', computerId: computer.id }),
    result: (input) => recorder.record(input),
    grants: {
      createGrant: (input) => { const grant = { ...input, id: `grant-${grants.length}`, createdAt: now }; grants.push(grant); return grant; },
      getGrant: (id) => grants.find((grant) => grant.id === id) ?? null,
      revokeGrant: (id) => { const grant = grants.find((item) => item.id === id); if (grant) grant.revokedAt = now; return grant ?? null; },
    },
  });
  const fillRequest: BrowserGatewayFillCredentialRequest = { profileId: 'profile-1', targetId: 'target-1', instanceId: 'instance-1', provider: 'codex', vaultItemRef: 'item-placeholder', fields: [{ selector: '#password', kind: 'password' }] };
  const request = () => access.request({ profileId: 'profile-1', targetId: 'target-1', item: 'Saved test login', reason: 'Sign in for this test task' }, { instanceId: primary.instanceId, provider: 'codex' });
  const approve = async () => {
    const pending = (await request()).data!;
    expect((await access.approve(pending)).decision).toBe('allowed');
    return pending;
  };
  return { access, request, approve, store, authorizations, vault, ...gateway, fillRequest,
    advance: (ms: number) => { now += ms; },
    resume: () => { primary = { ...primary, instanceId: 'resumed-instance' }; },
    // An automation retry can restore a conversation while an earlier copy stays open.
    openSecondCopy: () => { copies.push({ ...primary, instanceId: 'second-copy' }); },
    changeTask: () => { primary = { ...primary, taskScope: 'changed-task' }; },
  };
}

describe('approved credential access reaches the actual secure fill path', () => {
  it('stays blocked while pending, then fills only after enrolment and approval', async () => {
    const h = harness();
    const pending = (await h.request()).data!;
    expect(pending.status).toBe('pending');
    expect((await h.service.fillCredential(h.fillRequest)).decision).toBe('denied');
    expect(h.vault.getSecretForFill).not.toHaveBeenCalled();
    expect(h.vault.enrolExistingCredential).not.toHaveBeenCalled();
    expect((await h.access.approve(pending)).decision).toBe('allowed');
    expect(h.vault.enrolExistingCredential).toHaveBeenCalledWith({ item: 'item-placeholder', expectedVaultItemRef: 'item-placeholder', origin: 'http://localhost:4567', moveIntoFolder: true, purposes: ['login'] });
    const result = await h.service.fillCredential(h.fillRequest);
    expect(result, result.reason).toMatchObject({ decision: 'allowed', outcome: 'succeeded', data: { filled: 1 } });
    expect(h.driver.type).toHaveBeenCalledWith('profile-1', 'target-1', '#password', 'TEST_ONLY_PASSWORD_PLACEHOLDER', 'http://localhost:4567', expect.any(Function));
    expect(JSON.stringify({ result, audits: h.audits })).not.toContain('TEST_ONLY_PASSWORD_PLACEHOLDER');
  });

  it.each(['task', 'item', 'computer', 'origin', 'purpose'] as const)('rejects the approved login for another %s before reading a secret', async (change) => {
    const h = harness(); await h.approve();
    const request = { ...h.fillRequest };
    if (change === 'task') request.instanceId = 'instance-2';
    if (change === 'item') request.vaultItemRef = 'other-item';
    if (change === 'computer') computer.id = 'other-computer';
    if (change === 'origin') h.driver.refreshTarget.mockResolvedValueOnce({ ...await h.driver.refreshTarget(), origin: 'https://other.example.test' });
    if (change === 'purpose') request.fields = [{ selector: '#code', kind: 'totp' }];
    expect((await h.service.fillCredential(request)).decision).toBe('denied');
    expect(h.vault.getSecretForFill).not.toHaveBeenCalled();
    expect(h.driver.type).not.toHaveBeenCalled();
  });

  it('reuses task permission after the same logical session resumes', async () => {
    const h = harness(); await h.approve(); h.resume();
    expect((await h.service.fillCredential({ ...h.fillRequest, instanceId: 'resumed-instance' })).decision).toBe('allowed');
    expect(h.vault.enrolExistingCredential).toHaveBeenCalledOnce();
  });

  it('approves for the session that asked while another copy of its conversation is open', async () => {
    const h = harness(); h.openSecondCopy();
    const pending = (await h.request()).data!;
    const approved = await h.access.approve(pending);
    expect(approved, approved.reason).toMatchObject({ decision: 'allowed', data: { instanceId: 'instance-1' } });
    expect((await h.service.fillCredential(h.fillRequest)).decision).toBe('allowed');
  });

  it('refuses to choose between two copies once the session that asked has gone', async () => {
    const h = harness(); const pending = (await h.request()).data!;
    h.resume(); h.openSecondCopy();
    expect(await h.access.approve(pending)).toMatchObject({ decision: 'denied', reason: 'session_unavailable' });
    expect(h.vault.enrolExistingCredential).not.toHaveBeenCalled();
  });

  it('never approves for the session that asked once it runs another conversation', async () => {
    const h = harness(); const pending = (await h.request()).data!;
    h.changeTask();
    expect(await h.access.approve(pending)).toMatchObject({ decision: 'denied', reason: 'session_unavailable' });
    expect(h.vault.enrolExistingCredential).not.toHaveBeenCalled();
  });

  it.each([
    { change: 'a second copy opens', apply: (h: ReturnType<typeof harness>) => h.openSecondCopy(), expected: { decision: 'allowed', data: { instanceId: 'instance-1' } } },
    { change: 'the asking session is replaced', apply: (h: ReturnType<typeof harness>) => h.resume(), expected: { decision: 'denied', reason: 'session_changed' } },
  ])('rechecks ownership after enrolment when $change', async ({ apply, expected }) => {
    const h = harness(); const pending = (await h.request()).data!;
    let started!: () => void;
    let finish!: () => void;
    const begun = new Promise<void>((resolve) => { started = resolve; });
    h.vault.enrolExistingCredential.mockImplementationOnce(async () => {
      started(); await new Promise<void>((resolve) => { finish = resolve; });
      return { vaultItemRef: 'item-placeholder', username: 'TEST_ONLY_USERNAME_PLACEHOLDER', movedIntoFolder: true };
    });
    const approving = h.access.approve(pending);
    await begun; apply(h); finish();
    expect(await approving).toMatchObject(expected);
  });

  it('denial never reaches enrolment or secure fill', async () => {
    const h = harness(); const pending = (await h.request()).data!;
    await h.access.deny(pending);
    expect((await h.service.fillCredential(h.fillRequest)).decision).toBe('denied');
    expect(h.vault.enrolExistingCredential).not.toHaveBeenCalled();
    expect(h.vault.getSecretForFill).not.toHaveBeenCalled();
    expect(h.driver.type).not.toHaveBeenCalled();
  });

  it.each(['revoke', 'expire', 'task', 'computer', 'disconnect'] as const)('does not type a resolved secret if permission changes by %s while the vault is awaiting', async (change) => {
    const h = harness(); await h.approve();
    let started!: () => void;
    let finish!: (secret: string) => void;
    const begun = new Promise<void>((resolve) => { started = resolve; });
    h.vault.getSecretForFill.mockImplementationOnce(() => { started(); return new Promise<string>((resolve) => { finish = resolve; }); });
    const filling = h.service.fillCredential(h.fillRequest);
    await begun;
    if (change === 'revoke') h.authorizations.revoke(h.authorizations.list()[0].id);
    if (change === 'expire') h.advance(9 * 60 * 60_000);
    if (change === 'task') h.changeTask();
    if (change === 'computer') computer.id = 'other-computer';
    if (change === 'disconnect') computer.connected = false;
    finish('TEST_ONLY_PASSWORD_PLACEHOLDER');
    const result = await filling;
    expect(result).toMatchObject({ decision: 'denied', outcome: 'not_run', reason: 'credential_authorization_changed', data: null });
    expect(h.driver.type).not.toHaveBeenCalled();
    expect(JSON.stringify({ result, audits: h.audits })).not.toContain('TEST_ONLY_PASSWORD_PLACEHOLDER');
  });

  it('reports a locked vault without typing or reporting secure-fill success', async () => {
    const h = harness(); await h.approve();
    h.vault.getSecretForFill.mockRejectedValueOnce(new CredentialVaultError('Vault is locked', 'vault_locked'));
    // The reason names the exact step and the vault's own cause code.
    expect(await h.service.fillCredential(h.fillRequest)).toMatchObject({ decision: 'denied', outcome: 'failed', reason: 'vault_resolve:vault_locked', data: null });
    expect(h.driver.type).not.toHaveBeenCalled();
  });
});

describe('an approved register request reaches browser.create_agent_credential', () => {
  const createRequest = { profileId: 'profile-1', targetId: 'target-1', instanceId: 'instance-1', provider: 'codex', username: 'agent@example.test' };
  const requestRegister = (h: ReturnType<typeof harness>) => h.access.request(
    { profileId: 'profile-1', targetId: 'target-1', purposes: ['register'], reason: 'Create a monitoring account' },
    { instanceId: 'instance-1', provider: 'codex' },
  );

  it('stays refused with a request hint while pending, then creates the login once approved', async () => {
    const h = harness();
    const pending = (await requestRegister(h)).data!;
    const refused = await h.service.createAgentCredential(createRequest);
    expect(refused).toMatchObject({ decision: 'denied', outcome: 'not_run' });
    expect(refused.reason).toContain('browser.request_credential_access');
    expect(refused.reason).toContain('purposes ["register"]');
    expect(refused.reason).not.toContain('browser-credentials authorize');
    expect(h.vault.createAgentCredential).not.toHaveBeenCalled();

    expect((await h.access.approve(pending, { permission: 'task' })).decision).toBe('allowed');
    const created = await h.service.createAgentCredential(createRequest);
    expect(created, created.reason).toMatchObject({ decision: 'allowed', outcome: 'succeeded', data: { vaultItemRef: 'new-item-placeholder', username: 'agent@example.test' } });
    expect(h.vault.createAgentCredential).toHaveBeenCalledWith({ origin: 'http://localhost:4567', username: 'agent@example.test' });
    expect(h.vault.inspectExistingCredential).not.toHaveBeenCalled();
    expect(h.vault.enrolExistingCredential).not.toHaveBeenCalled();
  });

  it.each(['task', 'computer', 'origin'] as const)('does not cover another %s', async (change) => {
    const h = harness();
    expect((await h.access.approve((await requestRegister(h)).data!)).decision).toBe('allowed');
    const request: typeof createRequest & { loginUri?: string } = { ...createRequest };
    if (change === 'task') request.instanceId = 'instance-2';
    if (change === 'computer') computer.id = 'other-computer';
    if (change === 'origin') request.loginUri = 'https://other.example.test/sign-up';
    expect((await h.service.createAgentCredential(request)).decision).toBe('denied');
    expect(h.vault.createAgentCredential).not.toHaveBeenCalled();
  });

  it('a denied request creates nothing', async () => {
    const h = harness();
    await h.access.deny((await requestRegister(h)).data!);
    expect((await h.service.createAgentCredential(createRequest)).decision).toBe('denied');
    expect(h.vault.createAgentCredential).not.toHaveBeenCalled();
  });

  it('stops working once the task permission expires', async () => {
    const h = harness();
    await h.access.approve((await requestRegister(h)).data!);
    h.advance(9 * 60 * 60_000);
    const result = await h.service.createAgentCredential(createRequest);
    expect(result.decision).toBe('denied');
    expect(result.reason).toMatch(/^credential_not_authorized:authorization_expired/);
    expect(h.vault.createAgentCredential).not.toHaveBeenCalled();
  });
});
