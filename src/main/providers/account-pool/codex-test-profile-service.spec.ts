import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultProviderAccountPools, type ProviderAccountProfile } from '../../../shared/types/provider-account.types';
import { CODEX_TEST_PROFILE_APPROVED_IDENTITIES } from '../../../shared/types/codex-test-profile.types';
import { CodexTestProfileService, type CodexTestProfileDeps } from './codex-test-profile-service';
import { ProviderAccountStore } from './provider-account-store';

const log = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../../logging/logger', () => ({ getLogger: () => log }));

const APPROVED = CODEX_TEST_PROFILE_APPROVED_IDENTITIES[0]!;

function legacy(): ProviderAccountProfile {
  return {
    id: 'legacy', provider: 'codex', label: 'Existing sign-in', expectedIdentity: null, expectedAccountKey: null, planLabel: null,
    priority: 0, enabled: true, automationPolicy: 'allow-routed', isLegacy: true, createdAt: 1, updatedAt: 1,
  };
}

/** The real store over an in-memory list, so profile creation, ids and removal rules are the real ones. */
function makeStore(initial: ProviderAccountProfile[], acknowledged = true) {
  const state = { profiles: [...initial] };
  const pools = defaultProviderAccountPools();
  if (acknowledged) pools.codex.acknowledgedOwnershipAt = 1;
  const store = new ProviderAccountStore({
    read: () => ({ profiles: state.profiles, pools }),
    write: (update) => { if (update.profiles) state.profiles = update.profiles; },
    now: () => 1_000,
    randomSuffix: (() => { let n = 0; return () => `s${n++}`; })(),
  });
  return { state, store };
}

describe('CodexTestProfileService', () => {
  let dir: string;
  let filePath: string;
  let fake: ReturnType<typeof makeStore>;
  let now: number;
  let live: Set<string>;
  let inUse: string[];
  let homes: Map<string, { signedIn: boolean }>;
  let invalidated: string[];
  let nextId: number;
  /** Which queue item each session works for; a session that is not listed is not a live-test worker. */
  let items: Map<string, string>;

  const deps = (): CodexTestProfileDeps => ({
    store: fake.store,
    filePath,
    scopeOf: (id) => (items.has(id) ? { runId: 'run-1', itemId: items.get(id)! } : null),
    isInstanceLive: (id) => live.has(id),
    profilesInUse: () => inUse,
    homeHasSignIn: (id) => homes.get(id)?.signedIn ?? false,
    removeHome: (id) => homes.delete(id),
    invalidateBinding: (id) => { invalidated.push(id); },
    now: () => now,
    newFixtureId: () => `00000${nextId++}-0000`,
  });
  const make = () => new CodexTestProfileService(deps());

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-test-profile-'));
    filePath = path.join(dir, 'nested', 'codex-test-profiles.json');
    fake = makeStore([legacy()]);
    now = Date.UTC(2026, 11, 19, 12, 0, 0);
    live = new Set(['owner-1', 'owner-2', 'owner-3', 'outsider']);
    // owner-1 and owner-2 are two sessions of one item (say a worker and its checker); owner-3 works for another item.
    items = new Map([['owner-1', 'item-a'], ['owner-2', 'item-a'], ['owner-3', 'item-b']]);
    inUse = [];
    homes = new Map();
    invalidated = [];
    nextId = 1;
    Object.values(log).forEach((fn) => fn.mockClear());
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('creates one enabled, routable profile for the approved identity and reads it back', () => {
    const receipt = make().create('owner-1', {});
    expect(receipt.expiresAt).toBe(now + 24 * 60 * 60_000);
    expect(receipt.profile).toMatchObject({
      label: 'lt-codex-20261219-000001',
      expectedIdentity: APPROVED,
      enabled: true,
      // The device-login route refuses any other policy.
      automationPolicy: 'allow-routed',
      isLegacy: false,
      signInApproved: false,
      coordinatorHomeSignedIn: false,
    });
    const stored = fake.store.getProfile('codex', receipt.profile.profileId)!;
    expect(stored).toMatchObject({ provider: 'codex', expectedIdentity: APPROVED, enabled: true, automationPolicy: 'allow-routed', liveTestFixture: true });
    expect(stored.signInApprovedAt).toBeUndefined();
    // The existing sign-in is untouched.
    expect(fake.store.getProfile('codex', 'legacy')).toEqual(legacy());
  });

  it('refuses a session that is not a live-test worker or checker, for every action', async () => {
    const service = make();
    const { fixtureId } = service.create('owner-1', {});
    const refusal = /Plan Queue live-test workers and checkers/;
    expect(() => service.create('outsider', {})).toThrow(refusal);
    expect(() => service.status('outsider')).toThrow(refusal);
    expect(() => service.claim('outsider', fixtureId)).toThrow(refusal);
    await expect(service.remove('outsider', fixtureId)).rejects.toThrow(refusal);
    expect(fake.store.listProfiles('codex')).toHaveLength(2);
  });

  it('refuses the owner once its run is paused or finished, and leaves the profile for expiry', async () => {
    const service = make();
    const { fixtureId, profile } = service.create('owner-1', { ttlMinutes: 10 });
    items.delete('owner-1');
    await expect(service.remove('owner-1', fixtureId)).rejects.toThrow(/running live-test run/);
    expect(fake.store.getProfile('codex', profile.profileId)).not.toBeNull();
    now += 11 * 60_000;
    expect(await service.sweep()).toBe(1);
    expect(fake.store.getProfile('codex', profile.profileId)).toBeNull();
  });

  it('says so when an unusable profile cannot be taken back, keeps its record and removes it on the next sweep', async () => {
    fake = makeStore([legacy()], false);
    const service = make();
    const removal = vi.spyOn(fake.store, 'removeProfile').mockImplementation(() => { throw new Error('settings file is read-only'); });
    let message = '';
    try {
      service.create('owner-1', {});
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/ownership confirmation/);
    expect(message).toMatch(/could not be removed again, so it is still there/);
    expect(message).not.toMatch(/Nothing was left behind/);
    const made = fake.state.profiles.find((p) => p.liveTestFixture)!;
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8')).fixtures).toEqual([expect.objectContaining({ profileId: made.id, expiresAt: now })]);

    removal.mockRestore();
    expect(await service.sweep()).toBe(1);
    expect(fake.state.profiles).toEqual([legacy()]);
    expect(service.status('owner-1').fixtures).toHaveLength(0);
  });

  it('does not count another fixture as the account that keeps the pool usable', () => {
    const service = make();
    service.create('owner-1', {});
    fake.state.profiles.find((p) => p.id === 'legacy')!.enabled = false;
    expect(() => service.create('owner-1', { label: 'b' })).toThrow(/No enabled Codex account/);
  });

  it('makes no profile when the pool has not confirmed ownership, and leaves nothing behind', () => {
    fake = makeStore([legacy()], false);
    const service = make();
    expect(() => service.create('owner-1', {})).toThrow(/ownership confirmation/);
    expect(fake.state.profiles).toEqual([legacy()]);
    expect(service.status('owner-1').fixtures).toHaveLength(0);
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8')).fixtures).toEqual([]);
  });

  it('accepts a short label suffix and the approved identity in any case, and refuses everything else', () => {
    const service = make();
    const receipt = service.create('owner-1', { label: 'run-a', expectedIdentity: APPROVED.toUpperCase() });
    expect(receipt.profile).toMatchObject({ label: 'lt-codex-run-a-000001', expectedIdentity: APPROVED });
    expect(() => service.create('owner-1', { expectedIdentity: 'someone@example.com' })).toThrow(/not approved/);
    expect(() => service.create('owner-1', { label: 'Bad Label!' })).toThrow(/label must be/);
    expect(() => service.create('owner-1', { label: 'x'.repeat(25) })).toThrow(/label must be/);
    expect(() => service.create('owner-1', { ttlMinutes: 0 })).toThrow(/ttlMinutes/);
    expect(() => service.create('owner-1', { ttlMinutes: 72 * 60 + 1 })).toThrow(/ttlMinutes/);
    // A refused request makes no profile and no record.
    expect(fake.store.listProfiles('codex')).toHaveLength(2);
    expect(service.status('owner-1').fixtures).toHaveLength(1);
  });

  it('allows two live fixtures at once, across sessions, and refuses a third', () => {
    const service = make();
    service.create('owner-1', {});
    service.create('owner-3', { label: 'b' });
    expect(() => service.create('owner-1', { label: 'c' })).toThrow(/At most 2/);
    expect(fake.store.listProfiles('codex')).toHaveLength(3);
  });

  it('refuses when no enabled Codex account would remain once the fixture is removed', () => {
    fake = makeStore([]);
    expect(() => make().create('owner-1', {})).toThrow(/No enabled Codex account/);
    expect(fake.state.profiles).toHaveLength(0);
  });

  it('writes the record before the profile and takes the profile back if the record cannot be saved', () => {
    const service = make();
    const create = vi.spyOn(fake.store, 'createProfile');
    let sawRecord = false;
    create.mockImplementation((...args) => {
      sawRecord = fs.existsSync(filePath) && JSON.parse(fs.readFileSync(filePath, 'utf8')).fixtures[0].profileId === null;
      return ProviderAccountStore.prototype.createProfile.apply(fake.store, args);
    });
    service.create('owner-1', {});
    expect(sawRecord).toBe(true);

    // The second save (after the profile exists) fails: the profile must not be left unrecorded.
    const brokenPath = path.join(dir, 'broken', 'records.json');
    const second = new CodexTestProfileService({ ...deps(), filePath: brokenPath, newFixtureId: () => 'ffffff-0000' });
    create.mockImplementation((...args) => {
      // The record's folder is replaced by a plain file once the profile exists, so the next save fails.
      fs.rmSync(path.dirname(brokenPath), { recursive: true, force: true });
      fs.writeFileSync(path.dirname(brokenPath), 'not a folder');
      return ProviderAccountStore.prototype.createProfile.apply(fake.store, args);
    });
    expect(() => second.create('owner-2', { label: 'b' })).toThrow();
    expect(fake.store.listProfiles('codex').map((p) => p.label)).not.toContain('lt-codex-b-ffffff');
    expect(second.status('owner-2').fixtures).toHaveLength(0);
  });

  it('leaves no record behind when the store refuses the profile', () => {
    const service = make();
    vi.spyOn(fake.store, 'createProfile').mockImplementation(() => { throw new Error('At most 8 Codex accounts are allowed.'); });
    expect(() => service.create('owner-1', {})).toThrow(/At most 8/);
    expect(service.status('owner-1').fixtures).toHaveLength(0);
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8')).fixtures).toEqual([]);
  });

  it('shows every fixture of the caller\'s item, with who owns it, and only counts other items\'', () => {
    const service = make();
    const mine = service.create('owner-1', {});
    service.create('owner-3', { label: 'c' });
    const own = service.status('owner-1');
    expect(own.otherFixtures).toBe(1);
    expect(own.fixtures).toEqual([expect.objectContaining({ fixtureId: mine.fixtureId, ownedByYou: true, ownerGone: false, matchesRecord: true })]);
    // A sibling session of the same item sees it too, but does not own it.
    expect(service.status('owner-2').fixtures).toEqual([expect.objectContaining({ fixtureId: mine.fixtureId, ownedByYou: false, ownerGone: false })]);
  });

  it('lets a later session find a stale fixture through status and claim it', async () => {
    const service = make();
    const { fixtureId } = service.create('owner-1', {});
    live.delete('owner-1');
    items.set('owner-4', 'item-a');
    live.add('owner-4');
    const seen = service.status('owner-4').fixtures;
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ fixtureId, ownedByYou: false, ownerGone: true });
    expect(service.claim('owner-4', fixtureId)).toMatchObject({ ownedByYou: true, ownerGone: false });
    await expect(service.remove('owner-4', fixtureId)).resolves.toMatchObject({ profileRemoved: true });
  });

  it('reports a profile that was renamed or re-identified by hand as not matching, and refuses to remove it', async () => {
    const service = make();
    const { fixtureId, profile } = service.create('owner-1', {});
    const stored = fake.state.profiles.find((p) => p.id === profile.profileId)!;
    stored.label = 'Renamed by hand';
    expect(service.status('owner-1').fixtures[0]).toMatchObject({ matchesRecord: false, profile: { label: 'Renamed by hand' } });
    await expect(service.remove('owner-1', fixtureId)).rejects.toThrow(/no longer matches/);
    expect(fake.store.getProfile('codex', profile.profileId)).not.toBeNull();
  });

  it('removes its profile and its folder on this computer, and nothing else', async () => {
    const service = make();
    const { fixtureId, profile } = service.create('owner-1', {});
    homes.set(profile.profileId, { signedIn: true });
    homes.set('someone-else', { signedIn: true });
    expect(service.status('owner-1').fixtures[0]!.profile?.coordinatorHomeSignedIn).toBe(true);

    const receipt = await service.remove('owner-1', fixtureId);
    expect(receipt).toEqual({ fixtureId, profileId: profile.profileId, reason: 'removed', profileRemoved: true, coordinatorHomeRemoved: true });
    expect(fake.store.getProfile('codex', profile.profileId)).toBeNull();
    expect(fake.store.getProfile('codex', 'legacy')).not.toBeNull();
    expect(homes.has('someone-else')).toBe(true);
    expect(invalidated).toEqual([profile.profileId]);
    expect(service.status('owner-1').fixtures).toHaveLength(0);
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8')).fixtures).toEqual([]);
  });

  it('refuses to remove a profile a running session uses, and keeps the fixture', async () => {
    const service = make();
    const { fixtureId, profile } = service.create('owner-1', {});
    inUse = [profile.profileId];
    await expect(service.remove('owner-1', fixtureId)).rejects.toThrow(/running session is using/);
    expect(fake.store.getProfile('codex', profile.profileId)).not.toBeNull();
    inUse = [];
    await expect(service.remove('owner-1', fixtureId)).resolves.toMatchObject({ reason: 'removed' });
  });

  it('gives the same refusal for an unknown fixture and another session\'s fixture', async () => {
    const service = make();
    const { fixtureId } = service.create('owner-1', {});
    await expect(service.remove('owner-2', fixtureId)).rejects.toThrow(`No live-test Codex profile "${fixtureId}" for this session.`);
    await expect(service.remove('owner-1', 'nope')).rejects.toThrow('No live-test Codex profile "nope" for this session.');
    expect(() => service.claim('owner-2', fixtureId)).toThrow(/can be claimed/);
  });

  it('lets a new session claim a fixture only after its owner has ended', async () => {
    const service = make();
    const { fixtureId } = service.create('owner-1', {});
    expect(() => service.claim('owner-2', fixtureId)).toThrow(/can be claimed/);
    live.delete('owner-1');
    expect(service.status('owner-2').fixtures[0]!.ownerGone).toBe(true);
    expect(service.claim('owner-2', fixtureId)).toMatchObject({ fixtureId, ownerGone: false });
    // Ownership moved, and it is saved.
    await expect(service.remove('owner-1', fixtureId)).rejects.toThrow(/for this session/);
    expect(make().status('owner-2').fixtures).toHaveLength(1);
    await expect(service.remove('owner-2', fixtureId)).resolves.toMatchObject({ profileRemoved: true });
  });

  it('never lets a session of another item claim a stale fixture, and answers as for an unknown one', () => {
    const service = make();
    const { fixtureId } = service.create('owner-1', {});
    live.delete('owner-1');
    expect(() => service.claim('owner-3', fixtureId)).toThrow(`No live-test Codex profile "${fixtureId}" can be claimed.`);
    expect(() => service.claim('owner-3', 'nope')).toThrow('No live-test Codex profile "nope" can be claimed.');
    expect(service.status('owner-3').fixtures).toHaveLength(0);
  });

  it('keeps the previous owner when a claim cannot be saved', async () => {
    const service = make();
    const { fixtureId } = service.create('owner-1', {});
    live.delete('owner-1');
    // The record's folder is replaced by a plain file, so the save inside claim fails.
    fs.rmSync(path.dirname(filePath), { recursive: true, force: true });
    fs.writeFileSync(path.dirname(filePath), 'not a folder');
    expect(() => service.claim('owner-2', fixtureId)).toThrow();
    // Nothing changed in this process either: owner-2 cannot remove it, and a claim is still open to try again.
    await expect(service.remove('owner-2', fixtureId)).rejects.toThrow(/for this session/);
    expect(service.status('owner-2').fixtures[0]).toMatchObject({ ownedByYou: false, ownerGone: true });
    fs.rmSync(path.dirname(filePath), { force: true });
    expect(service.claim('owner-2', fixtureId)).toMatchObject({ ownedByYou: true });
  });

  it('keeps fixtures across a restart and ends them at expiry', async () => {
    const first = make();
    const { fixtureId, profile } = first.create('owner-1', { ttlMinutes: 10 });
    const restarted = make();
    expect(await restarted.sweep()).toBe(0);
    expect(restarted.status('owner-1').fixtures).toHaveLength(1);
    now += 11 * 60_000;
    expect(await restarted.sweep()).toBe(1);
    expect(fake.store.getProfile('codex', profile.profileId)).toBeNull();
    expect(fake.store.getProfile('codex', 'legacy')).not.toBeNull();
    expect(restarted.status('owner-1').fixtures).toHaveLength(0);
    expect(log.info).toHaveBeenCalledWith('codex_test_profile ended', expect.objectContaining({ fixtureId, reason: 'expired' }));
  });

  it('ends fixtures that expired or lost their profile while the app was off, at start', async () => {
    const first = make();
    const expired = first.create('owner-1', { ttlMinutes: 10 });
    const orphan = first.create('owner-2', { label: 'b' });
    fake.store.removeProfile('codex', orphan.profile.profileId);
    now += 11 * 60_000;
    const restarted = make();
    expect(await restarted.sweep()).toBe(2);
    expect(fake.store.getProfile('codex', expired.profile.profileId)).toBeNull();
    expect(restarted.status('owner-1').fixtures).toHaveLength(0);
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8')).fixtures).toEqual([]);
    // The freed slots can be used straight away.
    expect(() => restarted.create('owner-1', {})).not.toThrow();
  });

  it('leaves an expired fixture\'s profile alone when it was changed by hand, and forgets the record', async () => {
    const service = make();
    const { profile } = service.create('owner-1', { ttlMinutes: 1 });
    fake.state.profiles.find((p) => p.id === profile.profileId)!.expectedIdentity = 'other@example.com';
    now += 2 * 60_000;
    expect(await service.sweep()).toBe(1);
    expect(fake.store.getProfile('codex', profile.profileId)).not.toBeNull();
    expect(service.status('owner-1').fixtures).toHaveLength(0);
  });

  it('keeps an expired fixture while a session still uses it, and retries on the next sweep', async () => {
    const service = make();
    const { profile } = service.create('owner-1', { ttlMinutes: 1 });
    inUse = [profile.profileId];
    now += 2 * 60_000;
    expect(await service.sweep()).toBe(0);
    expect(fake.store.getProfile('codex', profile.profileId)).not.toBeNull();
    inUse = [];
    expect(await service.sweep()).toBe(1);
  });

  it('drops the record of a profile that was removed elsewhere', async () => {
    const service = make();
    const { profile } = service.create('owner-1', {});
    fake.store.removeProfile('codex', profile.profileId);
    expect(service.status('owner-1').fixtures[0]).toMatchObject({ profile: null, matchesRecord: false });
    expect(await service.sweep()).toBe(1);
    expect(service.status('owner-1').fixtures).toHaveLength(0);
  });

  it('settles a record written before its profile existed (a crash during create)', async () => {
    const service = make();
    // A profile with the pending label exists, as if the process died after the store write.
    const pending = {
      id: 'abcdef9-0000', runId: 'run-1', itemId: 'item-a', ownerInstanceId: 'owner-1', createdAt: now, expiresAt: now + 60_000,
      label: 'lt-codex-20261219-abcdef9', expectedIdentity: APPROVED, profileId: null,
    };
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify({ version: 1, fixtures: [pending] }));
    const made = fake.store.createProfile({ provider: 'codex', label: pending.label, automationPolicy: 'allow-routed', expectedIdentity: APPROVED, liveTestFixture: true });
    const restarted = make();
    expect(await restarted.sweep()).toBe(1);
    expect(fake.store.getProfile('codex', made.id)).toBeNull();
    expect(restarted.status('owner-1').fixtures).toHaveLength(0);

    // And one whose profile was never made is simply dropped.
    fs.writeFileSync(filePath, JSON.stringify({ version: 1, fixtures: [pending] }));
    const again = make();
    expect(await again.sweep()).toBe(1);
    expect(again.status('owner-1').fixtures).toHaveLength(0);
  });

  it('retries on the next sweep when the start-up removal of a half-made profile fails', async () => {
    const pending = {
      id: 'abcdef9-0000', runId: 'run-1', itemId: 'item-a', ownerInstanceId: 'owner-1', createdAt: now, expiresAt: now + 60_000,
      label: 'lt-codex-20261219-abcdef9', expectedIdentity: APPROVED, profileId: null,
    };
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify({ version: 1, fixtures: [pending] }));
    const made = fake.store.createProfile({ provider: 'codex', label: pending.label, automationPolicy: 'allow-routed', expectedIdentity: APPROVED, liveTestFixture: true });
    const removal = vi.spyOn(fake.store, 'removeProfile').mockImplementationOnce(() => { throw new Error('settings file is busy'); });

    const restarted = make();
    expect(await restarted.sweep()).toBe(0);
    // Saved as due and naming its profile, so another restart would retry too.
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8')).fixtures).toEqual([expect.objectContaining({ profileId: made.id, expiresAt: now })]);
    expect(await restarted.sweep()).toBe(1);
    expect(removal).toHaveBeenCalledTimes(2);
    expect(fake.store.getProfile('codex', made.id)).toBeNull();
    expect(restarted.status('owner-1').fixtures).toHaveLength(0);
  });

  it('keeps the record when the profile folder cannot be deleted, and deletes it on a later sweep', async () => {
    let locked = true;
    const service = new CodexTestProfileService({
      ...deps(),
      removeHome: (id) => {
        if (locked) throw Object.assign(new Error(`EACCES: permission denied, lstat '/private/profiles/${id}'`), { code: 'EACCES' });
        return homes.delete(id);
      },
    });
    const { fixtureId, profile } = service.create('owner-1', {});
    homes.set(profile.profileId, { signedIn: true });
    const failed = service.remove('owner-1', fixtureId);
    await expect(failed).rejects.toThrow(/folder on this computer could not be deleted \(EACCES\)/);
    await expect(failed).rejects.not.toThrow(/private/);
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8')).fixtures).toEqual([expect.objectContaining({ id: fixtureId, profileId: profile.profileId })]);
    expect(await service.sweep()).toBe(0);
    locked = false;
    expect(await service.sweep()).toBe(1);
    expect(homes.has(profile.profileId)).toBe(false);
    expect(service.status('owner-1').fixtures).toHaveLength(0);
  });

  it('reads back a sign-in check it could not make as unknown', () => {
    const service = new CodexTestProfileService({ ...deps(), homeHasSignIn: () => { throw new Error('EACCES: permission denied'); } });
    expect(service.create('owner-1', {}).profile.coordinatorHomeSignedIn).toBeNull();
    expect(service.status('owner-1').fixtures[0]!.profile?.coordinatorHomeSignedIn).toBeNull();
  });

  it('ends a half-made record in the start-up pass itself, on a clock that keeps moving', async () => {
    const pending = (id: string) => ({
      id: `${id}-0000`, runId: 'run-1', itemId: 'item-a', ownerInstanceId: 'owner-1', createdAt: now, expiresAt: now + 60_000,
      label: `lt-codex-20261219-${id}`, expectedIdentity: APPROVED, profileId: null,
    });
    // One whose profile was made before the crash, and one whose profile never was.
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify({ version: 1, fixtures: [pending('abcdef'), pending('fedcba')] }));
    const made = fake.store.createProfile({ provider: 'codex', label: pending('abcdef').label, automationPolicy: 'allow-routed', expectedIdentity: APPROVED, liveTestFixture: true });
    const restarted = new CodexTestProfileService({ ...deps(), now: () => now++ });

    expect(await restarted.sweep()).toBe(2);
    expect(fake.store.getProfile('codex', made.id)).toBeNull();
    expect(restarted.status('owner-1').fixtures).toHaveLength(0);
  });

  it('does not treat an ordinary account with the pending label as its own', async () => {
    const pending = {
      id: 'abcdef9-0000', runId: 'run-1', itemId: 'item-a', ownerInstanceId: 'owner-1', createdAt: now, expiresAt: now + 60_000,
      label: 'lt-codex-20261219-abcdef9', expectedIdentity: APPROVED, profileId: null,
    };
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify({ version: 1, fixtures: [pending] }));
    const byHand = fake.store.createProfile({ provider: 'codex', label: pending.label, automationPolicy: 'allow-routed', expectedIdentity: APPROVED });
    expect(await make().sweep()).toBe(0);
    expect(fake.store.getProfile('codex', byHand.id)).not.toBeNull();
  });

  it('does not touch a profile with the pending label if it does not match the record', async () => {
    const pending = {
      id: 'abcdef9-0000', runId: 'run-1', itemId: 'item-a', ownerInstanceId: 'owner-1', createdAt: now, expiresAt: now + 60_000,
      label: 'lt-codex-20261219-abcdef9', expectedIdentity: APPROVED, profileId: null,
    };
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify({ version: 1, fixtures: [pending] }));
    const other = fake.store.createProfile({ provider: 'codex', label: pending.label, automationPolicy: 'allow-routed', expectedIdentity: 'other@example.com' });
    expect(await make().sweep()).toBe(0);
    expect(fake.store.getProfile('codex', other.id)).not.toBeNull();
  });

  it('sets aside a record file it cannot trust, and starts empty', () => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify({
      version: 1,
      fixtures: [{ id: 'x', runId: 'run-1', itemId: 'item-a', ownerInstanceId: 'o', createdAt: 1, expiresAt: 2, label: 'Existing sign-in', expectedIdentity: APPROVED, profileId: 'legacy' }],
    }));
    const service = make();
    expect(service.status('owner-1').fixtures).toHaveLength(0);
    expect(fs.readdirSync(path.dirname(filePath)).some((name) => name.includes('.corrupt-'))).toBe(true);
    expect(log.error).toHaveBeenCalled();
    expect(fake.store.getProfile('codex', 'legacy')).not.toBeNull();
  });

  it('refuses a stored record naming an identity outside the approved list', () => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify({
      version: 1,
      fixtures: [{ id: 'x', runId: 'run-1', itemId: 'item-a', ownerInstanceId: 'o', createdAt: 1, expiresAt: 2, label: 'lt-codex-a-x', expectedIdentity: 'other@example.com', profileId: 'lt-codex-a-x-s0' }],
    }));
    expect(make().status('owner-1').fixtures).toHaveLength(0);
  });
});
