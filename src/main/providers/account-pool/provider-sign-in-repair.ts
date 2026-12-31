/**
 * Keeps each AI tool signed in, for each approved account, on every computer that takes sessions.
 *
 * This file owns the repair decisions, and nothing else. It does not log anything in: a sign-in route registers an
 * executor (`ProviderSignInRepair.registerExecutor`) that does the work for one route, and this loop decides whether, when and
 * how often to ask it. The decisions:
 *
 * - The route comes from the table in `provider-sign-in.types.ts`: the first route for the tool that has an executor
 *   registered for that tool. A tool with no executor yet is left alone, quietly.
 * - Only an account James gave the standing approval is signed in (see `signInApprovedAt`), and only one that is in the
 *   pool, switched on and allowed for automatic use. An account marked never-use stays excluded. Copilot accounts are
 *   seen the same way and carry the same standing approval.
 * - Cursor is not repaired here, on purpose: Harness holds no Cursor accounts, so there is no pool entry to approve and no
 *   per-computer report to read. Its one key (Route A) is handed to each session when it starts
 *   (`provider-key-hand-in.ts`), and a session that starts with no key raises the one "create a key" notice.
 * - At most one repair runs per tool, account and computer at a time.
 * - A failure backs the next try off (15 minutes, an hour, four hours, then a day) so a login is never repeated in a
 *   loop. A success clears it, then waits 15 minutes, because a worker's own sign-in check can take that long to notice.
 * - Each attempt and its outcome are written to the audit log through `provider-sign-in-audit.ts`: account, tool,
 *   computer, route, what started it, outcome. The audit write comes first; if it fails, nothing starts.
 * - James hears only what needs him: one notice per account and cause, however many computers are affected, and it is
 *   resolved when the account no longer needs repair.
 *
 * Nothing here receives, keeps or logs a secret: executors report an outcome and a short lowercase reason code.
 */

import type { ProviderAccountProfile } from '../../../shared/types/provider-account.types';
import type { CopilotAccountProfile } from '../../../shared/types/copilot-account.types';
import { SIGN_IN_ROUTES, type SignInRoute, type SignInStartedBy, type SignInTool, type SignInUse } from '../../../shared/types/provider-sign-in.types';
import type { WorkerNodeCapabilities } from '../../../shared/types/worker-node.types';
import { accountFamilyName } from '../../../shared/display-names';
import { redactAllSecrets } from '../../security/secret-redaction';
import { getSettingsManager } from '../../core/config/settings-manager';
import { getLogger } from '../../logging/logger';
import { nodeSignInState } from '../../remote-node/node-eligibility';
import { getCopilotAccountRoutingService } from '../copilot/copilot-account-routing-service';
import { getProviderAccountStore, onProviderAccountsChanged } from './provider-account-store';
import { getWorkerNodeRegistry } from '../../remote-node/worker-node-registry';
import { getNotificationService, type NotificationInput } from '../../notifications/notification-service';
import { wasNotificationShown } from '../../storage/low-disk-space-watcher';
import { getProviderSignInAudit, type ProviderSignInAudit } from './provider-sign-in-audit';
import { isLiveTestSharedSignInId } from './live-test-shared-sign-in-ids';
import { setSignInRepairRequester } from './provider-sign-in-repair-hook';

const logger = getLogger('ProviderSignInRepair');

const MINUTE_MS = 60_000;
/** Wait before the next try after the 1st, 2nd, 3rd and later failures. */
export const SIGN_IN_REPAIR_BACKOFF_MS: readonly number[] = [15 * MINUTE_MS, 60 * MINUTE_MS, 4 * 60 * MINUTE_MS, 24 * 60 * MINUTE_MS];
/**
 * After a repair succeeds, wait this long before looking at that account on that computer again. A worker re-checks its
 * sign-ins in the background at most every ten minutes, so until then it may still report the old state; asking again
 * on that report would log in twice.
 */
export const SIGN_IN_REPAIR_SETTLE_MS = 15 * MINUTE_MS;
/** How often the loop looks over every computer's reported sign-ins. Workers keep their own ten-minute check. */
export const SIGN_IN_REPAIR_PASS_MS = 5 * MINUTE_MS;
export const SIGN_IN_NEEDS_YOU_NOTIFICATION_KIND = 'sign-in-needs-you';

/** Tools whose sign-ins computers report today, so the only ones the loop can see going missing. */
const REPORTED_TOOLS = ['claude', 'codex', 'copilot'] as const;
type ReportedTool = (typeof REPORTED_TOOLS)[number];

export interface SignInRepairTarget {
  tool: SignInTool;
  profileId: string;
  nodeId: string;
  computerName: string;
  route: SignInRoute;
  /** Names this attempt in the audit log and in the executor's own records. */
  attemptId: string;
}

export type SignInRepairResult =
  | { outcome: 'succeeded' }
  /** A short lowercase code, never text a tool printed. */
  | { outcome: 'failed'; reason: string }
  /** Only James can fix it (a browser signed out of the provider's site, a captcha, a key not created yet). */
  /**
   * `message` is shown to James as written, so it must be the executor's own plain wording and never text a tool
   * printed. It is passed through secret redaction and cut to 500 characters as a second line of defence.
   */
  | { outcome: 'needs-you'; cause: string; message: string };

export interface SignInRepairExecutor {
  run(target: SignInRepairTarget): Promise<SignInRepairResult>;
}

/** What the loop needs to know about a computer. */
export interface SignInRepairNode {
  id: string;
  name: string;
  capabilities: Pick<WorkerNodeCapabilities, 'signIns' | 'copilotSignIns' | 'supportedClis' | 'claudeToken'>;
}

export interface SignInRepairRequest {
  tool: SignInTool;
  profileId: string;
  node: SignInRepairNode;
  startedBy: SignInStartedBy;
}

export type SignInRepairDecision =
  | 'started'
  | 'already-running'
  | 'backing-off'
  | 'not-needed'
  | 'needs-approval'
  | 'ineligible'
  | 'no-route';

export interface SignInRepairDeps {
  getProfile(provider: 'claude' | 'codex' | 'opencode', profileId: string): ProviderAccountProfile | null;
  listProfiles(): ProviderAccountProfile[];
  listCopilotProfiles(): CopilotAccountProfile[];
  /** Computers that are connected and set to take agent sessions. */
  listComputers(): SignInRepairNode[];
  audit: ProviderSignInAudit;
  /** Returns false when the notice was held back (quiet hours, cooldown, duplicate). */
  notify(input: NotificationInput): boolean;
  resolveNotice(resolveKey: string): void;
  now?: () => number;
  newAttemptId?: () => string;
}

/** What the loop needs to know about an account, whichever store it comes from. */
interface RepairAccount { label: string; isLegacy: boolean; allowed: boolean; signInApprovedAt: number | undefined }

function pooledAccount(profile: ProviderAccountProfile): RepairAccount {
  // A borrowed sign-in (live-test copy) is never repaired: a sign-in from here would replace its owner's.
  return { label: profile.label, isLegacy: profile.isLegacy === true,
    allowed: profile.enabled && profile.automationPolicy === 'allow-routed' && !isLiveTestSharedSignInId(profile.id),
    signInApprovedAt: profile.signInApprovedAt };
}

function copilotAccount(profile: CopilotAccountProfile): RepairAccount {
  return { label: profile.label, isLegacy: profile.isLegacy === true,
    allowed: profile.automationPolicy === 'allow-routed' && profile.host === 'github.com', signInApprovedAt: profile.signInApprovedAt };
}

function isReportedTool(tool: SignInTool): tool is ReportedTool {
  return (REPORTED_TOOLS as readonly SignInTool[]).includes(tool);
}

/** `heldFor` is the cause James was asked to fix, or null when the wait is only for time to pass. */
interface Backoff { failures: number; retryAt: number; heldFor: string | null }
interface RaisedNotice { tool: SignInTool; profileId: string; cause: string; computers: Set<string>; shown: boolean }

function noticeKey(tool: SignInTool, profileId: string, cause: string): string {
  return `${SIGN_IN_NEEDS_YOU_NOTIFICATION_KIND}:${tool}:${profileId}:${cause}`;
}

const CAUSE_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

export class ProviderSignInRepair {
  private readonly executors = new Map<string, SignInRepairExecutor>();
  private readonly running = new Set<string>();
  private readonly backoff = new Map<string, Backoff>();
  private readonly raised = new Map<string, RaisedNotice>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private counter = 0;

  constructor(private readonly deps: SignInRepairDeps) {}

  /**
   * A sign-in route registers how it signs an account of each named tool in. A route is registered per tool because one
   * route can mean different work for different tools (Route A is a Claude token and a Copilot key). Returns the
   * function that removes it again.
   */
  registerExecutor(route: SignInRoute, tools: readonly SignInTool[], executor: SignInRepairExecutor): () => void {
    for (const tool of tools) this.executors.set(executorKey(route, tool), executor);
    return () => {
      for (const tool of tools) if (this.executors.get(executorKey(route, tool)) === executor) this.executors.delete(executorKey(route, tool));
    };
  }

  /**
   * Asks for one account on one computer to be repaired, if it needs it. Never waits for the repair and never throws:
   * a session that asked must carry on and meet the spawn-time sign-in check as it always did.
   */
  request(request: SignInRepairRequest): SignInRepairDecision {
    try {
      return this.decide(request);
    } catch (error) {
      logger.warn('Sign-in repair request failed', { error: error instanceof Error ? error.name : 'unknown' });
      return 'ineligible';
    }
  }

  /** One pass over every computer's reported sign-ins: ask for a repair wherever an approved account needs one. */
  evaluate(): void {
    const accounts: { tool: ReportedTool; id: string; account: RepairAccount }[] = [
      ...this.deps.listProfiles().filter((profile) => profile.provider === 'claude' || profile.provider === 'codex')
        .map((profile) => ({ tool: profile.provider as ReportedTool, id: profile.id, account: pooledAccount(profile) })),
      ...this.deps.listCopilotProfiles().map((profile) => ({ tool: 'copilot' as const, id: profile.id, account: copilotAccount(profile) })),
    ];
    const needing = new Set<string>();
    for (const node of this.deps.listComputers()) {
      for (const { tool, id, account } of accounts) {
        if (!node.capabilities.supportedClis.includes(tool) || !needsRepair(node, tool, id)) continue;
        needing.add(`${tool}/${id}`);
        // A background pass only acts on accounts James already approved; it never raises a notice for one he hasn't.
        if (account.signInApprovedAt === undefined) continue;
        this.request({ tool, profileId: id, node, startedBy: { kind: 'repair', id: 'background' } });
      }
    }
    // A cause is resolved once its account needs no repair on any computer, or, for a missing approval, once it is given.
    for (const [key, notice] of this.raised) {
      const approved = notice.cause === 'needs-approval'
        && this.accountOf(notice.tool, notice.profileId)?.signInApprovedAt !== undefined;
      if (approved || !needing.has(`${notice.tool}/${notice.profileId}`)) this.clearNotice(key);
    }
  }

  start(intervalMs = SIGN_IN_REPAIR_PASS_MS): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try { this.evaluate(); } catch (error) {
        logger.warn('Sign-in repair pass failed', { error: error instanceof Error ? error.name : 'unknown' });
      }
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** James's standing sign-in approval for this account, as it is now. */
  hasStandingApproval(tool: SignInTool, profileId: string): boolean {
    return this.accountOf(tool, profileId)?.signInApprovedAt !== undefined;
  }

  /**
   * Forget waits that were only for James to fix something, after a change that may have fixed it: all of them after an
   * account change, or only those for `cause` when that one thing is known to be fixed.
   */
  releaseHeldRepairs(cause?: string): void {
    for (const [key, entry] of this.backoff) {
      if (entry.heldFor !== null && (cause === undefined || entry.heldFor === cause)) this.backoff.delete(key);
    }
  }

  private decide(request: SignInRepairRequest): SignInRepairDecision {
    const { tool, profileId, node } = request;
    if (!isReportedTool(tool)) return 'no-route';
    const profile = this.accountOf(tool, profileId);
    // Excluded: not in the pool, switched off, never-use or manual-only, or the tool's own default sign-in.
    if (!profile || profile.isLegacy || !profile.allowed) return 'ineligible';
    if (!node.capabilities.supportedClis.includes(tool) || !needsRepair(node, tool, profileId)) return 'not-needed';
    const route = SIGN_IN_ROUTES[tool].find((candidate) => this.executors.has(executorKey(candidate, tool)));
    if (!route) return 'no-route';
    if (profile.signInApprovedAt === undefined) {
      // A session that needs this account is waiting on it: say so once. A background pass stays quiet.
      if (request.startedBy.kind === 'session') {
        this.raiseNotice(tool, profileId, 'needs-approval', node.name,
          `Harness can't sign ${accountFamilyName(tool)} account ${profile.label} in on its own yet. In Settings, ${tool === 'copilot' ? 'Copilot accounts' : 'Accounts'}, turn on "Sign this account in automatically" for it, or sign in on that computer yourself.`);
      }
      return 'needs-approval';
    }
    const key = `${tool}/${profileId}/${node.id}`;
    if (this.running.has(key)) return 'already-running';
    const now = this.now();
    if ((this.backoff.get(key)?.retryAt ?? 0) > now) return 'backing-off';

    const target: SignInRepairTarget = { tool, profileId, nodeId: node.id, computerName: node.name, route,
      attemptId: this.deps.newAttemptId?.() ?? `repair-${now.toString(36)}-${(this.counter++).toString(36)}` };
    const use = { tool, profileId, computer: node.name, route, startedBy: request.startedBy.kind === 'repair'
      ? { kind: 'repair' as const, id: target.attemptId } : request.startedBy };
    // Written before anything starts: a repair that can't be recorded doesn't happen.
    this.deps.audit.record({ ...use, outcome: 'approved' });
    this.running.add(key);
    void this.run(key, target, use);
    return 'started';
  }

  private async run(key: string, target: SignInRepairTarget, use: Omit<SignInUse, 'outcome'>): Promise<void> {
    let result: SignInRepairResult;
    try {
      result = await this.executors.get(executorKey(target.route, target.tool))!.run(target);
    } catch (error) {
      logger.warn('Sign-in repair crashed', { tool: target.tool, profileId: target.profileId, error: error instanceof Error ? error.name : 'unknown' });
      result = { outcome: 'failed', reason: 'repair_error' };
    }
    this.running.delete(key);
    const now = this.now();
    const previous = this.backoff.get(key)?.failures ?? 0;
    if (result.outcome === 'succeeded') {
      this.backoff.set(key, { failures: 0, retryAt: now + SIGN_IN_REPAIR_SETTLE_MS, heldFor: null });
      this.record({ ...use, outcome: 'succeeded' });
      return;
    }
    const failures = previous + 1;
    if (result.outcome === 'failed') {
      const waitMs = SIGN_IN_REPAIR_BACKOFF_MS[Math.min(failures, SIGN_IN_REPAIR_BACKOFF_MS.length) - 1]!;
      this.backoff.set(key, { failures, retryAt: now + waitMs, heldFor: null });
      this.record({ ...use, outcome: 'failed', reason: safeReason(result.reason) });
      return;
    }
    // A fix only James can make waits a day, or until a change may have fixed it (`releaseHeldRepairs`).
    const cause = safeCause(result.cause);
    this.backoff.set(key, { failures, retryAt: now + SIGN_IN_REPAIR_BACKOFF_MS.at(-1)!, heldFor: cause });
    this.record({ ...use, outcome: 'failed', reason: `needs_you_${cause}` });
    const profile = isReportedTool(target.tool) ? this.accountOf(target.tool, target.profileId) : null;
    this.raiseNotice(target.tool, target.profileId, cause, target.computerName,
      `${accountFamilyName(target.tool)} account ${profile?.label ?? target.profileId}: ${result.message}`);
  }

  private record(use: SignInUse): void {
    try { this.deps.audit.record(use); } catch (error) {
      logger.warn('Could not record a sign-in outcome', { error: error instanceof Error ? error.name : 'unknown' });
    }
  }

  /** One notice per account and cause. A later computer with the same cause adds to the set and says nothing more. */
  private raiseNotice(tool: SignInTool, profileId: string, cause: string, computerName: string, body: string): void {
    const key = noticeKey(tool, profileId, cause);
    const existing = this.raised.get(key);
    if (existing?.shown) { existing.computers.add(computerName); return; }
    const computers = existing?.computers ?? new Set<string>();
    computers.add(computerName);
    const shown = this.deps.notify({
      kind: SIGN_IN_NEEDS_YOU_NOTIFICATION_KIND,
      title: `${accountFamilyName(tool)} sign-in needs you`,
      body: redactAllSecrets(body).slice(0, 500),
      urgency: 'normal',
      // Only the account and cause identify the notice, so a second computer never raises another.
      fingerprintFields: { tool, profileId, cause },
      resolveKey: key,
      cooldownKey: key,
    });
    this.raised.set(key, { tool, profileId, cause, computers, shown });
  }

  private clearNotice(key: string): void {
    this.raised.delete(key);
    this.deps.resolveNotice(key);
  }

  private accountOf(tool: ReportedTool | SignInTool, profileId: string): RepairAccount | null {
    if (tool === 'copilot') {
      const profile = this.deps.listCopilotProfiles().find((entry) => entry.id === profileId);
      return profile ? copilotAccount(profile) : null;
    }
    if (tool !== 'claude' && tool !== 'codex') return null;
    const profile = this.deps.getProfile(tool, profileId);
    return profile ? pooledAccount(profile) : null;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}

function executorKey(route: SignInRoute, tool: SignInTool): string {
  return `${route}:${tool}`;
}

/** The computer reports this account's sign-in as missing, expired or ending soon. Unreported and unknown are not proof. */
function needsRepair(node: SignInRepairNode, tool: SignInTool, profileId: string): boolean {
  if (!isReportedTool(tool)) return false;
  const state = nodeSignInState(node.capabilities, tool, profileId);
  return state === 'signed-out' || state === 'expired' || state === 'expiring';
}

function safeCause(cause: string): string {
  return CAUSE_PATTERN.test(cause) ? cause : 'unspecified';
}

function safeReason(reason: string): string {
  return /^[a-z0-9][a-z0-9_:-]{0,99}$/.test(reason) ? reason : 'repair_failed';
}

let instance: ProviderSignInRepair | undefined;

/** The one repair loop. Built on first use from the account store and the computer list. */
export function getProviderSignInRepair(): ProviderSignInRepair {
  if (!instance) {
    instance = new ProviderSignInRepair({
      getProfile: (provider, profileId) => getProviderAccountStore().getProfile(provider, profileId),
      listProfiles: () => getProviderAccountStore().listProfiles(),
      listCopilotProfiles: () => getCopilotAccountRoutingService().listProfiles(),
      listComputers: () => {
        const registry = getWorkerNodeRegistry();
        const choices = registry.getComputerChoices();
        return registry.getHealthyNodes().filter((node) => {
          const choice = choices.find((entry) => entry.id === node.id);
          return !choice?.paused && choice?.sessions !== false;
        });
      },
      audit: getProviderSignInAudit(),
      notify: (input) => wasNotificationShown(getNotificationService().notify(input).delivery),
      resolveNotice: (resolveKey) => getNotificationService().resolve(resolveKey),
    });
  }
  return instance;
}

let stopWatchingAccounts: (() => void) | undefined;

/** Start the repair loop's periodic pass. Idempotent. */
export function startProviderSignInRepair(): void {
  const repair = getProviderSignInRepair();
  repair.start();
  setSignInRepairRequester((request) => repair.request(request));
  if (stopWatchingAccounts) return;
  // Any account change (a new approval, a fixed sign-in) may be what a held repair was waiting for. Copilot accounts are
  // kept apart from the pooled ones, so their changes are heard from the setting that holds them.
  const release = () => repair.releaseHeldRepairs();
  const settings = getSettingsManager();
  const stopPooled = onProviderAccountsChanged(release);
  settings.on('setting:copilotAccountProfiles', release);
  stopWatchingAccounts = () => { stopPooled(); settings.off('setting:copilotAccountProfiles', release); };
}

export function _resetProviderSignInRepairForTesting(next?: ProviderSignInRepair): void {
  instance?.stop();
  stopWatchingAccounts?.();
  stopWatchingAccounts = undefined;
  setSignInRepairRequester(null);
  instance = next;
}
