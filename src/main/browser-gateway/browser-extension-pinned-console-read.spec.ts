/**
 * A console read that names an origin (the live-test sample read) touches only the top document that was on that
 * origin when the read began. The real extension code runs in a VM; Chrome's frame lookup, page scripts and tab control
 * are scripted.
 */
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { recoveryHarness, settle, type TestCommand } from './browser-secret-recovery.testutil';

const FIXTURE = 'http://127.0.0.1:8123';
const DOC = 'doc-fixture-1';

interface Injection {
  func: { name: string };
  target: { tabId: number; documentIds?: string[] };
  args?: unknown[];
}

async function setup(options: { frame?: Record<string, unknown> | null; pageOrigin?: string; answerDocumentId?: string } = {}) {
  const h = recoveryHarness({ version: 2, origins: [], tabs: {} });
  await settle();
  await h.setGatewayEnabled(true);
  h.tabs.set(42, { id: 42, windowId: 7, url: FIXTURE + '/login', title: 'Fixture' });
  const startControlledTab = vi.fn(async () => 'token');
  h.context['startControlledTab'] = startControlledTab;
  h.context['stopControlledTab'] = async () => undefined;
  const frame = options.frame === undefined
    ? { frameId: 0, documentId: DOC, documentLifecycle: 'active', url: FIXTURE + '/login' }
    : options.frame;
  (h.chrome.webNavigation as Record<string, unknown>)['getFrame'] = vi.fn(async () => frame);
  // A fixture page with a cross-origin frame inside it, and a frame of a document the tab has left.
  const allFrames = vi.fn(async () => [
    ...(frame ? [frame] : []),
    { frameId: 3, documentId: 'doc-inner', parentDocumentId: DOC, documentLifecycle: 'active', url: 'https://frame.example/' },
    { frameId: 5, documentId: 'doc-cached', parentDocumentId: 'doc-left', documentLifecycle: 'cached', url: 'https://cached.example/' },
  ]);
  h.chrome.webNavigation.getAllFrames.mockImplementation(allFrames as never);
  const injections: Injection[] = [];
  h.chrome.scripting.executeScript.mockImplementation(async (input: Injection) => {
    injections.push(input);
    if (input.func.name === 'credentialFrameOriginProbe') {
      const originOf: Record<string, string> = { [DOC]: FIXTURE, 'doc-inner': 'https://frame.example' };
      return (input.target.documentIds ?? [DOC, 'doc-inner']).map((documentId) => ({ frameId: 0, documentId, result: { origin: originOf[documentId] } }));
    }
    if (input.func.name !== 'readCaptureScript') return [{ frameId: 0, result: { installed: true } }];
    // The real page-side reader, run on a page whose origin the test chooses.
    const page = {
      location: { origin: options.pageOrigin ?? FIXTURE },
      window: { __harnessBrowserCapture: { installed: true, console: [{ seq: 1, type: 'log', text: 'page text' }] } },
    };
    const value = runInNewContext(`(${String(h.context['readCaptureScript'])})(...args)`, { ...page, args: input.args ?? [] });
    return [{ frameId: 0, documentId: options.answerDocumentId ?? DOC, result: value }];
  });
  const read = (payload?: Record<string, unknown>) => h.run({
    id: 'console-1', command: 'console_messages', target: { tabId: 42 }, ...(payload ? { payload } : {}),
  } as TestCommand);
  const reads = () => injections.filter((input) => input.func.name === 'readCaptureScript');
  return { h, read, injections, reads, startControlledTab, allFrames };
}

describe('console_messages pinned to an origin', () => {
  it('installs the capture and reads only in the checked document, without driving the tab', async () => {
    const { read, injections, startControlledTab } = await setup();
    expect(await read({ expectedOrigin: FIXTURE })).toMatchObject({ ok: true });
    expect(injections.map((input) => [input.func.name, input.target])).toEqual([
      ['installCaptureScript', { tabId: 42, documentIds: [DOC] }],
      ['readCaptureScript', { tabId: 42, documentIds: [DOC] }],
    ]);
    expect(injections[1]!.args?.[3]).toBe(FIXTURE);
    expect(startControlledTab).not.toHaveBeenCalled();
  });

  it.each([
    ['the tab is on another origin', { frame: { frameId: 0, documentId: DOC, documentLifecycle: 'active', url: 'https://portal.example.com/' } }],
    ['the document is not the active one', { frame: { frameId: 0, documentId: DOC, documentLifecycle: 'prerender', url: FIXTURE + '/' } }],
    ['Chrome reports no top frame', { frame: null }],
  ])('refuses, running no page code, when %s', async (_name, options) => {
    const { h, read, injections, startControlledTab } = await setup(options);
    // The extension's own steps before any read (its protection checks look at the tab) do not run either.
    const releaseIfClear = vi.fn(async () => undefined);
    const taintOrigin = vi.fn(async () => null);
    h.context['releaseSecretProtectionIfClear'] = releaseIfClear;
    h.context['targetSecretTaintOrigin'] = taintOrigin;
    expect(await read({ expectedOrigin: FIXTURE })).toMatchObject({ ok: false, error: expect.stringMatching(/browser_read_origin_changed_before_dispatch/) });
    expect(injections).toHaveLength(0);
    expect(startControlledTab).not.toHaveBeenCalled();
    expect(releaseIfClear).not.toHaveBeenCalled();
    expect(taintOrigin).not.toHaveBeenCalled();
  });

  it('on a protected page, is refused without the automatic release check (it reads every frame of every tab on the site)', async () => {
    const { h, read, injections } = await setup();
    const runtime = h.context as unknown as { rememberSecretValueCheck: (origin: string, value: string) => Promise<void> };
    await runtime.rememberSecretValueCheck(FIXTURE, 'TEST_ONLY_FILLED_VALUE_9c1e');
    await h.markSecretTaint(42, FIXTURE);

    const reply = await read({ expectedOrigin: FIXTURE });

    expect(reply).toMatchObject({ ok: false, error: expect.stringMatching(/browser_secret_observation_blocked_for_tainted_origin/) });
    expect(injections.map((input) => input.func.name)).toEqual([]);
    expect(h.secretTaintedTabs.get('42')).toBe(FIXTURE);
  });

  it('while another site is protected, probes only the checked document and the frames inside it', async () => {
    const { h, read, injections } = await setup();
    await h.markSecretTaint(7, 'https://test-only-elsewhere.example');
    injections.length = 0;

    expect(await read({ expectedOrigin: FIXTURE })).toMatchObject({ ok: true });
    const probes = injections.filter((input) => input.func.name === 'credentialFrameOriginProbe');
    expect(probes.length).toBeGreaterThan(0);
    for (const probe of probes) expect(probe.target).toEqual({ tabId: 42, documentIds: [DOC, 'doc-inner'] });
    const rest = injections.filter((input) => input.func.name !== 'credentialFrameOriginProbe');
    for (const input of rest) expect(input.target).toEqual({ tabId: 42, documentIds: [DOC] });
  });

  it('probes no frame once the tab has left the checked document, and reads nothing', async () => {
    const { h, read, injections, allFrames } = await setup();
    await h.markSecretTaint(7, 'https://test-only-elsewhere.example');
    injections.length = 0;
    // The tab moves to a real site after the first check: Chrome's frame list shows a new top document.
    allFrames.mockResolvedValue([{ frameId: 0, documentId: 'doc-next', documentLifecycle: 'active', url: 'https://portal.example.com/' }] as never);

    expect(await read({ expectedOrigin: FIXTURE })).toMatchObject({ ok: false });
    expect(injections.filter((input) => input.func.name === 'credentialFrameOriginProbe')).toHaveLength(0);
    expect(injections.filter((input) => input.func.name === 'readCaptureScript')).toHaveLength(0);
  });

  it('refuses at the protection check, probing nothing, when the tab left the pinned origin after the first check', async () => {
    const { h, read, injections } = await setup();
    await h.markSecretTaint(7, 'https://test-only-elsewhere.example');
    injections.length = 0;
    const getFrame = h.chrome.webNavigation.getFrame as unknown as ReturnType<typeof vi.fn>;
    // The first check sees the fixture; every later look sees a real site.
    getFrame.mockResolvedValueOnce({ frameId: 0, documentId: DOC, documentLifecycle: 'active', url: FIXTURE + '/login' })
      .mockResolvedValue({ frameId: 0, documentId: 'doc-next', documentLifecycle: 'active', url: 'https://portal.example.com/' });

    expect(await read({ expectedOrigin: FIXTURE })).toMatchObject({ ok: false, error: expect.stringMatching(/browser_read_origin_changed_before_dispatch/) });
    expect(injections).toHaveLength(0);
  });

  it('returns nothing, and probes no frame, when the tab leaves the page right after the read', async () => {
    const { h, read, injections } = await setup();
    await h.markSecretTaint(7, 'https://test-only-elsewhere.example');
    injections.length = 0;
    const inner = h.chrome.scripting.executeScript.getMockImplementation()!;
    h.chrome.scripting.executeScript.mockImplementation(async (input: Injection) => {
      const answer = await inner(input as never);
      if (input.func.name === 'readCaptureScript') {
        (h.chrome.webNavigation.getFrame as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(
          { frameId: 0, documentId: 'doc-next', documentLifecycle: 'active', url: 'https://portal.example.com/' });
      }
      return answer;
    });

    const reply = await read({ expectedOrigin: FIXTURE });
    // Refused as a page that changed, never reported as the protection's refusal.
    expect(reply).toMatchObject({ ok: false, error: 'browser_read_document_changed' });
    expect(JSON.stringify(reply)).not.toContain('page text');
    const afterRead = injections.slice(injections.findIndex((input) => input.func.name === 'readCaptureScript') + 1);
    expect(afterRead).toHaveLength(0);
  });

  it('returns nothing when the page is replaced by another one on the same fixture origin right after the read', async () => {
    const { h, read, reads } = await setup();
    const inner = h.chrome.scripting.executeScript.getMockImplementation()!;
    h.chrome.scripting.executeScript.mockImplementation(async (input: Injection) => {
      const answer = await inner(input as never);
      if (input.func.name === 'readCaptureScript') {
        (h.chrome.webNavigation.getFrame as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(
          { frameId: 0, documentId: 'doc-next', documentLifecycle: 'active', url: FIXTURE + '/next' });
      }
      return answer;
    });

    const reply = await read({ expectedOrigin: FIXTURE });
    expect(reads()[0]!.target.documentIds).toEqual([DOC]);
    expect(reply).toMatchObject({ ok: false, error: 'browser_read_document_changed' });
    expect(JSON.stringify(reply)).not.toContain('page text');
  });

  it('reads nothing when the page is replaced on the same fixture origin after the first check', async () => {
    const { h, read, reads } = await setup();
    const getFrame = h.chrome.webNavigation.getFrame as unknown as ReturnType<typeof vi.fn>;
    // The first check sees the fixture page; every later look sees a new page on the same origin.
    getFrame.mockResolvedValueOnce({ frameId: 0, documentId: DOC, documentLifecycle: 'active', url: FIXTURE + '/login' })
      .mockResolvedValue({ frameId: 0, documentId: 'doc-next', documentLifecycle: 'active', url: FIXTURE + '/next' });

    expect(await read({ expectedOrigin: FIXTURE })).toMatchObject({ ok: false, error: 'browser_read_document_changed' });
    expect(reads()).toHaveLength(0);
  });

  it('refuses as a changed page, never as protected, when the tab moves while it is being classified', async () => {
    const { h, read, injections } = await setup();
    await h.markSecretTaint(7, 'https://test-only-elsewhere.example');
    injections.length = 0;
    // The probe of the checked document fails because the tab has just loaded a real site.
    h.chrome.scripting.executeScript.mockImplementation(async (input: Injection) => {
      injections.push(input);
      (h.chrome.webNavigation.getFrame as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(
        { frameId: 0, documentId: 'doc-next', documentLifecycle: 'active', url: 'https://portal.example.com/' });
      throw new Error('No document with id ' + DOC);
    });

    expect(await read({ expectedOrigin: FIXTURE })).toMatchObject({ ok: false, error: 'browser_read_document_changed' });
    expect(injections.every((input) => input.func.name === 'credentialFrameOriginProbe'
      && JSON.stringify(input.target) === JSON.stringify({ tabId: 42, documentIds: [DOC, 'doc-inner'] }))).toBe(true);
  });

  it('returns nothing when the tab leaves the page during the last check of a clean page, after the read', async () => {
    const { h, read, injections } = await setup();
    await h.markSecretTaint(7, 'https://test-only-elsewhere.example');
    injections.length = 0;
    let captured = false;
    let moved = false;
    const inner = h.chrome.scripting.executeScript.getMockImplementation()!;
    h.chrome.scripting.executeScript.mockImplementation(async (input: Injection) => {
      const answer = await inner(input as never);
      if (input.func.name === 'readCaptureScript') captured = true;
      // The frame probe still answers for the checked page, but the tab loads a real site as it does.
      if (captured && input.func.name === 'credentialFrameOriginProbe') {
        moved = true;
        (h.chrome.webNavigation.getFrame as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(
          { frameId: 0, documentId: 'doc-next', documentLifecycle: 'active', url: 'https://portal.example.com/' });
      }
      return answer;
    });

    const reply = await read({ expectedOrigin: FIXTURE });
    expect(moved).toBe(true);
    expect(reply).toMatchObject({ ok: false, error: 'browser_read_document_changed' });
    expect(JSON.stringify(reply)).not.toContain('page text');
  });

  it('returns nothing when the answer came from another document', async () => {
    const { read } = await setup({ answerDocumentId: 'doc-elsewhere-2' });
    const reply = await read({ expectedOrigin: FIXTURE });
    expect(reply).toMatchObject({ ok: false, error: expect.stringMatching(/browser_read_document_changed/) });
    expect(JSON.stringify(reply)).not.toContain('page text');
  });

  it('returns nothing when the page itself is on another origin', async () => {
    const { read } = await setup({ pageOrigin: 'https://portal.example.com' });
    const reply = await read({ expectedOrigin: FIXTURE });
    expect(reply).toMatchObject({ ok: false, error: expect.stringMatching(/browser_read_document_changed/) });
    expect(JSON.stringify(reply)).not.toContain('page text');
  });

  it.each(['http://127.0.0.1:8123/path', 'not a url', 7])('refuses a pin that is not a bare origin (%s)', async (pin) => {
    const { read, injections } = await setup();
    expect(await read({ expectedOrigin: pin })).toMatchObject({ ok: false, error: expect.stringMatching(/browser_read_expected_origin_invalid/) });
    expect(injections).toHaveLength(0);
  });

  it('reads only for a session that already holds the tab, never claiming it afresh (a reload clears every claim)', async () => {
    const { h, injections } = await setup();
    const asSession = (id: string, command: string, payload?: Record<string, unknown>) => h.run({
      id, command, target: { tabId: 42 }, sessionOwner: 'SESSION_A_PLACEHOLDER', ...(payload ? { payload } : {}),
    } as TestCommand, { sessionScoped: true });
    const pinnedRead = { expectedOrigin: FIXTURE, claimMustBeHeld: true };
    // An empty claim store, as after an extension reload: refused before anything looks at the page, nothing claimed.
    expect(await asSession('console-held-1', 'console_messages', pinnedRead)).toMatchObject({
      ok: false, sessionClaimed: false, error: 'browser_session_claim_not_held',
    });
    expect(injections).toHaveLength(0);
    expect(JSON.stringify(h.sessionStorage['browserGatewaySessionClaims'] ?? {})).not.toContain('SESSION_A_PLACEHOLDER');
    // Once the session itself holds the tab, the same read runs for it.
    expect(await asSession('claim-1', 'claim_tab')).toMatchObject({ ok: true });
    expect(await asSession('console-held-2', 'console_messages', pinnedRead)).toMatchObject({ ok: true, sessionClaimed: true });
  });

  it('reads as before, under tab control, when no origin is named', async () => {
    const { read, reads, startControlledTab } = await setup();
    expect(await read()).toMatchObject({ ok: true });
    expect(startControlledTab).toHaveBeenCalledTimes(1);
    expect(reads()[0]!.target).toEqual({ tabId: 42 });
  });
});
