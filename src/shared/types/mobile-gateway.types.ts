/**
 * Mobile Gateway types exposed from the desktop source tree.
 *
 * Phone-facing wire DTOs live in the dependency-free contracts module. Host
 * persistence and settings types remain here because they are not part of the
 * phone contract.
 */

export type {
  MobileApnsTokenRequest,
  MobileAttachmentDto,
  MobileAttentionLevel,
  MobileAutomationDto,
  MobileAutomationRunRequest,
  MobileAutomationRunResponse,
  MobileAutomationScheduleDto,
  MobileBrowserActionClass,
  MobileBrowserApprovalRespondRequest,
  MobileBrowserApprovalRespondResponse,
  MobileCancelledInputDto,
  MobileClientEvent,
  MobileCreateInstanceRequest,
  MobileDocReviewDecisionRequest,
  MobileDocReviewDecisionResponse,
  MobileDocReviewDetailDto,
  MobileDocReviewItemDecisionDto,
  MobileDocReviewItemDto,
  MobileDocReviewOptionDto,
  MobileDocReviewStatus,
  MobileDocReviewSummaryDto,
  MobileHistoryContinueResponse,
  MobileHistorySessionDto,
  MobileInputRequest,
  MobileInputResponse,
  MobileSteerRequest,
  MobileSteerResponse,
  MobileInstanceDto,
  MobileLoopControlResponse,
  MobileLoopDetailDto,
  MobileLoopIterationDto,
  MobileLoopOutstandingItemDto,
  MobileLoopRunDto,
  MobileLoopStage,
  MobileLoopStatus,
  MobileLoopVerdict,
  MobileMessageDto,
  MobileMessagesResumeDto,
  MobileModelCatalog,
  MobileModelDto,
  MobilePairRequest,
  MobilePairResponse,
  MobilePauseDto,
  MobilePlanQueueAnswerRequest,
  MobilePlanQueueControlRequest,
  MobilePlanQueueDiffstatDto,
  MobilePlanQueueDirectChangeChoice,
  MobilePlanQueueDirectChangeRequest,
  MobilePlanQueueItemDto,
  MobilePlanQueueItemState,
  MobilePlanQueueOptionDto,
  MobilePlanQueueQuestionDto,
  MobilePlanQueueRunDto,
  MobilePlanQueueRunStatus,
  MobileQuotaStateDto,
  MobileQuotaAccountDto,
  MobileQuotaProviderDto,
  MobileQuotaWindowDto,
  MobileProjectDto,
  MobilePairingInvitationAcceptResponse,
  MobilePairingInvitationDto,
  MobileProtectedApprovalRespondRequest,
  MobileProtectedApprovalRespondResponse,
  MobileProtectedDetailDto,
  MobilePromptDto,
  MobilePromptOptionDto,
  MobileQueuedMessageDto,
  MobileReasoningEffort,
  MobileRecentDirDto,
  MobileRenameRequest,
  MobileRespondRequest,
  MobileServerEvent,
  MobileSessionAccountPlan,
  MobileSessionPlan,
  MobileSnapshot,
  MobileUserActionRequestType,
  MobileWakeResponse,
} from '@contracts/types/mobile-gateway';

export {
  MOBILE_LOOP_STATUSES,
  MOBILE_PLAN_QUEUE_DIRECT_CHANGE_CHOICES,
  waitsForDirectChangeChoice,
  MOBILE_PLAN_QUEUE_ITEM_STATES,
  MOBILE_PLAN_QUEUE_RUN_STATUSES,
} from '@contracts/types/mobile-gateway';

/**
 * The person who owns this Mac. Their phone gets all of Harness except other
 * people's sessions. Phones paired before profiles existed carry no profile id
 * and belong to them.
 */
export const MOBILE_OWNER_PROFILE_ID = 'owner';

/**
 * Where a member's sessions run and which accounts they may use. The gateway
 * sets all of it; the phone cannot change any of it. A member with no settings
 * cannot start a session.
 */
export interface MobileMemberSessionSettings {
  /** The worker reserved for this person. Their sessions never run anywhere else. */
  workerNodeId: string;
  /** The folder, on that worker, their sessions start in. */
  workingDirectory: string;
  /**
   * The only Claude and Codex accounts their sessions may run on. Each carries its provider, because the default
   * Claude and Codex accounts share the id `legacy`.
   */
  allowedAccounts: MobileMemberAccount[];
}

/** One Claude or Codex account, named by provider and id. */
export interface MobileMemberAccount {
  provider: 'claude' | 'codex';
  id: string;
}

/** Another person who uses the phone app with only their own sessions. */
export interface MobileMemberProfile {
  profileId: string;
  name: string;
  createdAt: number;
  session?: MobileMemberSessionSettings;
}

/** What Settings > Mobile needs to manage the people who use the phone app. */
export interface MobilePeopleOverview {
  members: MobileMemberProfile[];
  /** Worker computers a person's sessions can be placed on. */
  computers: { id: string; name: string; online: boolean }[];
  /** Claude and Codex accounts a person's sessions can be limited to. */
  accounts: { id: string; provider: 'claude' | 'codex'; label: string }[];
}

/** A paired phone, as persisted by the gateway. The bearer `token` is secret. */
/**
 * What a paired device is. Absent means a phone. An operator is another Harness
 * the owner controls: it may start sessions here and ask for a phone pairing
 * code, and it is never shown the phone-only invitations.
 */
export type MobileDeviceRole = 'phone' | 'operator';

export interface MobileDevice {
  deviceId: string;
  /** Absent on phones paired before profiles existed, which means the owner. */
  profileId?: string;
  label: string;
  token: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  tokenTtlMs?: number;
  apnsToken?: string;
  role?: MobileDeviceRole;
}

/** Device view safe to surface in the desktop UI (no bearer token). */
export interface MobileDeviceSummary {
  deviceId: string;
  profileId: string;
  label: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  hasApnsToken: boolean;
  role?: MobileDeviceRole;
}

/** One-time credential encoded into the pairing QR. */
export interface MobilePairingCredential {
  pairingToken: string;
  /** Whose phone the pairing creates. */
  profileId: string;
  createdAt: number;
  expiresAt: number;
  /** The kind of device this pairing creates; absent means a phone. */
  role?: MobileDeviceRole;
}

/** Status of the gateway, surfaced to the desktop Settings mobile tab. */
export interface MobileGatewayStatus {
  running: boolean;
  host?: string;
  port?: number;
  tailscaleIp: string | null;
  secure?: boolean;
  tlsHostname?: string | null;
  tailnetUrl?: string;
  startedAt?: number;
  connectedClientCount: number;
  pairedDeviceCount: number;
  pushConfigured: boolean;
}

/** APNs credentials used by the desktop gateway's direct push sender. */
export interface MobileApnsConfig {
  keyP8: string;
  keyId: string;
  teamId: string;
  bundleId: string;
  production: boolean;
}
