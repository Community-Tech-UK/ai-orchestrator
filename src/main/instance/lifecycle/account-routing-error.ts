import type { AccountRouteFailure } from '../../../shared/types/provider-account.types';

/** Thrown when a Claude or Codex account cannot be routed. Carries the typed code and remedy text. */
export class AccountRoutingError extends Error {
  readonly code: AccountRouteFailure['code'];
  readonly profileId?: string;

  constructor(failure: AccountRouteFailure) {
    super(failure.detail);
    this.name = 'AccountRoutingError';
    this.code = failure.code;
    this.profileId = failure.profileId;
  }
}

export function isAccountRoutingError(error: unknown): error is AccountRoutingError {
  return error instanceof AccountRoutingError;
}
