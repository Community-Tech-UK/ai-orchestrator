/**
 * Trial account leases — shared constants and result shapes.
 *
 * Kept free of main-process imports because the `account_trial` tool's schema
 * is bundled into the Electron-free `aio-mcp` forwarder.
 * See `src/main/providers/account-pool/account-trial-lease-service.ts`.
 */

import type { AccountAutomationPolicy, PooledProvider } from './provider-account.types';

/** The one policy a lease can set. It keeps automatic routing away and still allows a chosen account to be used by hand. */
export const ACCOUNT_TRIAL_POLICY: AccountAutomationPolicy = 'manual-only';
export const ACCOUNT_TRIAL_DEFAULT_TTL_MINUTES = 240;
export const ACCOUNT_TRIAL_MAX_TTL_MINUTES = 720;
export const ACCOUNT_TRIAL_MAX_PROFILES = 6;
export const ACCOUNT_TRIAL_MAX_SESSIONS = 16;

export interface AccountTrialProfileRef {
  provider: PooledProvider;
  profileId: string;
}

export interface AccountTrialStartSessionInput extends AccountTrialProfileRef {
  leaseId: string;
  prompt: string;
  model?: string;
  workingDirectory?: string;
  name?: string;
}

/** Reads one of the lease's own sessions. `cursor` is the `olderCursor` of the previous page. */
export interface AccountTrialReadInput {
  leaseId: string;
  instanceId: string;
  view?: 'messages' | 'activity';
  cursor?: number;
  limit?: number;
}

export interface AccountTrialStopInput {
  leaseId: string;
  instanceId: string;
}

/** Sends one follow-up user message to one of the lease's own sessions. */
export interface AccountTrialSendInput {
  leaseId: string;
  instanceId: string;
  message: string;
}

export interface AccountTrialTranscriptItem {
  /** Position in the complete transcript, including rows this view leaves out. */
  seq: number;
  role: string;
  source: 'user' | 'assistant' | 'harness' | 'other-session' | 'tool';
  text: string;
  at: number;
  truncated: boolean;
}

/** One page of a trial session's transcript, newest first, with secrets redacted and long rows cut. */
export interface AccountTrialTranscriptPage {
  /** Live status, or "ended" once the session was stopped and only its saved transcript is left. */
  status: string;
  /** Token counts the provider reported; absent for a session that has ended. */
  tokens: { totalTokensUsed: number; cumulativeTokens?: number; inputTokens?: number; outputTokens?: number } | null;
  notice: string;
  totalItems: number;
  items: AccountTrialTranscriptItem[];
  /** Pass as `cursor` for the next older page; null when this page reached the start. */
  olderCursor: number | null;
  truncated: boolean;
}

export interface AccountTrialReadReceipt extends AccountTrialTranscriptPage {
  leaseId: string;
  instanceId: string;
}

export interface AccountTrialStopReceipt {
  leaseId: string;
  instanceId: string;
  stopped: true;
}

/** Harness accepted the message; the reply is read later with `read`. */
export interface AccountTrialSendReceipt {
  leaseId: string;
  instanceId: string;
  accepted: true;
}

export type AccountTrialRestoreOutcome =
  | 'restored'
  | 'already-original'
  | 'left-changed-by-someone-else'
  | 'profile-removed'
  | 'restore-failed';

export type AccountTrialReleaseReason = 'released' | 'owner-gone' | 'expired' | 'startup';

export interface AccountTrialProfileReceipt extends AccountTrialProfileRef {
  label: string;
  previousPolicy: AccountAutomationPolicy;
  policy: AccountAutomationPolicy;
}

export interface AccountTrialReserveReceipt {
  leaseId: string;
  expiresAt: number;
  profiles: AccountTrialProfileReceipt[];
}

export interface AccountTrialReleaseReceipt {
  leaseId: string;
  reason: AccountTrialReleaseReason;
  /** False while at least one policy could not be restored; the lease stays and is retried. */
  complete: boolean;
  profiles: Array<AccountTrialProfileRef & {
    outcome: AccountTrialRestoreOutcome;
    restoredTo?: AccountAutomationPolicy;
    currentPolicy?: AccountAutomationPolicy;
    error?: string;
  }>;
  sessions: Array<{ instanceId: string; stopped: boolean; error?: string }>;
}

export interface AccountTrialStatus {
  leases: Array<{
    leaseId: string;
    expiresAt: number;
    profiles: Array<AccountTrialProfileRef & {
      label: string;
      restoreTo: AccountAutomationPolicy;
      currentPolicy: AccountAutomationPolicy | null;
    }>;
    sessionIds: string[];
  }>;
  /** Leases held by other sessions. Their contents are not shown. */
  otherActiveLeases: number;
}

/** What the orchestrator tool needs; the caller id always comes from the authenticated RPC, never from tool arguments. */
export interface AccountTrialOperations {
  reserve(
    ownerInstanceId: string,
    input: { profiles: AccountTrialProfileRef[]; ttlMinutes?: number },
  ): AccountTrialReserveReceipt;
  startSession(ownerInstanceId: string, input: AccountTrialStartSessionInput): Promise<{ instanceId: string; leaseId: string }>;
  release(ownerInstanceId: string, leaseId: string): Promise<AccountTrialReleaseReceipt>;
  /** Only for a session this caller's own lease started. */
  readSession(ownerInstanceId: string, input: AccountTrialReadInput): Promise<AccountTrialReadReceipt>;
  /** Stops one session this caller's own lease started; the lease and its policies stay as they are. */
  stopSession(ownerInstanceId: string, input: AccountTrialStopInput): Promise<AccountTrialStopReceipt>;
  /** Sends a user message to one session this caller's own lease started; returns once Harness has accepted it, not when the session replies. */
  sendMessage(ownerInstanceId: string, input: AccountTrialSendInput): Promise<AccountTrialSendReceipt>;
  status(ownerInstanceId: string): AccountTrialStatus;
}
