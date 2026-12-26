import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserApprovalRequest } from '@contracts/types/browser';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';
import { BrowserApprovalStore } from './browser-approval-store';
import { BrowserAuditStore } from './browser-audit-store';
import { BrowserCredentialAccessService } from './browser-credential-access-service';
import {
  findCredentialAccessSession,
  resetCredentialAccessSessionResolverForTesting,
  resolveCredentialAccessSession,
  setCredentialAccessSessionResolver,
} from './browser-credential-access-session';
import { CredentialAuthorizationService } from './browser-credential-authorization-store';
import { CredentialVault, type BwRunner } from './browser-credential-vault';
import { BrowserGatewayResultRecorder } from './browser-gateway-result';
import { BrowserGatewayService } from './browser-gateway-service';
import { makeService } from './browser-gateway-service.test-helpers';
import type { BrowserGatewayFillSecretRequest } from './browser-gateway-service-types';
import { BrowserGrantStore } from './browser-grant-store';
import { bindSecretObservationProtectionReader, resetSecretObservationStampForTesting } from './browser-secret-observation-stamp';
import { SqliteCredentialAuthorizationStore, SqliteVaultOriginBindingStore } from './browser-unattended-sqlite-stores';

/**
 * One approved vault field, end to end: the real access service, vault, SQLite
 * stores and browser.fill_secret, over a scripted `bw` and a form that keeps
 * what is typed into it.
 */
const computer = vi.hoisted(() => ({ id: 'windows-pc' }));
const sharedTab = vi.hoisted(() => ({ profileId: 'existing-tab:n.windows-pc:7:42', targetId: 'existing-tab:n.windows-pc:7:42:target' }));
vi.mock('./browser-target-registry', async (importOriginal) => ({
  ...await importOriginal<typeof import('./browser-target-registry')>(),
  getBrowserTargetRegistry: () => ({ listTargets: () => [{ id: sharedTab.targetId, profileId: sharedTab.profileId, nodeId: computer.id, status: 'available' }] }),
}));
vi.mock('./browser-extension-tab-store', async (importOriginal) => ({
  ...await importOriginal<typeof import('./browser-extension-tab-store')>(),
  getBrowserExtensionTabStore: () => ({ getTab: () => ({ nodeId: computer.id }) }),
}));
vi.mock('../remote-node/remote-node-roster-service', async (importOriginal) => ({
  ...await importOriginal<typeof import('../remote-node/remote-node-roster-service')>(),
  getRemoteNodeRosterService: () => ({ get: () => ({ connected: true, status: 'connected' }) }),
}));

const ORIGIN = 'https://portal.example.test';
const FIELD = 'Portal recovery phrase';
const SELECTOR = '#userIdentificationAnswer';
const VALUE = 'TEST_ONLY_FIELD_VALUE_PLACEHOLDER';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const rlmTemplate = useSqliteTemplate((db) => { createTables(db); createMigrationsTable(db); runMigrations(db); });
const closers: (() => void)[] = [];
afterEach(() => {
  closers.splice(0).forEach((close) => close());
  resetCredentialAccessSessionResolverForTesting();
  BrowserGatewayService._resetForTesting();
  resetSecretObservationStampForTesting();
});

interface Field { name: string; value: string }

function harness(options: { fields?: Field[]; inAgentFolder?: boolean; settingOn?: boolean } = {}) {
  let now = Date.now();
  computer.id = 'windows-pc';
  let page = ORIGIN;
  const primary = { instanceId: 'instance-1', taskScope: 'test-task', sessionName: 'Test task' };
  const other = { instanceId: 'instance-2', taskScope: 'other-task', sessionName: 'Other task' };
  setCredentialAccessSessionResolver((id) => [primary, other].find((s) => s.instanceId === id), () => [primary, other]);

  const items = new Map(['item-1', 'item-2'].map((id, index) => [id, {
    id, name: `Test portal ${index + 1}`, folderId: options.inAgentFolder === false ? null : 'agent-folder',
    login: { username: null, password: null, uris: [{ uri: `${ORIGIN}/login` }] },
    fields: (options.fields ?? [{ name: FIELD, value: VALUE }, { name: 'Other phrase', value: 'TEST_ONLY_OTHER_PLACEHOLDER' }]) as Field[],
  }]));
  const vaultCalls: string[][] = [];
  let beforeRead: (() => void) | undefined;
  let whileQueued: (() => void) | undefined;
  let vaultSession = 1;
  const runner: BwRunner = {
    run: async (args, opts) => {
      vaultCalls.push(args);
      const ok = (body: unknown) => ({ stdout: JSON.stringify(body), stderr: '', code: 0 });
      if (args[0] === 'sync') return ok('done');
      if (args[0] === 'list' && args[1] === 'folders') return ok([{ id: 'agent-folder', name: 'AIO-Agent' }]);
      if (args[0] === 'list') return ok([...items.values()]);
      const item = items.get(args[2]!) ?? [...items.values()].find((candidate) => candidate.name === args[2]);
      if (!item) return { stdout: '', stderr: 'Not found.', code: 1 };
      if (args[0] === 'edit') Object.assign(item, JSON.parse(Buffer.from(opts!.input!, 'base64').toString('utf8')));
      beforeRead?.();
      return ok(item);
    },
  };

  const db = rlmTemplate.open();
  closers.push(() => db.close());
  const store = new BrowserApprovalStore(db);
  const grants = new BrowserGrantStore(db);
  const audit = new BrowserAuditStore(db);
  const authorizations = new CredentialAuthorizationService(new SqliteCredentialAuthorizationStore(db), () => now);
  const vault = new CredentialVault({ runner, bindings: new SqliteVaultOriginBindingStore(db), getSession: () => 'TEST_ONLY_SESSION', getSessionGeneration: () => vaultSession, now: () => now });
  const readValue = vi.spyOn(vault, 'getGenericSecretForFill');
  // The page: a secret write is acknowledged with the extension's fixed reply only, never the value.
  const form = new Map<string, string>();
  const writes: Record<string, unknown>[] = [];
  const sendCommand = vi.fn(async ({ command, payload, beforeDelivery }: { command: string; payload?: Record<string, unknown>; beforeDelivery?: () => void }) => {
    if (command === 'snapshot') return { tab: { tabId: 42, windowId: 7, url: `${page}/register` } };
    if (command === 'type') {
      // The write waits its turn in the browser's queue; this is the last check before it leaves.
      whileQueued?.();
      beforeDelivery?.();
      writes.push(payload!);
      form.set(payload!['selector'] as string, payload!['value'] as string);
    }
    return { completed: true, observationBlocked: 'browser_secret_observation_blocked_for_tainted_origin' };
  });
  const gateway = makeService({
    credentialVault: vault, credentialAuthorizations: authorizations,
    extensionCommandStore: { sendCommand } as never,
    extensionContactState: {
      getLastExtensionContactAt: () => now, isExtensionContactFresh: () => true,
      describeExtensionContact: (nodeId: string) => ({ nodeId, lastContactAt: now, silent: false }),
      getContactGapStats: () => ({ gapCount: 0, longestGapMs: 0 }),
      getExtensionRuntime: () => ({ extensionVersion: '0.2.18', extensionStartedAt: 1_000 }),
    } as never,
    allowSharedTabCredentialFill: () => true,
    existingTab: {
      ...sharedTab, nodeId: 'windows-pc', nodeName: 'windows-pc', title: 'Portal', url: `${ORIGIN}/register`, origin: ORIGIN,
      allowedOrigins: [{ scheme: 'https', hostPattern: 'portal.example.test', includeSubdomains: false }],
    },
  });

  const access = new BrowserCredentialAccessService({
    store, authorizations, grants, vault, now: () => now,
    resolveSession: resolveCredentialAccessSession, findSession: findCredentialAccessSession,
    readTarget: async () => ({ origin: ORIGIN, scope: 'windows-pc', computerName: 'windows-pc', computerId: 'windows-pc' }),
    preApproveAgentFolderLogins: () => options.settingOn === true,
    result: (input) => new BrowserGatewayResultRecorder(audit).record(input),
  });
  const request = (over: { fieldName?: string; selector?: string; profileId?: string } = {}) => access.request({
    ...sharedTab, item: 'Test portal 1', reason: 'Answer the recovery question',
    purposes: ['secret_fill'], fieldName: FIELD, selector: SELECTOR, ...over,
  }, { instanceId: primary.instanceId, provider: 'codex' });
  const fill = (over: Partial<BrowserGatewayFillSecretRequest> = {}, field: Partial<BrowserGatewayFillSecretRequest['fields'][number]> = {}) =>
    gateway.service.fillSecret({
      ...sharedTab, instanceId: 'instance-1', provider: 'codex', vaultItemRef: 'item-1',
      fields: [{ selector: SELECTOR, secretType: 'arbitrary_named_vault_field', fieldName: FIELD, ...field }], ...over,
    });
  const pending = async () => (await request()).data!;
  const approve = async () => {
    const decided = await access.approve(await pending());
    expect(decided, decided.reason).toMatchObject({ decision: 'allowed', outcome: 'succeeded' });
    return decided.data!;
  };
  const expectBlocked = async (attempt: ReturnType<typeof fill>) => {
    const result = await attempt;
    expect(result).toMatchObject({ decision: 'denied', outcome: 'not_run', data: null });
    expect(readValue).not.toHaveBeenCalled();
    expect(form.size).toBe(0);
    return result;
  };
  return {
    ...gateway, writes, access, store, authorizations, items, vaultCalls, readValue, form, db, other,
    request, fill, pending, approve, expectBlocked,
    advance: (ms: number) => { now += ms; },
    goTo: (origin: string) => { page = origin; },
    whenQueued: (action: () => void) => { whileQueued = action; },
    relockVault: () => { vaultSession += 1; },
    onNextRead: (run: () => void) => { beforeRead = () => { beforeRead = undefined; run(); }; },
    everythingStored: () => JSON.stringify(['browser_approval_requests', 'browser_audit_entries', 'browser_credential_authorizations', 'browser_permission_grants']
      .map((table) => db.prepare(`SELECT * FROM ${table}`).all())),
  };
}

describe('one approved vault field reaches exactly one box', () => {
  it('is refused with the way to ask, waits for approval, then fills that one box', async () => {
    const h = harness();
    const refused = await h.expectBlocked(h.fill());
    expect(refused.reason).toContain('secret_not_authorized');
    expect(refused.reason).toContain('browser.request_credential_access');

    const pending = await h.pending();
    expect(pending).toMatchObject({
      status: 'pending',
      credentialAccess: {
        origin: ORIGIN, computerName: 'windows-pc', computerId: 'windows-pc', taskScope: 'test-task',
        vaultItemRef: 'item-1', itemTitle: 'Test portal 1', purposes: ['secret_fill'], permission: 'task',
        secretField: { name: FIELD, selector: SELECTOR },
      },
    });
    await h.expectBlocked(h.fill());
    expect(h.authorizations.list()).toHaveLength(0);

    expect((await h.access.approve(pending)).decision).toBe('allowed');
    const filled = await h.fill();
    expect(filled, filled.reason).toMatchObject({ decision: 'allowed', outcome: 'succeeded', data: { filled: 1, verified: 1 } });
    expect(h.writes).toEqual([expect.objectContaining({ selector: SELECTOR, value: VALUE, credentialOrigin: ORIGIN, credentialProtection: 'secret' })]);
  });

  it('keeps the value out of the request, the stored records, the audit trail and every result', async () => {
    const h = harness();
    const approved = await h.approve();
    const filled = await h.fill();
    expect(h.form.get(SELECTOR)).toBe(VALUE);
    // The stored records name the field, so this looks in the right place.
    expect(h.everythingStored()).toContain(FIELD);
    for (const text of [JSON.stringify([approved, filled, h.audits]), h.everythingStored()]) {
      expect(text).not.toContain(VALUE);
    }
  });

  it.each<[string, Parameters<ReturnType<typeof harness>['fill']>]>([
    ['task', [{ instanceId: 'instance-2' }]],
    ['caller with no task', [{ instanceId: undefined }]],
    ['vault item', [{ vaultItemRef: 'item-2' }]],
    ['workspace secret', [{ vaultItemRef: 'secret://workspace/test' }]],
    ['field', [{}, { fieldName: 'Other phrase' }]],
    ['unnamed field', [{}, { fieldName: undefined }]],
    ['near-identical field name', [{}, { fieldName: 'portal recovery phrase' }]],
    ['selector', [{}, { selector: '#somewhereElse' }]],
    ['secret type', [{}, { secretType: 'iban' }]],
  ])('does not cover another %s', async (_change, args) => {
    const h = harness();
    await h.approve();
    await h.expectBlocked(h.fill(...args));
  });

  it('refuses the whole call when an extra field is slipped in beside the approved one', async () => {
    const h = harness();
    await h.approve();
    await h.expectBlocked(h.fill({ fields: [
      { selector: SELECTOR, secretType: 'arbitrary_named_vault_field', fieldName: FIELD },
      { selector: '#second', secretType: 'arbitrary_named_vault_field', fieldName: 'Other phrase' },
    ] }));
  });

  it.each(['https://other.example.test', 'https://portal.example.test:8443', 'http://portal.example.test'])('does not cover another site (%s)', async (origin) => {
    const h = harness();
    await h.approve();
    h.goTo(origin);
    await h.expectBlocked(h.fill());
  });

  it('does not cover another computer', async () => {
    const h = harness();
    await h.approve();
    computer.id = 'other-computer';
    await h.expectBlocked(h.fill());
  });

  it('does not let the same item sign in or read codes', async () => {
    const h = harness();
    await h.approve();
    const login = await h.service.fillCredential({ ...sharedTab, instanceId: 'instance-1', provider: 'codex', vaultItemRef: 'item-1', fields: [{ selector: SELECTOR, kind: 'password' }] });
    expect(login.decision).toBe('denied');
    expect(h.form.size).toBe(0);
  });

  it('stays blocked after a denial, and asking again needs a fresh answer', async () => {
    const h = harness();
    await h.access.deny(await h.pending());
    await h.expectBlocked(h.fill());
    expect((await h.request()).data?.status).not.toBe('approved');
    expect(h.authorizations.list()).toHaveLength(0);
  });

  it('cannot be approved once the request has expired', async () => {
    const h = harness();
    const pending = await h.pending();
    h.advance(31 * MINUTE);
    expect((await h.access.approve(pending)).decision).toBe('denied');
    await h.expectBlocked(h.fill());
  });

  it('stops working when the permission expires, after at most 8 hours', async () => {
    const h = harness();
    await h.approve();
    h.advance(8 * HOUR + 1);
    await h.expectBlocked(h.fill());
    expect(h.authorizations.check({
      profileId: 'windows-pc', origin: ORIGIN, purpose: 'secret_fill', secretType: 'arbitrary_named_vault_field', fieldName: FIELD,
      selector: SELECTOR, taskScope: 'test-task', vaultItemRef: 'item-1', computerId: 'windows-pc',
    })).toEqual({ authorized: false, reason: 'authorization_expired' });
  });

  it('stops working when the permission is revoked', async () => {
    const h = harness();
    await h.approve();
    h.authorizations.revoke(h.authorizations.list()[0]!.id);
    await h.expectBlocked(h.fill());
  });

  it.each([
    ['expiry', 'pre_dispatch_guard:credential_authorization_changed'],
    ['a vault lock', 'pre_dispatch_guard:vault_locked'],
  ] as const)('types nothing if %s lands while the fill waits in the browser queue', async (change, code) => {
    const h = harness();
    await h.approve();
    h.whenQueued(() => change === 'expiry' ? h.advance(8 * HOUR + 1) : h.relockVault());
    const result = await h.fill();
    expect(result).toMatchObject({ decision: 'denied', data: null });
    expect(result.reason).toBe(code);
    expect(JSON.stringify(result)).not.toContain(VALUE);
    expect(h.form.size).toBe(0);
  });

  it.each(['expiry', 'revocation', 'computer change', 'a vault lock and unlock'] as const)('types nothing if %s lands while the vault is being read', async (change) => {
    const h = harness();
    await h.approve();
    h.onNextRead(() => {
      if (change === 'expiry') h.advance(9 * HOUR);
      if (change === 'revocation') h.authorizations.revoke(h.authorizations.list()[0]!.id);
      if (change === 'computer change') computer.id = 'other-computer';
      if (change === 'a vault lock and unlock') h.relockVault();
    });
    const result = await h.fill();
    expect(result).toMatchObject({ decision: 'denied', data: null });
    expect(result.reason).toBe(change === 'a vault lock and unlock' ? 'vault_resolve:vault_locked' : 'credential_authorization_changed');
    expect(h.readValue).toHaveBeenCalledOnce();
    expect(h.form.size).toBe(0);
    expect(JSON.stringify([result, h.audits])).not.toContain(VALUE);
  });
});

describe('who can allow a vault field', () => {
  it('is never remembered beyond the session', async () => {
    const h = harness();
    const decided = await h.access.approve(await h.pending(), { permission: 'remember', rememberForMs: 24 * HOUR });
    expect(decided).toMatchObject({ decision: 'denied', reason: 'secret_field_task_only' });
    expect(h.authorizations.list()).toHaveLength(0);
    await h.expectBlocked(h.fill());
  });

  it('is refused on a managed profile, where the agent could read the box back', async () => {
    const h = harness();
    expect(await h.request({ profileId: 'profile-1' })).toMatchObject({ decision: 'denied', reason: 'secret_field_needs_shared_tab', data: null });
    expect(h.store.listRequests({})).toHaveLength(0);
    expect(h.vaultCalls).toHaveLength(0);
  });

  it('is refused while the lock that stops the box being read back is switched off', async () => {
    const h = harness();
    bindSecretObservationProtectionReader(() => false);
    expect(await h.request()).toMatchObject({ decision: 'denied', reason: 'secret_field_needs_tab_lock', data: null });
    expect(h.store.listRequests({})).toHaveLength(0);
    expect(h.vaultCalls).toHaveLength(0);
  });

  it('is never answered by the agent-folder setting', async () => {
    const h = harness({ settingOn: true });
    expect((await h.request()).data?.status).toBe('pending');
    expect(h.authorizations.list()).toHaveLength(0);
  });

  it('reuses its own live approval, but asks again for another field or box', async () => {
    const h = harness();
    await h.approve();
    expect((await h.request()).data?.status).toBe('approved');
    expect((await h.request({ selector: '#somewhereElse' })).data?.status).toBe('pending');
    expect((await h.request({ fieldName: 'Other phrase' })).data?.status).toBe('pending');
  });

  it('keeps requests for different fields apart', async () => {
    const h = harness();
    const [first, second, repeat] = await Promise.all([h.request(), h.request({ fieldName: 'Other phrase' }), h.request()]);
    expect(second.data!.requestId).not.toBe(first.data!.requestId);
    expect(repeat.data!.requestId).toBe(first.data!.requestId);
    await h.access.approve(second.data!);
    await h.expectBlocked(h.fill());
  });

  it.each([
    ['Account Number', '#answer'], ['sort code', '#answer'], ['IBAN', '#answer'], ['Policy No', '#answer'],
    ['UTR', '#answer'], ['Card number', '#answer'], ['Passport number', '#answer'],
    [FIELD, '#sortCode'], [FIELD, '#bank-account-number'], [FIELD, '#cardNumber'],
  ])('refuses to ask for bank, card, tax, policy or ID details (%s into %s)', async (fieldName, selector) => {
    const h = harness({ fields: [{ name: fieldName, value: VALUE }] });
    const refused = await h.request({ fieldName, selector });
    expect(refused).toMatchObject({ decision: 'denied', reason: 'secret_category_not_allowed', data: null });
    expect(h.store.listRequests({})).toHaveLength(0);
    expect(h.vaultCalls).toHaveLength(0);
  });
});

describe('the field must be the one named', () => {
  const failing: [string, Field[], string][] = [
    ['missing', [{ name: 'Other phrase', value: VALUE }], 'custom_field_not_found'],
    ['empty', [{ name: FIELD, value: '' }], 'custom_field_not_found'],
    ['only similar', [{ name: 'portal-recovery-phrase', value: VALUE }], 'custom_field_not_found'],
    ['duplicated', [{ name: FIELD, value: VALUE }, { name: FIELD, value: 'TEST_ONLY_SECOND_PLACEHOLDER' }], 'custom_field_ambiguous'],
  ];

  it.each(failing)('refuses to ask when it is %s', async (_case, fields, reason) => {
    const h = harness({ fields });
    const refused = await h.request();
    expect(refused).toMatchObject({ decision: 'denied', data: null });
    expect(refused.reason).toContain(reason);
    expect(JSON.stringify(refused)).not.toContain(VALUE);
  });

  it('will not approve if the field goes missing while James decides', async () => {
    const h = harness();
    const pending = await h.pending();
    for (const item of h.items.values()) item.fields = [];
    expect((await h.access.approve(pending)).decision).toBe('denied');
    expect(h.authorizations.list()).toHaveLength(0);
  });

  it.each<[string, Field[], string]>([
    ['renamed to something similar', [{ name: 'portal-recovery-phrase', value: 'TEST_ONLY_OTHER_PLACEHOLDER' }], 'custom_field_not_found'],
    ['removed', [{ name: 'Other phrase', value: 'TEST_ONLY_OTHER_PLACEHOLDER' }], 'custom_field_not_found'],
    ['emptied', [{ name: FIELD, value: '' }], 'custom_field_not_found'],
    ['duplicated', [{ name: FIELD, value: 'TEST_ONLY_SECOND_PLACEHOLDER' }, { name: FIELD, value: VALUE }], 'custom_field_ambiguous'],
  ])('types nothing if the approved field is %s after approval', async (_case, fields, code) => {
    const h = harness();
    await h.approve();
    for (const item of h.items.values()) item.fields = fields;
    const result = await h.fill();
    expect(result).toMatchObject({ decision: 'denied', outcome: 'failed', reason: `vault_resolve:${code}`, data: null });
    expect(h.form.size).toBe(0);
    expect(JSON.stringify([result, h.audits])).not.toMatch(/TEST_ONLY_(?:FIELD|OTHER|SECOND)/);
  });

  it('moves the item into the agent folder only on approval, keeping its fields', async () => {
    const h = harness({ inAgentFolder: false });
    const pending: BrowserApprovalRequest = await h.pending();
    expect(pending.credentialAccess?.moveIntoFolder).toBe(true);
    expect(h.items.get('item-1')!.folderId).toBeNull();
    expect((await h.access.approve(pending)).decision).toBe('allowed');
    expect(h.items.get('item-1')).toMatchObject({ folderId: 'agent-folder', fields: [{ name: FIELD, value: VALUE }, { name: 'Other phrase' }] });
    expect((await h.fill()).data).toEqual({ filled: 1, verified: 1 });
  });
});
