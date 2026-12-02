import { isDeepStrictEqual } from 'node:util';
import type { BrowserDeviceLoginMetadata } from '@contracts/types/browser';
import { BrowserDeviceLoginMetadataSchema } from '@contracts/schemas/browser';
import { CodexDeviceLoginOwnerSchema, CodexDeviceLoginStartParamsSchema, CodexDeviceLoginViewSchema,
  type CodexDeviceLoginOwner, type CodexDeviceLoginView } from '../remote-node/codex-device-login-rpc';
import { COORDINATOR_TO_NODE } from '../remote-node/worker-node-rpc';
import type { CodexDeviceTransferRegistry } from '../remote-node/codex-device-transfer';
import type { SignInStartedBy, SignInUse } from '../../shared/types/provider-sign-in.types';
import { nativeLoginOrigin, type NativeLoginProvider } from '../providers/account-pool/native-login-flows';
import type { BrowserApprovalStore } from './browser-approval-store';
import { createBrowserDeviceLoginDriver, type BrowserDeviceLoginDestination, type BrowserDeviceLoginDriverDependencies } from './browser-device-login-driver';
import { hasSynchronousAuthority } from './browser-extension-command-delivery';
import type { ProviderSignInAudit } from '../providers/account-pool/provider-sign-in-audit';

export interface BrowserDeviceLoginOwnerSnapshot { object: object; restartEpoch: number; adapterGeneration: number }
export interface BrowserDeviceLoginNative { provider: NativeLoginProvider; nodeId: string; profileId: string; computerName: string; expectedIdentity: string }
export interface BrowserDeviceLoginTarget extends Omit<BrowserDeviceLoginDestination, 'provider' | 'expectedIdentity' | 'expiresAt'> {
  computerName: string;
  /** Resolver applies normal target authority, including shared-tab opt-in. */
  isCurrent(): boolean;
}
export interface BrowserDeviceLoginOperationDependencies extends Pick<BrowserDeviceLoginDriverDependencies,
  'commands' | 'contacts' | 'ledger' | 'captureConfidentialConnection' | 'protectionEnabled'> {
  /** Owner generation has already been authenticated by the caller's trusted transport. */
  resolveOwner(owner: CodexDeviceLoginOwner): BrowserDeviceLoginOwnerSnapshot | null;
  resolveNative(input: { provider: NativeLoginProvider; nodeId: string; profileId: string }, owner: CodexDeviceLoginOwner): BrowserDeviceLoginNative | null;
  resolveTarget(input: { provider: NativeLoginProvider; profileId: string; targetId: string }, owner: CodexDeviceLoginOwner): Promise<BrowserDeviceLoginTarget>;
  /** Production wrapper sends service-scoped private worker RPC, never instance-scoped RPC. */
  worker: { request(nodeId: string, method: string, params: unknown): Promise<unknown> };
  approvals: Pick<BrowserApprovalStore, 'createRequest' | 'findDeviceLoginRequest' | 'resolveDeviceLoginRequest' | 'invalidateDeviceLoginRequests'>;
  transfers: Pick<CodexDeviceTransferRegistry, 'register'>;
  /**
   * Whether James has given this account the standing sign-in approval, read at the moment it is relied on. The
   * account must also pass `resolveNative`, so an account outside the pool or marked never-use stays excluded.
   */
  hasStandingSignInApproval(provider: NativeLoginProvider, profileId: string): boolean;
  /** Every reliance on the standing approval, and how the sign-in ended, goes here. */
  signInUses: ProviderSignInAudit;
  /** What started the operation, for the audit log. A session owner is the default; the repair loop's owner says so. */
  startedBy?(owner: CodexDeviceLoginOwner): SignInStartedBy;
}
export type BrowserDeviceLoginFillResult = { status: 'requires_approval'; requestId: string; operation: CodexDeviceLoginView }
  | { status: 'submitted'; operation: CodexDeviceLoginView };
type Driver = ReturnType<typeof createBrowserDeviceLoginDriver>;
interface Operation {
  owner: CodexDeviceLoginOwner;
  snapshot: BrowserDeviceLoginOwnerSnapshot;
  native: BrowserDeviceLoginNative;
  lease: () => boolean;
  abort: AbortController;
  deadline: number;
  timer: ReturnType<typeof setTimeout>;
  view?: CodexDeviceLoginView;
  target?: BrowserDeviceLoginTarget;
  browserLease?: () => boolean;
  driver?: Driver;
  metadata?: BrowserDeviceLoginMetadata;
  approvalId?: string;
  /** Approved by the standing approval rather than by a visible per-operation decision. */
  byStanding?: boolean;
  outcomeRecorded?: boolean;
  transferCancel?: () => void;
  busy: boolean;
  submitted: boolean;
}
const refused = () => new Error('device_login_request_refused');
const terminal = new Set(['authenticated', 'failed', 'cancelled', 'expired']);

/** Private composition. Public methods carry opaque operation views only, never codes. */
export class BrowserDeviceLoginOperationController {
  private readonly operations = new Set<Operation>();
  private closed = false;
  constructor(private readonly deps: BrowserDeviceLoginOperationDependencies) {}

  async start(input: { provider?: NativeLoginProvider; nodeId: string; profileId: string }, authenticatedOwner: CodexDeviceLoginOwner): Promise<CodexDeviceLoginView> {
    let op: Operation | undefined;
    let pendingStart: Promise<unknown> | undefined;
    let startSettled = false;
    try {
      const owner = CodexDeviceLoginOwnerSchema.parse(authenticatedOwner);
      const { provider } = CodexDeviceLoginStartParamsSchema.parse({ provider: input.provider, profileId: input.profileId, owner });
      const snapshot = this.deps.resolveOwner(owner);
      const native = this.deps.resolveNative({ provider, nodeId: input.nodeId, profileId: input.profileId }, owner);
      const lease = this.deps.captureConfidentialConnection(input.nodeId);
      if (this.closed || !snapshot || !native || native.provider !== provider || native.nodeId !== input.nodeId || native.profileId !== input.profileId
        || !hasSynchronousAuthority(lease ?? undefined)) throw refused();
      // Reserve capacity and profile before dispatch, including starts still awaiting their handle.
      if (this.operations.size >= 64 || [...this.operations].some(entry => entry.native.nodeId === native.nodeId
        && entry.native.profileId === native.profileId && !entry.abort.signal.aborted
        && (!entry.view || !terminal.has(entry.view.state)))) throw refused();
      const abort = new AbortController();
      const deadline = Date.now() + 300_000;
      op = { owner, snapshot: { ...snapshot }, native: { ...native }, lease: lease!, abort, deadline,
        timer: setTimeout(() => { this.stop(op!, 'expired'); this.operations.delete(op!); }, 300_000), busy: false, submitted: false };
      op.timer.unref(); this.operations.add(op);
      this.requireCurrent(op);
      const pending = this.deps.worker.request(native.nodeId, COORDINATOR_TO_NODE.CODEX_DEVICE_LOGIN_START, { provider: native.provider, profileId: native.profileId, owner });
      pendingStart = pending;
      // A late start response still owns a native child and must be cancelled after local abort.
      void pending.then(raw => {
        startSettled = true;
        if (!op!.abort.signal.aborted) return;
        this.cancelStartResponse(op!, raw);
      }, () => { startSettled = true; });
      const raw = await this.wait(op, pending);
      try {
        this.requireCurrent(op);
        const view = this.validateView(op, raw);
        if (!['starting', 'awaiting_handoff'].includes(view.state)) throw refused();
        op.view = view;
      }
      catch {
        this.cancelStartResponse(op, raw);
        throw refused();
      }
      this.setDeadline(op, op.view.expiresAt);
      this.requireCurrent(op);
      return { ...op.view };
    } catch {
      if (op) {
        this.stop(op, 'failed');
        if (!op.view && (!pendingStart || startSettled)) {
          clearTimeout(op.timer); this.operations.delete(op);
        }
      }
      throw refused();
    }
  }

  async read(handle: string, owner: CodexDeviceLoginOwner): Promise<CodexDeviceLoginView> {
    const op = this.owned(handle, owner);
    try {
      if (op.abort.signal.aborted) return { ...op.view! };
      this.requireReadable(op);
      const raw = await this.wait(op, this.deps.worker.request(op.native.nodeId, COORDINATOR_TO_NODE.CODEX_DEVICE_LOGIN_READ, { provider: op.native.provider, handle, owner: op.owner }));
      this.requireReadable(op);
      op.view = this.validateView(op, raw);
      if (op.view.expiresAt !== op.deadline) this.setDeadline(op, op.view.expiresAt);
      if (terminal.has(op.view.state)) this.stop(op, op.view.state);
      return { ...op.view };
    } catch { this.stop(op, 'failed'); throw refused(); }
  }

  async cancel(handle: string, owner: CodexDeviceLoginOwner): Promise<CodexDeviceLoginView> {
    const op = this.owned(handle, owner);
    this.stop(op, 'cancelled');
    return { ...op.view! };
  }

  async fill(input: { loginHandle: string; profileId: string; targetId: string }, owner: CodexDeviceLoginOwner): Promise<BrowserDeviceLoginFillResult> {
    const op = this.owned(input.loginHandle, owner);
    // A second caller must not mutate the first caller's operation.
    if (op.busy || op.submitted || op.abort.signal.aborted) throw refused();
    op.busy = true;
    try {
      this.requireCurrent(op);
      if (op.view?.state !== 'awaiting_handoff') throw refused();
      if (!op.target) {
        const target = await this.wait(op, this.deps.resolveTarget({ provider: op.native.provider, profileId: input.profileId, targetId: input.targetId }, op.owner));
        this.requireCurrent(op);
        if (target.browserProfileId !== input.profileId || target.targetId !== input.targetId) throw refused();
        const browserLease = this.deps.captureConfidentialConnection(target.browserNodeId);
        if (!hasSynchronousAuthority(browserLease ?? undefined)) throw refused();
        op.browserLease = browserLease!;
        op.target = Object.freeze({ ...target });
        this.requireCurrent(op);
        op.driver = createBrowserDeviceLoginDriver({ ...this.deps,
          isCurrent: () => this.current(op), isApproved: (metadata, id) => this.approved(op, metadata, id),
          isCleanupCurrent: () => this.cleanupCurrent(op),
        }, { ...target, provider: op.native.provider, expectedIdentity: op.native.expectedIdentity, expiresAt: op.deadline });
        const context = await this.wait(op, op.driver.context(op.abort.signal));
        this.requireCurrent(op);
        op.metadata = BrowserDeviceLoginMetadataSchema.parse({
          operationHandle: op.view.handle, ownerSessionId: op.owner.sessionId, ownerGeneration: op.owner.generation,
          nativeNodeId: op.native.nodeId, nativeProfileId: op.native.profileId, nativeComputerName: op.native.computerName,
          browserNodeId: target.browserNodeId, browserProfileId: target.browserProfileId, browserComputerName: target.computerName,
          targetId: target.targetId, origin: nativeLoginOrigin(op.native.provider), expectedIdentity: op.native.expectedIdentity,
          extensionInstanceId: context.extensionInstanceId, extensionGeneration: context.extensionGeneration,
          documentId: context.documentId, expiresAt: op.deadline,
        });
        const existing = this.deps.approvals.findDeviceLoginRequest(op.metadata);
        const approval = existing ?? this.deps.approvals.createRequest({ instanceId: op.owner.sessionId, provider: op.native.provider,
          profileId: target.browserProfileId, targetId: target.targetId, toolName: 'browser.fill_device_login', action: 'fill_device_login',
          actionClass: 'credential', origin: op.metadata.origin, deviceLogin: op.metadata, expiresAt: op.deadline,
          proposedGrant: { mode: 'per_action', allowedOrigins: [{ scheme: 'https', hostPattern: new URL(op.metadata.origin).hostname, includeSubdomains: false }],
            allowedActionClasses: ['credential'], allowExternalNavigation: false, autonomous: false } });
        op.approvalId = approval.requestId;
      }
      if (op.target.browserProfileId !== input.profileId || op.target.targetId !== input.targetId) throw refused();
      this.requireCurrent(op);
      const freshApproval = () => {
        const entry = this.deps.approvals.findDeviceLoginRequest(op.metadata!);
        if (!entry || entry.requestId !== op.approvalId || !isDeepStrictEqual(entry.deviceLogin, op.metadata)
          || entry.expiresAt !== op.deadline || entry.expiresAt <= Date.now()) throw refused();
        return entry;
      };
      let approval = freshApproval();
      // The standing approval approves this exact operation: the same metadata (operation, identity, origin, tab and
      // generation) is what gets resolved, so every binding check below still runs. Without it the visible approval
      // is shown as before.
      if (approval.status === 'pending' && this.deps.hasStandingSignInApproval(op.native.provider, op.native.profileId)) {
        this.approveByStandingApproval(op, approval);
        approval = freshApproval();
      }
      if (approval.status === 'pending') return { status: 'requires_approval', requestId: approval.requestId, operation: { ...op.view! } };
      if (!this.approved(op, op.metadata!, op.approvalId!)) throw refused();
      await this.wait(op, op.driver!.attest(op.metadata!, op.approvalId!, op.abort.signal));
      this.requireApproved(op);
      const binding = { browserNodeId: op.target.browserNodeId, profileId: op.target.browserProfileId, targetId: op.target.targetId,
        origin: op.metadata!.origin, documentId: op.metadata!.documentId, extensionInstanceId: op.target.extensionInstanceId,
        extensionGeneration: op.target.extensionGeneration, approvalId: op.approvalId!, expectedIdentity: op.native.expectedIdentity };
      let delivered = false;
      const transfer = this.deps.transfers.register({ nodeId: op.native.nodeId, handle: op.view!.handle, owner: op.owner,
        binding, expiresAt: op.deadline, signal: op.abort.signal, isCurrent: () => this.approved(op, op.metadata!, op.approvalId!),
        deliver: async (code, signal) => {
          this.requireApproved(op);
          await op.driver!.fillAndSubmit(code, signal);
          this.requireApproved(op); delivered = true;
        } });
      op.transferCancel = transfer.cancel;
      this.requireApproved(op);
      const raw = await this.wait(op, this.deps.worker.request(op.native.nodeId, COORDINATOR_TO_NODE.CODEX_DEVICE_LOGIN_HANDOFF,
        { provider: op.native.provider, handle: op.view!.handle, owner: op.owner, binding, transferId: transfer.transferId }));
      this.requireApproved(op);
      if (!delivered) throw refused();
      op.view = this.validateView(op, raw);
      if (!['awaiting_login', 'verifying', 'authenticated'].includes(op.view.state)) throw refused();
      op.submitted = true;
      if (op.view.state === 'authenticated') this.recordOutcome(op, 'authenticated');
      return { status: 'submitted', operation: { ...op.view } };
    } catch { this.stop(op, 'failed'); throw refused(); }
    finally { op.busy = false; op.transferCancel?.(); op.transferCancel = undefined; }
  }

  invalidateOwner(sessionId: string): void {
    for (const op of this.operations) if (op.owner.sessionId === sessionId) this.stop(op, 'cancelled');
  }
  invalidateNode(nodeId: string): void {
    // After a verified submit the browser is finished with; only the native side still matters.
    for (const op of this.operations) if (op.native.nodeId === nodeId || (!op.submitted && op.target?.browserNodeId === nodeId)) this.stop(op, 'cancelled');
  }
  shutdown(): void {
    this.closed = true;
    for (const op of this.operations) { this.stop(op, 'cancelled'); clearTimeout(op.timer); }
    this.operations.clear();
  }
  private owned(handle: string, owner: CodexDeviceLoginOwner): Operation {
    const op = [...this.operations].find(entry => entry.view?.handle === handle);
    if (!op || op.owner.sessionId !== owner.sessionId || op.owner.generation !== owner.generation || !this.ownerCurrent(op)) throw refused();
    return op;
  }
  private ownerCurrent(op: Operation): boolean {
    try {
      const current = this.deps.resolveOwner(op.owner);
      return !!current && current.object === op.snapshot.object && current.restartEpoch === op.snapshot.restartEpoch
        && current.adapterGeneration === op.snapshot.adapterGeneration;
    } catch { return false; }
  }
  private current(op: Operation): boolean { return !op.abort.signal.aborted && this.cleanupCurrent(op); }
  private cleanupCurrent(op: Operation): boolean {
    try {
      const native = this.deps.resolveNative({ provider: op.native.provider, nodeId: op.native.nodeId, profileId: op.native.profileId }, op.owner);
      return !this.closed && Date.now() < op.deadline && this.ownerCurrent(op)
        && isDeepStrictEqual(native, op.native) && hasSynchronousAuthority(op.lease)
        && (!op.target || (hasSynchronousAuthority(op.target.isCurrent) && hasSynchronousAuthority(op.browserLease))) && hasSynchronousAuthority(this.deps.protectionEnabled);
    } catch { return false; }
  }
  private requireCurrent(op: Operation): void { if (!this.current(op)) throw refused(); }
  /**
   * Once the code is submitted, the tool is polling the provider for its tokens. Losing the campaign tab or the
   * browser worker must not kill that login, so reads depend only on owner, native lease and deadline.
   * Secret-observation protection and shared-tab settings guard code release, which has already happened.
   */
  private requireReadable(op: Operation): void {
    if (!op.submitted) { this.requireCurrent(op); return; }
    try {
      const native = this.deps.resolveNative({ provider: op.native.provider, nodeId: op.native.nodeId, profileId: op.native.profileId }, op.owner);
      if (!op.abort.signal.aborted && !this.closed && Date.now() < op.deadline && this.ownerCurrent(op)
        && isDeepStrictEqual(native, op.native) && hasSynchronousAuthority(op.lease)) return;
    } catch { /* Fall through to the fixed refusal. */ }
    throw refused();
  }
  /**
   * Approves the pending request for this exact operation, then records the use. Refuses if either fails, and a refusal
   * stops the operation, which expires the approval, so nothing is left approved without its record. The log never
   * claims a reliance that did not happen: a decision made by someone else at the same moment returns null here first.
   */
  private approveByStandingApproval(op: Operation, approval: { requestId: string }): void {
    if (!this.deps.approvals.resolveDeviceLoginRequest(approval.requestId, op.metadata!, 'approved')) throw refused();
    op.byStanding = true;
    this.deps.signInUses.record(this.signInUse(op, 'approved'));
  }
  private signInUse(op: Operation, outcome: SignInUse['outcome'], reason?: string): SignInUse {
    return { tool: op.native.provider, profileId: op.native.profileId, computer: op.native.computerName,
      ...(op.target ? { browserComputer: op.target.computerName } : {}), route: 'B',
      startedBy: this.deps.startedBy?.(op.owner) ?? { kind: 'session', id: op.owner.sessionId }, outcome, ...(reason ? { reason } : {}) };
  }
  /** How a sign-in that relied on the standing approval ended, once. A failed write is not allowed to change the result. */
  private recordOutcome(op: Operation, state: CodexDeviceLoginView['state']): void {
    if (!op.byStanding || op.outcomeRecorded) return;
    op.outcomeRecorded = true;
    try {
      this.deps.signInUses.record(state === 'authenticated' ? this.signInUse(op, 'succeeded') : this.signInUse(op, 'failed', `login_${state}`));
    } catch { /* The approval's own record was written first; the outcome row is best effort. */ }
  }
  private approved(op: Operation, metadata: BrowserDeviceLoginMetadata, id: string): boolean {
    try {
      if (!this.current(op) || id !== op.approvalId || !isDeepStrictEqual(metadata, op.metadata)) return false;
      // Withdrawing the standing approval stops a sign-in that relied on it before the code is released.
      if (op.byStanding && !this.deps.hasStandingSignInApproval(op.native.provider, op.native.profileId)) return false;
      const approval = this.deps.approvals.findDeviceLoginRequest(metadata);
      return !!approval && approval.requestId === id && approval.status === 'approved' && approval.expiresAt === op.deadline
        && approval.expiresAt > Date.now() && isDeepStrictEqual(approval.deviceLogin, metadata) && this.current(op);
    } catch { return false; }
  }
  private requireApproved(op: Operation): void { if (!this.approved(op, op.metadata!, op.approvalId!)) throw refused(); }
  private validateView(op: Operation, raw: unknown): CodexDeviceLoginView {
    const view = CodexDeviceLoginViewSchema.parse(raw);
    if (view.provider !== op.native.provider || view.nodeId !== op.native.nodeId || view.profileId !== op.native.profileId || view.expectedIdentity !== op.native.expectedIdentity
      || view.expiresAt <= Date.now() || view.expiresAt > (op.view ? op.deadline : Date.now() + 300_000)
      || (op.view && (view.handle !== op.view.handle || (op.target && view.expiresAt !== op.deadline)))) throw refused();
    return view;
  }
  private setDeadline(op: Operation, deadline: number): void {
    op.deadline = deadline;
    clearTimeout(op.timer);
    op.timer = setTimeout(() => { this.stop(op, 'expired'); this.operations.delete(op); }, deadline - Date.now());
    op.timer.unref();
  }
  private cancelStartResponse(op: Operation, raw: unknown): void {
    const parsed = CodexDeviceLoginViewSchema.safeParse(raw);
    if (parsed.success && parsed.data.provider === op.native.provider && parsed.data.nodeId === op.native.nodeId && parsed.data.profileId === op.native.profileId
      && parsed.data.expectedIdentity === op.native.expectedIdentity) this.cancelNative(op, parsed.data.handle);
  }
  private stop(op: Operation, state: CodexDeviceLoginView['state']): void {
    this.recordOutcome(op, state);
    if (op.abort.signal.aborted) return;
    if (op.view && !terminal.has(op.view.state)) op.view = { ...op.view, state };
    op.abort.abort(); op.transferCancel?.();
    if (op.view) {
      try { this.deps.approvals.invalidateDeviceLoginRequests(op.view.handle, op.owner); } catch { /* Cleanup remains best effort. */ }
      try { this.deps.ledger.invalidateDevice(op.view.handle); } catch { /* No private errors escape. */ }
      if (state !== 'authenticated') this.cancelNative(op, op.view.handle);
    }
    if (op.driver) void op.driver.cancel().catch(() => undefined);
  }
  private cancelNative(op: Operation, handle: string): void {
    try {
      if (hasSynchronousAuthority(op.lease)) void this.deps.worker.request(op.native.nodeId, COORDINATOR_TO_NODE.CODEX_DEVICE_LOGIN_CANCEL,
        { provider: op.native.provider, handle, owner: op.owner }).catch(() => undefined);
    } catch { /* Native lease expiry bounds disconnected cleanup. */ }
  }
  private wait<T>(op: Operation, pending: Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const abort = () => { op.abort.signal.removeEventListener('abort', abort); reject(refused()); };
      if (op.abort.signal.aborted) abort(); else op.abort.signal.addEventListener('abort', abort, { once: true });
      void pending.then(resolve, () => reject(refused())).finally(() => op.abort.signal.removeEventListener('abort', abort));
    });
  }
}
