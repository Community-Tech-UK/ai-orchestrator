import type { BrowserActionClassification } from './browser-action-classifier';
import { isLoopbackHost } from './browser-auto-approve';
import { normalizeOrigin } from './browser-origin-policy';

/** The reason every guarded action on a connector sign-in carries; exact approvals redeem it once. */
export const CONNECTOR_SIGN_IN_REASON = 'connector_sign_in_requires_user';

const SIGN_IN_CLASSIFICATION: BrowserActionClassification = {
  actionClass: 'credential',
  hardStop: true,
  reason: CONNECTOR_SIGN_IN_REASON,
};

export interface SignInTabHold {
  /** Records an address the sign-in tab reached, so the session's actions on that website need James too. */
  noteAddress(address: string): void;
  release(): void;
}

interface Hold {
  profileId: string;
  targetId: string;
  instanceId: string;
  origins: Set<string>;
}

/**
 * Connector sign-ins in progress (connector-browser-sign-in.ts). While one is held, these guarded actions (a click,
 * key press, typing or form fill) need a fresh approval from James, whatever standing grants the session holds:
 * - every action on the sign-in tab itself;
 * - every action by the session that started it on any website the sign-in tab has shown, in any tab, so opening the
 *   sign-in page again elsewhere cannot approve consent either.
 * The credential class keeps auto-approval away, and the reason keeps a standing credential grant from being reused.
 * Secure credential fill has its own authorization and is unaffected.
 */
export class BrowserSignInTabs {
  private static instance: BrowserSignInTabs | null = null;
  private readonly holds = new Set<Hold>();

  static getInstance(): BrowserSignInTabs {
    BrowserSignInTabs.instance ??= new BrowserSignInTabs();
    return BrowserSignInTabs.instance;
  }

  static _resetForTesting(): void {
    BrowserSignInTabs.instance = null;
  }

  hold(tab: { profileId: string; targetId: string; instanceId: string }, address: string): SignInTabHold {
    const hold: Hold = { ...tab, origins: new Set<string>() };
    const noteAddress = (seen: string): void => {
      const origin = normalizeOrigin(seen);
      // The loopback callback is Harness's own; the session's local pages stay as they were.
      if (origin && !isLoopbackHost(origin.host)) hold.origins.add(origin.origin);
    };
    noteAddress(address);
    this.holds.add(hold);
    return { noteAddress, release: () => this.holds.delete(hold) };
  }

  /** The forced classification when the action falls under a sign-in in progress, otherwise null. */
  classify(action: { profileId: string; targetId: string; origin: string; instanceId?: string }): BrowserActionClassification | null {
    const origin = normalizeOrigin(action.origin)?.origin;
    for (const hold of this.holds) {
      if (hold.profileId === action.profileId && hold.targetId === action.targetId) return SIGN_IN_CLASSIFICATION;
      if (action.instanceId === hold.instanceId && origin && hold.origins.has(origin)) return SIGN_IN_CLASSIFICATION;
    }
    return null;
  }
}

export function getBrowserSignInTabs(): BrowserSignInTabs {
  return BrowserSignInTabs.getInstance();
}
