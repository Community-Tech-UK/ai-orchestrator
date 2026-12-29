import type { NativeLoginProvider } from '../providers/account-pool/native-login-flows';
import { compareSemverVersions, parseSemver } from '../cli/semver';
import {
  normalizeBrowserExtensionInstanceId,
  type BrowserExtensionContactState,
  type BrowserExtensionContactStateReader,
  type BrowserExtensionRuntimeRecord,
} from './browser-extension-contact-state';

/** First extension bundle whose credential writes are origin-bound and taint-safe. */
export const BROWSER_EXTENSION_SECURE_CREDENTIAL_FILL_MIN_VERSION = '0.2.18';

/** First extension bundle that can answer Chrome's own HTTP Basic/Digest prompt. */
export const BROWSER_EXTENSION_HTTP_AUTH_MIN_VERSION = '0.2.43';

/** First extension bundle with the boolean-only `probe_one_time_code` command. */
export const BROWSER_EXTENSION_ONE_TIME_CODE_PROBE_MIN_VERSION = '0.2.50';

/** First bundle with the secret-free `probe_field_origin` command, which answers on a protected tab. */
export const BROWSER_EXTENSION_FIELD_ORIGIN_PROBE_MIN_VERSION = '0.2.64';

/** First bundle with the document-bound private Codex device handoff commands. */
export const BROWSER_EXTENSION_CODEX_DEVICE_HANDOFF_MIN_VERSION = '0.2.61';

/** First bundle that can also drive GitHub's device page (the Copilot sign-in). */
export const BROWSER_EXTENSION_COPILOT_DEVICE_HANDOFF_MIN_VERSION = '0.2.62';

const DEVICE_HANDOFF_MIN_VERSION: Readonly<Record<NativeLoginProvider, string>> = {
  codex: BROWSER_EXTENSION_CODEX_DEVICE_HANDOFF_MIN_VERSION,
  copilot: BROWSER_EXTENSION_COPILOT_DEVICE_HANDOFF_MIN_VERSION,
};

/** First bundle enforcing session claims and shared-Harness secret policy. */
export const BROWSER_EXTENSION_SESSION_CLAIMS_MIN_VERSION = '0.2.54';

/**
 * First bundle that refuses a tab another session holds before acknowledging the command, so its receipt
 * means no other session held the tab (LT-1318).
 */
export const BROWSER_EXTENSION_HOLD_CHECKED_RECEIPT_MIN_VERSION = '0.2.67';

/** First bundle whose credential write re-checks the portal path, not just the origin. */
export const BROWSER_EXTENSION_PORTAL_BOUND_FILL_MIN_VERSION = '0.2.58';

/** First bundle that reports the origin of a waiting HTTP prompt (`http_auth_challenge`). */
export const BROWSER_EXTENSION_HTTP_AUTH_CHALLENGE_MIN_VERSION = '0.2.59';

/** First bundle with the Harness-approved secret protection review and release commands. */
export const BROWSER_EXTENSION_SECRET_RECOVERY_MIN_VERSION = '0.2.55';

/**
 * First bundle that honours a console read pinned to one origin (`expectedOrigin`): it checks the tab's top document
 * before any page code runs and runs page code in no other document, its protection checks included (they probe only
 * that document and the frames inside it), and it runs the read only for a session that already holds the tab
 * (`claimMustBeHeld`), never claiming the tab afresh. A bundle before 0.2.72 ignores the pin and reads whatever page the
 * tab is on; 0.2.72 to 0.2.75 (never published) first ran the automatic release check, which reads every frame of every
 * tab on a protected site, or probed the frames of whatever page the tab had moved to before refusing it; 0.2.76 (never
 * published) claimed the tab for the session when no claim existed, as after an extension reload; 0.2.77 (never
 * published) answered a clean page's read when the tab left the page during the protection check after the read;
 * 0.2.78 (never published) answered a read whose page was replaced by another on the same origin right after it.
 */
export const BROWSER_EXTENSION_PINNED_READ_MIN_VERSION = '0.2.79';

/** Whether this exact channel/install honours a pinned console read; an older one is never sent it. */
export function supportsBrowserExtensionPinnedRead(
  contactState: BrowserExtensionContactStateReader,
  channelId: string,
  extensionInstanceId?: string,
): boolean {
  return contactState.isExtensionContactFresh(channelId)
    && isRuntimeAtLeast(contactState.getExtensionRuntime?.(channelId, extensionInstanceId), BROWSER_EXTENSION_PINNED_READ_MIN_VERSION);
}

/**
 * First bundle that honours a recovery review pinned to one origin (`expectedOrigin`): it probes only the tab's top
 * document on that origin and the frames inside it, answers a tab on any other page unprobed and with no page origin,
 * and names the page origin only for the top document that was there from the start of the review to its answer; and
 * it runs the review only for a session that already holds the tab (`claimMustBeHeld`), never claiming it afresh.
 * An older one ignores the pin and probes the frames of whatever page the tab is on, or (0.2.76, never published)
 * claims the tab for the session when no claim exists, as after an extension reload.
 */
export const BROWSER_EXTENSION_PINNED_REVIEW_MIN_VERSION = '0.2.77';

/** Whether this exact channel/install honours a pinned recovery review; the live-test recovery control needs it. */
export function supportsBrowserExtensionPinnedReview(
  contactState: BrowserExtensionContactStateReader,
  channelId: string,
  extensionInstanceId?: string,
): boolean {
  return contactState.isExtensionContactFresh(channelId)
    && isRuntimeAtLeast(contactState.getExtensionRuntime?.(channelId, extensionInstanceId), BROWSER_EXTENSION_PINNED_REVIEW_MIN_VERSION);
}

/**
 * Whether this exact channel/install can review and release secret protection.
 * An older bundle is never sent the commands: it would refuse them without
 * resetting anything, but Harness reports the version instead.
 */
export function supportsBrowserExtensionSecretRecovery(
  contactState: BrowserExtensionContactStateReader,
  channelId: string,
  extensionInstanceId?: string,
): boolean {
  return contactState.isExtensionContactFresh(channelId)
    && isRuntimeAtLeast(
      contactState.getExtensionRuntime?.(channelId, extensionInstanceId),
      BROWSER_EXTENSION_SECRET_RECOVERY_MIN_VERSION,
    );
}

export function supportsBrowserExtensionSessionClaims(
  runtime: { extensionVersion?: string; extensionStartedAt?: number } | undefined,
): boolean {
  return isRuntimeAtLeast(runtime, BROWSER_EXTENSION_SESSION_CLAIMS_MIN_VERSION);
}

export function supportsBrowserExtensionHoldCheckedReceipt(
  runtime: { extensionVersion?: string; extensionStartedAt?: number } | undefined,
): boolean {
  return isRuntimeAtLeast(runtime, BROWSER_EXTENSION_HOLD_CHECKED_RECEIPT_MIN_VERSION);
}

/**
 * A code may only reach the exact approved, fresh install and worker generation, running a bundle that knows the
 * tool's page. The name is the original one: the private commands are still the `codex_device_*` ones for every tool.
 */
export function supportsBrowserExtensionCodexDeviceHandoff(
  contactState: BrowserExtensionContactStateReader,
  channelId: string,
  extensionInstanceId: string,
  extensionGeneration: string,
  provider: NativeLoginProvider = 'codex',
): boolean {
  if (!normalizeBrowserExtensionInstanceId(extensionInstanceId)
    || !contactState.isExtensionContactFresh(channelId)) return false;
  const runtime = contactState.getExtensionRuntime?.(channelId, extensionInstanceId);
  return runtime?.extensionInstanceId === extensionInstanceId
    && String(runtime.extensionStartedAt) === extensionGeneration
    && isRuntimeAtLeast(runtime, DEVICE_HANDOFF_MIN_VERSION[provider]);
}

/** Parse bounded runtime evidence from an authenticated extension RPC. */
export function browserExtensionRuntimeFromPayload(
  payload: Record<string, unknown>,
): BrowserExtensionRuntimeRecord {
  const extensionVersion = payload['extensionVersion'];
  const extensionStartedAt = payload['extensionStartedAt'];
  const extensionInstanceId = normalizeBrowserExtensionInstanceId(payload['extensionInstanceId']);
  return {
    ...(typeof extensionVersion === 'string' && extensionVersion ? { extensionVersion } : {}),
    ...(typeof extensionStartedAt === 'number'
      && Number.isInteger(extensionStartedAt)
      && extensionStartedAt >= 0
      ? { extensionStartedAt }
      : {}),
    ...(extensionInstanceId ? { extensionInstanceId } : {}),
  };
}

export function recordCompatibleBrowserExtensionRuntime(
  contactState: BrowserExtensionContactState,
  channelId: string,
  payload: Record<string, unknown>,
  onContact: (runtime: BrowserExtensionRuntimeRecord) => void,
): boolean {
  const runtime = browserExtensionRuntimeFromPayload(payload);
  contactState.markExtensionContact(channelId);
  contactState.markExtensionRuntime(channelId, runtime);
  onContact(runtime);
  return isSecureBrowserExtensionRuntimeEvidence(runtime)
    && supportsSecureBrowserExtensionCredentialFill(
      contactState,
      channelId,
      runtime.extensionInstanceId,
    );
}

export function browserExtensionCommandId(payload: Record<string, unknown>): string {
  const commandId = payload['commandId'];
  if (typeof commandId !== 'string' || !commandId) {
    throw new Error('Invalid browser gateway RPC payload');
  }
  return commandId;
}

export function withoutBrowserExtensionRuntimeEvidence(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const {
    extensionVersion: _extensionVersion,
    extensionStartedAt: _extensionStartedAt,
    extensionInstanceId: _extensionInstanceId,
    ...content
  } = payload;
  return content;
}

/**
 * Fail-closed compatibility check for a specific local/remote extension
 * channel. A stale, missing, malformed, prerelease, or older runtime cannot be
 * trusted with a vault value. The check is repeated immediately before every
 * sensitive extension write; the earlier operation-level check prevents even
 * vault resolution when the loaded extension is already known to be unsafe.
 *
 * Pass the extension instance (Chrome profile) that will run the write when it
 * is known; each profile's install is judged on its own evidence. A fill that
 * must stay inside one buyer portal (`requiresPortalBinding`) also needs a
 * bundle that re-checks the portal path itself: an older one would check only
 * the origin, which two buyers on one site share.
 */
export function supportsSecureBrowserExtensionCredentialFill(
  contactState: BrowserExtensionContactStateReader,
  channelId: string,
  extensionInstanceId?: string,
  requiresPortalBinding = false,
): boolean {
  if (!contactState.isExtensionContactFresh(channelId)) {
    return false;
  }
  const runtime = contactState.getExtensionRuntime?.(channelId, extensionInstanceId);
  return isSecureBrowserExtensionRuntimeEvidence(runtime)
    && (!requiresPortalBinding
      || isRuntimeAtLeast(runtime, BROWSER_EXTENSION_PORTAL_BOUND_FILL_MIN_VERSION));
}

/** Validate build evidence carried by one exact authenticated native poll. */
export function isSecureBrowserExtensionRuntimeEvidence(
  runtime: { extensionVersion?: string; extensionStartedAt?: number } | undefined,
): boolean {
  return isRuntimeAtLeast(runtime, BROWSER_EXTENSION_SECURE_CREDENTIAL_FILL_MIN_VERSION);
}

/** Well-formed runtime evidence from a started bundle at or above `minVersion`. */
function isRuntimeAtLeast(
  runtime: { extensionVersion?: string; extensionStartedAt?: number } | undefined,
  minVersion: string,
): boolean {
  const extensionVersion = runtime?.extensionVersion;
  if (
    !extensionVersion
    || runtime.extensionStartedAt === undefined
    || !Number.isInteger(runtime.extensionStartedAt)
    || runtime.extensionStartedAt < 0
    || !parseSemver(extensionVersion)
  ) {
    return false;
  }
  return compareSemverVersions(extensionVersion, minVersion) >= 0;
}

/**
 * Fail-closed compatibility check for HTTP auth answering (`http_auth_navigate`
 * / `browser.fill_http_auth`). Needs a build that actually registers the
 * webRequest listener and stages the credential; older builds silently ignore
 * the command's purpose and would leave Chrome's dialog blocking the tab.
 */
export function supportsSecureBrowserExtensionHttpAuth(
  contactState: BrowserExtensionContactStateReader,
  channelId: string,
  extensionInstanceId?: string,
): boolean {
  if (!contactState.isExtensionContactFresh(channelId)) {
    return false;
  }
  return isSecureBrowserExtensionHttpAuthRuntimeEvidence(
    contactState.getExtensionRuntime?.(channelId, extensionInstanceId),
  );
}

/**
 * Whether this exact channel/install answers `http_auth_challenge`. An older
 * bundle would reject the unknown command, so it is not sent one.
 */
export function supportsBrowserExtensionHttpAuthChallenge(
  contactState: BrowserExtensionContactStateReader,
  channelId: string,
  extensionInstanceId?: string,
): boolean {
  return contactState.isExtensionContactFresh(channelId)
    && isRuntimeAtLeast(
      contactState.getExtensionRuntime?.(channelId, extensionInstanceId),
      BROWSER_EXTENSION_HTTP_AUTH_CHALLENGE_MIN_VERSION,
    );
}

/** The origin from an `http_auth_challenge` answer; anything else is not one. */
export function readHttpAuthChallengeOrigin(value: unknown): string {
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const origin = record['origin'];
  if (Object.keys(record).length !== 1 || typeof origin !== 'string') {
    throw new Error('http_auth_challenge_unavailable');
  }
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new Error('http_auth_challenge_unavailable');
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.origin !== origin) {
    throw new Error('http_auth_challenge_unavailable');
  }
  return origin;
}

/**
 * Whether this exact channel/install can answer `probe_field_origin`. An older
 * bundle would reject the unknown command, so the fill keeps reading the origin
 * from `read_control` there (which a protected tab refuses).
 */
export function supportsBrowserExtensionFieldOriginProbe(
  contactState: BrowserExtensionContactStateReader,
  channelId: string,
  extensionInstanceId?: string,
): boolean {
  return contactState.isExtensionContactFresh(channelId)
    && isRuntimeAtLeast(
      contactState.getExtensionRuntime?.(channelId, extensionInstanceId),
      BROWSER_EXTENSION_FIELD_ORIGIN_PROBE_MIN_VERSION,
    );
}

export function isSecureBrowserExtensionHttpAuthRuntimeEvidence(
  runtime: { extensionVersion?: string; extensionStartedAt?: number } | undefined,
): boolean {
  return isRuntimeAtLeast(runtime, BROWSER_EXTENSION_HTTP_AUTH_MIN_VERSION);
}

/**
 * Whether this exact channel/install can answer `probe_one_time_code`. An older
 * bundle would reject the unknown command; the guard then keeps its hint-only
 * classification rather than sending it.
 */
export function supportsBrowserExtensionOneTimeCodeProbe(
  contactState: BrowserExtensionContactStateReader,
  channelId: string,
  extensionInstanceId?: string,
): boolean {
  return contactState.isExtensionContactFresh(channelId)
    && isRuntimeAtLeast(
      contactState.getExtensionRuntime?.(channelId, extensionInstanceId),
      BROWSER_EXTENSION_ONE_TIME_CODE_PROBE_MIN_VERSION,
    );
}

export type HttpAuthOutcome = 'answered' | 'rejected' | 'not_challenged';

/**
 * The only accepted native response shapes after an `http_auth_navigate`:
 * `completed` plus the fixed outcome, optionally beside a non-secret tab
 * payload (or the observation-lock sentinel on a tab an earlier secret fill
 * already tainted). A legacy or page-derived shape fails closed.
 */
export function readHttpAuthCompletion(value: unknown): {
  httpAuth: HttpAuthOutcome;
  observationBlocked: boolean;
} {
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const httpAuth = record['httpAuth'];
  if (
    record['completed'] !== true
    || (httpAuth !== 'answered' && httpAuth !== 'rejected' && httpAuth !== 'not_challenged')
  ) {
    throw new Error('shared_tab_http_auth_write_not_confirmed');
  }
  return {
    httpAuth,
    observationBlocked:
      record['observationBlocked'] === 'browser_secret_observation_blocked_for_tainted_origin',
  };
}

/**
 * The only accepted native response after a password/secret write. Exact-key
 * matching prevents a legacy page-derived response from being treated as a
 * trusted acknowledgement merely because it contains one familiar field.
 */
export function isExactSecureCredentialWriteCompletion(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  return keys.length === 2
    && Object.hasOwn(record, 'completed')
    && Object.hasOwn(record, 'observationBlocked')
    && record['completed'] === true
    && record['observationBlocked'] === 'browser_secret_observation_blocked_for_tainted_origin';
}

/** Convert a native write acknowledgement into the one trusted boolean shape. */
export function confirmBrowserExtensionCredentialWrite(
  value: unknown,
  protection: 'public' | 'password' | 'secret',
): true {
  if (protection === 'public') {
    const record = value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : {};
    const keys = Object.keys(record);
    const exactPublicCompletion = keys.length === 1
      && Object.hasOwn(record, 'valueApplied')
      && record['valueApplied'] === true;
    // Once any sensitive value has tainted the origin, the extension replaces
    // every later response — including a public username write — with the same
    // fixed non-observing sentinel. Accept that exact shape without accepting
    // any page-derived fields or weakening sensitive-write confirmation.
    if (!exactPublicCompletion && !isExactSecureCredentialWriteCompletion(value)) {
      throw new Error('shared_tab_public_credential_write_not_confirmed');
    }
    return true;
  }
  if (!isExactSecureCredentialWriteCompletion(value)) {
    throw new Error('shared_tab_secure_credential_write_not_confirmed');
  }
  return true;
}
