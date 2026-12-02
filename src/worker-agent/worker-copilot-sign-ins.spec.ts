import { describe, expect, it, vi } from 'vitest';
import type { CopilotAccountProfile } from '../shared/types/copilot-account.types';
import { listWorkerCopilotSignIns } from './worker-copilot-sign-ins';

const check = (states: Record<string, 'authenticated' | 'unauthenticated' | 'identity-mismatch' | 'unavailable'>) =>
  vi.fn(async (profile: CopilotAccountProfile) => ({ state: states[profile.id] ?? 'unauthenticated' }));

describe('worker Copilot sign-ins', () => {
  it('reports nothing where Copilot is not installed, so the controller reads it as not reported', async () => {
    const checkBinding = check({});
    expect(await listWorkerCopilotSignIns(['claude', 'codex'], { listHomes: () => ['work'], checkBinding })).toBeUndefined();
    expect(checkBinding).not.toHaveBeenCalled();
  });

  it('always checks the default sign-in, then every profile with a home, with no expected identity', async () => {
    const checkBinding = check({ legacy: 'unauthenticated', work: 'authenticated', old: 'unavailable', other: 'identity-mismatch' });
    const result = await listWorkerCopilotSignIns(['copilot'], { listHomes: () => ['work', 'old', 'other'], checkBinding });
    expect(result).toEqual([
      { profileId: 'legacy', state: 'signed-out' },
      { profileId: 'work', state: 'signed-in' },
      { profileId: 'old', state: 'unknown' },
      { profileId: 'other', state: 'signed-in' },
    ]);
    const profiles = checkBinding.mock.calls.map(([profile]) => profile);
    expect(profiles.map((profile) => [profile.id, profile.expectedLogin, profile.isLegacy ?? false])).toEqual([
      ['legacy', null, true], ['work', null, false], ['old', null, false], ['other', null, false],
    ]);
  });

  it('reports the default sign-in alone when no profile has a home, and reads a check that throws as unknown', async () => {
    const checkBinding = vi.fn(async () => { throw new Error('boom'); });
    expect(await listWorkerCopilotSignIns(['copilot'], { listHomes: () => [], checkBinding })).toEqual([{ profileId: 'legacy', state: 'unknown' }]);
  });

  it('never lists the default twice or more than sixteen profiles', async () => {
    const homes = ['legacy', ...Array.from({ length: 30 }, (_, i) => `acc-${i}`)];
    const result = await listWorkerCopilotSignIns(['copilot'], { listHomes: () => homes, checkBinding: check({}) });
    expect(result).toHaveLength(17);
    expect(result!.filter((entry) => entry.profileId === 'legacy')).toHaveLength(1);
  });
});
