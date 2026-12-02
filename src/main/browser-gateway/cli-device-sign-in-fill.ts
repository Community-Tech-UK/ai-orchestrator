import type { BrowserGatewayResult } from '@contracts/types/browser';
import type { FillOperationDeps } from './browser-form-fill-operations';
import { tryParseWebUrl } from './browser-gateway-service-helpers';
import type { DeviceSignInPageEvidence } from './cli-device-sign-in-custody';

export interface DeviceSignInFillDependencies extends Pick<FillOperationDeps, 'result' | 'hasExistingTab'
  | 'sharedTabCredentialFillAllowed' | 'sharedTabSecureCredentialFillSupported' | 'driverType' | 'recordOneTimeCodeFill'> {
  /** The tab's live address. */
  readTargetUrl(profileId: string, targetId: string): Promise<string>;
  /** Runs a fixed, secret-free expression in the tab and returns what it reports as the signed-in account. */
  readPageAccount(profileId: string, targetId: string, expression: string): Promise<string>;
}

export interface DeviceSignInFillRequest {
  instanceId: string;
  profileId: string;
  targetId: string;
  /** From the provider, never the agent. */
  inputs: readonly string[];
  pageAccountExpression: string;
  /** The custody decides: it returns the code only for the right page and account, and only once. */
  release(page: DeviceSignInPageEvidence): string | null;
}

/**
 * Types a device sign-in code into the provider's device page of a shared browser tab, then lets the page's own
 * Continue click through as the submit of a code Harness entered (the same path an emailed code takes).
 *
 * Every check that needs no code runs first. The code is taken from the custody last, written one box at a time with
 * the extension's secure write (which re-checks the page's origin and path itself at the moment of each write), and
 * never returned, logged or written to the audit entry. Returns whether the code was entered.
 */
export async function fillDeviceSignInCodeOperation(deps: DeviceSignInFillDependencies, request: DeviceSignInFillRequest): Promise<boolean> {
  const toolName = 'browser.fill_device_login';
  const action = 'fill_device_sign_in_code';
  const { profileId, targetId } = request;
  let origin: string | undefined;
  const outcome = (decision: 'allowed' | 'denied', result: 'succeeded' | 'failed' | 'not_run', reason: string, summary: string): BrowserGatewayResult<null> =>
    deps.result({ context: { instanceId: request.instanceId }, profileId, targetId, action, toolName, actionClass: 'credential',
      decision, outcome: result, reason, summary, ...(origin ? { origin } : {}), data: null });
  const deny = (reason: string): false => { outcome('denied', 'not_run', reason, `${toolName} did not enter a device sign-in code`); return false; };

  if (!deps.hasExistingTab(profileId, targetId)) return deny('device_sign_in_shared_tab_required');
  if (!deps.sharedTabCredentialFillAllowed?.(profileId)) return deny('device_sign_in_shared_tab_fill_not_allowed');
  if (!deps.sharedTabSecureCredentialFillSupported?.(profileId, targetId, true)) return deny('shared_tab_secure_credential_fill_unavailable');

  let page: DeviceSignInPageEvidence;
  try {
    const url = tryParseWebUrl(await deps.readTargetUrl(profileId, targetId));
    if (!url) return deny('target_unavailable');
    origin = url.origin;
    page = { origin: url.origin, path: url.pathname, account: (await deps.readPageAccount(profileId, targetId, request.pageAccountExpression)).trim() };
  } catch { return deny('target_unavailable'); }

  const code = request.release(page);
  if (!code) return deny('device_code_not_released');
  const characters = code.replace(/-/g, '');
  try {
    if (characters.length !== request.inputs.length) throw new Error('device_code_unexpected_length');
    for (const [index, selector] of request.inputs.entries()) {
      await deps.driverType(profileId, targetId, selector, characters[index]!, page.origin, 'secret', undefined, page.origin, page.path);
    }
  } catch {
    outcome('denied', 'failed', 'device_code_fill_failed', `${toolName} could not finish entering the device sign-in code`);
    return false;
  }
  deps.recordOneTimeCodeFill?.({ instanceId: request.instanceId, profileId, targetId, origin: page.origin });
  outcome('allowed', 'succeeded', 'device_code_entered', `${toolName} entered a device sign-in code on ${page.origin}${page.path}`);
  return true;
}
