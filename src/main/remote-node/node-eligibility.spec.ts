import { afterEach, describe, expect, it } from 'vitest';
import type { WorkerNodeSignIn } from '../../shared/types/worker-node.types';
import { isUsableSignIn, nodeHasAccountReady, nodeHasFolder, nodeSignInState, setClaudeTokenCoverage } from './node-eligibility';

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

describe('a GitHub Copilot account', () => {
  it('reads the computer\'s own Copilot list: an unlisted account is signed out, and no list at all is unreported', () => {
    const caps = { copilotSignIns: [{ profileId: 'work', state: 'signed-in' as const }, { profileId: 'old', state: 'unknown' as const }] };
    expect(nodeSignInState(caps, 'copilot', 'work')).toBe('signed-in');
    expect(nodeSignInState(caps, 'copilot', 'old')).toBe('unknown');
    expect(nodeSignInState(caps, 'copilot', 'other')).toBe('signed-out');
    expect(nodeSignInState({ signIns: [] }, 'copilot', 'work')).toBe('unreported');
  });

  it('is not read from the Claude and Codex list', () => {
    const caps = { signIns: [{ provider: 'codex' as const, profileId: 'work', state: 'signed-in' as const }] };
    expect(nodeSignInState(caps, 'copilot', 'work')).toBe('unreported');
    expect(nodeSignInState({ ...caps, copilotSignIns: [] }, 'copilot', 'work')).toBe('signed-out');
  });
});

describe('a Claude account on its one-year token', () => {
  afterEach(() => setClaudeTokenCoverage(null));

  it('is signed in on a computer that can hold the token, whatever that computer\'s own login store says', () => {
    setClaudeTokenCoverage((profileId) => profileId === 'max-a-1a2b');
    const holds = { claudeToken: 1 as const, signIns: [] };
    expect(nodeSignInState(holds, 'claude', 'max-a-1a2b')).toBe('signed-in');
    expect(nodeHasAccountReady(holds, 'claude', 'max-a-1a2b')).toBe(true);
    expect(nodeSignInState({ ...holds, claudeToken: undefined }, 'claude', 'max-a-1a2b')).toBe('signed-out');
    expect(nodeSignInState(holds, 'claude', 'max-b-1a2b')).toBe('signed-out');
    expect(nodeSignInState({ claudeToken: 1 }, 'claude', 'max-b-1a2b')).toBe('unreported');
  });

  it('never makes a Codex account look signed in, and does nothing without the coverage installed', () => {
    setClaudeTokenCoverage(() => true);
    expect(nodeSignInState({ claudeToken: 1, signIns: [] }, 'codex', 'max-a-1a2b')).toBe('signed-out');
    setClaudeTokenCoverage(null);
    expect(nodeSignInState({ claudeToken: 1, signIns: [] }, 'claude', 'max-a-1a2b')).toBe('signed-out');
  });
});

describe('a folder on a computer', () => {
  const windows = { workingDirectories: ['C:\\work'] };
  const posix = { workingDirectories: ['/srv/work/'] };

  it('is inside an allowed folder with either slash and any drive-letter case', () => {
    expect(nodeHasFolder(windows, 'c:/work/repo')).toBe(true);
    expect(nodeHasFolder(windows, 'C:\\WORK\\repo\\')).toBe(true);
    expect(nodeHasFolder(posix, '/srv/work')).toBe(true);
    expect(nodeHasFolder(windows, 'C:\\work-other')).toBe(false);
  });

  it('resolves "." and ".." first, as the worker does, so a path cannot climb out of an allowed folder', () => {
    expect(nodeHasFolder(windows, 'C:\\work\\..\\Windows')).toBe(false);
    expect(nodeHasFolder(posix, '/srv/work/../../etc')).toBe(false);
    expect(nodeHasFolder(posix, '/srv/work/./a/../repo')).toBe(true);
  });
});
