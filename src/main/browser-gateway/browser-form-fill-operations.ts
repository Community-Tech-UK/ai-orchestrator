import type {
  BrowserGatewayContext,
  BrowserGatewayExecuteFillPlanRequest,
  BrowserGatewayFillCredentialRequest,
  BrowserGatewayCreateAgentCredentialRequest,
} from './browser-gateway-service-types';
import type { BrowserAttachExistingTabRequest, BrowserGatewayResult } from '@contracts/types/browser';
import type { BrowserGatewayResultInput } from './browser-gateway-result';
import type { CredentialPurpose } from './browser-credential-authorization-store';
import {
  type CredentialVault,
  type CredentialFieldKind,
} from './browser-credential-vault';
import {
  credentialFailureCode,
  credentialFailureStep,
  resolveFillOrigin,
  type CredentialFillStep,
} from './browser-credential-fill-targeting';
import { emailCodeAdvice, emailCodeWindowStart, resolveEmailCode, resolveEmailSenderDomains } from './browser-credential-email-senders';
import { getBrowserEmailWaits, type BrowserEmailWaits, type EmailCodePage, type EmailSignIn, type EmailWait } from './browser-email-wait';
import type { CredentialAuthorizationService } from './browser-credential-authorization-store';
import { buildCredentialAuthorizationDenial } from './browser-credential-authorization-denial';
import { readCredentialFillLivePage } from './browser-credential-fill-live-page';
import { resolveCredentialTaskScope } from './browser-credential-access-session';
import { resolveCredentialComputerId } from './browser-credential-access-runtime';
import type { BrowserEmailCodeReader } from './browser-email-code-reader';
import type { OneTimeCodeFillScope } from './browser-one-time-code-submit';
import {
  executeFillPlan as runFillPlan,
  validateFillPlan,
  type FillPlanBrowserOps,
  type FillControlReadback,
  type FillPlanResult,
} from './browser-fill-plan-executor';
const NEXT_AFTER_SECRET_FILL = '. Next, call browser.click on the form\'s submit button by selector, without reading the page first (with secret protection on, reads stay blocked until the page has moved on and the secret is gone from it).';

/**
 * The two compound form-fill service operations (execute_fill_plan +
 * fill_credential) extracted from browser-gateway-service.ts. They take an
 * explicit deps facade rather than `this` so the (large) service file stays
 * under its size ceiling and the operations are independently readable.
 */

type GuardedMutation = (req: {
  instanceId?: string;
  provider?: string;
  profileId: string;
  targetId: string;
  selector: string;
  value?: string;
}) => Promise<BrowserGatewayResult<unknown>>;

export interface FillOperationDeps {
  result: <T>(input: BrowserGatewayResultInput<T>) => BrowserGatewayResult<T>;
  hasExistingTab: (profileId: string, targetId: string) => boolean;
  /**
   * Operator opt-in: may fill_credential / execute_fill_plan run on the user's
   * SHARED existing tabs (not just managed profiles)? Default absent = false, so
   * the shared-tab denies behave byte-for-byte as before. A standing
   * authorization is still required on top of this flag.
   */
  sharedTabCredentialFillAllowed?: (profileId: string) => boolean;
  /**
   * Whether the exact local/remote extension channel has a fresh runtime at or
   * above the secure credential protocol floor. Default absent = false for a
   * shared tab. Checked before a vault secret or one-time code is resolved.
   * `requiresPortalBinding` also asks for a build that re-checks the portal
   * path itself right before typing (see `requiredPortalPath`).
   */
  sharedTabSecureCredentialFillSupported?: (
    profileId: string,
    targetId: string,
    requiresPortalBinding?: boolean,
  ) => boolean;
  /**
   * Whether the exact local/remote extension channel can answer Chrome's own
   * HTTP Basic/Digest prompt (fill_http_auth; needs the build that registers
   * webRequest.onAuthRequired). Default absent = false. Checked before a vault
   * secret is resolved and again immediately before dispatch.
   */
  sharedTabSecureHttpAuthSupported?: (profileId: string, targetId: string) => boolean;
  /** The tab's current LIVE url, including non-http forms (chrome-error, blank). */
  readTargetUrl?: (profileId: string, targetId: string) => Promise<string>;
  /**
   * The origin of the HTTP sign-in prompt holding a shared tab, from Chrome's
   * own request record rather than the page. fill_http_auth uses it when the
   * tab itself cannot be read (see browser-http-auth-fill-operation). Throws
   * when no prompt is confirmed or the tab is under secret protection.
   */
  readHttpAuthChallengeOrigin?: (profileId: string, targetId: string) => Promise<string>;
  /**
   * Map a live target profileId to the profile scope the credential
   * authorization is keyed by. Identity for managed profiles; for a shared
   * existing tab it returns the stable node scope (nodeId, or 'local') because
   * the tab's own profileId is ephemeral. Default absent = identity.
   */
  resolveCredentialProfileScope?: (profileId: string) => string;
  resolveCredentialComputerId?: (profileId: string, targetId: string) => string | undefined;
  /** Guarded per-action service methods (they classify + grant-check + audit). */
  type: GuardedMutation;
  select: GuardedMutation;
  click: (req: {
    instanceId?: string;
    provider?: string;
    profileId: string;
    targetId: string;
    selector: string;
  }) => Promise<BrowserGatewayResult<unknown>>;
  readControl: (profileId: string, targetId: string, selector: string) => Promise<FillControlReadback>;
  /**
   * Resolve the exact origin of the frame that holds a control — i.e. where a
   * value typed into it would LAND. Secret-free, and run before any vault read
   * so a page-derived origin can never be reported alongside a resolved secret.
   * Absent (or resolving to undefined) means "the page origin" and keeps the
   * pre-existing single-origin behaviour.
   */
  resolveFieldFrameOrigin?: (
    profileId: string,
    targetId: string,
    selector: string,
  ) => Promise<string | undefined>;
  /**
   * Raw driver type — bypasses the classifier's credential hard-stop. Used ONLY
   * by fill_credential, which is authorized by a standing credential
   * authorization instead of per-action approval.
   */
  driverType: (
    profileId: string,
    targetId: string,
    selector: string,
    value: string,
    authorizedOrigin: string,
    protection: 'public' | 'password' | 'secret',
    beforeDispatch?: () => void,
    /**
     * Origin of the tab's TOP-LEVEL page. Defaults to `authorizedOrigin` (the
     * frame that receives the value) when omitted, which keeps every existing
     * caller byte-identical. Supplying it lets a credential be typed into a
     * cross-origin subframe (an embedded login form) while the page-navigation
     * re-check still watches the page the user is actually looking at.
     */
    pageOrigin?: string,
    /**
     * Portal path prefix the TOP-LEVEL page must still sit under. The extension
     * re-reads the tab's live path with its own origin check right before the
     * value is written; buyers that share an origin differ only by this path.
     */
    portalPath?: string,
  ) => Promise<{ valueApplied?: boolean } | void>;
  refreshTargetOrigin: (profileId: string, targetId: string) => Promise<string>;
  /**
   * Raw `http_auth_navigate` dispatch — stages the resolved credential inside
   * the extension for exactly this navigation and answers Chrome's own HTTP
   * Basic/Digest prompt. Used ONLY by fill_http_auth, authorized by a standing
   * credential authorization instead of per-action approval. The credential
   * never enters the page DOM, so the returned tab payload stays observable
   * unless an EARLIER secret fill already tainted the tab.
   */
  httpAuthNavigate: (
    profileId: string,
    targetId: string,
    input: {
      url: string;
      credentialOrigin: string;
      username: string;
      password: string;
      protection: 'public' | 'password' | 'secret';
    },
    beforeDispatch?: () => void,
  ) => Promise<{
    httpAuth: 'answered' | 'rejected' | 'not_challenged';
    tab: BrowserAttachExistingTabRequest | null;
  }>;
  credentialVault?: Pick<
    CredentialVault,
    'getSecretForFill' | 'createAgentCredential' | 'getGenericSecretForFill'
  > & Partial<Pick<CredentialVault, 'captureFillGuard'>>;
  credentialAuthorizations?: Pick<CredentialAuthorizationService, 'check'> & {
    list?: CredentialAuthorizationService['list'];
  };
  /** Mailbox one-time-code reader; absent = email_code fills unavailable. */
  emailCodeReader?: Pick<BrowserEmailCodeReader, 'fetchCode'>;
  /** Sign-ins expecting an emailed code; the app's own when absent. */
  emailWaits?: BrowserEmailWaits;
  /** Note a completed email_code/totp fill so the click that submits it is released. */
  recordOneTimeCodeFill?: (scope: OneTimeCodeFillScope) => void;
  /** Count successful agent-owned account creation against a campaign lease. */
  recordNewAccount?: (request: BrowserGatewayCreateAgentCredentialRequest & { url: string }) => void;
  /**
   * Resolve a `secret://` workspace-secret reference in-process. Absent =
   * workspace-secret fills are unavailable. Must never return the value
   * through IPC or include it in a thrown message that reaches a log.
   */
  resolveWorkspaceSecret?: (input: {
    instanceId?: string;
    reference: string;
  }) => string;
  /**
   * Before a login is written to a shared tab's site: close the protected tabs
   * agents opened there that no live session used lately, which would keep the
   * site's secret protection on. Never the tab being filled.
   */
  closeIdleLockHolders?: (profileId: string, targetId: string) => Promise<void>;
  /** What to do about the other agent-opened tabs still holding that site's lock; undefined when none. */
  describeLockHolders?: (profileId: string, targetId: string) => string | undefined;
}

export async function executeFillPlanOperation(
  deps: FillOperationDeps,
  request: BrowserGatewayExecuteFillPlanRequest,
): Promise<BrowserGatewayResult<FillPlanResult | null>> {
  const toolName = 'browser.execute_fill_plan';
  const action = 'execute_fill_plan';
  const context = contextOf(request);

  // Shared existing tabs are managed-only UNLESS the operator has opted in. When
  // allowed, every step still routes through the per-action guard (grants +
  // classification + audit) and read-back runs via the extension, so the only
  // thing the flag unlocks is the shared-tab surface itself.
  if (
    deps.hasExistingTab(request.profileId, request.targetId) &&
    !deps.sharedTabCredentialFillAllowed?.(request.profileId)
  ) {
    return deps.result({
      context,
      profileId: request.profileId,
      targetId: request.targetId,
      action,
      toolName,
      actionClass: 'input',
      decision: 'denied',
      outcome: 'not_run',
      reason: 'execute_fill_plan_managed_profile_only',
      summary: `${toolName} runs on managed browser profiles only, not shared existing tabs`,
      data: null,
    });
  }

  const validationError = validateFillPlan(request.steps);
  if (validationError) {
    return deps.result({
      context,
      profileId: request.profileId,
      targetId: request.targetId,
      action,
      toolName,
      actionClass: 'input',
      decision: 'denied',
      outcome: 'not_run',
      reason: validationError,
      summary: `${toolName} rejected an invalid plan: ${validationError}`,
      data: null,
    });
  }

  const base = { ...context, profileId: request.profileId, targetId: request.targetId };
  const throwIfNotApplied = (label: string, result: BrowserGatewayResult<unknown>): void => {
    if (result.decision !== 'allowed' || result.outcome !== 'succeeded') {
      throw new Error(
        result.reason ? `${label}: ${result.reason}` : `${label}: ${result.decision}/${result.outcome}`,
      );
    }
  };

  const ops: FillPlanBrowserOps = {
    setValue: async (target, value) => {
      throwIfNotApplied('set', await deps.type({ ...base, selector: target, value }));
    },
    selectOption: async (target, value) => {
      throwIfNotApplied('select', await deps.select({ ...base, selector: target, value }));
    },
    setChecked: async (target, checked) => {
      const state = await deps.readControl(request.profileId, request.targetId, target);
      if (state.checked !== checked) {
        throwIfNotApplied('check', await deps.click({ ...base, selector: target }));
      }
    },
    save: async (target) => {
      throwIfNotApplied('section_save', await deps.click({ ...base, selector: target }));
    },
    read: async (target) => deps.readControl(request.profileId, request.targetId, target),
  };

  const planResult = await runFillPlan(request.steps, {
    ops,
    ...(typeof request.maxAttempts === 'number' ? { maxAttempts: request.maxAttempts } : {}),
  });

  const failed = planResult.failedAt !== undefined ? planResult.steps[planResult.failedAt] : undefined;
  return deps.result({
    context,
    profileId: request.profileId,
    targetId: request.targetId,
    action,
    toolName,
    actionClass: 'input',
    decision: 'allowed',
    outcome: planResult.ok ? 'succeeded' : 'failed',
    summary: planResult.ok
      ? `Filled and verified ${planResult.steps.length} field(s)`
      : `Fill plan failed at step ${planResult.failedAt} (${failed?.field ?? 'unknown'})`,
    ...(failed ? { reason: failed.error ?? `read-back did not match for "${failed.field}"` } : {}),
    data: planResult,
  });
}

export async function fillCredentialOperation(
  deps: FillOperationDeps,
  request: BrowserGatewayFillCredentialRequest,
): Promise<BrowserGatewayResult<{ filled: number } | null>> {
  const toolName = 'browser.fill_credential';
  const action = 'fill_credential';
  const context = contextOf(request);
  const startedAt = Date.now();
  const hasEmailCodeField = request.fields.some((field) => field.kind === 'email_code');
  const livePageTarget = { ...request, needsAddress: hasEmailCodeField };
  let origin = '';
  const deny = (reason: string, summary: string): BrowserGatewayResult<null> =>
    deps.result({
      context,
      profileId: request.profileId,
      targetId: request.targetId,
      action,
      toolName,
      actionClass: 'credential',
      decision: 'denied',
      outcome: 'not_run',
      reason,
      summary,
      ...(origin ? { origin } : {}),
      data: null,
    });

  const vault = deps.credentialVault;
  const authorizations = deps.credentialAuthorizations;
  if (!vault || !authorizations) {
    return deny('credential_vault_unavailable', `${toolName} is not configured on this instance`);
  }
  // Shared existing tabs stay managed-only unless the operator opted in via
  // `browserAllowSharedTabCredentialFill`. The flag only unlocks the surface;
  // the standing-authorization gate below still has to pass for the resolved
  // node scope + live origin, so an unauthorized origin can never be filled.
  const isExistingTab = deps.hasExistingTab(request.profileId, request.targetId);
  const secureTabSupported = (): boolean => Boolean(deps.sharedTabSecureCredentialFillSupported?.(
    request.profileId,
    request.targetId,
    Boolean(request.requiredPortalPath),
  ));
  if (isExistingTab && !deps.sharedTabCredentialFillAllowed?.(request.profileId)) {
    return deny(
      'fill_credential_managed_profile_only',
      `${toolName} runs on agent-owned managed profiles only, not shared tabs`,
    );
  }
  if (request.fields.length === 0) {
    return deny('no_fields', `${toolName} requires at least one field`);
  }
  if (isExistingTab && !secureTabSupported()) {
    return deny(
      'shared_tab_secure_credential_fill_unavailable',
      `${toolName} requires a current secure Browser Gateway extension on this shared tab`,
    );
  }

  let pageOrigin = '';
  let pageAddress: string | undefined;
  try {
    const livePage = await readCredentialFillLivePage(deps, livePageTarget);
    pageOrigin = livePage.origin;
    pageAddress = livePage.address;
    if (livePage.outsidePortal) {
      return deny('portal_changed_before_fill', `${toolName} aborted: the tab is not in the required portal`);
    }
  } catch {
    return deny('target_unavailable', `${toolName} could not resolve the live page origin`);
  }
  if (!pageOrigin) {
    return deny('origin_unknown', `${toolName} could not determine the live page origin`);
  }
  if (isExistingTab && !secureTabSupported()) {
    return deny(
      'shared_tab_secure_credential_fill_unavailable',
      `${toolName} requires a current secure Browser Gateway extension on this shared tab`,
    );
  }

  // WHERE THE SECRET LANDS is the frame that holds the field, not the page the
  // tab shows (see browser-credential-fill-targeting). Resolved BEFORE any
  // secret exists in this process — the probe is secret-free — so authorization,
  // vault binding and the write all key on the exact origin that receives the
  // value, while `pageOrigin` keeps guarding against the tab navigating away.
  const fillResolution = await resolveFillOrigin({
    toolName,
    profileId: request.profileId,
    targetId: request.targetId,
    fields: request.fields,
    pageOrigin,
    ...(deps.resolveFieldFrameOrigin
      ? { resolveFieldFrameOrigin: deps.resolveFieldFrameOrigin }
      : {}),
  });
  if (fillResolution.denial) {
    return deny(fillResolution.denial.reason, fillResolution.denial.summary);
  }
  const fillOrigin = fillResolution.fillOrigin;
  // The denial/audit `origin` is the origin that would receive the secret.
  origin = fillOrigin;

  if (hasEmailCodeField && !deps.emailCodeReader) {
    return deny('email_code_reader_unavailable', `${toolName} has no mailbox reader configured`);
  }

  // Managed profiles authorize by their own id; a shared existing tab authorizes
  // by its stable node scope (its own profileId is per-tab/ephemeral).
  const authProfileId = deps.resolveCredentialProfileScope?.(request.profileId) ?? request.profileId;

  const computerId = (): string | undefined =>
    deps.resolveCredentialComputerId?.(request.profileId, request.targetId) ?? resolveCredentialComputerId(request.profileId, request.targetId);
  const checkField = (purpose: CredentialPurpose, selector?: string) => authorizations.check({
    profileId: authProfileId, origin, purpose, selector,
    taskScope: resolveCredentialTaskScope(request.instanceId), vaultItemRef: request.vaultItemRef,
    computerId: computerId(),
  });
  const emailWaits = deps.emailWaits ?? getBrowserEmailWaits();
  const signIn = (): EmailSignIn => ({
    instanceId: request.instanceId, computerId: computerId(), profileId: request.profileId, targetId: request.targetId, vaultItemRef: request.vaultItemRef,
  });
  const approvedSenders = (selector?: string): string[] | null => {
    const decision = checkField('email_code', selector);
    return decision.authorized ? resolveEmailSenderDomains(origin, request.emailCode?.senderDomains, decision.allowedSenderDomains) : null;
  };

  const purposes = new Set<CredentialPurpose>();
  for (const field of request.fields) {
    purposes.add(
      field.kind === 'totp' ? 'totp' : field.kind === 'email_code' ? 'email_code' : 'login',
    );
  }
  let authorizedSenderDomains: string[] | undefined;
  for (const purpose of purposes) {
    const decision = checkField(purpose, request.fields.find((field) => (field.kind === 'totp' ? 'totp' : field.kind === 'email_code' ? 'email_code' : 'login') === purpose)?.selector);
    if (!decision.authorized) {
      const denial = buildCredentialAuthorizationDenial(authorizations.list?.bind(authorizations), {
        toolName,
        origin,
        purpose,
        reason: decision.reason ?? 'unknown',
        scope: authProfileId,
      });
      return deny(denial.reason, denial.summary);
    }
    if (purpose === 'email_code') {
      authorizedSenderDomains = decision.allowedSenderDomains;
    }
  }

  let emailSenderDomains: string[] | null = null;
  if (hasEmailCodeField) {
    emailSenderDomains = resolveEmailSenderDomains(
      origin,
      request.emailCode?.senderDomains,
      authorizedSenderDomains,
    );
    if (!emailSenderDomains) {
      return deny(
        'email_code_sender_domain_not_allowed',
        `${toolName} rejected sender domains unrelated to ${origin}`,
      );
    }
  }

  if (isExistingTab) {
    await deps.closeIdleLockHolders?.(request.profileId, request.targetId);
  }
  let filled = 0;
  let secretObservationBlocked = false;
  let step: CredentialFillStep = 'fill_guard';
  // 1-based index of the field being worked on; starts at 1 so a failure before
  // the loop (e.g. the fill guard itself) still names a real field position.
  let fieldIndex = 1;
  let loginName: string | undefined;
  let emailWait: EmailWait | undefined;
  try {
    const assertFillUnlocked = request.fields.some((field) => field.kind !== 'email_code')
      ? vault.captureFillGuard?.() : undefined;
    for (const field of request.fields) {
      step = 'fill_guard';
      assertFillUnlocked?.();
      const purpose = field.kind === 'totp' ? 'totp' : field.kind === 'email_code' ? 'email_code' : 'login';
      step = 'authorization';
      if (!checkField(purpose, field.selector).authorized) return deny('credential_authorization_changed', `${toolName} permission is no longer valid`);
      // Authorization and live-origin refreshes above are synchronous/secret-free
      // trust boundaries. Recheck the exact extension runtime immediately before
      // asking the vault or mailbox to resolve anything, so a disconnect/reload
      // during those checks cannot cause an unsafe generation to trigger a read.
      step = 'secure_extension';
      if (isExistingTab && !secureTabSupported()) {
        return deny(
          'shared_tab_secure_credential_fill_unavailable',
          `${toolName} requires a current secure Browser Gateway extension on this shared tab`,
        );
      }
      // The secret exists only in this main-process scope; it is typed into the
      // page and never returned or logged. Resolve it first (no page contact) so the
      // origin re-check below sits back-to-back with the type command.
      step = 'vault_resolve';
      let codePage: EmailCodePage = { pageOrigin, frameOrigin: origin, address: pageAddress };
      if (field.kind === 'email_code') {
        emailWait = emailWaits.open(signIn(), codePage, () => approvedSenders(field.selector), emailCodeWindowStart(request.emailCode));
      }
      const secret =
        emailWait && field.kind === 'email_code'
          ? await resolveEmailCode(deps.emailCodeReader!, emailSenderDomains!, request.emailCode, emailWaits, emailWait)
          : await vault.getSecretForFill({
              vaultItemRef: request.vaultItemRef,
              origin,
              kind: field.kind as CredentialFieldKind,
            });
      if (field.kind === 'username') loginName = secret;
      // A shared tab is the user's real browser: they can navigate it between the
      // authorization check and this type. Re-confirm the live origin still matches the
      // authorized one immediately before typing, so a secret can never land on a page we
      // never authorized (TOCTOU). Managed profiles are agent-controlled — left untouched.
      // The check watches the PAGE origin (the tab must not have navigated away);
      // the receiving frame's own origin is re-verified in-page immediately before
      // the DOM write. An emailed code can take a while to arrive, so its page and
      // frame are checked again on managed profiles too.
      step = 'origin_recheck';
      if ((isExistingTab || request.requiredPortalPath || field.kind === 'email_code') && !secretObservationBlocked) {
        const livePage = await readCredentialFillLivePage(deps, livePageTarget).catch(() => null);
        if (!livePage) {
          return deny('target_unavailable', `${toolName} could not re-confirm the live page origin before filling`);
        }
        const moved = livePage.outsidePortal
          ? 'portal_changed_before_fill'
          : livePage.origin !== pageOrigin ? 'origin_changed_during_fill' : null;
        if (moved) {
          if (emailWait) emailWaits.end(emailWait);
          return deny(moved, `${toolName} aborted: the tab left ${pageOrigin} or its portal before the secret was typed`);
        }
        if (emailWait && field.kind === 'email_code') {
          const frame = await resolveFillOrigin({
            toolName, profileId: request.profileId, targetId: request.targetId, fields: [field], pageOrigin,
            ...(deps.resolveFieldFrameOrigin ? { resolveFieldFrameOrigin: deps.resolveFieldFrameOrigin } : {}),
          });
          codePage = { pageOrigin: livePage.origin, frameOrigin: frame.fillOrigin ?? '', address: livePage.address };
        }
      }
      step = 'secure_extension';
      if (isExistingTab && !secureTabSupported()) {
        return deny(
          'shared_tab_secure_credential_fill_unavailable',
          `${toolName} aborted because the secure Browser Gateway extension changed before filling`,
        );
      }
      step = 'authorization';
      if (!checkField(purpose, field.selector).authorized) return deny('credential_authorization_changed', `${toolName} permission changed before filling`);
      const protection = field.kind === 'username'
        ? 'public'
        : field.kind === 'password'
          ? 'password'
          : 'secret';
      step = 'pre_dispatch_guard';
      assertFillUnlocked?.();
      if (emailWait && field.kind === 'email_code') emailWaits.take(emailWait, codePage);
      step = 'dispatch';
      await deps.driverType(
        request.profileId,
        request.targetId,
        field.selector,
        secret,
        origin,
        protection,
        () => {
          step = 'pre_dispatch_guard';
          assertFillUnlocked?.();
          if (!checkField(purpose, field.selector).authorized) throw new Error('credential_authorization_changed');
          if (isExistingTab && !secureTabSupported()) throw new Error('shared_tab_secure_credential_fill_unavailable');
          if (emailWait && field.kind === 'email_code') emailWaits.assertLive(emailWait);
          step = 'dispatch';
        },
        pageOrigin,
        request.requiredPortalPath,
      );
      step = 'write_confirmation';
      if (protection !== 'public') secretObservationBlocked = true;
      filled += 1;
      fieldIndex += 1;
    }
  } catch (error) {
    // The reason is a fixed `<step>:<code>` pair so the tool result and the
    // audit row say exactly which step failed and why, without ever echoing a
    // value: only vault codes and the extension's fixed snake_case codes pass
    // through, everything else collapses to `credential_fill_failed`.
    const code = credentialFailureCode(error, 'credential_fill_failed');
    const failureStep = credentialFailureStep(step, code);
    const failing = request.fields[fieldIndex - 1];
    // Typed or not, a code that got as far as the page is spent.
    if (emailWait && emailWaits.isTaken(emailWait)) emailWaits.end(emailWait);
    return deps.result({
      context,
      profileId: request.profileId,
      targetId: request.targetId,
      action,
      toolName,
      actionClass: 'credential',
      decision: 'denied',
      outcome: 'failed',
      ...(origin ? { origin } : {}),
      reason: `${failureStep}:${code}${emailCodeAdvice(code)}`,
      summary: `${toolName} failed at ${failureStep} on field ${fieldIndex} of ${request.fields.length} `
        + `(${failing?.selector ?? 'unknown'}, ${failing?.kind ?? 'unknown'}) `
        + `after filling ${filled} field(s): ${code}`,
      data: null,
    });
  }

  if (emailWait) {
    emailWaits.end(emailWait);
  } else if (deps.emailCodeReader && purposes.has('login')) {
    emailWaits.start(signIn(), startedAt, approvedSenders, loginName);
  }
  if (request.fields.some((field) => field.kind === 'email_code' || field.kind === 'totp')) {
    deps.recordOneTimeCodeFill?.({ instanceId: request.instanceId, profileId: request.profileId, targetId: request.targetId, origin: pageOrigin });
  }
  const lockHolders = isExistingTab ? deps.describeLockHolders?.(request.profileId, request.targetId) : undefined;
  return deps.result({
    context,
    profileId: request.profileId,
    targetId: request.targetId,
    action,
    toolName,
    actionClass: 'credential', decision: 'allowed', outcome: 'succeeded',
    ...(origin ? { origin } : {}),
    // The agent reads `reason`, not `summary`.
    ...(lockHolders ? { reason: lockHolders } : {}),
    summary: `Filled ${filled} credential field(s) from the vault${secretObservationBlocked && isExistingTab ? NEXT_AFTER_SECRET_FILL : ''}`,
    data: { filled },
  });
}

export function contextOf(request: BrowserGatewayContext): BrowserGatewayContext {
  return {
    ...(request.instanceId ? { instanceId: request.instanceId } : {}),
    ...(request.provider ? { provider: request.provider } : {}),
  };
}

// Email-code sender scoping and the mailbox read live in their own module;
// re-exported here so the existing import surface is unchanged.
export { resolveEmailSenderDomains };
