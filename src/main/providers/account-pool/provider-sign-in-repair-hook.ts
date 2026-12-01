/**
 * How placement code asks for a sign-in repair without importing the repair loop (which pulls in the account store,
 * the computer list and the notification service). The loop installs itself here when it starts; until then, and in
 * a worker, a request is simply dropped.
 */

import type { SignInRepairDecision, SignInRepairRequest } from './provider-sign-in-repair';

type Requester = (request: SignInRepairRequest) => SignInRepairDecision;

let requester: Requester | null = null;

export function setSignInRepairRequester(next: Requester | null): void {
  requester = next;
}

/** Never waits and never throws: the session that asked carries on and meets its spawn-time sign-in check as before. */
export function requestSignInRepair(request: SignInRepairRequest): SignInRepairDecision | null {
  try {
    return requester ? requester(request) : null;
  } catch {
    return null;
  }
}
