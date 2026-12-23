/**
 * Approval answers and one-tap pairing invitations on the phone connection. Part of the same wire contract as
 * `mobile-gateway.types.ts`, which re-exports everything here; kept apart so that file stays within its size limit.
 */

export interface MobileRespondRequest {
  requestId: string;
  decisionAction: 'allow' | 'deny';
  decisionScope?: 'once' | 'session' | 'always';
  response?: string;
}

export interface MobileBrowserApprovalRespondRequest {
  decisionAction: 'allow' | 'deny';
  reason?: string;
}

export interface MobileBrowserApprovalRespondResponse {
  ok: true;
}

/** A protected change is answered once: there is no "this session" or "always". */
export interface MobileProtectedApprovalRespondRequest {
  decisionAction: 'allow' | 'deny';
}

export interface MobileProtectedApprovalRespondResponse {
  ok: true;
}

export interface MobilePairingInvitationDto {
  id: string;
  homeBaseName: string;
  createdAt: number;
  expiresAt: number;
}

/** Returned only to the phone that accepts: where to pair and the one-time code. */
export interface MobilePairingInvitationAcceptResponse {
  homeBase: string;
  baseUrl: string;
  pairingToken: string;
  expiresAt: number;
}
