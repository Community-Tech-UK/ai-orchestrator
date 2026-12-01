/**
 * Every use of the standing sign-in approval goes in the existing audit log (the Browser Gateway's), so James can see
 * who signed in what, where, by which route and how it ended.
 *
 * The record is built from a closed set of fields. The profile id and the reason code are checked against strict
 * patterns, computer names are cut to plain text, and nothing a tool printed is ever passed in, so a code, a token or
 * a path cannot reach the log through here.
 */

import { getBrowserAuditStore, type BrowserAuditEntryInput } from '../../browser-gateway/browser-audit-store';
import { PROVIDER_ACCOUNT_PROFILE_ID_PATTERN } from '../../../shared/types/provider-account.types';
import type { SignInUse } from '../../../shared/types/provider-sign-in.types';

export interface ProviderSignInAudit {
  /** Throws when the record can't be written, so a caller relying on the approval can refuse instead. */
  record(use: SignInUse): void;
}

const REASON_PATTERN = /^[a-z0-9][a-z0-9_:-]{0,99}$/;

/** A computer's display name as plain text: no control characters, no quotes, at most 60 characters. */
function plainName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f"`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'unnamed computer';
}

/** The audit entry for one use. Throws on a profile id or reason that isn't in the safe shape. */
export function signInUseToAuditEntry(use: SignInUse): BrowserAuditEntryInput {
  if (!PROVIDER_ACCOUNT_PROFILE_ID_PATTERN.test(use.profileId)) throw new Error('The sign-in record carried an invalid account id.');
  if (use.reason !== undefined && !REASON_PATTERN.test(use.reason)) throw new Error('The sign-in record carried an invalid reason.');
  const computer = plainName(use.computer);
  const where = use.browserComputer && plainName(use.browserComputer) !== computer
    ? `${computer} (approved in the browser on ${plainName(use.browserComputer)})`
    : computer;
  const startedBy = use.startedBy.kind === 'repair' ? `repair ${use.startedBy.id}` : `session ${use.startedBy.id}`;
  const verb = use.outcome === 'approved' ? 'relied on the standing approval' : use.outcome;
  return {
    ...(use.startedBy.kind === 'session' ? { instanceId: use.startedBy.id } : {}),
    provider: use.tool,
    action: `sign_in_route_${use.route.toLowerCase()}`,
    toolName: 'provider.sign_in',
    actionClass: 'credential',
    decision: use.outcome === 'refused' ? 'denied' : 'allowed',
    // `approved` records the approval step itself, which worked; the sign-in's own result follows as `succeeded` or `failed`.
    outcome: use.outcome === 'failed' ? 'failed' : use.outcome === 'refused' ? 'not_run' : 'succeeded',
    summary: `Account ${use.profileId} on ${where}, route ${use.route}, started by ${startedBy}: ${verb}.`.slice(0, 2000),
    ...(use.reason ? { reason: use.reason } : {}),
    redactionApplied: false,
    // Harness acted under the standing approval, not on a decision made for this one operation.
    autonomous: true,
  };
}

export function createProviderSignInAudit(): ProviderSignInAudit {
  return { record: (use) => { getBrowserAuditStore().record(signInUseToAuditEntry(use)); } };
}

let instance: ProviderSignInAudit | undefined;

export function getProviderSignInAudit(): ProviderSignInAudit {
  instance ??= createProviderSignInAudit();
  return instance;
}

export function _resetProviderSignInAuditForTesting(): void {
  instance = undefined;
}
