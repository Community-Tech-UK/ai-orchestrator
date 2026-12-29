import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserGatewayResult } from '@contracts/types/browser';
import { AGENT_TAB_IDLE_MS, BrowserAgentTabLedger } from './browser-agent-tab-ledger';
import type { BrowserExistingTabAttachment } from './browser-extension-tab-store';
import { BrowserGatewayResultRecorder } from './browser-gateway-result';
import { BrowserProtectedTabHygiene, describeLockHolders } from './browser-protected-tab-hygiene';
import { currentBrowserSessionOwner, setBrowserSessionUserDataPathProvider, withBrowserSession } from './browser-session-context';

const userData = mkdtempSync(join(tmpdir(), 'aio-tab-hygiene-'));
afterAll(() => rmSync(userData, { recursive: true, force: true }));

vi.mock('../logging/logger', () => ({
  getLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));

afterEach(() => setBrowserSessionUserDataPathProvider(undefined));

const SITE = 'https://portal.example.test';
const NODE = 'node-placeholder';
const PROFILE = 'profilea0001';

// The extension's refused-read text, as background.js words it today.
const BLOCKED_READ = 'browser_secret_observation_blocked_for_tainted_origin: command not run. '
  + 'Secret protection is active because a saved secret was entered on this site and is still in the page. '
  + 'Protection lifts by itself once the page has moved on and the secret is no longer in it; then read again. '
  + 'If it stays, call browser.recover_secret_observation for this tab to ask the user in Harness to restore access.';

function tab(tabId: number, overrides: Partial<BrowserExistingTabAttachment> = {}): BrowserExistingTabAttachment {
  const profileId = `existing-tab:n.${NODE}:p.${PROFILE}:1:${tabId}`;
  return {
    profileId, targetId: `${profileId}:target`, tabId, windowId: 1, nodeId: NODE, extensionInstanceId: PROFILE,
    url: SITE, origin: SITE, title: 'Secret-filled tab', inspectionState: 'secret_tainted',
    allowedOrigins: [{ scheme: 'https', hostPattern: 'portal.example.test', includeSubdomains: false }],
    attachedAt: 1, updatedAt: 1, ...overrides,
  };
}

function harness(tabs: BrowserExistingTabAttachment[], live: string[] = []) {
  let now = 10_000_000;
  const ledger = new BrowserAgentTabLedger(() => now);
  const owners: (string | undefined)[] = [];
  const closeTab = vi.fn(async (request: { instanceId?: string; profileId: string; targetId: string }) => {
    owners.push(currentBrowserSessionOwner());
    return { decision: 'allowed', outcome: 'succeeded', data: { closed: true, targetId: request.targetId }, auditId: 'audit-placeholder' } as BrowserGatewayResult<unknown>;
  });
  const hygiene = new BrowserProtectedTabHygiene({
    tabs: {
      listTabs: () => tabs,
      getTab: (profileId, targetId) => tabs.find((candidate) => candidate.profileId === profileId && candidate.targetId === targetId) ?? null,
    },
    ledger,
    isSessionLive: (instanceId) => live.includes(instanceId),
    closeTab,
    now: () => now,
  });
  return { hygiene, ledger, closeTab, owners, advance: (ms: number) => { now += ms; } };
}

describe('describeLockHolders', () => {
  it('names target ids only and says what to do, leaving the step that asks the user to the caller', () => {
    const text = describeLockHolders(['TEST_TARGET_ONE', 'TEST_TARGET_TWO']);

    expect(text).toContain('TEST_TARGET_ONE, TEST_TARGET_TWO');
    expect(text).toContain('Close these with browser.close_tab, or navigate this tab to another page on the site, then read again.');
    expect(text).not.toContain('recover_secret_observation');
  });

  it('keeps the list short when many tabs hold the lock', () => {
    const text = describeLockHolders(Array.from({ length: 8 }, (_, index) => `TEST_TARGET_${index}`));

    expect(text).toContain('TEST_TARGET_4');
    expect(text).not.toContain('TEST_TARGET_5');
    expect(text).toContain('and 3 more');
  });

  it('survives the redaction the agent-facing result goes through', () => {
    const ids = [tab(11).targetId, tab(12).targetId];
    const recorder = new BrowserGatewayResultRecorder({ record: (entry) => ({ ...entry, id: 'audit-placeholder', createdAt: 1 }) });

    const result = recorder.record({
      context: {}, action: 'snapshot', toolName: 'browser.snapshot', actionClass: 'read', decision: 'allowed', outcome: 'failed',
      summary: 'refused', reason: `${BLOCKED_READ} ${describeLockHolders(ids)}`, data: null,
    });

    for (const id of ids) expect(result.reason).toContain(id);
    expect(result.reason).toContain('browser.recover_secret_observation');
  });
});

describe('the extension still words a refused read the way the hygiene advice expects', () => {
  it('keeps the phrases the advice is placed by', () => {
    const background = readFileSync('resources/browser-extension/background.js', 'utf-8');

    expect(background).toContain('browser_secret_observation_blocked_for_tainted_origin: command not run.');
    expect(background).toContain('Secret protection is active because');
    expect(background).toContain('If it stays, call browser.recover_secret_observation');
  });
});

describe('BrowserProtectedTabHygiene.adviseOnBlockedRead', () => {
  const reading = tab(1);

  it('names the other agent-opened protected tabs of the site ahead of the step that asks the user', () => {
    const stale = tab(2);
    const h = harness([reading, stale]);
    h.ledger.recordOpened(reading.targetId, 'session-a');
    h.ledger.recordOpened(stale.targetId, 'session-old');

    const advised = h.hygiene.adviseOnBlockedRead(reading.profileId, reading.targetId, BLOCKED_READ)!;

    expect(advised).toContain(stale.targetId);
    expect(advised).not.toContain(`${reading.targetId},`);
    expect(advised.indexOf('Close these with browser.close_tab')).toBeLessThan(advised.indexOf('browser.recover_secret_observation'));
    expect(advised.startsWith(BLOCKED_READ.slice(0, 120))).toBe(true);
    expect(advised.endsWith('to ask the user in Harness to restore access.')).toBe(true);
  });

  it('leaves out tabs agents did not open, other sites, other Chrome profiles, other computers and unprotected tabs', () => {
    const others = [
      tab(2), // protected, same site, but James opened it (not in the ledger)
      tab(3, { origin: 'https://other.example.test', url: 'https://other.example.test' }),
      tab(4, { extensionInstanceId: 'profileb0002' }),
      tab(5, { nodeId: 'node-two' }),
      tab(6, { inspectionState: 'readable', title: 'Sign in', url: `${SITE}/login` }),
      tab(7, { suspendedAt: 5 }),
    ];
    const h = harness([reading, ...others]);
    h.ledger.recordOpened(reading.targetId, 'session-a');
    for (const other of others.slice(1)) h.ledger.recordOpened(other.targetId, 'session-old');

    expect(h.hygiene.adviseOnBlockedRead(reading.profileId, reading.targetId, BLOCKED_READ)).toBeUndefined();
  });

  it('only rewrites the extension\'s refusal of a read while the secret is still in a page', () => {
    const stale = tab(2);
    const h = harness([reading, stale]);
    h.ledger.recordOpened(stale.targetId, 'session-old');

    for (const message of [
      'browser_secret_observation_blocked_for_tainted_origin: result withheld. It contained a secret Harness typed on this site.',
      'browser_secret_observation_blocked_for_tainted_origin: command not run. A saved secret was typed on this site earlier and can no longer be checked.',
      'browser_extension_command_timeout',
    ]) {
      expect(h.hygiene.adviseOnBlockedRead(reading.profileId, reading.targetId, message)).toBeUndefined();
    }
  });
});

describe('BrowserProtectedTabHygiene.closeIdleLockHolders', () => {
  const filling = tab(1);

  it('closes protected agent-opened tabs of the site that no live session used for 15 minutes', async () => {
    const stale = tab(2);
    const h = harness([filling, stale], ['session-a']);
    h.ledger.recordOpened(stale.targetId, 'session-old');
    h.advance(AGENT_TAB_IDLE_MS + 1);

    await h.hygiene.closeIdleLockHolders(filling.profileId, filling.targetId);

    expect(h.closeTab).toHaveBeenCalledTimes(1);
    expect(h.closeTab).toHaveBeenCalledWith({ instanceId: 'session-old', profileId: stale.profileId, targetId: stale.targetId });
  });

  it('never closes the tab being filled, even when it is protected and agent-opened', async () => {
    const h = harness([filling], ['session-a']);
    h.ledger.recordOpened(filling.targetId, 'session-a');
    h.advance(AGENT_TAB_IDLE_MS * 4);

    await h.hygiene.closeIdleLockHolders(filling.profileId, filling.targetId);

    expect(h.closeTab).not.toHaveBeenCalled();
  });

  it('never closes a tab a live session used within 15 minutes', async () => {
    const busy = tab(2);
    const h = harness([filling, busy], ['session-a']);
    h.ledger.recordOpened(busy.targetId, 'session-a');
    h.advance(AGENT_TAB_IDLE_MS - 1_000);

    await h.hygiene.closeIdleLockHolders(filling.profileId, filling.targetId);

    expect(h.closeTab).not.toHaveBeenCalled();
  });

  it('closes a tab whose recent user is not a live session any more', async () => {
    const abandoned = tab(2);
    const h = harness([filling, abandoned], []);
    h.ledger.recordOpened(abandoned.targetId, 'session-gone');
    h.advance(1_000);

    await h.hygiene.closeIdleLockHolders(filling.profileId, filling.targetId);

    expect(h.closeTab).toHaveBeenCalledTimes(1);
  });

  it('never closes a tab James opened, another site\'s tab, or an unprotected tab', async () => {
    const h = harness([
      filling,
      tab(2), // James opened it: not in the ledger
      tab(3, { origin: 'https://other.example.test', url: 'https://other.example.test' }),
      tab(4, { inspectionState: 'readable', title: 'Page', url: `${SITE}/page` }),
    ]);
    for (const targetId of [tab(3).targetId, tab(4).targetId]) h.ledger.recordOpened(targetId, 'session-old');
    h.advance(AGENT_TAB_IDLE_MS * 4);

    await h.hygiene.closeIdleLockHolders(filling.profileId, filling.targetId);

    expect(h.closeTab).not.toHaveBeenCalled();
  });

  it('closes as the session the tab is held for, so the extension accepts the command', async () => {
    setBrowserSessionUserDataPathProvider(() => userData);
    const stale = tab(2);
    const h = harness([filling, stale]);
    h.ledger.recordOpened(stale.targetId, 'session-old');
    h.advance(AGENT_TAB_IDLE_MS + 1);

    await h.hygiene.closeIdleLockHolders(filling.profileId, filling.targetId);

    expect(h.owners).toEqual([withBrowserSession(userData, 'session-old', () => currentBrowserSessionOwner())]);
  });

  it('carries on to the next tab when one will not close', async () => {
    const first = tab(2);
    const second = tab(3);
    const h = harness([filling, first, second]);
    for (const stale of [first, second]) h.ledger.recordOpened(stale.targetId, 'session-old');
    h.advance(AGENT_TAB_IDLE_MS + 1);
    h.closeTab.mockRejectedValueOnce(new Error('browser_dialog_open'));

    await h.hygiene.closeIdleLockHolders(filling.profileId, filling.targetId);

    expect(h.closeTab).toHaveBeenCalledTimes(2);
  });
});

describe('BrowserProtectedTabHygiene.closeEndedSessionTabs', () => {
  it('closes the protected tabs the ended session opened', async () => {
    const mine = tab(1);
    const h = harness([mine]);
    h.ledger.recordOpened(mine.targetId, 'session-a');

    await h.hygiene.closeEndedSessionTabs('session-a');

    expect(h.closeTab).toHaveBeenCalledWith({ instanceId: 'session-a', profileId: mine.profileId, targetId: mine.targetId });
  });

  it('leaves tabs that are no longer protected, tabs it did not open, and tabs James opened', async () => {
    const released = tab(1, { inspectionState: 'readable', title: 'Dashboard', url: `${SITE}/home` });
    const another = tab(2);
    const jamesTab = tab(3);
    const h = harness([released, another, jamesTab]);
    h.ledger.recordOpened(released.targetId, 'session-a');
    h.ledger.recordOpened(another.targetId, 'session-b');
    h.ledger.recordUsed(jamesTab.targetId, 'session-a', Date.now()); // used by the session, but never opened by an agent

    await h.hygiene.closeEndedSessionTabs('session-a');

    expect(h.closeTab).not.toHaveBeenCalled();
  });

  it('leaves a tab another live session has taken over, but closes one a gone session last used', async () => {
    const takenOver = tab(1);
    const lastUsedByGone = tab(2);
    const h = harness([takenOver, lastUsedByGone], ['session-b']);
    h.ledger.recordOpened(takenOver.targetId, 'session-a');
    h.ledger.recordUsed(takenOver.targetId, 'session-b', Date.now());
    h.ledger.recordOpened(lastUsedByGone.targetId, 'session-a');
    h.ledger.recordUsed(lastUsedByGone.targetId, 'session-gone', Date.now());

    await h.hygiene.closeEndedSessionTabs('session-a');

    expect(h.closeTab).toHaveBeenCalledTimes(1);
    expect(h.closeTab).toHaveBeenCalledWith({ instanceId: 'session-gone', profileId: lastUsedByGone.profileId, targetId: lastUsedByGone.targetId });
  });
});
