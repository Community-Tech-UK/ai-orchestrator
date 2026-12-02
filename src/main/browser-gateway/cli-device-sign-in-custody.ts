import { randomUUID } from 'node:crypto';
import type { BrowserAuditEntryInput, BrowserAuditStore } from './browser-audit-store';
import { getLogger } from '../logging/logger';
import { getCliDeviceSignInProvider, sameDeviceSignInAccount, type CliDeviceSignInProvider, type CliDeviceSignInProviderId } from './cli-device-sign-in-providers';
import type { CliDeviceSignInRunner, CliSignInProcess } from './cli-device-sign-in-runner';

/**
 * Private custody of a device sign-in code an agent started on this computer.
 *
 * Harness runs the tool's own sign-in command, so only Harness ever sees the code it prints. The code is held here,
 * keyed by the sign-in's handle and its session, and leaves only through `release`, which hands it over once, and
 * only for the provider's own device page while the browser is signed in as the account James named in Settings.
 * It is never logged, never part of a view, an error or an audit entry, and is dropped on release, cancel or expiry.
 * A code the agent typed or found itself never passes through here, so the gateway's refusal of it is untouched.
 */

export interface DeviceSignInOwner { sessionId: string; generation: string }
export type CliDeviceSignInState = 'awaiting_handoff' | 'awaiting_login' | 'authenticated' | 'failed' | 'cancelled' | 'expired';
export type CliDeviceSignInError = 'login_process_failed' | 'unsupported_login_output' | 'wrong_account' | 'account_check_failed' | 'operation_expired';
/** What a view says: opaque and non-secret. */
export interface CliDeviceSignInView {
  handle: string;
  provider: CliDeviceSignInProviderId;
  state: CliDeviceSignInState;
  expiresAt: number;
  error?: CliDeviceSignInError;
}
/** What the browser fill saw on the page before asking for the code. */
export interface DeviceSignInPageEvidence { origin: string; path: string; account: string }

export interface CliDeviceSignInCustodyDependencies {
  runner: CliDeviceSignInRunner;
  /** Whether this session's proof is still the current one. */
  isOwnerCurrent(owner: DeviceSignInOwner): boolean;
  /** The account James allowed this tool to sign in as, read each time it is relied on. Empty means the power is off. */
  expectedAccount(provider: CliDeviceSignInProviderId): string;
  audit: Pick<BrowserAuditStore, 'record'>;
  now?: () => number;
}

interface Entry {
  handle: string;
  provider: CliDeviceSignInProvider;
  owner: DeviceSignInOwner;
  process: CliSignInProcess;
  state: CliDeviceSignInState;
  expiresAt: number;
  error?: CliDeviceSignInError;
  /** Present from capture until release, cancel or expiry. */
  code?: string;
  /** Set when the command ended: its exit code, or null if it could not run. */
  exit?: { code: number | null };
  finishing?: Promise<void>;
  timer: ReturnType<typeof setTimeout>;
}

const logger = getLogger('CliDeviceSignIn');
const refused = () => new Error('device_login_request_refused');
const TERMINAL: ReadonlySet<CliDeviceSignInState> = new Set(['authenticated', 'failed', 'cancelled', 'expired']);
const OPERATION_MS = 300_000;
const CODE_WAIT_MS = 15_000;
const OUTPUT_WINDOW = 2_048;

export class CliDeviceSignInCustody {
  private readonly entries = new Map<string, Entry>();
  private closed = false;
  private readonly now: () => number;
  constructor(private readonly deps: CliDeviceSignInCustodyDependencies) { this.now = deps.now ?? Date.now; }

  async start(providerId: string, owner: DeviceSignInOwner): Promise<CliDeviceSignInView> {
    const provider = getCliDeviceSignInProvider(providerId);
    let entry: Entry | undefined;
    let reason = 'not_allowed';
    try {
      if (!provider || this.closed || !this.deps.isOwnerCurrent(owner) || !this.deps.expectedAccount(provider.id)
        || [...this.entries.values()].some(other => other.provider.id === provider.id && !TERMINAL.has(other.state))) throw refused();
      reason = 'login_start_failed';
      entry = this.spawn(provider, owner);
      const captureError = await this.captureCode(entry);
      if (captureError) { reason = captureError; throw refused(); }
      reason = 'audit_failed';
      this.recordAudit(owner, 'browser.start_device_login', 'start_device_login', 'allowed', 'succeeded',
        `Started a ${provider.id} device sign-in for account ${this.deps.expectedAccount(provider.id)}.`);
      logger.info('CLI device sign-in started', { provider: provider.id, sessionId: owner.sessionId });
      return this.view(entry);
    } catch {
      if (entry) {
        this.settle(entry, 'failed');
        clearTimeout(entry.timer);
        this.entries.delete(entry.handle);
      }
      this.tryAudit(owner, 'browser.start_device_login', 'start_device_login', 'denied', 'not_run', 'A device sign-in was not started.', reason);
      throw refused();
    }
  }

  async read(handle: string, owner: DeviceSignInOwner): Promise<CliDeviceSignInView> {
    const entry = this.owned(handle, owner);
    if (!TERMINAL.has(entry.state) && this.now() >= entry.expiresAt) this.settle(entry, 'expired', 'operation_expired');
    if (!TERMINAL.has(entry.state) && entry.exit) await (entry.finishing ??= this.finish(entry));
    return this.view(entry);
  }

  async cancel(handle: string, owner: DeviceSignInOwner): Promise<CliDeviceSignInView> {
    const entry = this.owned(handle, owner);
    if (!TERMINAL.has(entry.state)) {
      this.settle(entry, 'cancelled');
      this.tryAudit(owner, 'browser.cancel_device_login', 'cancel_device_login', 'allowed', 'succeeded', `Cancelled a ${entry.provider.id} device sign-in.`);
    }
    return this.view(entry);
  }

  /**
   * Hands over the code, once, and only when the page and the browser's account are the ones this sign-in is for.
   * Returns null otherwise. A refusal keeps the code, so it can still go to the right page; a hand-over spends it.
   */
  release(handle: string, owner: DeviceSignInOwner, page: DeviceSignInPageEvidence): string | null {
    const entry = this.owned(handle, owner);
    const expected = this.deps.expectedAccount(entry.provider.id);
    const refusal = entry.state !== 'awaiting_handoff' || entry.code === undefined || entry.exit ? 'code_unavailable'
      : this.now() >= entry.expiresAt ? 'operation_expired'
        : !expected ? 'power_off'
          : page.origin !== entry.provider.devicePage.origin || page.path !== entry.provider.devicePage.path ? 'wrong_page'
            : !sameDeviceSignInAccount(page.account, expected) ? 'wrong_browser_account' : undefined;
    if (refusal) {
      this.tryAudit(owner, 'browser.fill_device_login', 'fill_device_login', 'denied', 'not_run', 'The device sign-in code was not released.', refusal);
      return null;
    }
    // The hand-over is on the record first; if the record cannot be written, the code stays where it is.
    try {
      this.recordAudit(owner, 'browser.fill_device_login', 'fill_device_login', 'allowed', 'succeeded',
        `Released a ${entry.provider.id} device sign-in code to ${page.origin}${page.path} for account ${expected}.`);
    } catch { return null; }
    const code = entry.code!;
    entry.code = undefined;
    entry.state = 'awaiting_login';
    logger.info('CLI device sign-in code released to the browser', { provider: entry.provider.id, sessionId: owner.sessionId });
    return code;
  }

  invalidateOwner(sessionId: string): void {
    for (const entry of this.entries.values()) if (entry.owner.sessionId === sessionId && !TERMINAL.has(entry.state)) this.settle(entry, 'cancelled');
  }

  shutdown(): void {
    this.closed = true;
    for (const entry of this.entries.values()) { if (!TERMINAL.has(entry.state)) this.settle(entry, 'cancelled'); clearTimeout(entry.timer); }
    this.entries.clear();
  }

  owns(handle: string): boolean { return this.entries.has(handle); }

  /** The tool a handle belongs to, for the caller that is about to ask for its code. Refuses anyone but the owner. */
  providerOf(handle: string, owner: DeviceSignInOwner): CliDeviceSignInProvider { return this.owned(handle, owner).provider; }

  private spawn(provider: CliDeviceSignInProvider, owner: DeviceSignInOwner): Entry {
    const process = this.deps.runner.start(provider.login);
    const entry: Entry = { handle: randomUUID(), provider, owner, process, state: 'awaiting_handoff', expiresAt: this.now() + OPERATION_MS,
      timer: setTimeout(() => { this.settle(entry, 'expired', 'operation_expired'); this.entries.delete(entry.handle); }, OPERATION_MS) };
    entry.timer.unref();
    this.entries.set(entry.handle, entry);
    return entry;
  }

  /** Reads the command's output until it prints the code. Returns a fixed error code, or nothing once the code is held. */
  private captureCode(entry: Entry): Promise<CliDeviceSignInError | undefined> {
    return new Promise(resolve => {
      let window = '';
      const wait = setTimeout(() => resolve('unsupported_login_output'), CODE_WAIT_MS);
      entry.process.onOutput(text => {
        // Nothing the tool prints after the code is read or kept.
        if (entry.code !== undefined || entry.state !== 'awaiting_handoff') return;
        window = (window + text).slice(-OUTPUT_WINDOW);
        const match = entry.provider.codePattern.exec(window);
        if (match?.[1]) { entry.code = match[1]; window = ''; clearTimeout(wait); resolve(undefined); }
      });
      entry.process.onExit(code => {
        entry.exit = { code };
        if (entry.code === undefined) { clearTimeout(wait); resolve('login_process_failed'); }
      });
    });
  }

  /** The command has ended: accept the sign-in only if the tool reports the expected account. */
  private async finish(entry: Entry): Promise<void> {
    const provider = entry.provider;
    const expected = this.deps.expectedAccount(provider.id);
    if (entry.exit?.code !== 0) return this.settle(entry, 'failed', 'login_process_failed');
    let account: string;
    try { account = (await this.deps.runner.run(provider.accountCheck.command, provider.accountCheck.args)).trim(); }
    catch { return this.settle(entry, 'failed', 'account_check_failed'); }
    if (TERMINAL.has(entry.state)) return;
    if (!provider.accountPattern.test(account)) return this.settle(entry, 'failed', 'account_check_failed');
    if (expected && sameDeviceSignInAccount(account, expected)) return this.settle(entry, 'authenticated');
    // The tool is signed in as someone else: take that sign-in back out, and say only that it was the wrong account.
    await this.deps.runner.run(provider.signOut.command, [...provider.signOut.args, account]).catch(() => undefined);
    this.settle(entry, 'failed', 'wrong_account');
  }

  private settle(entry: Entry, state: CliDeviceSignInState, error?: CliDeviceSignInError): void {
    if (TERMINAL.has(entry.state)) return;
    entry.state = state;
    entry.code = undefined;
    if (error) entry.error = error;
    if (state !== 'authenticated') { try { entry.process.kill(); } catch { /* The command may already be gone. */ } }
    if (state === 'authenticated' || state === 'failed') {
      this.tryAudit(entry.owner, 'browser.read_device_login', 'read_device_login', state === 'failed' ? 'denied' : 'allowed',
        state === 'failed' ? 'failed' : 'succeeded', `A ${entry.provider.id} device sign-in ${state === 'failed' ? 'failed' : 'finished as the expected account'}.`, error);
    }
  }

  private owned(handle: string, owner: DeviceSignInOwner): Entry {
    const entry = this.entries.get(handle);
    if (!entry || this.closed || entry.owner.sessionId !== owner.sessionId || entry.owner.generation !== owner.generation
      || !this.deps.isOwnerCurrent(owner)) throw refused();
    return entry;
  }

  private view(entry: Entry): CliDeviceSignInView {
    return { handle: entry.handle, provider: entry.provider.id, state: entry.state, expiresAt: entry.expiresAt,
      ...(entry.error ? { error: entry.error } : {}) };
  }

  private recordAudit(owner: DeviceSignInOwner, toolName: string, action: string,
    decision: BrowserAuditEntryInput['decision'], outcome: BrowserAuditEntryInput['outcome'], summary: string, reason?: string): void {
    this.deps.audit.record({ instanceId: owner.sessionId, provider: 'orchestrator', action, toolName, actionClass: 'credential',
      decision, outcome, summary, ...(reason ? { reason } : {}), redactionApplied: false });
  }

  private tryAudit(owner: DeviceSignInOwner, toolName: string, action: string,
    decision: BrowserAuditEntryInput['decision'], outcome: BrowserAuditEntryInput['outcome'], summary: string, reason?: string): void {
    try { this.recordAudit(owner, toolName, action, decision, outcome, summary, reason); }
    catch { logger.warn('Could not write a device sign-in audit entry'); }
  }
}
