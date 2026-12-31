/**
 * Keeps each approved Claude account's one-year token minted and renewed (Route A of the sign-in plan).
 *
 * Three callers, one decision point:
 * - the sign-in repair loop, through `executor`, when a computer reports a Claude account missing or ending;
 * - the daily renewal check, which mints a replacement 30 days before a token ends;
 * - nothing else. A token is only ever minted for an account James gave the standing sign-in approval, that is enabled
 *   and allowed for automatic use (the same rules as every other sign-in).
 *
 * A failed mint is recorded in the audit log with a short reason and raised to James once per account and cause, in
 * plain words. A failure backs the next try off (1 hour, 6 hours, then a day) so nothing logs in in a loop.
 */

import { accountFamilyName } from '../../../shared/display-names';
import type { ProviderAccountProfile } from '../../../shared/types/provider-account.types';
import type { WorkerNodeInfo } from '../../../shared/types/worker-node.types';
import { getLogger } from '../../logging/logger';
import type { NotificationInput } from '../../notifications/notification-service';
import { redactAllSecrets } from '../../security/secret-redaction';
import { SIGN_IN_NEEDS_YOU_NOTIFICATION_KIND, type SignInRepairExecutor, type SignInRepairResult, type SignInRepairTarget } from './provider-sign-in-repair';
import type { ProviderSignInAudit } from './provider-sign-in-audit';
import { claudeTokenDueForRemint } from './claude-one-year-token';
import type { ClaudeMintInput, ClaudeMintResult } from './claude-token-mint';
import { isLiveTestSharedSignInId } from './live-test-shared-sign-in-ids';
import { isLiveTestStandInAccountId } from './live-test-stand-in-accounts';

const logger = getLogger('ClaudeTokenService');
const HOUR_MS = 60 * 60_000;
/** After a failed mint: wait 1 hour, 6 hours, then a day before the next. */
export const CLAUDE_TOKEN_RETRY_BACKOFF_MS: readonly number[] = [HOUR_MS, 6 * HOUR_MS, 24 * HOUR_MS];
/** How often the renewal check looks over the accounts. */
export const CLAUDE_TOKEN_RENEWAL_PASS_MS = HOUR_MS;
export const CLAUDE_TOKEN_FIRST_PASS_MS = 60_000;

export interface ClaudeTokenServiceDependencies {
  listProfiles(): ProviderAccountProfile[];
  getProfile(profileId: string): ProviderAccountProfile | null;
  /** Connected computers, best first. */
  listNodes(): Pick<WorkerNodeInfo, 'id' | 'name' | 'capabilities'>[];
  mint(input: ClaudeMintInput): Promise<ClaudeMintResult>;
  audit: ProviderSignInAudit;
  notify(input: NotificationInput): boolean;
  resolveNotice(resolveKey: string): void;
  now?: () => number;
}

interface Backoff { failures: number; retryAt: number }

function noticeKey(profileId: string, cause: string): string {
  return `${SIGN_IN_NEEDS_YOU_NOTIFICATION_KIND}:claude:${profileId}:${cause}`;
}

/** Plain words for the reasons a mint can fail with, for the one message James gets. */
export function describeClaudeMintFailure(reason: string): string {
  switch (reason) {
    case 'vault_locked': return 'the password vault is locked';
    case 'vault_organization_not_configured': return 'no Community Tech vault location is set for saving it';
    case 'vault_organization_mismatch': return 'the vault did not save it in the Community Tech organisation';
    case 'mint_timed_out': return 'the approval did not finish in time';
    case 'worker_executable_unavailable': return 'the Claude program was not found on that computer';
    case 'worker_process_failed': return 'the Claude sign-in command stopped early';
    case 'worker_unsupported_output': return 'the Claude sign-in command printed something Harness did not recognise';
    case 'approve_button_not_found': return 'the Claude approval page did not show its button';
    case 'approve_click_refused': return 'the approval click was refused';
    case 'browser_unavailable': return 'the browser on that computer could not be reached';
    case 'code_not_shown': return 'the approval page asked for a code and Harness could not find it';
    case 'no_browser_computer': return 'no connected computer is set up to mint tokens';
    default: return 'it stopped for a reason Harness could not name';
  }
}

export class ClaudeTokenService {
  private readonly running = new Set<string>();
  private readonly backoff = new Map<string, Backoff>();
  /** The causes James has been told about, per account, until the account is fixed. */
  private readonly raised = new Map<string, Set<string>>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private firstPass: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly deps: ClaudeTokenServiceDependencies) {}

  /** The repair loop's Route A executor. Claude only: another tool's Route A is registered by its own step. */
  readonly executor: SignInRepairExecutor = {
    run: (target) => this.repair(target),
  };

  private async repair(target: SignInRepairTarget): Promise<SignInRepairResult> {
    if (target.tool !== 'claude') return { outcome: 'failed', reason: 'no_route_for_tool' };
    const profile = this.deps.getProfile(target.profileId);
    const record = profile?.claudeToken;
    const now = this.now();
    if (record && !claudeTokenDueForRemint(record, now)) {
      // A valid token exists. The computer only reports the account missing when the token is not in use for it.
      return record.switchedOver
        ? { outcome: 'needs-you', cause: 'worker-not-set-up', message: `${target.computerName} is not set up to hold sign-in tokens, so the one-year token cannot reach it. Turn on token sign-in in that computer's worker settings.` }
        : { outcome: 'needs-you', cause: 'token-not-switched-on', message: `A one-year token is ready for this account. In Settings, Accounts, turn on "Use the one-year token for this account" once you have checked the model and usage figures.` };
    }
    const result = await this.mintFor(target.profileId, target.nodeId, { kind: 'repair', id: target.attemptId });
    if (result.outcome === 'minted') return { outcome: 'succeeded' };
    return result.outcome === 'needs-you' ? result : { outcome: 'failed', reason: result.reason };
  }

  /** One pass: mint a replacement for every approved account whose token is inside its renewal window. */
  async renewDue(): Promise<void> {
    const now = this.now();
    for (const profile of this.deps.listProfiles()) {
      const record = profile.claudeToken;
      if (!record || !claudeTokenDueForRemint(record, now)) {
        // A token that is no longer due (a replacement was minted) clears any message about renewing it.
        this.clearNotices(profile.id);
        continue;
      }
      if ((this.backoff.get(profile.id)?.retryAt ?? 0) > now) continue;
      const result = await this.mintFor(profile.id, undefined, { kind: 'repair', id: `renewal-${now.toString(36)}` });
      if (result.outcome === 'minted') continue;
      const reason = result.outcome === 'failed' ? describeClaudeMintFailure(result.reason) : result.message;
      this.raise(profile, result.outcome === 'needs-you' ? result.cause : 'renewal-failed',
        result.outcome === 'needs-you'
          ? result.message
          : `The one-year token for this account ends on ${new Date(record.expiresAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })} and Harness could not replace it: ${reason}.`);
    }
  }

  /** The first pass runs a minute after start (the app was perhaps closed through a whole renewal window), then hourly. */
  start(intervalMs = CLAUDE_TOKEN_RENEWAL_PASS_MS, firstPassMs = CLAUDE_TOKEN_FIRST_PASS_MS): void {
    if (this.timer) return;
    const pass = () => { void this.renewDue().catch((error: unknown) => {
      logger.warn('Claude token renewal pass failed', { error: error instanceof Error ? error.name : 'unknown' });
    }); };
    this.timer = setInterval(pass, intervalMs);
    this.timer.unref?.();
    this.firstPass = setTimeout(pass, firstPassMs);
    this.firstPass.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.firstPass) clearTimeout(this.firstPass);
    this.timer = undefined;
    this.firstPass = undefined;
  }

  /** Mint (or replace) the token for one account. Refuses an account without the standing approval or outside the pool rules. */
  async mintFor(profileId: string, preferredNodeId: string | undefined, startedBy: { kind: 'repair'; id: string }): Promise<ClaudeMintResult> {
    const profile = this.deps.getProfile(profileId);
    if (!profile || profile.isLegacy || !profile.enabled || profile.automationPolicy !== 'allow-routed' || profile.signInApprovedAt === undefined
      // A minted token is a real sign-in made by the real CLI, which a live-test stand-in account never gets, and nor
      // does a sign-in a test copy only borrows.
      || isLiveTestStandInAccountId(profile.id) || isLiveTestSharedSignInId(profile.id)) {
      return { outcome: 'failed', reason: 'not_approved' };
    }
    if (this.running.has(profileId)) return { outcome: 'failed', reason: 'already_running' };
    const node = this.pickNode(preferredNodeId);
    if (!node) return { outcome: 'failed', reason: 'no_browser_computer' };
    const use = { tool: 'claude' as const, profileId, computer: node.name, route: 'A' as const, startedBy };
    // Written before anything starts: a mint that cannot be recorded does not happen.
    this.deps.audit.record({ ...use, outcome: 'approved' });
    this.running.add(profileId);
    let result: ClaudeMintResult;
    try {
      result = await this.deps.mint({ profileId, account: profile.label, expectedIdentity: profile.expectedIdentity, nodeId: node.id, computerName: node.name });
    } catch {
      result = { outcome: 'failed', reason: 'mint_error' };
    } finally {
      this.running.delete(profileId);
    }
    this.finish(profileId, use, result);
    return result;
  }

  private finish(profileId: string, use: { tool: 'claude'; profileId: string; computer: string; route: 'A'; startedBy: { kind: 'repair'; id: string } }, result: ClaudeMintResult): void {
    const now = this.now();
    if (result.outcome === 'minted') {
      this.backoff.delete(profileId);
      this.clearNotices(profileId);
      this.record({ ...use, outcome: 'succeeded' });
      return;
    }
    const failures = (this.backoff.get(profileId)?.failures ?? 0) + 1;
    this.backoff.set(profileId, { failures, retryAt: now + CLAUDE_TOKEN_RETRY_BACKOFF_MS[Math.min(failures, CLAUDE_TOKEN_RETRY_BACKOFF_MS.length) - 1]! });
    const reason = result.outcome === 'needs-you' ? `needs_you_${result.cause.replace(/[^a-z0-9-]/g, '')}` : result.reason;
    this.record({ ...use, outcome: 'failed', reason: /^[a-z0-9][a-z0-9_:-]{0,99}$/.test(reason) ? reason : 'mint_failed' });
  }

  private record(use: Parameters<ProviderSignInAudit['record']>[0]): void {
    try { this.deps.audit.record(use); } catch (error) {
      logger.warn('Could not record a Claude token outcome', { error: error instanceof Error ? error.name : 'unknown' });
    }
  }

  /** One message per account and cause; a second failure for the same cause says nothing more. */
  private raise(profile: ProviderAccountProfile, cause: string, body: string): void {
    const key = noticeKey(profile.id, cause);
    if (this.raised.get(profile.id)?.has(cause)) return;
    const shown = this.deps.notify({
      kind: SIGN_IN_NEEDS_YOU_NOTIFICATION_KIND,
      title: `${accountFamilyName('claude')} sign-in needs you`,
      body: redactAllSecrets(`${accountFamilyName('claude')} account ${profile.label}: ${body}`).slice(0, 500),
      urgency: 'normal',
      fingerprintFields: { tool: 'claude', profileId: profile.id, cause },
      resolveKey: key,
      cooldownKey: key,
    });
    if (shown) this.raised.set(profile.id, new Set([...(this.raised.get(profile.id) ?? []), cause]));
  }

  private clearNotices(profileId: string): void {
    for (const cause of this.raised.get(profileId) ?? []) this.deps.resolveNotice(noticeKey(profileId, cause));
    this.raised.delete(profileId);
  }

  /** A computer that can mint: connected, with the worker policy, and a browser. The one asked for wins when it qualifies. */
  private pickNode(preferredNodeId: string | undefined): Pick<WorkerNodeInfo, 'id' | 'name'> | null {
    const able = this.deps.listNodes().filter((node) => node.capabilities.claudeToken === 1 && node.capabilities.hasBrowserRuntime);
    return able.find((node) => node.id === preferredNodeId) ?? able[0] ?? null;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}
