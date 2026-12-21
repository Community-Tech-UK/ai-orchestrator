import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserGatewayResultInput } from './browser-gateway-result';
import { fillDeviceSignInCodeOperation, type DeviceSignInFillDependencies } from './cli-device-sign-in-fill';
import { CLI_DEVICE_SIGN_IN_PROVIDERS } from './cli-device-sign-in-providers';
import { createCustodyFixture, EXPECTED_ACCOUNT, OWNER, PLACEHOLDER_CODE, startWithCode, type CustodyFixture } from './cli-device-sign-in.test-helpers';
import { classifyBrowserAction, withPageChallengeEvidence, TWO_FACTOR_CHALLENGE_REASON } from './browser-action-classifier';

vi.mock('../logging/logger', () => ({ getLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() }) }));

const github = CLI_DEVICE_SIGN_IN_PROVIDERS.github;

interface Page { url: string; account: string }
function fixtureDeps(page: Page) {
  const results: BrowserGatewayResultInput<unknown>[] = [];
  const typed: { selector: string; value: string; origin: string; pageOrigin?: string; portalPath?: string }[] = [];
  const deps = {
    result: vi.fn((input: BrowserGatewayResultInput<unknown>) => { results.push(input); return { decision: input.decision, outcome: input.outcome } as never; }),
    hasExistingTab: vi.fn(() => true),
    sharedTabCredentialFillAllowed: vi.fn(() => true),
    sharedTabSecureCredentialFillSupported: vi.fn(() => true),
    readTargetUrl: vi.fn(async () => page.url),
    readPageAccount: vi.fn(async () => page.account),
    driverType: vi.fn(async (_p: string, _t: string, selector: string, value: string, origin: string, _protection: string, _before: unknown, pageOrigin?: string, portalPath?: string) => {
      typed.push({ selector, value, origin, pageOrigin, portalPath });
    }),
    recordOneTimeCodeFill: vi.fn(),
  } satisfies DeviceSignInFillDependencies;
  return { deps, results, typed };
}

async function fill(custodyFixture: CustodyFixture, handle: string, deps: DeviceSignInFillDependencies) {
  return fillDeviceSignInCodeOperation(deps, {
    instanceId: OWNER.sessionId, profileId: 'browser-profile', targetId: 'tab-1',
    inputs: github.codeInputs, pageAccountExpression: github.pageAccountExpression,
    release: page => custodyFixture.custody.release(handle, OWNER, page),
  });
}

describe('fillDeviceSignInCodeOperation', () => {
  let custody: CustodyFixture;
  let handle: string;
  beforeEach(async () => {
    custody = createCustodyFixture();
    handle = (await startWithCode(custody)).handle;
  });

  it('types an agent-started code into the provider page, box by box, bound to that origin and path', async () => {
    const { deps, results, typed } = fixtureDeps({ url: 'https://github.com/login/device?skip=1#x', account: EXPECTED_ACCOUNT });
    expect(await fill(custody, handle, deps)).toBe(true);
    expect(typed.map(entry => entry.value).join('')).toBe('AAAA0000');
    expect(typed.map(entry => entry.selector)).toEqual([
      '#user-code-0', '#user-code-1', '#user-code-2', '#user-code-3',
      '#user-code-5', '#user-code-6', '#user-code-7', '#user-code-8',
    ]);
    expect(typed.every(entry => entry.origin === 'https://github.com' && entry.pageOrigin === 'https://github.com' && entry.portalPath === '/login/device')).toBe(true);
    expect(deps.driverType.mock.calls.every(call => call[5] === 'secret')).toBe(true);
    // The page's Continue click is then let through as the submit of a code Harness entered.
    expect(deps.recordOneTimeCodeFill).toHaveBeenCalledExactlyOnceWith({
      instanceId: OWNER.sessionId, profileId: 'browser-profile', targetId: 'tab-1', origin: 'https://github.com' });
    expect(results.at(-1)).toMatchObject({ decision: 'allowed', outcome: 'succeeded', toolName: 'browser.fill_device_login' });
  });

  it.each([
    ['another site', 'https://example.test/login/device', EXPECTED_ACCOUNT],
    ['a look-alike host', 'https://github.com.example.test/login/device', EXPECTED_ACCOUNT],
    ['another page on GitHub', 'https://github.com/login', EXPECTED_ACCOUNT],
    ['plain http', 'http://github.com/login/device', EXPECTED_ACCOUNT],
    ['the wrong account', 'https://github.com/login/device', 'someone-else'],
    ['a signed-out page', 'https://github.com/login/device', ''],
  ])('types nothing on %s', async (_name, url, account) => {
    const { deps, results, typed } = fixtureDeps({ url, account });
    expect(await fill(custody, handle, deps)).toBe(false);
    expect(typed).toEqual([]);
    expect(deps.recordOneTimeCodeFill).not.toHaveBeenCalled();
    expect(results.at(-1)).toMatchObject({ decision: 'denied', reason: 'device_code_not_released' });
    // The refusal did not spend the code.
    const right = fixtureDeps({ url: 'https://github.com/login/device', account: EXPECTED_ACCOUNT });
    expect(await fill(custody, handle, right.deps)).toBe(true);
  });

  it('spends the code: a second fill is refused', async () => {
    const first = fixtureDeps({ url: 'https://github.com/login/device', account: EXPECTED_ACCOUNT });
    expect(await fill(custody, handle, first.deps)).toBe(true);
    const second = fixtureDeps({ url: 'https://github.com/login/device', account: EXPECTED_ACCOUNT });
    expect(await fill(custody, handle, second.deps)).toBe(false);
    expect(second.typed).toEqual([]);
  });

  it.each([
    ['a tab that is not shared', (deps: DeviceSignInFillDependencies) => { (deps.hasExistingTab as ReturnType<typeof vi.fn>).mockReturnValue(false); }, 'device_sign_in_shared_tab_required'],
    ['shared-tab fills switched off', (deps: DeviceSignInFillDependencies) => { (deps.sharedTabCredentialFillAllowed as ReturnType<typeof vi.fn>).mockReturnValue(false); }, 'device_sign_in_shared_tab_fill_not_allowed'],
    ['an extension without the secure write', (deps: DeviceSignInFillDependencies) => { (deps.sharedTabSecureCredentialFillSupported as ReturnType<typeof vi.fn>).mockReturnValue(false); }, 'shared_tab_secure_credential_fill_unavailable'],
  ])('refuses %s before taking the code', async (_name, change, reason) => {
    const { deps, results, typed } = fixtureDeps({ url: 'https://github.com/login/device', account: EXPECTED_ACCOUNT });
    change(deps);
    expect(await fill(custody, handle, deps)).toBe(false);
    expect(typed).toEqual([]);
    expect(results.at(-1)).toMatchObject({ decision: 'denied', reason });
    expect(custody.custody.release(handle, OWNER, { origin: 'https://github.com', path: '/login/device', account: EXPECTED_ACCOUNT })).toBe(PLACEHOLDER_CODE);
  });

  it('records a failed write without entering the Continue click and never reports the code', async () => {
    const { deps, results } = fixtureDeps({ url: 'https://github.com/login/device', account: EXPECTED_ACCOUNT });
    deps.driverType.mockRejectedValueOnce(new Error(`write failed for ${PLACEHOLDER_CODE}`));
    expect(await fill(custody, handle, deps)).toBe(false);
    expect(deps.recordOneTimeCodeFill).not.toHaveBeenCalled();
    expect(results.at(-1)).toMatchObject({ decision: 'denied', outcome: 'failed', reason: 'device_code_fill_failed' });
  });

  it('keeps the code out of every audit result it writes', async () => {
    for (const page of [
      { url: 'https://github.com/login/device', account: EXPECTED_ACCOUNT },
      { url: 'https://github.com/login/device', account: 'someone-else' },
    ]) {
      const { deps, results } = fixtureDeps(page);
      await fill(custody, handle, deps);
      expect(JSON.stringify(results)).not.toContain('AAAA');
    }
    const failing = fixtureDeps({ url: 'https://github.com/login/device', account: EXPECTED_ACCOUNT });
    failing.deps.hasExistingTab.mockReturnValue(false);
    await fill(custody, handle, failing.deps);
    expect(JSON.stringify(failing.results)).not.toContain('AAAA');
  });
});

describe('a code the agent typed itself', () => {
  it('stays refused as a two-factor step on the device page', () => {
    // Harness's custody is the only path that enters a device code. Typing into the page's code box is still stopped.
    const element = classifyBrowserAction({ toolName: 'browser.type', actionHint: 'type the code into the one-time code box' });
    const evidence = { detected: false, passwordField: false, oneTimeCode: { targetIsCodeField: true, filled: false } };
    const result = withPageChallengeEvidence(element, evidence as never, 'browser.type');
    expect(result).toMatchObject({ hardStop: true, reason: TWO_FACTOR_CHALLENGE_REASON });
  });
});
