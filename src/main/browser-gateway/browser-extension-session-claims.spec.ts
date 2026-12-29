import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const sourcePath = 'resources/browser-extension/browser-session-claims.js';

function harness() {
  let now = 1_000;
  const stored: Record<string, unknown> = {};
  const storage = {
    get: async (key: string) => ({ [key]: stored[key] }),
    set: async (value: Record<string, unknown>) => { Object.assign(stored, structuredClone(value)); },
  };
  const make = () => runInNewContext(`${readFileSync(sourcePath, 'utf8')}; createBrowserSessionClaims`, {})({
    storage, now: () => now, leaseMs: 30_000,
  }) as {
    authorize: (command: Record<string, unknown>) => Promise<boolean>;
    heldByAnotherSession: (command: Record<string, unknown>) => Promise<boolean>;
    rememberOpened: (command: Record<string, unknown>, result: unknown) => Promise<void>;
    forget: (tabId: number) => Promise<void>;
  };
  return { make, later: (ms: number) => { now += ms; } };
}

const command = (owner: string | undefined, tabId = 7) => ({
  command: 'snapshot', target: { tabId }, ...(owner ? { sessionOwner: owner } : {}),
});

describe('shared Chrome session tab claims', () => {
  it('allows each session its own tab and refuses taking another session\'s tab across native links', async () => {
    const claims = harness().make();
    // true: the claim for the command's session is saved, so the command's result can say who holds the tab.
    await expect(claims.authorize(command('SESSION_A_PLACEHOLDER'))).resolves.toBe(true);
    await expect(claims.authorize(command('SESSION_A_PLACEHOLDER'))).resolves.toBe(true);
    await expect(claims.authorize(command('SESSION_B_PLACEHOLDER'))).rejects.toThrow(/browser_tab_held_by_another_session/);
    await expect(claims.authorize(command('SESSION_B_PLACEHOLDER', 8))).resolves.toBe(true);
    await expect(claims.authorize(command(undefined))).rejects.toThrow(/browser_tab_held_by_another_session/);
    // No owner, or no tab: nothing is claimed.
    await expect(claims.authorize(command(undefined, 9))).resolves.toBe(false);
    await expect(claims.authorize({ command: 'open_tab', sessionOwner: 'SESSION_A_PLACEHOLDER' })).resolves.toBe(false);
  });

  it('runs a command that requires a held claim only for the session already holding the tab, never claiming it afresh', async () => {
    const fixture = harness();
    const claims = fixture.make();
    const heldOnly = (owner: string | undefined, tabId = 7) => ({ ...command(owner, tabId), payload: { claimMustBeHeld: true } });
    // No claim at all (an extension reload clears Chrome's session store): refused, and nothing is saved.
    await expect(claims.authorize(heldOnly('SESSION_A_PLACEHOLDER'))).rejects.toThrow('browser_session_claim_not_held');
    await expect(claims.authorize(heldOnly(undefined))).rejects.toThrow('browser_session_claim_not_held');
    await expect(claims.heldByAnotherSession(command('SESSION_B_PLACEHOLDER'))).resolves.toBe(false);
    // Held by the session: it runs and renews that claim.
    await expect(claims.authorize(command('SESSION_A_PLACEHOLDER'))).resolves.toBe(true);
    await expect(claims.authorize(heldOnly('SESSION_A_PLACEHOLDER'))).resolves.toBe(true);
    // Held by another session: the usual refusal.
    await expect(claims.authorize(heldOnly('SESSION_B_PLACEHOLDER'))).rejects.toThrow('browser_tab_held_by_another_session');
    // The claim ran out: refused again, not claimed afresh.
    fixture.later(30_001);
    await expect(claims.authorize(heldOnly('SESSION_A_PLACEHOLDER'))).rejects.toThrow('browser_session_claim_not_held');
    await expect(claims.heldByAnotherSession(command('SESSION_B_PLACEHOLDER'))).resolves.toBe(false);
  });

  it('saves no claim when the save fails (the command is refused)', async () => {
    const claims = runInNewContext(`${readFileSync(sourcePath, 'utf8')}; createBrowserSessionClaims`, {})({
      storage: { get: async () => ({}), set: async () => { throw new Error('quota'); } }, now: () => 1_000,
    }) as { authorize: (command: Record<string, unknown>) => Promise<boolean> };
    await expect(claims.authorize(command('SESSION_A_PLACEHOLDER'))).rejects.toThrow('quota');
  });

  it('keeps claims across extension restarts and expires an idle session', async () => {
    const fixture = harness();
    await fixture.make().authorize(command('SESSION_A_PLACEHOLDER'));
    const restarted = fixture.make();
    await expect(restarted.authorize(command('SESSION_B_PLACEHOLDER'))).rejects.toThrow(/browser_tab_held/);
    fixture.later(30_001);
    await expect(restarted.authorize(command('SESSION_B_PLACEHOLDER'))).resolves.toBe(true);
  });

  it('claims a newly opened tab before publishing it, and removes the claim when Chrome closes it', async () => {
    const claims = harness().make();
    await claims.rememberOpened({ command: 'open_tab', sessionOwner: 'SESSION_A_PLACEHOLDER' }, { tabId: 8 });
    await expect(claims.authorize(command('SESSION_B_PLACEHOLDER', 8))).rejects.toThrow(/browser_tab_held/);
    await claims.forget(8);
    await expect(claims.authorize(command('SESSION_B_PLACEHOLDER', 8))).resolves.toBe(true);
  });

  it('answers who holds a tab before the command is queued, without claiming it', async () => {
    const fixture = harness();
    const claims = fixture.make();
    await expect(claims.heldByAnotherSession(command('SESSION_B_PLACEHOLDER'))).resolves.toBe(false);
    await expect(claims.authorize(command('SESSION_A_PLACEHOLDER'))).resolves.toBe(true);
    await expect(claims.heldByAnotherSession(command('SESSION_A_PLACEHOLDER'))).resolves.toBe(false);
    await expect(claims.heldByAnotherSession(command('SESSION_B_PLACEHOLDER'))).resolves.toBe(true);
    await expect(claims.heldByAnotherSession(command(undefined))).resolves.toBe(true);
    await expect(claims.heldByAnotherSession({ command: 'open_tab' })).resolves.toBe(false);
    fixture.later(30_001);
    await expect(claims.heldByAnotherSession(command('SESSION_B_PLACEHOLDER'))).resolves.toBe(false);
  });

  it('does not let a rejected claim poison later work on another tab', async () => {
    const claims = harness().make();
    await claims.authorize(command('SESSION_A_PLACEHOLDER'));
    await claims.authorize(command('SESSION_B_PLACEHOLDER')).catch(() => undefined);
    await expect(claims.authorize(command('SESSION_B_PLACEHOLDER', 9))).resolves.toBe(true);
  });
});
