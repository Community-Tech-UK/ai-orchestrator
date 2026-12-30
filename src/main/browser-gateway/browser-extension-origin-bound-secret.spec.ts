// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
// The repository intentionally has no @types/jsdom; a sibling spec provides
// the ambient module declaration used by the test build.
// @ts-expect-error No local declaration file is installed for jsdom.
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { extractFunctionSource } from './browser-extension-function-source.testutil';
import { SAFE_CREDENTIAL_CODES } from './browser-credential-fill-targeting';

const background = readFileSync('resources/browser-extension/background.js', 'utf8');
const SECRET = 'TEST_ONLY_ORIGIN_BOUND_SECRET';
const AUTHORIZED_ORIGIN = 'https://www.instagram.com';
// runBrowserCommand's first step is the real Chrome-profile guard. These
// commands carry no target install, so it passes them through unchanged.
const PROFILE_GUARD_SOURCE = `
const WRONG_PROFILE_ERROR = 'browser_extension_wrong_profile';
let extensionInstanceId = null;
${extractFunctionSource(background, 'assertCommandForThisProfile')}
${extractFunctionSource(background, 'isWrongProfileRefusal')}
`;
const SECRET_OBSERVATION_PROTECTION_STUBS = `
let secretObservationProtectionEnabled = true;
let secretObservationProtectionLoaded = true;
async function loadSecretObservationProtection() { return secretObservationProtectionEnabled; }
function isSecretObservationProtectionEnabled() { return secretObservationProtectionEnabled !== false; }
async function applySecretObservationProtectionFromCommand() {}
async function applySecretObservationProtectionEnabled() {}
let secretWriteGeneration = null;
let secretRecoveryReceipts = [];
const secretReleaseReviews = new Map();
// Automatic release (browser-secret-auto-release.spec.ts covers it): inert here.
const SECRET_DEEP_READ_COMMANDS = new Set();
const secretAutoReleasedOrigins = new Set();
async function loadSecretAutoReleased() {}
function secretValuesKnown() { return false; }
async function releaseSecretProtectionIfClear() {}
// Masked reads (browser-secret-masked-reads.spec.ts covers them): inert here.
const SECRET_MASKED_READ_COMMANDS = new Set();
const maskedSecretReads = new WeakMap();
async function maskableSecretOrigins() { return null; }
async function maskedSecretReadResult(result) { return result; }
async function withheldIfSecretReturned() { return null; }
// Pinned reads (browser-extension-pinned-console-read.spec.ts covers them): inert here.
async function assertPinnedReadBeforeDispatch() {}
function isPinnedRead() { return false; }
function isPinnedReadRefusal() { return false; }
async function pinnedDocumentId() { return undefined; }
async function assertPinnedReadStillOnPage() {}
async function commandSecretTaintOrigin(command) { return targetSecretTaintOrigin(command); }
`;

interface ScriptInjection {
  target: { tabId: number; allFrames?: boolean; frameIds?: number[] };
  func: { name?: string };
  args?: unknown[];
}

function buildOriginBoundTypeHarness(options: {
  tabUrls?: string[];
  frameOrigins?: Array<{ frameId: number; origin: string }>;
  /** Per-frame answer for the secret-free `find` probe used to classify a miss. */
  findResults?: Array<{ frameId: number; found: boolean }>;
  /** Per-frame answer for the secret-bearing `type` injection. */
  typeResults?: Array<{ frameId: number; found: boolean }>;
  secretWriteError?: string;
  taintError?: string;
}) {
  const urls = options.tabUrls ?? [`${AUTHORIZED_ORIGIN}/accounts/emailsignup/`];
  let tabRead = 0;
  const chrome = {
    tabs: {
      get: vi.fn(async () => ({
        id: 42,
        windowId: 7,
        url: urls[Math.min(tabRead++, urls.length - 1)],
      })),
    },
    scripting: {
      executeScript: vi.fn(async (input: ScriptInjection) => {
        if (input.func.name === 'credentialFrameOriginProbe') {
          return (options.frameOrigins ?? [{ frameId: 0, origin: AUTHORIZED_ORIGIN }])
            .map(({ frameId, origin }) => ({ frameId, result: { origin } }));
        }
        if (options.secretWriteError) {
          throw new Error(options.secretWriteError);
        }
        if (input.args?.[0] === 'find' && options.findResults) {
          return options.findResults.map(({ frameId, found }) => ({
            frameId,
            result: found ? { __found: true } : { __found: false },
          }));
        }
        if (input.args?.[0] === 'type' && options.typeResults) {
          return options.typeResults.map(({ frameId, found }) => ({
            frameId,
            result: found
              ? { __found: true, valueApplied: true }
              : { __found: false },
          }));
        }
        return (input.target.frameIds ?? []).map((frameId) => ({
          frameId,
          result: frameId === 0
            ? { __found: false }
            : { __found: true, valueApplied: true, tagName: 'INPUT' },
        }));
      }),
    },
  };
  const startControlledTab = vi.fn(async () => 'control-token');
  const stopControlledTab = vi.fn(async () => undefined);
  const reportTab = vi.fn(async () => undefined);
  const markSecretTaint = vi.fn(async () => {
    if (options.taintError) throw new Error(options.taintError);
  });
  // Automatic release's value check: covered in browser-secret-auto-release.spec.ts.
  const rememberSecretValueCheck = vi.fn(async () => undefined);
  const build = new Function(
    'chrome',
    'assertGatewayEnabled',
    'requireTargetTabId',
    'startControlledTab',
    'stopControlledTab',
    'reportTab',
    'markSecretTaint',
    'rememberSecretValueCheck',
    `${extractFunctionSource(background, 'normalizeCredentialOrigin')}
${extractFunctionSource(background, 'credentialFrameOriginProbe')}
${extractFunctionSource(background, 'mergeFrameResults')}
${extractFunctionSource(background, 'pageBridgeScript')}
${extractFunctionSource(background, 'safeCredentialRefusal')}
${extractFunctionSource(background, 'credentialTypeMergeFailure')}
${extractFunctionSource(background, 'runOriginBoundType')}
return runOriginBoundType;`,
  );
  const runOriginBoundType = build(
    chrome,
    () => undefined,
    (command: { target?: { tabId?: number } }) => command.target?.tabId ?? 0,
    startControlledTab,
    stopControlledTab,
    reportTab,
    markSecretTaint,
    rememberSecretValueCheck,
  ) as (
    command: { target: { tabId: number } },
    selector: string,
    value: string,
    expectedOrigin: string,
    credentialProtection?: string,
    expectedPageOrigin?: string,
    expectedPortalPath?: string,
  ) => Promise<unknown>;
  return { chrome, markSecretTaint, rememberSecretValueCheck, runOriginBoundType };
}

describe('extension origin-bound secret typing', () => {
  it('keeps secret taint across navigation and clears it only when the tab closes', () => {
    const onUpdated = background.slice(
      background.indexOf('chrome.tabs.onUpdated.addListener'),
      background.indexOf('chrome.tabs.onRemoved.addListener'),
    );
    expect(onUpdated).not.toContain('clearSecretTaint');
    expect(background).toContain("chrome.tabs.onRemoved.addListener((tabId) => {");
  });

  it('blocks model-facing observations when persisted secret taint exists', async () => {
    const chrome = {
      storage: {
        local: {
          get: vi.fn(async () => ({
            browserGatewaySecretTaints: { '42': AUTHORIZED_ORIGIN },
          })),
        },
      },
    };
    const build = new Function(
      'chrome',
      'SECRET_TAINT_STORAGE_KEY',
      'SECRET_OBSERVATION_COMMANDS',
      'secretTaintedTabs',
      'secretTaintsLoaded',
      'secretTaintLoadPromise',
      'requireTargetTabId',
      'secretTaintOriginForTabId',
      `const secretObservationGuardErrors = new WeakSet();
const dialogErrorMessages = new WeakMap();
${SECRET_OBSERVATION_PROTECTION_STUBS}
${extractFunctionSource(background, 'loadSecretTaints')}
${extractFunctionSource(background, 'assertSecretObservationAllowed')}
return assertSecretObservationAllowed;`,
    );
    const assertSecretObservationAllowed = build(
      chrome,
      'browserGatewaySecretTaints',
      new Set(['snapshot', 'query_elements', 'evaluate', 'screenshot']),
      new Map(),
      false,
      null,
      (command: { target?: { tabId?: number } }) => command.target?.tabId ?? 0,
      async (tabId: number) => tabId === 42 ? AUTHORIZED_ORIGIN : null,
    );

    await expect(assertSecretObservationAllowed({
      command: 'query_elements',
      target: { tabId: 42 },
    })).rejects.toThrow('browser_secret_observation_blocked_for_tainted_origin');
    await expect(assertSecretObservationAllowed({
      command: 'evaluate',
      target: { tabId: 42 },
    })).rejects.toThrow('browser_secret_observation_blocked_for_tainted_origin');
    await expect(assertSecretObservationAllowed({
      command: 'navigate',
      target: { tabId: 42 },
    })).resolves.toBeUndefined();
  });

  it('checks the observation guard before dispatching a browser command', async () => {
    const build = new Function(
      'assertGatewayEnabled',
      'assertSecretObservationAllowed',
      `${SECRET_OBSERVATION_PROTECTION_STUBS}
${extractFunctionSource(background, 'executeBrowserCommand')}
return executeBrowserCommand;`,
    );
    const executeBrowserCommand = build(
      () => undefined,
      async () => { throw new Error('browser_secret_observation_blocked_for_tainted_origin'); },
    );

    await expect(executeBrowserCommand({
      command: 'screenshot',
      target: { tabId: 42 },
    })).rejects.toThrow('browser_secret_observation_blocked_for_tainted_origin');
  });

  it('suppresses autonomous tab text and screenshots while secret taint is active', async () => {
    const capturePageText = vi.fn(async () => ({ title: 'Page', text: SECRET }));
    const captureTabScreenshot = vi.fn(async () => SECRET);
    const build = new Function(
      'isWebTab',
      'secretTaintOriginForTab',
      'capturePageText',
      'captureTabScreenshot',
      'runWithSecretObservationBoundary',
      'httpAuthChallenges',
      `${extractFunctionSource(background, 'pendingHttpAuthChallenge')}
${extractFunctionSource(background, 'confirmedHttpAuthChallenge')}
${extractFunctionSource(background, 'httpAuthChallengeMayCarrySecret')}
${extractFunctionSource(background, 'buildTabPayload')}
${extractFunctionSource(background, 'buildTabPayloadLocked')}
return buildTabPayload;`,
    );
    const buildTabPayload = build(
      () => true,
      async (tab: { id: number }) => tab.id === 42 ? AUTHORIZED_ORIGIN : null,
      capturePageText,
      captureTabScreenshot,
      (operation: () => Promise<unknown>) => operation(),
      new Map(),
    );

    const result = await buildTabPayload(
      {
        id: 42,
        windowId: 7,
        url: `${AUTHORIZED_ORIGIN}/?mirrored=${encodeURIComponent(SECRET)}`,
        title: `Mirrored ${SECRET}`,
      },
      { includeText: true, includeScreenshot: true },
    );

    expect(result).toMatchObject({
      url: `${AUTHORIZED_ORIGIN}/`,
      title: 'Secret-filled tab',
      text: '',
      textUnavailableReason: 'browser_secret_observation_blocked_for_tainted_origin',
    });
    expect(result).not.toHaveProperty('screenshotBase64');
    expect(capturePageText).not.toHaveBeenCalled();
    expect(captureTabScreenshot).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('keeps the origin and opener lineage tainted after the filled tab closes', async () => {
    const secretTaintedTabs = new Map([['42', AUTHORIZED_ORIGIN]]);
    const secretTaintedOrigins = new Set([AUTHORIZED_ORIGIN]);
    const storageSet = vi.fn(async () => undefined);
    const chrome = {
      scripting: {
        executeScript: vi.fn(async (input: ScriptInjection) =>
          input.target.tabId === 45
            ? [{ frameId: 7, result: { origin: AUTHORIZED_ORIGIN } }]
            : [{ frameId: 0, result: { origin: 'https://unrelated.example' } }]),
      },
      storage: { local: { set: storageSet } },
    };
    const capturePageText = vi.fn(async () => ({ title: SECRET, text: SECRET }));
    const captureTabScreenshot = vi.fn(async () => SECRET);
    const build = new Function(
      'chrome',
      'SECRET_TAINT_STORAGE_KEY',
      'secretTaintedTabs',
      'secretTaintedOrigins',
      'loadSecretTaints',
      'isWebTab',
      'capturePageText',
      'captureTabScreenshot',
      'runWithSecretObservationBoundary',
      'httpAuthChallenges',
      `let secretRecoveryRequest = null;
${SECRET_OBSERVATION_PROTECTION_STUBS}
${extractFunctionSource(background, 'persistSecretTaints')}
${extractFunctionSource(background, 'secretTaintStorageValue')}
${extractFunctionSource(background, 'clearSecretTaint')}
${extractFunctionSource(background, 'browserTabOrigin')}
${extractFunctionSource(background, 'credentialFrameOriginProbe')}
${extractFunctionSource(background, 'taintedFrameOriginForTabId')}
${extractFunctionSource(background, 'taintedFrameOriginsForTabId')}
${extractFunctionSource(background, 'knownSecretTaintOrigin')}
${extractFunctionSource(background, 'secretTaintOriginForTab')}
${extractFunctionSource(background, 'pendingHttpAuthChallenge')}
${extractFunctionSource(background, 'confirmedHttpAuthChallenge')}
${extractFunctionSource(background, 'httpAuthChallengeMayCarrySecret')}
${extractFunctionSource(background, 'buildTabPayload')}
${extractFunctionSource(background, 'buildTabPayloadLocked')}
return { clearSecretTaint, buildTabPayload };`,
    );
    const harness = build(
      chrome,
      'browserGatewaySecretTaints',
      secretTaintedTabs,
      secretTaintedOrigins,
      async () => undefined,
      () => true,
      capturePageText,
      captureTabScreenshot,
      (operation: () => Promise<unknown>) => operation(),
      new Map(),
    );

    await harness.clearSecretTaint(42);
    const sameOriginSibling = await harness.buildTabPayload({
      id: 43,
      windowId: 7,
      url: `${AUTHORIZED_ORIGIN}/?mirrored=${encodeURIComponent(SECRET)}`,
      title: SECRET,
    }, { includeText: true, includeScreenshot: true });
    const openerDescendant = await harness.buildTabPayload({
      id: 44,
      openerTabId: 43,
      windowId: 7,
      url: `https://unrelated.example/?mirrored=${encodeURIComponent(SECRET)}`,
      title: SECRET,
    }, { includeText: true, includeScreenshot: true });
    const iframeCarrier = await harness.buildTabPayload({
      id: 45,
      windowId: 7,
      url: `https://unrelated.example/carrier?mirrored=${encodeURIComponent(SECRET)}`,
      title: SECRET,
    }, { includeText: true, includeScreenshot: true });

    expect(secretTaintedOrigins.has(AUTHORIZED_ORIGIN)).toBe(true);
    expect(storageSet).toHaveBeenCalledWith({
      browserGatewaySecretTaints: {
        version: 2,
        origins: [AUTHORIZED_ORIGIN],
        tabs: {},
      },
    });
    for (const payload of [sameOriginSibling, openerDescendant, iframeCarrier]) {
      expect(payload).toMatchObject({
        url: `${AUTHORIZED_ORIGIN}/`,
        title: 'Secret-filled tab',
        text: '',
        textUnavailableReason: 'browser_secret_observation_blocked_for_tainted_origin',
      });
      expect(payload).not.toHaveProperty('screenshotBase64');
      expect(JSON.stringify(payload)).not.toContain(SECRET);
    }
    expect(secretTaintedTabs.get('43')).toBe(AUTHORIZED_ORIGIN);
    expect(secretTaintedTabs.get('44')).toBe(AUTHORIZED_ORIGIN);
    expect(secretTaintedTabs.get('45')).toBe(AUTHORIZED_ORIGIN);
    expect(capturePageText).not.toHaveBeenCalled();
    expect(captureTabScreenshot).not.toHaveBeenCalled();
  });

  it('taints every current same-origin tab before the secret-bearing injection', async () => {
    const secretTaintedTabs = new Map();
    const secretTaintedOrigins = new Set();
    const storageSet = vi.fn(async () => undefined);
    const chrome = {
      tabs: {
        query: vi.fn(async () => [
          { id: 42, url: `${AUTHORIZED_ORIGIN}/accounts/emailsignup/` },
          { id: 43, url: `${AUTHORIZED_ORIGIN}/messages/` },
          { id: 50, url: 'https://unrelated.example/with-instagram-frame' },
          { id: 99, url: 'https://unrelated.example/' },
        ]),
      },
      scripting: {
        executeScript: vi.fn(async (input: ScriptInjection) =>
          input.target.tabId === 50
            ? [
                { frameId: 0, result: { origin: 'https://unrelated.example' } },
                { frameId: 7, result: { origin: AUTHORIZED_ORIGIN } },
              ]
            : [{ frameId: 0, result: { origin: new URL(
                input.target.tabId === 99
                  ? 'https://unrelated.example/'
                  : `${AUTHORIZED_ORIGIN}/`,
              ).origin } }]),
      },
      storage: { local: { set: storageSet } },
    };
    const build = new Function(
      'chrome',
      'SECRET_TAINT_STORAGE_KEY',
      'secretTaintedTabs',
      'secretTaintedOrigins',
      'loadSecretTaints',
      'runWithSecretObservationBoundary',
      `let secretRecoveryRequest = null;
${SECRET_OBSERVATION_PROTECTION_STUBS}
${extractFunctionSource(background, 'persistSecretTaints')}
${extractFunctionSource(background, 'secretTaintStorageValue')}
${extractFunctionSource(background, 'browserTabOrigin')}
${extractFunctionSource(background, 'credentialFrameOriginProbe')}
${extractFunctionSource(background, 'taintedFrameOriginForTabId')}
${extractFunctionSource(background, 'taintedFrameOriginsForTabId')}
${extractFunctionSource(background, 'markSecretTaint')}
${extractFunctionSource(background, 'markSecretTaintLocked')}
return markSecretTaint;`,
    );
    const markSecretTaint = build(
      chrome,
      'browserGatewaySecretTaints',
      secretTaintedTabs,
      secretTaintedOrigins,
      async () => undefined,
      (operation: () => Promise<unknown>) => operation(),
    );

    await markSecretTaint(42, AUTHORIZED_ORIGIN);

    expect(Object.fromEntries(secretTaintedTabs)).toEqual({
      '42': AUTHORIZED_ORIGIN,
      '43': AUTHORIZED_ORIGIN,
      '50': AUTHORIZED_ORIGIN,
    });
    expect(secretTaintedOrigins).toEqual(new Set([AUTHORIZED_ORIGIN]));
    expect(storageSet).toHaveBeenCalledWith({
      browserGatewaySecretTaints: {
        version: 2,
        origins: [AUTHORIZED_ORIGIN],
        tabs: {
          '42': AUTHORIZED_ORIGIN,
          '43': AUTHORIZED_ORIGIN,
          '50': AUTHORIZED_ORIGIN,
        },
        // Each secret write records a new random generation (Harness recovery binds to it).
        writeGeneration: expect.stringMatching(/^[A-Za-z0-9_-]{8,128}$/),
      },
    });
  });

  it('sanitizes an origin-bound failure at the native command-result boundary', async () => {
    const postNativeMessage = vi.fn();
    const build = new Function(
      'assertGatewayEnabled',
      'runCommandWithWatchdog',
      'isTabPayload',
      'broadcastNativeMessage',
      'postNativeMessage',
      'clearPollInFlight',
      'persistBridgeStatus',
      'scheduleNextPoll',
      'POLL_TIMEOUT_MS',
      'targetSecretTaintOrigin',
      `const secretObservationGuardErrors = new WeakSet();
const dialogErrorMessages = new WeakMap();
${SECRET_OBSERVATION_PROTECTION_STUBS}
${extractFunctionSource(background, 'browserCommandErrorMessage')}
${PROFILE_GUARD_SOURCE}
${extractFunctionSource(background, 'runBrowserCommand')}
return runBrowserCommand;`,
    );
    const runBrowserCommand = build(
      () => undefined,
      async () => { throw new Error(`page rejected ${SECRET}`); },
      () => false,
      () => undefined,
      postNativeMessage,
      () => undefined,
      () => undefined,
      () => undefined,
      1_000,
      async () => null,
    );
    const command = {
      id: 'credential-command',
      command: 'type',
      payload: {
        selector: '#password',
        value: SECRET,
        credentialOrigin: AUTHORIZED_ORIGIN,
      },
    };

    await runBrowserCommand(command, {});

    const serialized = JSON.stringify(postNativeMessage.mock.calls);
    expect(postNativeMessage).toHaveBeenCalledWith({}, {
      type: 'command_result',
      commandId: 'credential-command',
      ok: false,
      error: 'credential_write_failed_or_may_have_applied_DO_NOT_retry_without_verifying_page_state',
    });
    expect(serialized).not.toContain(SECRET);
  });

  it.each([
    ['click', { selector: '#continue' }],
    ['click', { uid: 'uid-continue' }],
    ['type', { selector: '#username', value: 'public-value' }],
    ['type', { uid: 'uid-username', value: 'public-value' }],
    ['select', { selector: '#country', value: 'GB' }],
    ['select', { uid: 'uid-country', value: 'GB' }],
    ['fill_form', { fields: [{ selector: '#username', value: 'public-value' }] }],
    ['upload_file', { selector: '#upload', filePath: '/safe/upload.txt' }],
  ])('sanitizes a later %s result while the target tab is tainted', async (commandName, payload) => {
    const dom = new JSDOM(
      '<!doctype html><input id="password" type="password"><button id="continue">Continue</button>',
      { url: `${AUTHORIZED_ORIGIN}/accounts/emailsignup/` },
    );
    dom.window.Element.prototype.scrollIntoView = () => undefined;
    const buildPageBridge = new Function(
      'window',
      'document',
      'location',
      'HTMLInputElement',
      'HTMLTextAreaElement',
      'HTMLSelectElement',
      'InputEvent',
      'Event',
      `${extractFunctionSource(background, 'pageBridgeScript')}; return pageBridgeScript;`,
    );
    const pageBridgeScript = buildPageBridge(
      dom.window,
      dom.window.document,
      dom.window.location,
      dom.window.HTMLInputElement,
      dom.window.HTMLTextAreaElement,
      dom.window.HTMLSelectElement,
      dom.window.InputEvent,
      dom.window.Event,
    );
    const password = dom.window.document.querySelector('#password') as HTMLInputElement;
    const button = dom.window.document.querySelector('#continue') as HTMLButtonElement;
    password.addEventListener('input', () => {
      button.textContent = password.value;
      button.value = password.value;
    });
    pageBridgeScript(
      'type',
      ['#password', SECRET],
      AUTHORIZED_ORIGIN,
      'password',
    );
    const pageControlledResult = pageBridgeScript('click', ['#continue']);
    expect(JSON.stringify(pageControlledResult)).toContain(SECRET);

    const postNativeMessage = vi.fn();
    const buildCommandRunner = new Function(
      'assertGatewayEnabled',
      'runCommandWithWatchdog',
      'isTabPayload',
      'broadcastNativeMessage',
      'postNativeMessage',
      'clearPollInFlight',
      'persistBridgeStatus',
      'scheduleNextPoll',
      'targetSecretTaintOrigin',
      `const secretObservationGuardErrors = new WeakSet();
const dialogErrorMessages = new WeakMap();
${SECRET_OBSERVATION_PROTECTION_STUBS}
${extractFunctionSource(background, 'browserCommandErrorMessage')}
${PROFILE_GUARD_SOURCE}
${extractFunctionSource(background, 'runBrowserCommand')}
return runBrowserCommand;`,
    );
    const runBrowserCommand = buildCommandRunner(
      () => undefined,
      async () => pageControlledResult,
      () => false,
      () => undefined,
      postNativeMessage,
      () => undefined,
      () => undefined,
      () => undefined,
      async () => AUTHORIZED_ORIGIN,
    );

    await runBrowserCommand({
      id: `later-${commandName}`,
      command: commandName,
      target: { tabId: 42 },
      payload,
    }, {});

    expect(postNativeMessage).toHaveBeenCalledWith({}, {
      type: 'command_result',
      commandId: `later-${commandName}`,
      ok: true,
      result: {
        completed: true,
        observationBlocked: 'browser_secret_observation_blocked_for_tainted_origin',
      },
    });
    expect(JSON.stringify(postNativeMessage.mock.calls)).not.toContain(SECRET);
  });

  it('sanitizes every later tainted-tab failure as ambiguous and non-retryable', async () => {
    const postNativeMessage = vi.fn();
    const build = new Function(
      'assertGatewayEnabled',
      'runCommandWithWatchdog',
      'isTabPayload',
      'broadcastNativeMessage',
      'postNativeMessage',
      'clearPollInFlight',
      'persistBridgeStatus',
      'scheduleNextPoll',
      'targetSecretTaintOrigin',
      `const secretObservationGuardErrors = new WeakSet();
const dialogErrorMessages = new WeakMap();
${SECRET_OBSERVATION_PROTECTION_STUBS}
${extractFunctionSource(background, 'browserCommandErrorMessage')}
${PROFILE_GUARD_SOURCE}
${extractFunctionSource(background, 'runBrowserCommand')}
return runBrowserCommand;`,
    );
    const runBrowserCommand = build(
      () => undefined,
      async () => { throw new Error(`page-derived failure ${SECRET}`); },
      () => false,
      () => undefined,
      postNativeMessage,
      () => undefined,
      () => undefined,
      () => undefined,
      async () => AUTHORIZED_ORIGIN,
    );

    await runBrowserCommand({
      id: 'later-failure',
      command: 'click',
      target: { tabId: 42 },
      payload: { selector: '#continue' },
    }, {});

    expect(postNativeMessage).toHaveBeenCalledWith({}, {
      type: 'command_result',
      commandId: 'later-failure',
      ok: false,
      error: 'secret_tainted_command_failed_or_may_have_applied_DO_NOT_retry_without_user_verification',
    });
    expect(JSON.stringify(postNativeMessage.mock.calls)).not.toContain(SECRET);
  });

  it('keeps an in-flight tainted result secret-free when the tab closes during the command', async () => {
    let tabClosed = false;
    const postNativeMessage = vi.fn();
    const build = new Function(
      'assertGatewayEnabled',
      'runCommandWithWatchdog',
      'isTabPayload',
      'broadcastNativeMessage',
      'postNativeMessage',
      'clearPollInFlight',
      'persistBridgeStatus',
      'scheduleNextPoll',
      'targetSecretTaintOrigin',
      `const secretObservationGuardErrors = new WeakSet();
const dialogErrorMessages = new WeakMap();
${SECRET_OBSERVATION_PROTECTION_STUBS}
${extractFunctionSource(background, 'browserCommandErrorMessage')}
${PROFILE_GUARD_SOURCE}
${extractFunctionSource(background, 'runBrowserCommand')}
return runBrowserCommand;`,
    );
    const runBrowserCommand = build(
      () => undefined,
      async () => {
        tabClosed = true;
        return { text: SECRET, value: SECRET };
      },
      () => false,
      () => undefined,
      postNativeMessage,
      () => undefined,
      () => undefined,
      () => undefined,
      async () => tabClosed ? null : AUTHORIZED_ORIGIN,
    );

    await runBrowserCommand({
      id: 'closing-tab-command',
      command: 'click',
      target: { tabId: 42 },
      payload: { selector: '#close' },
    }, {});

    expect(postNativeMessage).toHaveBeenCalledWith({}, {
      type: 'command_result',
      commandId: 'closing-tab-command',
      ok: true,
      result: {
        completed: true,
        observationBlocked: 'browser_secret_observation_blocked_for_tainted_origin',
      },
    });
    expect(JSON.stringify(postNativeMessage.mock.calls)).not.toContain(SECRET);
  });

  it('preclassifies the first sensitive credential write before taint storage can be cleared', async () => {
    const postNativeMessage = vi.fn();
    const build = new Function(
      'assertGatewayEnabled',
      'runCommandWithWatchdog',
      'isTabPayload',
      'broadcastNativeMessage',
      'postNativeMessage',
      'clearPollInFlight',
      'persistBridgeStatus',
      'scheduleNextPoll',
      'targetSecretTaintOrigin',
      `const secretObservationGuardErrors = new WeakSet();
const dialogErrorMessages = new WeakMap();
${SECRET_OBSERVATION_PROTECTION_STUBS}
${extractFunctionSource(background, 'browserCommandErrorMessage')}
${PROFILE_GUARD_SOURCE}
${extractFunctionSource(background, 'runBrowserCommand')}
return runBrowserCommand;`,
    );
    const runBrowserCommand = build(
      () => undefined,
      async () => ({ tagName: SECRET, valueApplied: true }),
      () => false,
      () => undefined,
      postNativeMessage,
      () => undefined,
      () => undefined,
      () => undefined,
      async () => null,
    );

    await runBrowserCommand({
      id: 'first-sensitive-write',
      command: 'type',
      target: { tabId: 42 },
      payload: {
        selector: '#password',
        value: SECRET,
        credentialOrigin: AUTHORIZED_ORIGIN,
        credentialProtection: 'password',
      },
    }, {});

    expect(postNativeMessage).toHaveBeenCalledWith({}, {
      type: 'command_result',
      commandId: 'first-sensitive-write',
      ok: true,
      result: {
        completed: true,
        observationBlocked: 'browser_secret_observation_blocked_for_tainted_origin',
      },
    });
    expect(JSON.stringify(postNativeMessage.mock.calls)).not.toContain(SECRET);
  });

  it('still returns the write sentinel when observation protection is off', async () => {
    const postNativeMessage = vi.fn();
    const build = new Function(
      'assertGatewayEnabled',
      'runCommandWithWatchdog',
      'isTabPayload',
      'broadcastNativeMessage',
      'postNativeMessage',
      'clearPollInFlight',
      'persistBridgeStatus',
      'scheduleNextPoll',
      'targetSecretTaintOrigin',
      `const secretObservationGuardErrors = new WeakSet();
const dialogErrorMessages = new WeakMap();
${SECRET_OBSERVATION_PROTECTION_STUBS.replace('= true;', '= false;')}
${extractFunctionSource(background, 'browserCommandErrorMessage')}
${PROFILE_GUARD_SOURCE}
${extractFunctionSource(background, 'runBrowserCommand')}
return runBrowserCommand;`,
    );
    const runBrowserCommand = build(
      () => undefined,
      async () => ({ tagName: SECRET, valueAfter: SECRET, valueApplied: true }),
      () => false,
      () => undefined,
      postNativeMessage,
      () => undefined,
      () => undefined,
      () => undefined,
      async () => null,
    );

    await runBrowserCommand({
      id: 'unprotected-sensitive-write',
      command: 'type',
      target: { tabId: 42 },
      payload: {
        selector: '#password',
        value: SECRET,
        credentialOrigin: AUTHORIZED_ORIGIN,
        credentialProtection: 'password',
      },
    }, {});

    expect(postNativeMessage).toHaveBeenCalledWith({}, {
      type: 'command_result',
      commandId: 'unprotected-sensitive-write',
      ok: true,
      result: {
        completed: true,
        observationBlocked: 'browser_secret_observation_blocked_for_tainted_origin',
      },
    });
    expect(JSON.stringify(postNativeMessage.mock.calls)).not.toContain(SECRET);
  });

  it('routes the internal credential payload through the origin-bound writer', async () => {
    const runOriginBoundType = vi.fn(async () => ({ valueApplied: true }));
    const runInTargetTab = vi.fn();
    const typeByUid = vi.fn();
    const build = new Function(
      'assertGatewayEnabled',
      'assertSecretObservationAllowed',
      'optionalUidValue',
      'requirePayloadString',
      'requireTargetTabId',
      'runOriginBoundType',
      'runInTargetTab',
      'typeByUid',
      `${SECRET_OBSERVATION_PROTECTION_STUBS}
${extractFunctionSource(background, 'executeBrowserCommand')}; return executeBrowserCommand;`,
    );
    const executeBrowserCommand = build(
      () => undefined,
      async () => undefined,
      () => null,
      (command: { payload?: Record<string, unknown> }, key: string) => command.payload?.[key],
      () => 42,
      runOriginBoundType,
      runInTargetTab,
      typeByUid,
    );
    const command = {
      command: 'type',
      target: { tabId: 42 },
      payload: {
        selector: '#password',
        value: SECRET,
        credentialOrigin: AUTHORIZED_ORIGIN,
      },
    };

    await executeBrowserCommand(command);

    expect(runOriginBoundType).toHaveBeenCalledWith(
      command,
      '#password',
      SECRET,
      AUTHORIZED_ORIGIN,
      undefined,
      undefined,
      undefined,
    );
    expect(runInTargetTab).not.toHaveBeenCalled();
    expect(typeByUid).not.toHaveBeenCalled();
  });

  it('never sends the secret to a cross-origin frame', async () => {
    const { chrome, markSecretTaint, runOriginBoundType } = buildOriginBoundTypeHarness({
      frameOrigins: [
        { frameId: 0, origin: AUTHORIZED_ORIGIN },
        { frameId: 7, origin: 'https://unrelated.example' },
        { frameId: 9, origin: AUTHORIZED_ORIGIN },
      ],
    });

    await expect(runOriginBoundType(
      { target: { tabId: 42 } },
      '#password',
      SECRET,
      AUTHORIZED_ORIGIN,
    )).resolves.toMatchObject({ valueApplied: true });

    const calls = chrome.scripting.executeScript.mock.calls
      .map(([input]) => input as ScriptInjection);
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls[0])).not.toContain(SECRET);
    expect(calls[0]?.target).toEqual({ tabId: 42, allFrames: true });
    expect(calls[1]?.target).toEqual({ tabId: 42, frameIds: [0, 9] });
    expect(calls[1]?.target.frameIds).not.toContain(7);
    expect(calls[1]?.args).toEqual([
      'type',
      ['#password', SECRET],
      AUTHORIZED_ORIGIN,
      'secret',
    ]);
    expect(markSecretTaint).toHaveBeenCalledWith(42, AUTHORIZED_ORIGIN);
  });

  it('does not dispatch a secret-bearing script when the top-level tab navigates after probing', async () => {
    const { chrome, runOriginBoundType } = buildOriginBoundTypeHarness({
      tabUrls: [
        `${AUTHORIZED_ORIGIN}/accounts/emailsignup/`,
        'https://unrelated.example/phishing',
      ],
      frameOrigins: [{ frameId: 0, origin: AUTHORIZED_ORIGIN }],
    });

    await expect(runOriginBoundType(
      { target: { tabId: 42 } },
      '#password',
      SECRET,
      AUTHORIZED_ORIGIN,
    )).rejects.toThrow(/credential_origin_changed_before_write/);

    const serializedCalls = chrome.scripting.executeScript.mock.calls.map(([input]) =>
      JSON.stringify(input));
    expect(serializedCalls).toHaveLength(1);
    expect(serializedCalls.join('\n')).not.toContain(SECRET);
  });

  describe('required portal path (buyers that share one origin)', () => {
    const PORTAL_PAGE = `${AUTHORIZED_ORIGIN}/cpcatapult/home`;
    const OTHER_PORTAL_PAGE = `${AUTHORIZED_ORIGIN}/publicagroup/home`;

    it('writes when the live path stays inside the portal', async () => {
      const { chrome, runOriginBoundType } = buildOriginBoundTypeHarness({
        tabUrls: [PORTAL_PAGE, `${AUTHORIZED_ORIGIN}/cpcatapult/tenders`],
        typeResults: [{ frameId: 0, found: true }],
      });

      await runOriginBoundType(
        { target: { tabId: 42 } }, '#password', SECRET, AUTHORIZED_ORIGIN,
        'password', AUTHORIZED_ORIGIN, '/cpcatapult',
      );

      expect(chrome.scripting.executeScript).toHaveBeenCalledTimes(2);
    });

    it('refuses before the origin probe when the tab is already in the other portal', async () => {
      const { chrome, runOriginBoundType } = buildOriginBoundTypeHarness({ tabUrls: [OTHER_PORTAL_PAGE] });

      await expect(runOriginBoundType(
        { target: { tabId: 42 } }, '#password', SECRET, AUTHORIZED_ORIGIN,
        'password', AUTHORIZED_ORIGIN, '/cpcatapult',
      )).rejects.toThrow('credential_origin_changed_before_write');

      expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
    });

    it('sends no secret when a same-origin redirect lands after the probe', async () => {
      const { chrome, markSecretTaint, runOriginBoundType } = buildOriginBoundTypeHarness({
        tabUrls: [PORTAL_PAGE, OTHER_PORTAL_PAGE],
      });

      await expect(runOriginBoundType(
        { target: { tabId: 42 } }, '#password', SECRET, AUTHORIZED_ORIGIN,
        'password', AUTHORIZED_ORIGIN, '/cpcatapult',
      )).rejects.toThrow('credential_origin_changed_before_write');

      const serializedCalls = chrome.scripting.executeScript.mock.calls.map(([input]) => JSON.stringify(input));
      expect(serializedCalls).toHaveLength(1);
      expect(serializedCalls.join('\n')).not.toContain(SECRET);
      expect(markSecretTaint).not.toHaveBeenCalled();
    });

    it('does not treat a longer sibling path as inside the portal', async () => {
      const { runOriginBoundType } = buildOriginBoundTypeHarness({
        tabUrls: [`${AUTHORIZED_ORIGIN}/cpcatapult-other/home`],
      });

      await expect(runOriginBoundType(
        { target: { tabId: 42 } }, '#password', SECRET, AUTHORIZED_ORIGIN,
        'password', AUTHORIZED_ORIGIN, '/cpcatapult',
      )).rejects.toThrow('credential_origin_changed_before_write');
    });

    it('rejects a malformed portal path before touching the tab', async () => {
      const { chrome, runOriginBoundType } = buildOriginBoundTypeHarness({ tabUrls: [PORTAL_PAGE] });

      await expect(runOriginBoundType(
        { target: { tabId: 42 } }, '#password', SECRET, AUTHORIZED_ORIGIN,
        'password', AUTHORIZED_ORIGIN, '//evil.example/x',
      )).rejects.toThrow('invalid_credential_portal_path');

      expect(chrome.tabs.get).not.toHaveBeenCalled();
    });
  });

  it('remembers how to recognise the value before protecting the tab and writing it', async () => {
    const { chrome, markSecretTaint, rememberSecretValueCheck, runOriginBoundType } = buildOriginBoundTypeHarness({
      frameOrigins: [{ frameId: 0, origin: AUTHORIZED_ORIGIN }],
    });
    await runOriginBoundType({ target: { tabId: 42 } }, '#password', SECRET, AUTHORIZED_ORIGIN, 'password').catch(() => undefined);
    expect(rememberSecretValueCheck).toHaveBeenCalledWith(AUTHORIZED_ORIGIN, SECRET);
    const write = chrome.scripting.executeScript.mock.invocationCallOrder
      .find((_order, index) => chrome.scripting.executeScript.mock.calls[index]?.[0].func.name === 'pageBridgeScript');
    expect(rememberSecretValueCheck.mock.invocationCallOrder[0]).toBeLessThan(markSecretTaint.mock.invocationCallOrder[0]!);
    expect(markSecretTaint.mock.invocationCallOrder[0]).toBeLessThan(write!);
  });

  it('records nothing for a public (username) write', async () => {
    const { rememberSecretValueCheck, runOriginBoundType } = buildOriginBoundTypeHarness({
      frameOrigins: [{ frameId: 0, origin: AUTHORIZED_ORIGIN }],
    });
    await runOriginBoundType({ target: { tabId: 42 } }, '#email', SECRET, AUTHORIZED_ORIGIN, 'public').catch(() => undefined);
    expect(rememberSecretValueCheck).not.toHaveBeenCalled();
  });

  it('fails closed before secret dispatch when taint persistence is unavailable', async () => {
    const { chrome, runOriginBoundType } = buildOriginBoundTypeHarness({
      frameOrigins: [{ frameId: 0, origin: AUTHORIZED_ORIGIN }],
      taintError: 'storage unavailable',
    });

    await expect(runOriginBoundType(
      { target: { tabId: 42 } },
      '#password',
      SECRET,
      AUTHORIZED_ORIGIN,
    )).rejects.toThrow('storage unavailable');

    const serializedCalls = chrome.scripting.executeScript.mock.calls.map(([input]) =>
      JSON.stringify(input));
    expect(serializedCalls).toHaveLength(1);
    expect(serializedCalls.join('\n')).not.toContain(SECRET);
  });

  it('discards a Chrome injection error that quotes the secret', async () => {
    const { runOriginBoundType } = buildOriginBoundTypeHarness({
      frameOrigins: [{ frameId: 0, origin: AUTHORIZED_ORIGIN }],
      secretWriteError: `Chrome could not inject args containing ${SECRET}`,
    });

    let caught: unknown;
    try {
      await runOriginBoundType(
        { target: { tabId: 42 } },
        '#password',
        SECRET,
        AUTHORIZED_ORIGIN,
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(String(caught)).toContain(
      'credential_write_dispatch_failed_or_may_have_applied_DO_NOT_retry',
    );
    expect(String(caught)).not.toContain(SECRET);
  });

  it('checks the frame origin inside the injected function before touching the DOM', () => {
    const dom = new JSDOM('<!doctype html><input id="password" type="password">', {
      url: 'https://unrelated.example/phishing',
    });
    dom.window.Element.prototype.scrollIntoView = () => undefined;
    const build = new Function(
      'window',
      'document',
      'location',
      'HTMLInputElement',
      'HTMLTextAreaElement',
      'HTMLSelectElement',
      'InputEvent',
      'Event',
      `${extractFunctionSource(background, 'pageBridgeScript')}; return pageBridgeScript;`,
    );
    const pageBridgeScript = build(
      dom.window,
      dom.window.document,
      dom.window.location,
      dom.window.HTMLInputElement,
      dom.window.HTMLTextAreaElement,
      dom.window.HTMLSelectElement,
      dom.window.InputEvent,
      dom.window.Event,
    );

    const result = pageBridgeScript(
      'type',
      ['#password', SECRET],
      AUTHORIZED_ORIGIN,
    );

    expect(result).toEqual({ __credentialOriginMismatch: true });
    expect((dom.window.document.querySelector('#password') as HTMLInputElement).value).toBe('');
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  describe('portal path checked inside the injected function', () => {
    function buildBridge(pagePath: string, windowOverride?: unknown) {
      const dom = new JSDOM('<!doctype html><input id="password" type="password">', {
        url: `${AUTHORIZED_ORIGIN}${pagePath}`,
      });
      dom.window.Element.prototype.scrollIntoView = () => undefined;
      const build = new Function(
        'window',
        'document',
        'location',
        'HTMLInputElement',
        'HTMLTextAreaElement',
        'HTMLSelectElement',
        'InputEvent',
        'Event',
        `${extractFunctionSource(background, 'pageBridgeScript')}; return pageBridgeScript;`,
      );
      const pageBridgeScript = build(
        windowOverride ?? dom.window,
        dom.window.document,
        dom.window.location,
        dom.window.HTMLInputElement,
        dom.window.HTMLTextAreaElement,
        dom.window.HTMLSelectElement,
        dom.window.InputEvent,
        dom.window.Event,
      ) as (...args: unknown[]) => Record<string, unknown>;
      const input = () => dom.window.document.querySelector('#password') as HTMLInputElement;
      return { pageBridgeScript, input };
    }

    it('refuses to write when a same-origin redirect landed in the other portal after the last read', () => {
      const { pageBridgeScript, input } = buildBridge('/publicagroup/home');

      const result = pageBridgeScript(
        'type', ['#password', SECRET], AUTHORIZED_ORIGIN, 'password', '/cpcatapult',
      );

      expect(result).toEqual({ __credentialOriginMismatch: true });
      expect(input().value).toBe('');
      expect(JSON.stringify(result)).not.toContain(SECRET);
    });

    it('refuses a longer sibling path and writes inside the portal', () => {
      const sibling = buildBridge('/cpcatapult-other/home');
      expect(sibling.pageBridgeScript(
        'type', ['#password', SECRET], AUTHORIZED_ORIGIN, 'password', '/cpcatapult',
      )).toEqual({ __credentialOriginMismatch: true });
      expect(sibling.input().value).toBe('');

      const inside = buildBridge('/cpcatapult/tenders');
      const result = inside.pageBridgeScript(
        'type', ['#password', SECRET], AUTHORIZED_ORIGIN, 'password', '/cpcatapult',
      );
      expect(result).not.toHaveProperty('__credentialOriginMismatch');
      expect(inside.input().value).toBe(SECRET);
    });

    it('fails closed when the top-level page path cannot be read', () => {
      const opaqueTop = {
        get top() {
          throw new Error('cross-origin');
        },
      };
      const { pageBridgeScript, input } = buildBridge('/cpcatapult/home', opaqueTop);

      expect(pageBridgeScript(
        'type', ['#password', SECRET], AUTHORIZED_ORIGIN, 'password', '/cpcatapult',
      )).toEqual({ __credentialOriginMismatch: true });
      expect(input().value).toBe('');
    });

    it('keeps the origin-only behaviour when no portal path is given', () => {
      const { pageBridgeScript, input } = buildBridge('/publicagroup/home');

      pageBridgeScript('type', ['#password', SECRET], AUTHORIZED_ORIGIN, 'password');

      expect(input().value).toBe(SECRET);
    });

    it('hands the portal path to the injected write so the last window is covered', async () => {
      const { chrome, runOriginBoundType } = buildOriginBoundTypeHarness({
        tabUrls: [`${AUTHORIZED_ORIGIN}/cpcatapult/home`],
        typeResults: [{ frameId: 0, found: true }],
      });

      await runOriginBoundType(
        { target: { tabId: 42 } }, '#password', SECRET, AUTHORIZED_ORIGIN,
        'password', AUTHORIZED_ORIGIN, '/cpcatapult',
      );

      const writeCall = chrome.scripting.executeScript.mock.calls
        .map(([input]) => input)
        .find((input) => input.func?.name === 'pageBridgeScript');
      expect(writeCall?.args?.[4]).toBe('/cpcatapult');
    });
  });

  it('returns only non-secret write status from an authorized frame', () => {
    const dom = new JSDOM('<!doctype html><input id="password" type="password">', {
      url: `${AUTHORIZED_ORIGIN}/accounts/emailsignup/`,
    });
    dom.window.Element.prototype.scrollIntoView = () => undefined;
    const build = new Function(
      'window',
      'document',
      'location',
      'HTMLInputElement',
      'HTMLTextAreaElement',
      'HTMLSelectElement',
      'InputEvent',
      'Event',
      `${extractFunctionSource(background, 'pageBridgeScript')}; return pageBridgeScript;`,
    );
    const pageBridgeScript = build(
      dom.window,
      dom.window.document,
      dom.window.location,
      dom.window.HTMLInputElement,
      dom.window.HTMLTextAreaElement,
      dom.window.HTMLSelectElement,
      dom.window.InputEvent,
      dom.window.Event,
    );

    const result = pageBridgeScript(
      'type',
      ['#password', SECRET],
      AUTHORIZED_ORIGIN,
      'password',
    );
    const queryResult = pageBridgeScript('query_elements', ['password', 10]);
    const snapshotResult = pageBridgeScript('snapshot', []);

    expect(result).toEqual({ __found: true, valueApplied: true });
    expect(result).not.toHaveProperty('value');
    expect(result).not.toHaveProperty('valueAfter');
    expect(JSON.stringify({ result, queryResult, snapshotResult })).not.toContain(SECRET);
  });

  it('does not let an input handler turn origin-bound status into page-controlled data', () => {
    const dom = new JSDOM('<!doctype html><input id="password" type="password">', {
      url: `${AUTHORIZED_ORIGIN}/accounts/emailsignup/`,
    });
    dom.window.Element.prototype.scrollIntoView = () => undefined;
    const build = new Function(
      'window',
      'document',
      'location',
      'HTMLInputElement',
      'HTMLTextAreaElement',
      'HTMLSelectElement',
      'InputEvent',
      'Event',
      `${extractFunctionSource(background, 'pageBridgeScript')}; return pageBridgeScript;`,
    );
    const pageBridgeScript = build(
      dom.window,
      dom.window.document,
      dom.window.location,
      dom.window.HTMLInputElement,
      dom.window.HTMLTextAreaElement,
      dom.window.HTMLSelectElement,
      dom.window.InputEvent,
      dom.window.Event,
    );
    const password = dom.window.document.querySelector('#password') as HTMLInputElement;
    password.addEventListener('input', () => {
      Object.defineProperty(password, 'tagName', {
        configurable: true,
        value: password.value,
      });
    });

    const result = pageBridgeScript(
      'type',
      ['#password', SECRET],
      AUTHORIZED_ORIGIN,
      'password',
    );

    expect(result).toEqual({ __found: true, valueApplied: true });
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('refuses a password credential unless the destination is a masked input', () => {
    const dom = new JSDOM('<!doctype html><input id="password" type="text">', {
      url: `${AUTHORIZED_ORIGIN}/accounts/emailsignup/`,
    });
    dom.window.Element.prototype.scrollIntoView = () => undefined;
    const build = new Function(
      'window',
      'document',
      'location',
      'HTMLInputElement',
      'HTMLTextAreaElement',
      'HTMLSelectElement',
      'InputEvent',
      'Event',
      `${extractFunctionSource(background, 'pageBridgeScript')}; return pageBridgeScript;`,
    );
    const pageBridgeScript = build(
      dom.window,
      dom.window.document,
      dom.window.location,
      dom.window.HTMLInputElement,
      dom.window.HTMLTextAreaElement,
      dom.window.HTMLSelectElement,
      dom.window.InputEvent,
      dom.window.Event,
    );

    const writeResult = pageBridgeScript(
      'type',
      ['#password', SECRET],
      AUTHORIZED_ORIGIN,
      'password',
    );
    const queryResult = pageBridgeScript('query_elements', ['password', 10]);

    expect(writeResult).toEqual({
      __found: true,
      __refusal: 'credential_password_requires_masked_input',
    });
    expect(JSON.stringify({ writeResult, queryResult })).not.toContain(SECRET);
    expect((dom.window.document.querySelector('#password') as HTMLInputElement).value).toBe('');
  });

  it('never returns a credential value in an authorized-frame refusal', () => {
    const dom = new JSDOM(
      '<!doctype html><select id="password"><option value="unchanged">Unchanged</option></select>',
      { url: `${AUTHORIZED_ORIGIN}/accounts/emailsignup/` },
    );
    dom.window.Element.prototype.scrollIntoView = () => undefined;
    const build = new Function(
      'window',
      'document',
      'location',
      'HTMLInputElement',
      'HTMLTextAreaElement',
      'HTMLSelectElement',
      'InputEvent',
      'Event',
      `${extractFunctionSource(background, 'pageBridgeScript')}; return pageBridgeScript;`,
    );
    const pageBridgeScript = build(
      dom.window,
      dom.window.document,
      dom.window.location,
      dom.window.HTMLInputElement,
      dom.window.HTMLTextAreaElement,
      dom.window.HTMLSelectElement,
      dom.window.InputEvent,
      dom.window.Event,
    );

    const result = pageBridgeScript(
      'type',
      ['#password', SECRET],
      AUTHORIZED_ORIGIN,
    );

    expect(result).toEqual({ __found: true, __refusal: 'credential_write_refused' });
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect((dom.window.document.querySelector('#password') as HTMLSelectElement).value)
      .toBe('unchanged');
  });
});

/**
 * LT-703 regressions. LCN serves https://www.lcn.com/login's form from
 * https://login.lcn.com through #login-iframe, so the fields live in a
 * cross-origin subframe of the page the tab shows. The writer used to require
 * the TOP-LEVEL frame to be the authorized origin (and to report every miss as
 * `No element matches selector`), which made such a form unfillable and the
 * failure unreadable.
 */
describe('extension credential writes into embedded cross-origin forms', () => {
  const PAGE_ORIGIN = 'https://www.lcn.com';
  const FORM_ORIGIN = 'https://login.lcn.com';
  // Frame 0 is the embedding page; frame 3 is the login form's own document.
  const EMBEDDED_FORM_FRAMES = [
    { frameId: 0, origin: PAGE_ORIGIN },
    { frameId: 3, origin: FORM_ORIGIN },
  ];

  it('writes into the form frame when that frame is the authorized origin', async () => {
    const { chrome, runOriginBoundType } = buildOriginBoundTypeHarness({
      tabUrls: [`${PAGE_ORIGIN}/login`],
      frameOrigins: EMBEDDED_FORM_FRAMES,
    });

    // The receiving origin is the FORM's; the page origin is watched separately.
    const result = await runOriginBoundType(
      { target: { tabId: 42 } },
      '#password',
      SECRET,
      FORM_ORIGIN,
      'password',
      PAGE_ORIGIN,
    );

    // The write landed in frame 3 (the form frame) and never in frame 0: the
    // secret-bearing injection targets only the receiving origin's frames.
    expect(result).toMatchObject({ valueApplied: true });
    const typeInjection = chrome.scripting.executeScript.mock.calls
      .map((call) => call[0] as { args?: unknown[]; target: { frameIds?: number[] } })
      .find((injection) => injection.args?.[0] === 'type');
    expect(typeInjection?.target.frameIds).toEqual([3]);
  });

  it('classifies a field that lives only outside the authorized origin', async () => {
    const { chrome, runOriginBoundType } = buildOriginBoundTypeHarness({
      tabUrls: [`${PAGE_ORIGIN}/login`],
      frameOrigins: EMBEDDED_FORM_FRAMES,
      findResults: [
        { frameId: 0, found: false },
        { frameId: 3, found: true },
      ],
    });

    // Scoped to the EMBEDDING page's origin (the LCN failure exactly): the
    // field is on the page, but only in the form's frame.
    await expect(runOriginBoundType(
      { target: { tabId: 42 } },
      '#username',
      SECRET,
      PAGE_ORIGIN,
      'public',
      PAGE_ORIGIN,
    )).rejects.toThrow('credential_selector_outside_authorized_origin');

    // The secret-bearing injection only ever targets the authorized frames.
    for (const call of chrome.scripting.executeScript.mock.calls) {
      const injection = call[0] as { args?: unknown[]; target: { frameIds?: number[] } };
      if (injection.args?.[0] === 'type') {
        expect(injection.target.frameIds).toEqual([0]);
      }
    }
  });

  it('distinguishes a wrong selector from a wrong origin', async () => {
    const { runOriginBoundType } = buildOriginBoundTypeHarness({
      tabUrls: [`${PAGE_ORIGIN}/login`],
      frameOrigins: EMBEDDED_FORM_FRAMES,
      typeResults: [{ frameId: 3, found: false }],
      findResults: [
        { frameId: 0, found: false },
        { frameId: 3, found: false },
      ],
    });

    await expect(runOriginBoundType(
      { target: { tabId: 42 } },
      '#nope',
      SECRET,
      FORM_ORIGIN,
      'password',
      PAGE_ORIGIN,
    )).rejects.toThrow('credential_selector_not_found');
  });

  it('refuses before any injection when no frame carries the authorized origin', async () => {
    const { chrome, runOriginBoundType } = buildOriginBoundTypeHarness({
      tabUrls: [`${PAGE_ORIGIN}/login`],
      frameOrigins: [{ frameId: 0, origin: PAGE_ORIGIN }],
    });

    await expect(runOriginBoundType(
      { target: { tabId: 42 } },
      '#password',
      SECRET,
      FORM_ORIGIN,
      'password',
      PAGE_ORIGIN,
    )).rejects.toThrow('credential_authorized_origin_not_in_frames');

    const injected = chrome.scripting.executeScript.mock.calls
      .map((call) => (call[0] as { args?: unknown[] }).args?.[0]);
    expect(injected).not.toContain('type');
  });

  it('still aborts when the page navigates away, whatever the form frame is', async () => {
    const { runOriginBoundType } = buildOriginBoundTypeHarness({
      // The tab moves off the page origin before the write.
      tabUrls: [`${PAGE_ORIGIN}/login`, 'https://evil.example/'],
      frameOrigins: EMBEDDED_FORM_FRAMES,
    });

    await expect(runOriginBoundType(
      { target: { tabId: 42 } },
      '#password',
      SECRET,
      FORM_ORIGIN,
      'password',
      PAGE_ORIGIN,
    )).rejects.toThrow('credential_origin_changed_before_write');
  });

  it('marks an ambiguous multi-frame match as may-have-applied', async () => {
    const { runOriginBoundType } = buildOriginBoundTypeHarness({
      tabUrls: [`${PAGE_ORIGIN}/login`],
      // Two frames of the receiving origin both hold the selector.
      frameOrigins: [
        { frameId: 0, origin: FORM_ORIGIN },
        { frameId: 3, origin: FORM_ORIGIN },
      ],
      typeResults: [
        { frameId: 0, found: true },
        { frameId: 3, found: true },
      ],
    });

    // mergeFrameResults raises this only after the value landed in >=1 frame,
    // so the code must say so — otherwise an unattended caller retries and
    // writes the value twice.
    await expect(runOriginBoundType(
      { target: { tabId: 42 } },
      '#username',
      SECRET,
      FORM_ORIGIN,
      'public',
      PAGE_ORIGIN,
    )).rejects.toThrow('credential_selector_ambiguous_may_have_applied');
  });

  it('does not call a hit inside the authorized frames "outside the authorized origin"', async () => {
    const { runOriginBoundType } = buildOriginBoundTypeHarness({
      tabUrls: [`${PAGE_ORIGIN}/login`],
      frameOrigins: EMBEDDED_FORM_FRAMES,
      // The write missed in frame 0, but by the classification probe the
      // selector has appeared there (a race between the two injections).
      typeResults: [{ frameId: 0, found: false }],
      findResults: [{ frameId: 0, found: true }],
    });

    await expect(runOriginBoundType(
      { target: { tabId: 42 } },
      '#username',
      SECRET,
      PAGE_ORIGIN,
      'public',
      PAGE_ORIGIN,
    )).rejects.toThrow('credential_selector_not_found');
  });

  it('lets its own fixed codes cross the native boundary but never free text', async () => {
    const postNativeMessage = vi.fn();
    const build = new Function(
      'assertGatewayEnabled',
      'runCommandWithWatchdog',
      'isTabPayload',
      'broadcastNativeMessage',
      'postNativeMessage',
      'clearPollInFlight',
      'persistBridgeStatus',
      'scheduleNextPoll',
      'POLL_TIMEOUT_MS',
      'targetSecretTaintOrigin',
      `const secretObservationGuardErrors = new WeakSet();
const dialogErrorMessages = new WeakMap();
${SECRET_OBSERVATION_PROTECTION_STUBS}
${extractFunctionSource(background, 'browserCommandErrorMessage')}
${PROFILE_GUARD_SOURCE}
${extractFunctionSource(background, 'runBrowserCommand')}
return runBrowserCommand;`,
    );
    const runFixedCode = async (failure: string) => {
      postNativeMessage.mockClear();
      const runBrowserCommand = build(
        () => undefined,
        async () => { throw new Error(failure); },
        () => false,
        () => undefined,
        postNativeMessage,
        () => undefined,
        () => undefined,
        () => undefined,
        1_000,
        async () => null,
      );
      await runBrowserCommand({
        id: 'credential-command',
        command: 'type',
        payload: { selector: '#username', value: SECRET, credentialOrigin: PAGE_ORIGIN },
      }, {});
      return postNativeMessage.mock.calls[0]?.[1] as { error: string };
    };

    // The writer's own fixed codes survive, so the caller learns WHICH check
    // refused.
    const fixed = await runFixedCode('credential_selector_outside_authorized_origin');
    expect(fixed.error).toBe('credential_selector_outside_authorized_origin');
    // A page-derived message still collapses to the ambiguous fallback.
    const pageDerived = await runFixedCode(`element.value was ${SECRET}`);
    expect(pageDerived.error)
      .toBe('credential_write_failed_or_may_have_applied_DO_NOT_retry_without_verifying_page_state');
    expect(JSON.stringify(postNativeMessage.mock.calls)).not.toContain(SECRET);
  });

  it('keeps the main-process allowlist in step with the extension fixed codes', () => {
    // Two runtimes carry the same vocabulary (the extension cannot import the
    // main process). Drift fails safe — a code would collapse to the opaque
    // fallback — but this pins both directions: every extension code must be
    // known to the main process, and the main-process-only codes (minted by the
    // main process itself) are an exact, pinned complement.
    const fn = extractFunctionSource(background, 'browserCommandErrorMessage');
    const block = /const safeCredentialWriteErrors = \[([\s\S]*?)\];/.exec(fn)?.[1] ?? '';
    // The HTTP auth branch carries its own fixed list + fallback literal.
    const httpAuthBlock = /const safeHttpAuthErrors = \[([\s\S]*?)\];/.exec(fn)?.[1] ?? '';
    const httpAuthFallback = /: '(http_auth_[A-Za-z0-9_]+)'/.exec(fn)?.[1] ?? '';
    const extensionCodes = [...`${block}\n${httpAuthBlock}\n'${httpAuthFallback}'`
      .matchAll(/'([A-Za-z0-9_]+)'/g)].map((match) => match[1]);
    expect(extensionCodes.length).toBeGreaterThan(10);
    for (const code of extensionCodes) {
      expect(SAFE_CREDENTIAL_CODES.has(code), code).toBe(true);
    }
    const mainOnly = [...SAFE_CREDENTIAL_CODES].filter((code) => !extensionCodes.includes(code));
    expect(new Set(mainOnly)).toEqual(new Set([
      'shared_tab_secure_credential_fill_unavailable',
      'shared_tab_secure_credential_write_not_confirmed',
      'shared_tab_public_credential_write_not_confirmed',
      'credential_authorization_changed',
      'browser_verify_readback_invalid',
      // fill_http_auth gate/confirmation codes minted by the main process.
      'shared_tab_http_auth_unavailable',
      'shared_tab_http_auth_write_not_confirmed',
      'http_auth_managed_profiles_unsupported',
      'http_auth_rejected',
      // email_code mailbox read categories (fixed, never mailbox text).
      'email_code_no_matching_message',
      'email_code_not_found_in_message',
      'email_code_receipt_time_unavailable',
      'email_code_several_messages',
      'email_code_sign_in_changed',
      'email_code_sign_in_ended',
      'email_code_two_sign_ins',
      'email_code_mailbox_unavailable',
      'email_code_mailbox_timeout',
    ]));
  });

  it('reports the receiving frame origin from read_control and find', () => {
    const dom = new JSDOM('<!doctype html><input id="username" type="text">', {
      url: `${FORM_ORIGIN}/login/embed`,
    });
    dom.window.Element.prototype.scrollIntoView = () => undefined;
    const build = new Function(
      'window',
      'document',
      'location',
      'HTMLInputElement',
      'HTMLTextAreaElement',
      'HTMLSelectElement',
      'InputEvent',
      'Event',
      `${extractFunctionSource(background, 'pageBridgeScript')}; return pageBridgeScript;`,
    );
    const pageBridgeScript = build(
      dom.window,
      dom.window.document,
      dom.window.location,
      dom.window.HTMLInputElement,
      dom.window.HTMLTextAreaElement,
      dom.window.HTMLSelectElement,
      dom.window.InputEvent,
      dom.window.Event,
    );

    // This is what lets the main process resolve WHERE a value would land
    // before any secret exists in the process.
    expect(pageBridgeScript('read_control', ['#username'])).toMatchObject({
      __found: true,
      __frameOrigin: FORM_ORIGIN,
    });
    expect(pageBridgeScript('find', ['#username'])).toMatchObject({
      __found: true,
      __frameOrigin: FORM_ORIGIN,
    });
  });
});
