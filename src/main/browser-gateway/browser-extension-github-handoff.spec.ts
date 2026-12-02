/**
 * The extension's private handoff for GitHub's device page: ownership of the operation, the one allowed navigation, and
 * the Chrome adapter that binds every private write to one document.
 */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const source = readFileSync('resources/browser-extension/codex-device-handoff.js', 'utf8');
const DEVICE_URL = 'https://github.com/login/device?skip_account_picker=true';
const CONFIRMATION_URL = 'https://github.com/login/device/confirmation';
const completion = { completed: true, observationBlocked: 'browser_secret_observation_blocked_for_tainted_origin' };
const refusal = /^codex_device_handoff_refused$/;

interface Binding {
  operationHandle: string; approvalId: string; expectedIdentity: string; expiresAt: number;
  extensionInstanceId: string; extensionGeneration: string; documentId: string;
}
const binding = (over: Partial<Binding> = {}): Binding => ({ operationHandle: 'test-operation', approvalId: 'test-approval',
  expectedIdentity: 'octo-account', expiresAt: 50_000, extensionInstanceId: 'test-install', extensionGeneration: '1000',
  documentId: 'device-document', ...over });

describe('GitHub private handoff ownership', () => {
  function harness() {
    let now = 1_000;
    let frame: { documentId: string; url: string } = { documentId: 'device-document', url: DEVICE_URL };
    let identity = 'octo-account';
    const deps = {
      now: () => now, runtime: () => ({ extensionInstanceId: 'test-install', extensionGeneration: '1000' }), enabled: () => true,
      isDevice: (url: string) => url === DEVICE_URL, isConfirmation: (url: string) => url === CONFIRMATION_URL,
      getFrame: vi.fn(async () => ({ ...frame })), withBoundary: async (work: () => Promise<unknown>) => work(),
      taint: vi.fn(async () => undefined), identity: vi.fn(async () => ({ identity })),
      fill: vi.fn(async () => true), submit: vi.fn(async () => true),
    };
    const factory = runInNewContext(`${source}\ncreateGithubDeviceHandoff;`, { setTimeout, clearTimeout, URL }) as
      (input: typeof deps) => Record<string, (...args: unknown[]) => Promise<unknown> & unknown>;
    return { handoff: factory(deps), deps, setFrame: (value: typeof frame) => { frame = value; }, setIdentity: (value: string) => { identity = value; },
      setNow: (value: number) => { now = value; } };
  }

  it('attests the device page, verifies the fill and spends the submit once, handing it the approved account', async () => {
    const h = harness();
    await expect(h.handoff['attest']!(42, binding())).resolves.toEqual({ completed: true, deviceDocumentId: 'device-document' });
    await expect(h.handoff['fill']!(42, binding(), 'device-document', 'ABCD-1234')).resolves.toEqual(completion);
    expect(h.deps.taint).toHaveBeenCalledWith(42);
    await expect(h.handoff['submit']!(42, binding(), 'device-document')).resolves.toEqual(completion);
    expect(h.deps.submit).toHaveBeenCalledWith(42, 'device-document', 'ABCD-1234', 50_000, expect.any(Function), 'octo-account');
    await expect(h.handoff['submit']!(42, binding(), 'device-document')).rejects.toThrow(refusal);
    expect(h.deps.submit).toHaveBeenCalledTimes(1);
  });

  it('accepts the account in any letter case, since GitHub logins are not case sensitive', async () => {
    const h = harness(); h.setIdentity('Octo-Account');
    await expect(h.handoff['attest']!(42, binding())).resolves.toMatchObject({ completed: true });
  });

  it.each(['identity', 'document', 'origin', 'expiry'])('refuses a wrong %s before anything is written', async (kind) => {
    const h = harness();
    if (kind === 'identity') h.setIdentity('someone-else');
    if (kind === 'document') h.setFrame({ documentId: 'other', url: DEVICE_URL });
    if (kind === 'origin') h.setFrame({ documentId: 'device-document', url: 'https://example.invalid/login/device' });
    if (kind === 'expiry') h.setNow(50_000);
    await expect(h.handoff['attest']!(42, binding())).rejects.toThrow(refusal);
    expect(h.deps.fill).not.toHaveBeenCalled();
  });

  it.each(['abcd-1234', 'ABCD1234', 'TESTCODEX', 'ABCD-1234-'])('never dispatches a code of the wrong shape: %s', async (code) => {
    const h = harness();
    await h.handoff['attest']!(42, binding());
    await expect(h.handoff['fill']!(42, binding(), 'device-document', code)).rejects.toThrow(refusal);
    expect(h.deps.fill).not.toHaveBeenCalled();
  });

  it.each(['before', 'committed', 'history', 'fragment', 'error'])('ends the operation on an unexpected %s after attestation', async (kind) => {
    const h = harness();
    await h.handoff['attest']!(42, binding());
    h.handoff['navigation']!(kind, { tabId: 42, frameId: 0, url: DEVICE_URL });
    await expect(h.handoff['fill']!(42, binding(), 'device-document', 'ABCD-1234')).rejects.toThrow(refusal);
    expect(h.deps.fill).not.toHaveBeenCalled();
  });

  it('allows the confirmation page to load only while the owned Continue click is in flight', async () => {
    const h = harness();
    await h.handoff['attest']!(42, binding());
    // Before the click, the same navigation ends the operation.
    h.handoff['navigation']!('committed', { tabId: 42, frameId: 0, url: CONFIRMATION_URL });
    await expect(h.handoff['fill']!(42, binding(), 'device-document', 'ABCD-1234')).rejects.toThrow(refusal);

    const g = harness();
    await g.handoff['attest']!(42, binding());
    await g.handoff['fill']!(42, binding(), 'device-document', 'ABCD-1234');
    g.deps.submit.mockImplementation(async () => {
      for (const kind of ['before', 'committed', 'history']) g.handoff['navigation']!(kind, { tabId: 42, frameId: 0, url: CONFIRMATION_URL });
      return true;
    });
    await expect(g.handoff['submit']!(42, binding(), 'device-document')).resolves.toEqual(completion);
    // Any other address during the click ends it.
    const o = harness();
    await o.handoff['attest']!(42, binding());
    await o.handoff['fill']!(42, binding(), 'device-document', 'ABCD-1234');
    o.deps.submit.mockImplementation(async () => {
      o.handoff['navigation']!('committed', { tabId: 42, frameId: 0, url: 'https://github.com/login' });
      return true;
    });
    // The result comes back true, but the operation is already gone: a later step finds nothing to act on.
    await o.handoff['submit']!(42, binding(), 'device-document').catch(() => undefined);
    await expect(o.handoff['submit']!(42, binding(), 'device-document')).rejects.toThrow(refusal);
  });

  it.each(['cancel', 'disconnect', 'watchdog', 'expiry', 'document', 'approval', 'tab'])('never dispatches code after %s changes', async (kind) => {
    const h = harness();
    await h.handoff['attest']!(42, binding());
    if (kind === 'cancel') h.handoff['cancel']!(42, binding());
    if (kind === 'disconnect') h.handoff['invalidateAll']!();
    if (kind === 'watchdog') h.handoff['invalidateTab']!(42);
    if (kind === 'expiry') h.setNow(50_000);
    if (kind === 'document') h.setFrame({ documentId: 'replacement', url: DEVICE_URL });
    await expect(h.handoff['fill']!(kind === 'tab' ? 43 : 42, kind === 'approval' ? binding({ approvalId: 'other' }) : binding(),
      'device-document', 'ABCD-1234')).rejects.toThrow(refusal);
    expect(h.deps.fill).not.toHaveBeenCalled();
  });

  it('turns a failed or secret-bearing write into a fixed refusal and never submits after it', async () => {
    for (const throws of [false, true]) {
      const h = harness();
      await h.handoff['attest']!(42, binding());
      h.deps.fill.mockImplementation(async () => { if (throws) throw new Error('ABCD-1234'); return false; });
      await expect(h.handoff['fill']!(42, binding(), 'device-document', 'ABCD-1234')).rejects.toThrow(refusal);
      await expect(h.handoff['submit']!(42, binding(), 'device-document')).rejects.toThrow(refusal);
      expect(h.deps.submit).not.toHaveBeenCalled();
    }
  });
});

describe('GitHub Chrome adapter', () => {
  function harness() {
    const listeners = new Map<string, (event: Record<string, unknown>) => void>();
    const event = (name: string) => ({ addListener: (fn: (value: Record<string, unknown>) => void) => listeners.set(name, fn) });
    let frame = { documentId: 'device-document', url: DEVICE_URL, documentLifecycle: 'active' };
    const calls: string[] = [];
    const chrome = {
      webNavigation: { getFrame: vi.fn(async () => ({ ...frame })), onBeforeNavigate: event('before'), onCommitted: event('committed'),
        onHistoryStateUpdated: event('history'), onReferenceFragmentUpdated: event('fragment'), onErrorOccurred: event('error'),
        onTabReplaced: event('replaced') },
      tabs: { onRemoved: event('removed') }, cookies: { onChanged: event('cookie') },
      scripting: { executeScript: vi.fn(async (input: { target: { documentIds: string[] }; args: unknown[] }) => {
        calls.push(`${input.args[0] as string}@${input.target.documentIds[0]}`);
        return [{ frameId: 0, documentId: input.target.documentIds[0], result: input.args[0] === 'identity' ? { identity: 'octo-account' } : true }];
      }) },
    };
    const taint = vi.fn(async () => undefined);
    const create = runInNewContext(`${source}\ncreateGithubDeviceExtensionAdapter;`, { URL, Date, setTimeout, clearTimeout }) as
      (input: unknown) => { run(command: unknown, deadline: number, owner: object): Promise<unknown> };
    const raw = create({ chrome, runtime: () => ({ extensionInstanceId: 'test-install', extensionGeneration: '1000' }),
      enabled: () => true, withBoundary: (fn: () => Promise<unknown>) => fn(), taint });
    const owner = {};
    const bound = binding({ expiresAt: Date.now() + 20_000 });
    const dispatch = (command: string, extra: Record<string, unknown> = {}, as: object = owner, withinMs = 10_000) => raw.run({ command, target: { tabId: 42, extensionInstanceId: 'test-install' },
      payload: { provider: 'copilot', binding: bound, deviceDocumentId: 'device-document', expectedIdentity: 'octo-account', ...extra } }, Date.now() + withinMs, as);
    return { chrome, listeners, taint, calls, dispatch, bound, setFrame: (value: typeof frame) => { frame = value; } };
  }

  it('returns only the document, install, generation and identity confirmation for the context', async () => {
    const h = harness();
    expect(await h.dispatch('codex_device_context')).toEqual({ documentId: 'device-document', extensionInstanceId: 'test-install',
      extensionGeneration: '1000', identityMatches: true });
    expect(h.taint).not.toHaveBeenCalled();
    expect(h.chrome.scripting.executeScript).toHaveBeenCalledWith(expect.objectContaining({ target: { tabId: 42, documentIds: ['device-document'] }, world: 'ISOLATED' }));
  });

  it('runs the whole sign-in on one document, then continues to the confirmation page and approves it there', async () => {
    const h = harness();
    h.chrome.scripting.executeScript.mockImplementation(async (input) => {
      const action = input.args[0] as string;
      h.calls.push(`${action}@${input.target.documentIds[0]}`);
      if (action === 'submit') {
        // The owned click loads the confirmation page as a new document.
        const next = { documentId: 'confirmation-document', url: CONFIRMATION_URL, documentLifecycle: 'active' };
        h.setFrame(next);
        h.listeners.get('before')!({ ...next, tabId: 42, frameId: 0 });
        h.listeners.get('committed')!({ ...next, tabId: 42, frameId: 0 });
      }
      return [{ frameId: 0, documentId: input.target.documentIds[0], result: action === 'identity' ? { identity: 'octo-account' } : true }];
    });
    expect(await h.dispatch('codex_device_attest')).toEqual({ completed: true, deviceDocumentId: 'device-document' });
    expect(h.taint).not.toHaveBeenCalled();
    expect(await h.dispatch('codex_device_fill', { code: 'ABCD-1234' })).toEqual(completion);
    expect(h.taint).toHaveBeenCalledWith(42, 'https://github.com');
    expect(await h.dispatch('codex_device_submit')).toEqual(completion);
    expect(h.calls).toEqual(['identity@device-document', 'fill@device-document',
      'submit@device-document', 'authorize@confirmation-document']);
    await expect(h.dispatch('codex_device_submit')).rejects.toThrow(refusal);
  });

  it('presses nothing on the confirmation page when the click did not reach it', async () => {
    const h = harness();
    await h.dispatch('codex_device_attest', {}, undefined, 400);
    await h.dispatch('codex_device_fill', { code: 'ABCD-1234' }, undefined, 400);
    // No navigation event arrives, so the wait ends at the deadline and the sign-in is refused.
    await expect(h.dispatch('codex_device_submit', {}, undefined, 400)).rejects.toThrow(refusal);
    expect(h.calls.some((call) => call.startsWith('authorize'))).toBe(false);
  });

  it.each(['identity', 'document', 'origin', 'search', 'exception'])('refuses a changed %s at the context with a fixed secret-free error', async (kind) => {
    const h = harness();
    if (kind === 'identity') h.chrome.scripting.executeScript.mockResolvedValue([{ frameId: 0, documentId: 'device-document', result: { identity: 'someone-else' } }]);
    if (kind === 'document') h.chrome.scripting.executeScript.mockResolvedValue([{ frameId: 0, documentId: 'other', result: { identity: 'octo-account' } }]);
    if (kind === 'origin') h.setFrame({ documentId: 'device-document', url: 'https://example.invalid/login/device', documentLifecycle: 'active' });
    if (kind === 'search') h.setFrame({ documentId: 'device-document', url: 'https://github.com/login/device?user_code=ABCD-1234', documentLifecycle: 'active' });
    if (kind === 'exception') h.chrome.scripting.executeScript.mockRejectedValue(new Error('ABCD-1234'));
    await expect(h.dispatch('codex_device_context')).rejects.toThrow(refusal);
  });

  it('ends a context when another tab changes the cookie that names the signed-in account, and ignores GitHub\'s page-session cookie', async () => {
    const quiet = harness();
    quiet.chrome.scripting.executeScript.mockImplementation(async (input) => {
      quiet.listeners.get('cookie')?.({ cookie: { domain: '.github.com', name: '_gh_sess' } });
      quiet.listeners.get('cookie')?.({ cookie: { domain: '.example.invalid', name: 'user_session' } });
      return [{ frameId: 0, documentId: input.target.documentIds[0], result: { identity: 'octo-account' } }];
    });
    await expect(quiet.dispatch('codex_device_context')).resolves.toMatchObject({ identityMatches: true });
    const h = harness();
    h.chrome.scripting.executeScript.mockImplementation(async (input) => {
      h.listeners.get('cookie')?.({ cookie: { domain: '.github.com', name: 'dotcom_user' } });
      return [{ frameId: 0, documentId: input.target.documentIds[0], result: { identity: 'octo-account' } }];
    });
    await expect(h.dispatch('codex_device_context')).rejects.toThrow(refusal);
  });

  it('refuses a command from a caller that does not own the attested tab, and ends that operation', async () => {
    const h = harness();
    await h.dispatch('codex_device_attest');
    await expect(h.dispatch('codex_device_fill', { code: 'ABCD-1234' }, {})).rejects.toThrow(refusal);
    await expect(h.dispatch('codex_device_fill', { code: 'ABCD-1234' })).rejects.toThrow(refusal);
    expect(h.calls).toEqual(['identity@device-document']);
  });
});
