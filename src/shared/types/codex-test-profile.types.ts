/**
 * Live-test Codex profile fixtures: shared constants and result shapes.
 *
 * Kept free of main-process imports because the `codex_test_profile` tool's schema is bundled into the
 * Electron-free `aio-mcp` forwarder. See `src/main/providers/account-pool/codex-test-profile-service.ts`.
 */

/**
 * The only identity a fixture profile may be created for: the one the Codex device-login live-test plan approves.
 * The tool takes no identity from the caller beyond naming one of these, so widening it is a reviewed code change.
 */
export const CODEX_TEST_PROFILE_APPROVED_IDENTITIES: readonly string[] = ['james@shutupandshave.com'];

/** Every fixture profile's label starts with this, so it is recognisable in the account list. */
export const CODEX_TEST_PROFILE_LABEL_PREFIX = 'lt-codex-';
export const CODEX_TEST_PROFILE_MAX_FIXTURES = 2;
export const CODEX_TEST_PROFILE_DEFAULT_TTL_MINUTES = 24 * 60;
export const CODEX_TEST_PROFILE_MAX_TTL_MINUTES = 72 * 60;

/** What the account list holds for a fixture right now; never a token, a path or a login file's content. */
export interface CodexTestProfileReadBack {
  profileId: string;
  label: string;
  /** The identity stored on the profile, which a device login must end signed in as. */
  expectedIdentity: string | null;
  enabled: boolean;
  automationPolicy: string;
  isLegacy: boolean;
  /** Whether the standing sign-in approval is on. A fixture is created with it off. */
  signInApproved: boolean;
  /** Whether this computer's own profile folder holds a sign-in file (existence only); null when it could not be checked. */
  coordinatorHomeSignedIn: boolean | null;
}

export interface CodexTestProfileFixtureView {
  fixtureId: string;
  createdAt: number;
  expiresAt: number;
  /** True when the calling session owns the fixture. Only the owner can remove it. */
  ownedByYou: boolean;
  /** True when the session that owns the fixture has ended; `claim` takes it over. */
  ownerGone: boolean;
  /** Null when the profile is no longer in the account list. */
  profile: CodexTestProfileReadBack | null;
  /** False when the stored profile no longer matches what the fixture created (renamed or re-identified by hand). */
  matchesRecord: boolean;
}

export interface CodexTestProfileCreateReceipt {
  fixtureId: string;
  expiresAt: number;
  profile: CodexTestProfileReadBack;
}

export type CodexTestProfileRemoveReason = 'removed' | 'expired' | 'profile-gone';

export interface CodexTestProfileRemoveReceipt {
  fixtureId: string;
  profileId: string;
  reason: CodexTestProfileRemoveReason;
  /** False when the profile was already gone before this call. */
  profileRemoved: boolean;
  /** Whether a profile folder on this computer was deleted. */
  coordinatorHomeRemoved: boolean;
}

export interface CodexTestProfileStatus {
  /** Every fixture of the caller's live-test item, including ones whose owning session has ended. */
  fixtures: CodexTestProfileFixtureView[];
  /** Fixtures made for other live-test items. Their contents are not shown. */
  otherFixtures: number;
}

/** What the orchestrator tool needs; the caller id always comes from the authenticated RPC, never from tool arguments. */
export interface CodexTestProfileOperations {
  create(
    ownerInstanceId: string,
    input: { label?: string; expectedIdentity?: string; ttlMinutes?: number },
  ): CodexTestProfileCreateReceipt;
  status(ownerInstanceId: string): CodexTestProfileStatus;
  /** Takes over a fixture whose owning session has ended. */
  claim(ownerInstanceId: string, fixtureId: string): CodexTestProfileFixtureView;
  remove(ownerInstanceId: string, fixtureId: string): Promise<CodexTestProfileRemoveReceipt>;
}
