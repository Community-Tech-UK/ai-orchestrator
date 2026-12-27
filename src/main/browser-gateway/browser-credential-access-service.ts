import type { BrowserApprovalRequest, BrowserCredentialAccessChoice, BrowserCredentialAccessMetadata, BrowserGatewayResult, BrowserPermissionGrant, BrowserRequestCredentialAccess as BrowserRequestCredentialAccessPayload } from '@contracts/types/browser';
import { BrowserCredentialAccessChoiceSchema, BrowserRequestCredentialAccessSchema, BrowserProviderSchema, TASK_CREDENTIAL_ACCESS_MS } from '@contracts/schemas/browser';
import { getDomain } from 'tldts';
import { generateId } from '../../shared/utils/id-generator';
import { BrowserApprovalStore } from './browser-approval-store';
import type { BrowserGrantStore } from './browser-grant-store';
import type { AuthorizationCheck, CredentialAuthorizationService } from './browser-credential-authorization-store';
import { CredentialVaultError, type CredentialVault } from './browser-credential-vault';
import type { CredentialAccessGrantReason, CredentialAccessSession } from './browser-credential-access-session';
import type { BrowserGatewayContext } from './browser-gateway-service-types';
import type { BrowserGatewayResultInput } from './browser-gateway-result';
import { createCredentialAccessDependencies } from './browser-credential-access-runtime';
import { normaliseBindableOrigin } from './browser-credential-origin';
import { namesProtectedSecret } from './browser-credential-vault-fields';
import { existingTabGrantNodeId } from './browser-grant-scope';
import { isSecretObservationProtectionEnabled } from './browser-secret-observation-stamp';

export interface BrowserCredentialAccessDependencies {
  store: BrowserApprovalStore;
  authorizations: CredentialAuthorizationService;
  vault: Pick<CredentialVault, 'inspectExistingCredential' | 'enrolExistingCredential' | 'folderName'>;
  grants: Pick<BrowserGrantStore, 'createGrant' | 'getGrant' | 'revokeGrant'>;
  resolveSession: (instanceId?: string) => CredentialAccessSession | undefined;
  findSession: (taskScope: string, requesterInstanceId: string) => CredentialAccessSession | undefined;
  readTarget: (profileId: string, targetId: string, context?: BrowserGatewayContext) => Promise<{ origin: string; scope: string; computerName: string; computerId?: string }>;
  now: () => number;
  result: <T>(input: BrowserGatewayResultInput<T>) => BrowserGatewayResult<T>;
  notify?: (request: BrowserApprovalRequest) => void | Promise<void>;
  /** James's setting: saved logins already in the agent vault folder need no prompt on their own sites. */
  preApproveAgentFolderLogins?: () => boolean;
}

/** Purposes the agent-folder setting covers: the saved login and its authenticator code, never mailbox reads. */
const PRE_APPROVABLE_PURPOSES: ReadonlySet<string> = new Set(['login', 'totp']);

const PENDING_MS = 30 * 60_000;

/** What a request is for: one saved login (or one named field of it), or a new agent-owned login (register). */
interface CredentialSubject {
  origin: string;
  vaultItemRef?: string;
  itemTitle?: string;
  vaultFolder: string;
  moveIntoFolder: boolean;
  /** Consent already on record may be reused without asking again. */
  reusable: boolean;
  /** The agent-folder setting may answer it: a saved login the item itself lists for this site. */
  settingMayApprove: boolean;
}

/** The agent requests; only an operator decision calls approve. */
export class BrowserCredentialAccessService {
  private readonly requests = new Map<string, Promise<BrowserGatewayResult<BrowserApprovalRequest | null>>>();
  private readonly approvals = new Map<string, Promise<BrowserGatewayResult<BrowserPermissionGrant | null>>>();
  /** Requests the agent-folder setting is deciding right now; the approval list hides them. */
  private readonly settingDecisions = new Set<string>();

  constructor(private readonly deps: BrowserCredentialAccessDependencies) {}

  request(input: BrowserRequestCredentialAccessPayload, context: BrowserGatewayContext): Promise<BrowserGatewayResult<BrowserApprovalRequest | null>> {
    const key = JSON.stringify([context.instanceId, input.profileId, input.targetId, input.item, input.origin, input.purposes, input.senderDomains, input.fieldName, input.selector]);
    const existing = this.requests.get(key);
    if (existing) return existing;
    const run = this.createRequest(input, context).finally(() => this.requests.delete(key));
    this.requests.set(key, run);
    return run;
  }

  private async createRequest(raw: BrowserRequestCredentialAccessPayload, context: BrowserGatewayContext): Promise<BrowserGatewayResult<BrowserApprovalRequest | null>> {
    let approval: BrowserApprovalRequest | undefined;
    try {
      const input = BrowserRequestCredentialAccessSchema.parse(raw);
      const session = this.deps.resolveSession(context.instanceId);
      if (!session) return this.report(null, context, 'denied', 'session_unavailable');
      const secretField = input.fieldName !== undefined && input.selector !== undefined
        ? { name: input.fieldName, selector: input.selector } : undefined;
      // Bank, card, tax, policy and ID details keep their own rule: no agent request can open them.
      if (secretField && (namesProtectedSecret(secretField.name) || namesProtectedSecret(secretField.selector))) {
        return this.report(null, context, 'denied', 'secret_category_not_allowed');
      }
      // The agent must not be able to read the box back after the fill. Only a shared tab can be locked for that, and
      // only while James's "Lock shared tabs after a credential fill" setting is on.
      if (secretField && !existingTabGrantNodeId(input.profileId)) {
        return this.report(null, context, 'denied', 'secret_field_needs_shared_tab');
      }
      if (secretField && !isSecretObservationProtectionEnabled()) {
        return this.report(null, context, 'denied', 'secret_field_needs_tab_lock');
      }
      const target = await this.deps.readTarget(input.profileId, input.targetId, context);
      const purposes: BrowserCredentialAccessMetadata['purposes'] = [...new Set(input.purposes ?? ['login' as const])].sort();
      const subject = input.item === undefined
        ? this.newLoginSubject(input.origin ?? target.origin)
        : await this.savedLoginSubject(input.item, target.origin, purposes, secretField?.name);
      const senderDomains = requestedSenderDomains(input.senderDomains);
      const metadata: BrowserCredentialAccessMetadata = {
        taskScope: session.taskScope, sessionName: session.sessionName, reason: input.reason,
        origin: subject.origin, scope: target.scope, computerName: target.computerName, computerId: target.computerId ?? target.scope,
        ...(subject.vaultItemRef ? { vaultItemRef: subject.vaultItemRef, itemTitle: subject.itemTitle } : {}),
        vaultFolder: subject.vaultFolder, moveIntoFolder: subject.moveIntoFolder,
        purposes, ...(senderDomains ? { senderDomains } : {}), ...(secretField ? { secretField } : {}), permission: 'task',
      };
      // James's setting covers only items already in the agent folder, on a site the item itself lists.
      let preApprovable = this.deps.preApproveAgentFolderLogins?.() === true && subject.settingMayApprove && !senderDomains
        && purposes.every((purpose) => PRE_APPROVABLE_PURPOSES.has(purpose));
      // Once James has said no to this login (or to a new login) and site in this
      // task (any purposes, any computer), only he answers it again.
      if (this.deps.store.hasDeniedCredentialAccess(session.taskScope, subject.vaultItemRef, subject.origin)) {
        preApprovable = false;
        metadata.afterDenial = true;
      }
      const existing = this.deps.store.findCredentialAccessRequest(metadata);
      if (existing) {
        const m = existing.credentialAccess;
        if (!m) throw new Error('credential_metadata_missing');
        const current = this.refresh(existing);
        if (current.status === 'pending') {
          approval = this.deps.store.updateCredentialAccess(current.requestId, { ...m, sessionName: session.sessionName }, { instanceId: session.instanceId, profileId: input.profileId, targetId: input.targetId }) ?? current;
          return preApprovable && !m.afterDenial ? await this.preApprove(approval, context) : this.report(approval, context, 'requires_user', 'awaiting_approval');
        }
        if (current.status === 'approved' && subject.reusable) return this.report(this.withStandingSenders(current), context, 'allowed', 'existing_permission');
        // A plain "no" stands until it expires, so an agent cannot ask again at once.
        // A request that had already failed before it was denied gets a fresh one.
        if (current.status === 'denied' && current.expiresAt > this.deps.now() && !current.credentialAccess?.operationError) {
          return this.report(current, context, 'denied', 'denied');
        }
      }
      approval = this.deps.store.createRequest({
        instanceId: session.instanceId, provider: BrowserProviderSchema.parse(context.provider ?? 'orchestrator'), profileId: input.profileId, targetId: input.targetId,
        toolName: 'browser.request_credential_access', action: 'request_credential_access', actionClass: 'credential', origin: subject.origin,
        credentialAccess: metadata, expiresAt: this.deps.now() + PENDING_MS,
        proposedGrant: { mode: 'session', nodeId: target.scope, allowedOrigins: [this.allowedOrigin(subject.origin)], allowedActionClasses: ['credential'], allowExternalNavigation: false, autonomous: false },
      });
      // Standing consent can be reused, but never enrol or move an item implicitly.
      if (subject.reusable) {
        const decisions = purposes.map((purpose) => this.deps.authorizations.check({ profileId: target.scope, origin: subject.origin, purpose, taskScope: session.taskScope, vaultItemRef: subject.vaultItemRef, computerId: metadata.computerId, ...secretFieldCheck(metadata) }));
        const id = decisions[0]?.authorizationId;
        // Standing consent must already name every requested sender; otherwise ask.
        const sendersCovered = (senderDomains ?? []).every((domain) =>
          decisions.some((decision) => decision.allowedSenderDomains?.includes(domain)));
        if (id && sendersCovered && decisions.every((decision) => decision.authorized && decision.authorizationId === id)) {
          const auth = this.deps.authorizations.find(id)!;
          this.deps.store.updateCredentialAccess(approval.requestId, { ...metadata, authorizationId: id, permission: auth.taskScope ? 'task' : 'remember', permissionExpiresAt: auth.expiresAt });
          approval = this.deps.store.resolveCredentialAccessRequest(approval.requestId, 'pending', { status: 'approved' })!;
          return this.report(this.withStandingSenders(approval), context, 'allowed', 'existing_permission');
        }
      }
      if (preApprovable) return await this.preApprove(approval, context);
      return this.report(approval, context, 'requires_user', 'awaiting_approval');
    } catch (error) {
      return this.report(approval ?? null, context, 'denied', this.safeError(error));
    }
  }

  /**
   * A standing permission answers a request whatever senders it names, so the result says which:
   * the agent cannot know them otherwise, and a request that names one outside the list asks again.
   * Shown in the reply only; the stored request keeps what was asked, which is how it is found again.
   */
  private withStandingSenders(request: BrowserApprovalRequest): BrowserApprovalRequest {
    const m = request.credentialAccess;
    if (!m?.purposes.includes('email_code')) return request;
    const standing = this.deps.authorizations.check({ profileId: m.scope, origin: m.origin, purpose: 'email_code', taskScope: m.taskScope, vaultItemRef: m.vaultItemRef, computerId: m.computerId });
    const senderDomains = standing.authorized ? standing.allowedSenderDomains : undefined;
    return senderDomains ? { ...request, credentialAccess: { ...m, senderDomains } } : request;
  }

  private async savedLoginSubject(item: string, origin: string, purposes: BrowserCredentialAccessMetadata['purposes'], fieldName?: string): Promise<CredentialSubject> {
    const inspected = await this.deps.vault.inspectExistingCredential({ item, origin, purposes, ...(fieldName !== undefined ? { fieldName } : {}) });
    return {
      origin, vaultItemRef: inspected.vaultItemRef, itemTitle: inspected.title,
      vaultFolder: inspected.folderName, moveIntoFolder: inspected.requiresMoveIntoFolder,
      reusable: !inspected.requiresMoveIntoFolder && inspected.existingBinding?.origin === origin,
      settingMayApprove: !inspected.requiresMoveIntoFolder && inspected.savedOrigins.includes(origin),
    };
  }

  /**
   * A new agent-owned login has no vault item yet. It is created later by
   * browser.create_agent_credential in the agent folder, bound to this exact origin.
   */
  private newLoginSubject(rawOrigin: string): CredentialSubject {
    let origin: string;
    try {
      origin = normaliseBindableOrigin(rawOrigin);
    } catch {
      throw new Error('origin_invalid');
    }
    return { origin, vaultFolder: this.deps.vault.folderName, moveIntoFolder: false, reusable: true, settingMayApprove: false };
  }

  /** Approve on James's standing setting; on any failure the request stays pending for him, with its reason. */
  private async preApprove(approval: BrowserApprovalRequest, context: BrowserGatewayContext): Promise<BrowserGatewayResult<BrowserApprovalRequest | null>> {
    // No approval card while the setting decides (20 Nov 2026: James pressed Approve on
    // one). Memory only, before the first await: a crash or failure shows the card again.
    this.settingDecisions.add(approval.requestId);
    let decided: BrowserGatewayResult<BrowserPermissionGrant | null>;
    try {
      decided = await this.approve(approval, { permission: 'task' }, 'setting');
    } finally {
      this.settingDecisions.delete(approval.requestId);
    }
    const current = this.deps.store.getRequest(approval.requestId) ?? approval;
    if (decided.decision === 'allowed') return this.report(current, context, 'allowed', 'preapproved_by_setting');
    return this.report(current, context, current.status === 'pending' ? 'requires_user' : 'denied', current.status === 'pending' ? 'awaiting_approval' : current.status);
  }

  async status(requestId: string, context: BrowserGatewayContext): Promise<BrowserGatewayResult<BrowserApprovalRequest | null>> {
    const request = this.owned(requestId, context);
    if (!request) return this.report(null, context, 'denied', 'request_not_owned');
    const current = this.refresh(request);
    return this.report(current, context, current.status === 'pending' ? 'requires_user' : current.status === 'approved' ? 'allowed' : 'denied', current.status);
  }

  async cancel(requestId: string, context: BrowserGatewayContext): Promise<BrowserGatewayResult<BrowserApprovalRequest | null>> {
    const request = this.owned(requestId, context);
    if (!request) return this.report(null, context, 'denied', 'request_not_owned');
    // The agent withdrawing its own request is not James saying no: recorded so a
    // later request is fresh and the agent-folder setting can still answer it.
    if (request.status === 'pending' && request.credentialAccess) {
      this.deps.store.updateCredentialAccess(request.requestId, { ...request.credentialAccess, operationError: 'cancelled_by_agent' });
    }
    return this.deny(request);
  }

  async deny(input: BrowserApprovalRequest): Promise<BrowserGatewayResult<BrowserApprovalRequest | null>> {
    const request = this.deps.store.getRequest(input.requestId);
    if (!request?.credentialAccess) return this.report(null, {}, 'denied', 'credential_request_not_found');
    const current = this.refresh(request);
    if (current.status !== 'pending') return this.report(current, {}, 'denied', current.status);
    const denied = this.deps.store.resolveCredentialAccessRequest(current.requestId, 'pending', { status: 'denied' })!;
    this.notify(denied);
    return this.report(denied, {}, 'allowed', 'denied');
  }

  /** `decidedBy: 'setting'` is only for createRequest's agent-folder pre-approval. */
  approve(input: BrowserApprovalRequest, choice: BrowserCredentialAccessChoice = { permission: 'task' }, decidedBy: 'operator' | 'setting' = 'operator'): Promise<BrowserGatewayResult<BrowserPermissionGrant | null>> {
    const running = this.approvals.get(input.requestId);
    if (running) return running;
    const run = this.applyApproval(input.requestId, choice, decidedBy).finally(() => this.approvals.delete(input.requestId));
    this.approvals.set(input.requestId, run);
    return run;
  }

  private async applyApproval(requestId: string, rawChoice: BrowserCredentialAccessChoice, decidedBy: 'operator' | 'setting'): Promise<BrowserGatewayResult<BrowserPermissionGrant | null>> {
    let request = this.deps.store.getRequest(requestId);
    if (!request?.credentialAccess) return this.reportGrant(null, request, 'denied', 'credential_request_not_found');
    request = this.refresh(request);
    const pendingMetadata = request.credentialAccess!;
    if (request.status === 'approved') {
      const grant = request.grantId ? this.deps.grants.getGrant(request.grantId) : null;
      return this.reportGrant(grant, request, 'allowed', 'already_approved');
    }
    if (request.status !== 'pending') return this.reportGrant(null, request, 'denied', request.status);
    try {
      const choice = BrowserCredentialAccessChoiceSchema.parse(rawChoice);
      const session = this.deps.findSession(request.credentialAccess!.taskScope, request.instanceId);
      if (!session) throw new Error('session_unavailable');
      const m = request.credentialAccess!;
      // One named field is only ever allowed for the task that asked, never remembered.
      if (m.secretField && choice.permission !== 'task') throw new Error('secret_field_task_only');
      const wanted = { purposes: m.purposes, ...(m.secretField ? { fieldName: m.secretField.name } : {}) };
      await this.validateTarget(request, m, session);
      if (m.vaultItemRef) {
        const preview = await this.deps.vault.inspectExistingCredential({ item: m.vaultItemRef, origin: m.origin, ...wanted });
        if (preview.vaultItemRef !== m.vaultItemRef || preview.title !== m.itemTitle || preview.folderName !== m.vaultFolder || (preview.requiresMoveIntoFolder && !m.moveIntoFolder)) throw new Error('saved_login_changed');
      }
      this.requirePending(request);
      const accepted: BrowserCredentialAccessMetadata = {
        ...m, permission: choice.permission, operationError: undefined,
        preApproved: decidedBy === 'setting' ? true : undefined,
        authorizationId: m.authorizationId ?? generateId(),
        permissionExpiresAt: Math.min(m.permissionExpiresAt ?? Number.MAX_SAFE_INTEGER, this.deps.now() + (choice.permission === 'remember' ? choice.rememberForMs : TASK_CREDENTIAL_ACCESS_MS)),
      };
      // Choice is durable before enrolment. Retrying cannot silently extend its lifetime.
      request = this.deps.store.updateCredentialAccess(requestId, accepted, { instanceId: session.instanceId, profileId: request.profileId, targetId: request.targetId! })!;
      if (!request) throw new Error('request_no_longer_pending');
      // A new login (register) has nothing to enrol yet.
      if (m.vaultItemRef) await this.deps.vault.enrolExistingCredential({ item: m.vaultItemRef, expectedVaultItemRef: m.vaultItemRef, origin: m.origin, moveIntoFolder: m.moveIntoFolder, ...wanted });
      this.requirePending(request);
      await this.validateTarget(request, accepted, session);
      this.requirePending(request);
      if (accepted.permissionExpiresAt! <= this.deps.now()) throw new Error('permission_expired');
      const savedRequest = request;
      const grantReason: CredentialAccessGrantReason = decidedBy === 'setting' ? 'saved_login_preapproved_by_setting'
        : m.secretField ? 'named_field_fill_approved'
        : m.vaultItemRef ? 'saved_login_access_approved' : 'agent_login_creation_approved';
      let createdGrant: BrowserPermissionGrant | undefined;
      let createdAuthorizationId: string | undefined;
      let committed: { grant: BrowserPermissionGrant; approved: BrowserApprovalRequest };
      try {
        committed = this.deps.store.commitCredentialAccessDecision(() => {
          let auth = this.deps.authorizations.find(accepted.authorizationId!);
          if (auth && (auth.revokedAt || auth.expiresAt <= this.deps.now())) throw new Error('authorization_revoked');
          if (!auth) auth = this.deps.authorizations.create({
            profileId: m.scope, allowedOrigins: [{ scheme: new URL(m.origin).protocol.slice(0, -1) as 'http' | 'https', hostPattern: new URL(m.origin).host, includeSubdomains: false }], purposes: m.purposes, computerId: m.computerId,
            vaultFolder: m.vaultFolder, ...(m.vaultItemRef ? { vaultItemRef: m.vaultItemRef } : {}), ...(m.senderDomains ? { allowedSenderDomains: m.senderDomains } : {}),
            ...(m.secretField ? { allowedSecretTypes: ['arbitrary_named_vault_field' as const], allowedSelectors: [m.secretField.selector], allowedFieldNames: [m.secretField.name] } : {}),
            ...(choice.permission === 'task' ? { taskScope: m.taskScope } : {}), expiresAt: accepted.permissionExpiresAt!,
          }, accepted.authorizationId!);
          createdAuthorizationId = auth.id;
          const grant = this.deps.grants.createGrant({
            mode: 'session', instanceId: session.instanceId, provider: savedRequest.provider, profileId: savedRequest.profileId,
            targetId: savedRequest.targetId, nodeId: m.scope, allowedOrigins: [this.allowedOrigin(m.origin)], allowedActionClasses: ['credential'],
            // Saved-item consent belongs to the secure broker, never arbitrary password typing.
            allowExternalNavigation: false, autonomous: false, userApprovedCredentials: false,
            // The setting is James's own standing decision; the reason keeps it apart in the audit.
            requestedBy: session.instanceId, decidedBy: 'user', decision: 'allow', expiresAt: auth.expiresAt,
            reason: grantReason,
          });
          createdGrant = grant;
          const approved = this.deps.store.resolveCredentialAccessRequest(requestId, 'pending', { status: 'approved', grantId: grant.id });
          if (approved?.status !== 'approved') throw new Error('request_no_longer_pending');
          return { grant, approved };
        });
      } catch (error) {
        // Also compensate injected stores that do not share the SQLite transaction.
        if (createdAuthorizationId) this.deps.authorizations.revoke(createdAuthorizationId);
        if (createdGrant) this.deps.grants.revokeGrant(createdGrant.id);
        const expired = this.deps.store.resolveCredentialAccessRequest(requestId, 'pending', { status: 'expired' });
        if (expired) this.notify(expired);
        throw error;
      }
      // The requesting agent gets a pre-approval in its own call; only a decision made later wakes it.
      if (decidedBy === 'operator') this.notify(committed.approved);
      return this.reportGrant(committed.grant, committed.approved, 'allowed', decidedBy === 'setting' ? 'preapproved_by_setting' : 'approved');
    } catch (error) {
      const reason = this.safeError(error);
      let current = this.deps.store.getRequest(requestId);
      if (current?.status === 'pending' && current.credentialAccess &&
          current.profileId === request.profileId && current.targetId === request.targetId) {
        // Back to James: an unfinished pre-approval is not his decision, and must
        // not limit the duration he picks.
        current = this.deps.store.updateCredentialAccess(requestId, {
          ...current.credentialAccess, operationError: reason,
          ...(decidedBy === 'setting' ? {
            preApproved: undefined, permission: pendingMetadata.permission,
            permissionExpiresAt: pendingMetadata.permissionExpiresAt, authorizationId: pendingMetadata.authorizationId,
          } : {}),
        });
        // A closed tab cannot recover on another click. End this request and
        // wake its owner to request access on a fresh live tab; outages stay retryable.
        if (reason === 'target_closed' && current) {
          current = this.deps.store.resolveCredentialAccessRequest(requestId, 'pending', { status: 'expired' });
          if (current?.status === 'expired') this.notify(current);
        }
      }
      return this.reportGrant(null, current, 'denied', reason);
    }
  }

  private async validateTarget(request: BrowserApprovalRequest, m: BrowserCredentialAccessMetadata, session: CredentialAccessSession): Promise<void> {
    const target = await this.deps.readTarget(request.profileId, request.targetId!, { instanceId: session.instanceId, provider: request.provider });
    // The tab's current page is deliberately not compared with m.origin. Approval binds
    // only the origin the user was shown, and secure fill re-checks the live origin
    // before any secret is read. A tab that left the sign-in page must not strand approval.
    if (target.scope !== m.scope) throw new Error('computer_changed');
    if ((target.computerId ?? target.scope) !== m.computerId) throw new Error('computer_changed');
    if (this.deps.findSession(m.taskScope, request.instanceId)?.instanceId !== session.instanceId) throw new Error('session_changed');
  }

  private requirePending(request: BrowserApprovalRequest): void {
    const current = this.deps.store.getRequest(request.requestId);
    if (!current || this.refresh(current).status !== 'pending') throw new Error('request_no_longer_pending');
    if (current.profileId !== request.profileId || current.targetId !== request.targetId) throw new Error('request_target_changed');
  }

  private owned(requestId: string, context: BrowserGatewayContext): BrowserApprovalRequest | null {
    const session = this.deps.resolveSession(context.instanceId);
    const request = this.deps.store.getRequest(requestId);
    return session && request?.credentialAccess?.taskScope === session.taskScope ? request : null;
  }

  private refresh(request: BrowserApprovalRequest): BrowserApprovalRequest {
    request = this.deps.store.getRequest(request.requestId) ?? request;
    const m = request.credentialAccess;
    if (!m) return request;
    const auth = m.authorizationId ? this.deps.authorizations.find(m.authorizationId) : undefined;
    const expired = request.status === 'pending' ? request.expiresAt <= this.deps.now() : request.status === 'approved' && (!auth || !!auth.revokedAt || auth.expiresAt <= this.deps.now());
    if (!expired) return request;
    const result = this.deps.store.resolveCredentialAccessRequest(request.requestId, request.status, { status: 'expired' })!;
    if (request.grantId) this.deps.grants.revokeGrant(request.grantId);
    this.notify(result);
    return result;
  }

  refreshRequest(request: BrowserApprovalRequest): BrowserApprovalRequest { return this.refresh(request); }

  isBeingPreApproved(requestId: string): boolean { return this.settingDecisions.has(requestId); }

  revokeForGrant(grantId: string): void {
    const request = this.deps.store.findCredentialAccessByGrant(grantId);
    if (!request?.credentialAccess?.authorizationId) return;
    this.deps.authorizations.revoke(request.credentialAccess.authorizationId);
    this.refresh(request);
  }

  private notify(request: BrowserApprovalRequest): void {
    // Notifications are best effort; a persisted decision remains queryable after reconnect.
    void Promise.resolve().then(() => this.deps.notify?.(request)).catch(() => undefined);
  }

  private allowedOrigin(origin: string) {
    const url = new URL(origin);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('origin_invalid');
    return { scheme: url.protocol.slice(0, -1) as 'http' | 'https', hostPattern: url.hostname.toLowerCase(), ...(url.port ? { port: Number(url.port) } : {}), includeSubdomains: false };
  }

  private safeError(error: unknown): string {
    if (error instanceof CredentialVaultError) return error.code;
    if (error instanceof Error && /^[a-z_]{1,100}$/.test(error.message)) return error.message;
    return 'credential_access_failed';
  }

  private report(data: BrowserApprovalRequest | null, context: BrowserGatewayContext, decision: BrowserGatewayResult<unknown>['decision'], reason: string): BrowserGatewayResult<BrowserApprovalRequest | null> {
    return this.deps.result({ context, data, decision, outcome: decision === 'allowed' ? 'succeeded' : 'not_run', reason,
      action: 'credential_access', toolName: 'browser.request_credential_access', actionClass: 'credential', summary: 'Saved login access status',
      requestId: data?.requestId, profileId: data?.profileId, targetId: data?.targetId, origin: data?.origin });
  }

  private reportGrant(data: BrowserPermissionGrant | null, request: BrowserApprovalRequest | null | undefined, decision: BrowserGatewayResult<unknown>['decision'], reason: string): BrowserGatewayResult<BrowserPermissionGrant | null> {
    return this.deps.result({ context: { instanceId: request?.instanceId, provider: request?.provider }, data, decision, outcome: decision === 'allowed' ? 'succeeded' : 'not_run', reason,
      action: 'credential_access', toolName: 'browser.request_credential_access', actionClass: 'credential', summary: 'Saved login access decision',
      requestId: request?.requestId, profileId: request?.profileId, targetId: request?.targetId, origin: request?.origin });
  }
}

/** What browser.fill_secret will present for this field, so existing consent is reused only if it covers the same fill. */
function secretFieldCheck(m: BrowserCredentialAccessMetadata): Pick<AuthorizationCheck, 'secretType' | 'fieldName' | 'selector'> {
  return m.secretField
    ? { secretType: 'arbitrary_named_vault_field', fieldName: m.secretField.name, selector: m.secretField.selector }
    : {};
}

/**
 * Sorted, de-duplicated sender domains. Each must be an organisation's own
 * domain: a public suffix such as `co.uk` would let any sender's mail through.
 */
function requestedSenderDomains(domains: string[] | undefined): string[] | undefined {
  if (!domains) return undefined;
  if (domains.some((domain) => getDomain(domain, { allowPrivateDomains: true }) === null)) {
    throw new Error('sender_domain_invalid');
  }
  return [...new Set(domains)].sort();
}

let service: BrowserCredentialAccessService | undefined;
export function getBrowserCredentialAccessService(): BrowserCredentialAccessService {
  return service ??= new BrowserCredentialAccessService(createCredentialAccessDependencies());
}
export function resetBrowserCredentialAccessServiceForTesting(): void { service = undefined; }
