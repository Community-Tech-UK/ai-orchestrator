import { describe, expect, it } from 'vitest';
import type { WorkerNodeSignIn } from '../../shared/types/worker-node.types';
import { isUsableSignIn, nodeHasAccountReady, nodeSignInState } from './node-eligibility';

const signIns = (...entries: Pick<WorkerNodeSignIn, 'state'>[]): { signIns: WorkerNodeSignIn[] } => ({
  signIns: entries.map((entry, index) => ({ provider: 'codex', profileId: `acc-${index}`, ...entry })),
});

describe('sign-in states a computer reports', () => {
  it('uses a sign-in that is signed in or ending soon, and not one that is missing, expired or unread', () => {
    expect(['signed-in', 'expiring'].every((state) => isUsableSignIn(state as WorkerNodeSignIn['state']))).toBe(true);
    expect(['signed-out', 'expired', 'unknown', 'unreported'].some((state) => isUsableSignIn(state as WorkerNodeSignIn['state']))).toBe(false);
  });

  it('reads an unlisted account as missing, and a worker that has not reported as unreported', () => {
    expect(nodeSignInState(signIns({ state: 'expiring' }), 'codex', 'acc-0')).toBe('expiring');
    expect(nodeSignInState(signIns({ state: 'expiring' }), 'codex', 'other')).toBe('signed-out');
    expect(nodeSignInState({}, 'codex', 'acc-0')).toBe('unreported');
  });

  it('prefers a computer where the account is signed in, not merely one that has a home for it', () => {
    const home = { accountProfileIds: { codex: ['acc-0'] } };
    expect(nodeHasAccountReady({ ...signIns({ state: 'signed-in' }), ...home }, 'codex', 'acc-0')).toBe(true);
    expect(nodeHasAccountReady({ ...signIns({ state: 'expiring' }), ...home }, 'codex', 'acc-0')).toBe(true);
    expect(nodeHasAccountReady({ ...signIns({ state: 'expired' }), ...home }, 'codex', 'acc-0')).toBe(false);
    expect(nodeHasAccountReady({ ...signIns({ state: 'signed-out' }), ...home }, 'codex', 'acc-0')).toBe(false);
  });

  it('falls back to the home for a worker that has not reported, and for MiMo, which reports no sign-ins', () => {
    expect(nodeHasAccountReady({ accountProfileIds: { codex: ['acc-0'] } }, 'codex', 'acc-0')).toBe(true);
    expect(nodeHasAccountReady({}, 'codex', 'acc-0')).toBe(false);
    expect(nodeHasAccountReady({ ...signIns({ state: 'signed-out' }), accountProfileIds: { opencode: ['mimo'] } }, 'opencode', 'mimo')).toBe(true);
  });
});
