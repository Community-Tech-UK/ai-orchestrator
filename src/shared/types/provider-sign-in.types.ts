/**
 * Automatic sign-in: the tools Harness can keep signed in, and which route each one takes.
 *
 * Route A: one stored key used everywhere. The tool accepts a long-lived token or key that never renews, so Harness
 * keeps it in Bitwarden and hands it to each session as an environment variable. Nothing is written into the tool's
 * own login store, so two computers can't revoke each other.
 * Route B: a fresh login per computer, completed by Harness in the already-signed-in browser. Each computer then holds
 * its own login, which the tool renews itself. A login that renews itself is never copied between computers.
 *
 * The table is the one in docs/plans/2026-11-15-codex-device-login-handoff_plan.md ("Every provider").
 */

export type SignInRoute = 'A' | 'B';

export type SignInTool = 'claude' | 'codex' | 'copilot' | 'cursor' | 'opencode' | 'gemini' | 'antigravity' | 'grok';

/**
 * Routes to try for each tool, best first. An empty list means the tool has no automatic route yet (Grok's login flow
 * is still to be investigated), so Harness leaves it alone rather than guessing.
 */
export const SIGN_IN_ROUTES: Readonly<Record<SignInTool, readonly SignInRoute[]>> = {
  claude: ['A'],
  codex: ['B'],
  copilot: ['A', 'B'],
  cursor: ['A'],
  opencode: ['A'],
  gemini: ['B'],
  antigravity: ['B'],
  grok: [],
};

/** What started a sign-in: a session that asked for it, or the repair loop acting on a missing or ending one. */
export interface SignInStartedBy {
  kind: 'session' | 'repair';
  id: string;
}

/** How a use of the standing approval ended. `approved` is the moment it was relied on; the rest are final. */
export type SignInUseOutcome = 'approved' | 'succeeded' | 'failed' | 'refused';

/** One use of the standing sign-in approval, as it is written to the audit log. Never carries a secret. */
export interface SignInUse {
  tool: SignInTool;
  /** The Harness account (profile id), not an email address. */
  profileId: string;
  /** The computer whose tool is being signed in. */
  computer: string;
  /** The computer whose browser completes the login, when it is a different one. */
  browserComputer?: string;
  route: SignInRoute;
  startedBy: SignInStartedBy;
  outcome: SignInUseOutcome;
  /** A short lowercase code such as `login_cancelled`. Never free text from a tool. */
  reason?: string;
}
