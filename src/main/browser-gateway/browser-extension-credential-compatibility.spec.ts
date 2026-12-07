import { describe, expect, it, vi } from 'vitest';
import type { BrowserExtensionContactStateReader } from './browser-extension-contact-state';
import {
  confirmBrowserExtensionCredentialWrite,
  isExactSecureCredentialWriteCompletion,
  readHttpAuthChallengeOrigin,
  readHttpAuthCompletion,
  supportsBrowserExtensionFieldOriginProbe,
  supportsBrowserExtensionHttpAuthChallenge,
  supportsSecureBrowserExtensionCredentialFill,
  supportsBrowserExtensionOneTimeCodeProbe,
  supportsSecureBrowserExtensionHttpAuth,
  supportsBrowserExtensionCodexDeviceHandoff,
} from './browser-extension-credential-compatibility';

function contactState(
  extensionVersion: string | undefined,
  fresh = true,
  extensionStartedAt: number | null = 1_000,
): BrowserExtensionContactStateReader {
  return {
    getLastExtensionContactAt: vi.fn(() => Date.now()),
    isExtensionContactFresh: vi.fn(() => fresh),
    describeExtensionContact: vi.fn((nodeId: string) => ({
      nodeId,
      lastContactAt: Date.now(),
      silent: !fresh,
    })),
    getContactGapStats: vi.fn(() => ({ gapCount: 0, longestGapMs: 0 })),
    getExtensionRuntime: vi.fn(() => extensionVersion || extensionStartedAt !== null
      ? {
          ...(extensionVersion ? { extensionVersion } : {}),
          ...(extensionStartedAt !== null ? { extensionStartedAt } : {}),
        }
      : undefined),
  };
}

describe('browser extension credential compatibility', () => {
  it('requires the new Codex command build on the exact approved install and generation', () => {
    const state = contactState('0.2.61');
    vi.mocked(state.getExtensionRuntime!).mockReturnValue({
      extensionVersion: '0.2.61', extensionStartedAt: 1_000, extensionInstanceId: 'test-install',
    });
    expect(supportsBrowserExtensionCodexDeviceHandoff(state, 'test-node', 'test-install', '1000')).toBe(true);
    expect(supportsBrowserExtensionCodexDeviceHandoff(state, 'test-node', 'other-install', '1000')).toBe(false);
    expect(supportsBrowserExtensionCodexDeviceHandoff(state, 'test-node', 'test-install', '1001')).toBe(false);
    expect(supportsBrowserExtensionCodexDeviceHandoff(state, 'test-node', '', '1000')).toBe(false);
    for (const extensionVersion of ['0.2.60', '0.2.61-rc.1', 'invalid']) {
      vi.mocked(state.getExtensionRuntime!).mockReturnValue({
        extensionVersion, extensionStartedAt: 1_000, extensionInstanceId: 'test-install',
      });
      expect(supportsBrowserExtensionCodexDeviceHandoff(state, 'test-node', 'test-install', '1000')).toBe(false);
    }
  });

  it('rejects a stale or incomplete Codex runtime', () => {
    expect(supportsBrowserExtensionCodexDeviceHandoff(contactState('0.2.61', false), 'test-node', 'test-install', '1000')).toBe(false);
    expect(supportsBrowserExtensionCodexDeviceHandoff(contactState('0.2.61'), 'test-node', 'test-install', '1000')).toBe(false);
  });

  it.each(['0.2.18', '0.3.0', '1.0.0'])(
    'accepts a fresh secure extension runtime at %s',
    (version) => {
      expect(supportsSecureBrowserExtensionCredentialFill(contactState(version), 'local'))
        .toBe(true);
    },
  );

  it.each([
    ['old', '0.2.17', true, 1_000],
    ['prerelease floor', '0.2.18-rc.1', true, 1_000],
    ['malformed', 'not-a-version', true, 1_000],
    ['missing', undefined, true, 1_000],
    ['missing generation', '0.2.18', true, null],
    ['negative generation', '0.2.18', true, -1],
    ['fractional generation', '0.2.18', true, 1.5],
    ['stale', '0.2.18', false, 1_000],
  ])('rejects a %s extension runtime', (_case, version, fresh, startedAt) => {
    expect(
      supportsSecureBrowserExtensionCredentialFill(
        contactState(version, fresh, startedAt),
        'local',
      ),
    ).toBe(false);
  });

  it.each([
    ['0.2.54', false],
    ['0.2.56', false],
    ['0.2.57', false],
    ['0.2.58', true],
    ['0.3.0', true],
    ['0.2.58-rc.1', false],
  ])('portal-bound fills need the path-checking bundle: %s -> %s', (version, expected) => {
    // Origin-only fills stay allowed on any secure bundle.
    expect(supportsSecureBrowserExtensionCredentialFill(contactState(version), 'local')).toBe(true);
    expect(supportsSecureBrowserExtensionCredentialFill(contactState(version), 'local', undefined, true)).toBe(expected);
  });

  it('reads runtime evidence from the exact remote contact channel', () => {
    const state = contactState('0.2.18');
    expect(supportsSecureBrowserExtensionCredentialFill(state, 'windows-pc')).toBe(true);
    // No Chrome-profile id in this evidence: the channel's latest install is read.
    expect(state.getExtensionRuntime).toHaveBeenCalledWith('windows-pc', undefined);
  });

  it('accepts only the exact fixed two-field taint completion', () => {
    const exact = {
      completed: true,
      observationBlocked: 'browser_secret_observation_blocked_for_tainted_origin',
    };
    expect(isExactSecureCredentialWriteCompletion(exact)).toBe(true);
    expect(isExactSecureCredentialWriteCompletion({ ...exact, valueApplied: true })).toBe(false);
    expect(isExactSecureCredentialWriteCompletion({ valueApplied: true })).toBe(false);
    expect(isExactSecureCredentialWriteCompletion(null)).toBe(false);
    expect(isExactSecureCredentialWriteCompletion([])).toBe(false);
  });

  it('confirms public and sensitive writes through distinct fail-closed contracts', () => {
    const exact = {
      completed: true,
      observationBlocked: 'browser_secret_observation_blocked_for_tainted_origin',
    };
    expect(confirmBrowserExtensionCredentialWrite({ valueApplied: true }, 'public')).toBe(true);
    expect(confirmBrowserExtensionCredentialWrite(exact, 'public')).toBe(true);
    expect(confirmBrowserExtensionCredentialWrite(exact, 'password')).toBe(true);
    expect(() => confirmBrowserExtensionCredentialWrite({ valueApplied: true }, 'password'))
      .toThrow('shared_tab_secure_credential_write_not_confirmed');
    expect(() => confirmBrowserExtensionCredentialWrite({ ...exact, valueApplied: true }, 'public'))
      .toThrow('shared_tab_public_credential_write_not_confirmed');
  });

  describe('waiting HTTP prompt origin (http_auth_challenge)', () => {
    it('asks only a fresh 0.2.59 or newer runtime, which knows the command', () => {
      expect(supportsBrowserExtensionHttpAuthChallenge(contactState('0.2.59'), 'local')).toBe(true);
      expect(supportsBrowserExtensionHttpAuthChallenge(contactState('0.3.0'), 'local')).toBe(true);
      expect(supportsBrowserExtensionHttpAuthChallenge(contactState('0.2.58'), 'local')).toBe(false);
      expect(supportsBrowserExtensionHttpAuthChallenge(contactState(undefined), 'local')).toBe(false);
      expect(supportsBrowserExtensionHttpAuthChallenge(contactState('0.2.59', false), 'local')).toBe(false);
    });

    it('accepts only a lone canonical http(s) origin', () => {
      expect(readHttpAuthChallengeOrigin({ origin: 'https://dev.example' })).toBe('https://dev.example');
      expect(readHttpAuthChallengeOrigin({ origin: 'http://127.0.0.1:8080' })).toBe('http://127.0.0.1:8080');
      for (const value of [
        { origin: 'https://dev.example/' },
        { origin: 'https://dev.example/path?q=1' },
        { origin: 'chrome-error://chromewebdata' },
        { origin: 'https://dev.example', text: 'page text' },
        { completed: true, observationBlocked: 'browser_secret_observation_blocked_for_tainted_origin' },
        null,
        'https://dev.example',
      ]) {
        expect(() => readHttpAuthChallengeOrigin(value)).toThrow('http_auth_challenge_unavailable');
      }
    });
  });

  describe('sign-in code box probe (probe_one_time_code)', () => {
    it.each(['0.2.50', '0.3.0'])('asks a %s runtime', (version) => {
      expect(supportsBrowserExtensionOneTimeCodeProbe(contactState(version), 'local')).toBe(true);
    });

    it.each([
      ['one patch short', '0.2.49'],
      ['prerelease floor', '0.2.50-rc.1'],
      ['malformed', 'not-a-version'],
      ['missing', undefined],
    ])('never asks a %s runtime, which would reject the command', (_case, version) => {
      expect(supportsBrowserExtensionOneTimeCodeProbe(contactState(version), 'local')).toBe(false);
    });

    it('never asks a stale channel or a runtime without start evidence', () => {
      expect(supportsBrowserExtensionOneTimeCodeProbe(contactState('0.2.50', false), 'local')).toBe(false);
      expect(supportsBrowserExtensionOneTimeCodeProbe(contactState('0.2.50', true, null), 'local')).toBe(false);
    });
  });

  describe('field origin probe (probe_field_origin)', () => {
    it.each(['0.2.64', '0.3.0'])('asks a %s runtime', (version) => {
      expect(supportsBrowserExtensionFieldOriginProbe(contactState(version), 'local')).toBe(true);
    });

    it.each([
      ['the build before it', '0.2.63'],
      ['prerelease floor', '0.2.64-rc.1'],
      ['malformed', 'not-a-version'],
      ['missing', undefined],
    ])('never asks a %s runtime, which would reject the command', (_case, version) => {
      expect(supportsBrowserExtensionFieldOriginProbe(contactState(version), 'local')).toBe(false);
    });

    it('never asks a stale channel or a runtime without start evidence', () => {
      expect(supportsBrowserExtensionFieldOriginProbe(contactState('0.2.64', false), 'local')).toBe(false);
      expect(supportsBrowserExtensionFieldOriginProbe(contactState('0.2.64', true, null), 'local')).toBe(false);
    });
  });

  describe('HTTP auth answering (fill_http_auth)', () => {
    it.each(['0.2.43', '0.3.0', '1.0.0'])(
      'accepts a runtime at %s that registers the webRequest answering path',
      (version) => {
        expect(supportsSecureBrowserExtensionHttpAuth(contactState(version), 'local')).toBe(true);
      },
    );

    it.each([
      ['one patch short', '0.2.42'],
      ['the secure-fill floor only', '0.2.18'],
      ['prerelease floor', '0.2.43-rc.1'],
      ['malformed', 'not-a-version'],
      ['missing', undefined],
    ])('rejects a %s runtime for HTTP auth answering', (_case, version) => {
      expect(supportsSecureBrowserExtensionHttpAuth(contactState(version), 'local')).toBe(false);
      // Stale contact fails closed too.
      expect(supportsSecureBrowserExtensionHttpAuth(contactState(version, false), 'local')).toBe(false);
    });

    it('reads the fixed completion and distinguishes an observation-locked tab', () => {
      expect(readHttpAuthCompletion({
        tabId: 42,
        windowId: 7,
        url: 'https://example.test/protected',
        completed: true,
        httpAuth: 'answered',
      })).toEqual({ httpAuth: 'answered', observationBlocked: false });
      expect(readHttpAuthCompletion({
        completed: true,
        httpAuth: 'not_challenged',
        observationBlocked: 'browser_secret_observation_blocked_for_tainted_origin',
      })).toEqual({ httpAuth: 'not_challenged', observationBlocked: true });
    });

    it('fails closed on a legacy or page-derived shape', () => {
      for (const bad of [
        { valueApplied: true },
        { completed: true },
        { completed: true, httpAuth: 'maybe' },
        { completed: false, httpAuth: 'answered' },
        { httpAuth: 'answered' },
        null,
        [],
        'answered',
      ]) {
        expect(() => readHttpAuthCompletion(bad))
          .toThrow('shared_tab_http_auth_write_not_confirmed');
      }
    });
  });
});
