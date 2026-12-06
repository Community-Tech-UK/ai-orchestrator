/**
 * Masked reads on a protected tab (plan 5 Dec 2026, Stage 1) and written-value
 * checks that survive an extension worker restart (Stage 4). The real
 * extension code runs in a VM; the page read behind each command is scripted.
 */
import { describe, expect, it } from 'vitest';
import {
  PROTECTED_ORIGIN, recoveryHarness, settle, type ScriptResult, type TestCommand,
} from './browser-secret-recovery.testutil';

const SECRET = 'TEST_ONLY_FILLED_VALUE_7f3a';
const USERNAME = 'TEST_ONLY_USERNAME_21c9';
// Differs from its URL-encoded and JSON-escaped forms.
const AWKWARD = 'TEST ONLY "quoted" & value\\path';
const MARKER = '[saved secret]';
const BLOCKED = /browser_secret_observation_blocked_for_tainted_origin/;

type Harness = ReturnType<typeof signedIn>;

/** A protected tab on the site whose written values (the values given) are all known. */
function signedIn(values: string[] = [SECRET], stored: unknown = { version: 2, origins: [], tabs: {} }) {
  const h = recoveryHarness(stored);
  h.tabs.set(42, { id: 42, windowId: 7, url: PROTECTED_ORIGIN + '/Login.aspx', title: 'Sign in' });
  // The page still shows the secret, so the site cannot be released.
  const page = (): ScriptResult[] => [{ frameId: 0, result: { complete: true, texts: [values[0]] } }];
  const realExecute = h.chrome.scripting.executeScript.getMockImplementation()!;
  h.chrome.scripting.executeScript.mockImplementation(async (input) => (
    input.func.name === 'secretResidueProbe' ? page() : realExecute(input)));
  const runtime = h.context as unknown as {
    rememberSecretValueCheck: (origin: string, value: string) => Promise<void>;
  };
  return {
    ...h,
    fill: async () => {
      for (const value of values) await runtime.rememberSecretValueCheck(PROTECTED_ORIGIN, value);
      await h.markSecretTaint(42, PROTECTED_ORIGIN);
    },
  };
}

const command = (name: string, id = `${name}-1`): TestCommand => ({ id, command: name, target: { tabId: 42 } });

/** Runs a read through the real native runner; the page-side result is scripted, the guard is real. */
async function runRead(h: Harness, name: string, result: unknown) {
  await h.setGatewayEnabled(true);
  h.context['runCommandWithWatchdog'] = async (cmd: TestCommand) => {
    await h.assertSecretObservationAllowed(cmd);
    return result;
  };
  return h.run(command(name));
}

describe('masked reads on a protected tab', () => {
  it('replaces the value in a field, a hidden field, a Telerik-style JSON ClientState, text, an attribute, the address and the title', async () => {
    const h = signedIn([SECRET, USERNAME, AWKWARD]);
    await h.fill();
    const clientState = JSON.stringify({ enabled: true, validationText: AWKWARD, valueAsString: SECRET });
    const reply = await runRead(h, 'snapshot', {
      tabId: 42, windowId: 7, inspectionState: 'secret_tainted',
      url: `${PROTECTED_ORIGIN}/Login.aspx?u=${encodeURIComponent(USERNAME)}&p=${encodeURIComponent(AWKWARD)}`,
      title: `Welcome ${USERNAME}`,
      text: `Signed in as ${USERNAME}. Bad password ${SECRET} for ${SECRET}.`,
      fields: [
        { type: 'text', value: USERNAME },
        { type: 'hidden', name: 'ctl00_ClientState', value: clientState },
        { type: 'hidden', name: 'form', value: new URLSearchParams({ p: AWKWARD }).toString() },
      ],
      attributes: { 'data-value': SECRET, [`title-${SECRET}`]: 'x' },
    });
    expect(reply).toMatchObject({ ok: true });
    const text = JSON.stringify(reply);
    for (const value of [SECRET, USERNAME, AWKWARD, encodeURIComponent(AWKWARD), JSON.stringify(AWKWARD).slice(1, -1)]) {
      expect(text).not.toContain(value);
    }
    const result = reply['result'] as Record<string, unknown>;
    expect(result['title']).toBe(`Welcome ${MARKER}`);
    expect(result['text']).toBe(`Signed in as ${MARKER}. Bad password ${MARKER} for ${MARKER}.`);
    expect(result['url']).toBe(`${PROTECTED_ORIGIN}/Login.aspx?u=${MARKER}&p=${MARKER}`);
    expect((result['fields'] as Array<{ value: string }>)[0].value).toBe(MARKER);
    expect((result['attributes'] as Record<string, string>)['data-value']).toBe(MARKER);
    expect(result['attributes']).toHaveProperty(`title-${MARKER}`);
    // Nothing else is changed, and the marker is fixed text.
    expect(result['inspectionState']).toBe('secret_tainted');
    expect(result['windowId']).toBe(7);
  });

  it.each(['query_elements', 'accessibility_snapshot', 'wait_for'])('masks a %s result', async (name) => {
    const h = signedIn();
    await h.fill();
    const reply = await runRead(h, name, { nodes: [{ role: 'textbox', value: SECRET, name: `Password ${SECRET}` }] });
    expect(reply).toMatchObject({ ok: true, result: { nodes: [{ role: 'textbox', value: MARKER, name: `Password ${MARKER}` }] } });
    expect(JSON.stringify(reply)).not.toContain(SECRET);
  });

  it('merges overlapping matches and leaves a result with no value untouched', async () => {
    const h = signedIn(['abcdef', 'defghi']);
    await h.fill();
    expect(await runRead(h, 'query_elements', { text: 'x abcdefghi y' }))
      .toMatchObject({ ok: true, result: { text: `x ${MARKER} y` } });
    expect(await runRead(h, 'query_elements', { text: 'nothing to hide', count: 3, ok: true, none: null }))
      .toMatchObject({ ok: true, result: { text: 'nothing to hide', count: 3, ok: true, none: null } });
  });

  it('refuses a result too deep, with too many strings, or with too much text to check whole', async () => {
    const h = signedIn();
    await h.fill();
    let deep: unknown = { text: 'leaf' };
    for (let i = 0; i < 14; i++) deep = { inner: deep };
    for (const result of [
      deep,
      { items: Array.from({ length: 20001 }, () => 'clean') },
      { text: 'a'.repeat(8_000_001) },
    ]) {
      const reply = await runRead(h, 'query_elements', result);
      expect(reply).toMatchObject({ ok: false, error: expect.stringMatching(BLOCKED) });
      expect(reply['error']).toMatch(/result withheld/);
      expect(JSON.stringify(reply)).not.toContain(SECRET);
    }
  });

  it.each([120, 200, 1000, 2000, 120000])(
    'refuses a result with a string cut to %i characters, which could hold half a value',
    async (length) => {
      const h = signedIn([SECRET]);
      await h.fill();
      // The page cut the string inside the value, leaving only its first part.
      const cut = 'x'.repeat(length - 10) + SECRET.slice(0, 10);
      expect(cut).toHaveLength(length);
      const reply = await runRead(h, 'snapshot', { text: cut });
      expect(reply).toMatchObject({ ok: false, error: expect.stringMatching(/result withheld/) });
      expect(JSON.stringify(reply)).not.toContain(SECRET.slice(0, 10));
    },
  );

  it('refuses the read when a value is not known to this worker', async () => {
    // The site was already protected before this worker started: no value is known.
    const h = signedIn([SECRET], { version: 2, origins: [PROTECTED_ORIGIN], tabs: { '42': PROTECTED_ORIGIN } });
    await h.fill();
    for (const name of ['snapshot', 'query_elements', 'accessibility_snapshot', 'wait_for']) {
      const reply = await runRead(h, name, { text: SECRET });
      expect(reply).toMatchObject({ ok: false, error: expect.stringMatching(/command not run/) });
      expect(JSON.stringify(reply)).not.toContain(SECRET);
    }
    // Nothing was run in the page to find out.
    h.chrome.scripting.executeScript.mockClear();
    await runRead(h, 'snapshot', { text: SECRET });
    expect(h.chrome.scripting.executeScript.mock.calls.filter(([input]) => input.func.name === 'credentialFrameOriginProbe'))
      .toHaveLength(0);
  });

  it('refuses the read when another protected site in the tab has a value this worker does not know', async () => {
    const other = 'https://test-only-other-protected.example';
    const h = signedIn([SECRET], { version: 2, origins: [other], tabs: {} });
    await h.fill();
    h.chrome.webNavigation.getAllFrames.mockResolvedValue([]);
    h.chrome.scripting.executeScript.mockImplementation(async (input) => (
      input.func.name === 'credentialFrameOriginProbe'
        ? [{ frameId: 0, result: { origin: PROTECTED_ORIGIN } }, { frameId: 5, result: { origin: other } }]
        : [{ frameId: 0, result: { complete: true, texts: [SECRET] } }]));
    expect(await runRead(h, 'query_elements', { text: SECRET }))
      .toMatchObject({ ok: false, error: expect.stringMatching(/command not run/) });
  });

  it.each(['evaluate', 'console_messages', 'network_requests', 'download_file', 'screenshot', 'read_control', 'press_key'])(
    'still refuses %s until release', async (name) => {
      const h = signedIn();
      await h.fill();
      const reply = await runRead(h, name, { value: 'anything' });
      expect(reply).toMatchObject({ ok: false, error: expect.stringMatching(/command not run/) });
    });

  it('still shows the placeholder for a click and for the tab inventory', async () => {
    const h = signedIn();
    await h.fill();
    expect(await runRead(h, 'click', { clicked: true, value: SECRET })).toMatchObject({
      ok: true, result: { completed: true, observationBlocked: 'browser_secret_observation_blocked_for_tainted_origin' },
    });
    const payload = await h.buildTabPayload(h.tabs.get(42)!, { includeText: true });
    expect(payload).toMatchObject({ title: 'Secret-filled tab', text: '', inspectionState: 'secret_tainted' });
    expect(JSON.stringify(payload)).not.toContain('Login.aspx');
  });

  it('reads the page of a protected tab only for a masked snapshot, and still reports it protected', async () => {
    const h = signedIn();
    await h.fill();
    const tab = h.tabs.get(42)!;
    await h.setGatewayEnabled(true);
    const masked = await h.buildTabPayload(tab, { includeText: true, maskedSecretRead: true });
    expect(masked).toMatchObject({ url: PROTECTED_ORIGIN + '/Login.aspx', inspectionState: 'secret_tainted' });
    expect(masked['text']).not.toBe('');
    expect(masked).not.toHaveProperty('textUnavailableReason');
    // The same capture without the flag is the placeholder, as before.
    const plain = await h.buildTabPayload(tab, { includeText: true });
    expect(plain).toMatchObject({ text: '', title: 'Secret-filled tab' });
    expect(h.secretTaintedTabs.get('42')).toBe(PROTECTED_ORIGIN);
  });

  it('refuses a masked read result that carries a screenshot', async () => {
    const h = signedIn();
    await h.fill();
    expect(await runRead(h, 'snapshot', { text: 'clean', screenshotBase64: 'AAAA' }))
      .toMatchObject({ ok: false, error: expect.stringMatching(/result withheld/) });
  });

  it('never lets the original result through when masking is refused', async () => {
    const h = signedIn([SECRET]);
    await h.fill();
    const reply = await runRead(h, 'snapshot', { text: 'a'.repeat(8_000_001) + SECRET });
    expect(reply).toMatchObject({ ok: false });
    expect(JSON.stringify(reply)).not.toContain(SECRET);
  });
});

describe('written-value checks across an extension worker restart', () => {
  /** A new worker over the storage the old one left: local state and session state. */
  function restarted(first: Harness) {
    const next = signedIn([SECRET], first.storage['browserGatewaySecretTaints']);
    return next;
  }

  it('keeps the checks in session storage as hashes only, never the value', async () => {
    const h = signedIn([SECRET, USERNAME]);
    await h.fill();
    const stored = JSON.stringify(h.sessionStorage['browserGatewaySecretValueChecks']);
    expect(stored).toContain(PROTECTED_ORIGIN);
    expect(stored).not.toContain(SECRET);
    expect(stored).not.toContain(USERNAME);
    // Nothing about the written values reaches durable storage.
    expect(JSON.stringify(h.storage)).not.toContain('"digest"');
  });

  it('still releases by itself after the worker restarts between the fill and the read', async () => {
    const first = signedIn();
    await first.fill();
    // The worker restarts: memory is gone, local and session storage stay.
    const next = recoveryHarness(structuredClone(first.storage['browserGatewaySecretTaints']), undefined, structuredClone(first.sessionStorage));
    next.tabs.set(42, { id: 42, windowId: 7, url: PROTECTED_ORIGIN + '/dashboard', title: 'Dashboard' });
    const executeScript = next.chrome.scripting.executeScript.getMockImplementation()!;
    next.chrome.scripting.executeScript.mockImplementation(async (input) => (
      input.func.name === 'secretResidueProbe'
        ? [{ frameId: 0, result: { complete: true, texts: [PROTECTED_ORIGIN + '/dashboard', 'Dashboard', 'Welcome back'] } }]
        : executeScript(input)));
    const runtime = next.context as unknown as {
      releaseSecretProtectionIfClear: (c: TestCommand) => Promise<void>;
    };
    await runtime.releaseSecretProtectionIfClear(command('snapshot'));
    await expect(next.assertSecretObservationAllowed(command('snapshot'))).resolves.toBeUndefined();
    expect(next.secretTaintedOrigins.size).toBe(0);
    expect(next.secretTaintedTabs.size).toBe(0);
  });

  it('masks a read after the restart while the page still shows the value', async () => {
    const first = signedIn();
    await first.fill();
    const next = recoveryHarness(structuredClone(first.storage['browserGatewaySecretTaints']), undefined, structuredClone(first.sessionStorage));
    next.tabs.set(42, { id: 42, windowId: 7, url: PROTECTED_ORIGIN + '/Login.aspx', title: 'Sign in' });
    const executeScript = next.chrome.scripting.executeScript.getMockImplementation()!;
    next.chrome.scripting.executeScript.mockImplementation(async (input) => (
      input.func.name === 'secretResidueProbe'
        ? [{ frameId: 0, result: { complete: true, texts: [SECRET] } }]
        : executeScript(input)));
    await next.setGatewayEnabled(true);
    next.context['runCommandWithWatchdog'] = async (cmd: TestCommand) => {
      await next.assertSecretObservationAllowed(cmd);
      return { text: `Wrong password ${SECRET}` };
    };
    expect(await next.run(command('snapshot'))).toMatchObject({ ok: true, result: { text: `Wrong password ${MARKER}` } });
  });

  it('removes the stored checks when a later write fails, so a restart cannot take back a stale record', async () => {
    const first = signedIn([SECRET]);
    await first.fill();
    expect(first.sessionStorage['browserGatewaySecretValueChecks']).toBeDefined();
    // The next value cannot be stored: the earlier record is now missing it.
    first.chrome.storage.session.set.mockRejectedValueOnce(new Error('QUOTA_BYTES exceeded'));
    const runtime = first.context as unknown as {
      rememberSecretValueCheck: (origin: string, value: string) => Promise<void>;
    };
    await runtime.rememberSecretValueCheck(PROTECTED_ORIGIN, USERNAME);
    expect(first.sessionStorage['browserGatewaySecretValueChecks']).toBeUndefined();
    const next = restarted(first);
    next.tabs.set(42, { id: 42, windowId: 7, url: PROTECTED_ORIGIN + '/Login.aspx', title: 'Sign in' });
    await expect(next.assertSecretObservationAllowed(command('snapshot'))).rejects.toThrow(/command not run/);
  });

  it('keeps the site locked after a restart when nothing was stored', async () => {
    const first = signedIn();
    await first.fill();
    const next = restarted(first);
    next.tabs.set(42, { id: 42, windowId: 7, url: PROTECTED_ORIGIN + '/dashboard', title: 'Dashboard' });
    await expect(next.assertSecretObservationAllowed(command('snapshot'))).rejects.toThrow(/command not run/);
  });

  it.each([
    ['a damaged entry', { base: 300, sites: [{ origin: PROTECTED_ORIGIN, complete: true, allKnown: true, values: [{ length: 3, fingerprint: 1, digest: 'not-a-digest' }] }] }],
    ['an origin that is not canonical', { base: 300, sites: [{ origin: PROTECTED_ORIGIN + '/path', complete: true, allKnown: true, values: [{ length: 3, fingerprint: 1, digest: 'a'.repeat(64) }] }] }],
    ['a base that would overflow the scan', { base: 2 ** 40, sites: [] }],
    ['the wrong shape', 'text'],
  ])('ignores %s in session storage and stays locked', async (_case, stored) => {
    const h = recoveryHarness(
      { version: 2, origins: [PROTECTED_ORIGIN], tabs: { '42': PROTECTED_ORIGIN } }, undefined,
      { browserGatewaySecretValueChecks: stored },
    );
    await settle();
    h.tabs.set(42, { id: 42, windowId: 7, url: PROTECTED_ORIGIN + '/', title: 'x' });
    await expect(h.assertSecretObservationAllowed(command('snapshot'))).rejects.toThrow(/command not run/);
  });

  it('counts a worker start that finds a protected site, for the weekly measurement', async () => {
    const first = signedIn();
    await first.fill();
    const next = recoveryHarness(structuredClone(first.storage['browserGatewaySecretTaints']), undefined, structuredClone(first.sessionStorage));
    await next.loadSecretTaints();
    expect(next.storage['browserGatewayWorkerRestartStats']).toMatchObject({ lockedStarts: 1, lastRestoredSites: 1 });
    // A worker that finds nothing protected counts nothing.
    const clean = recoveryHarness({ version: 2, origins: [], tabs: {} });
    await clean.loadSecretTaints();
    expect(clean.storage['browserGatewayWorkerRestartStats']).toBeUndefined();
  });
});
