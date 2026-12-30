/**
 * Live-test Codex profile fixtures: the agent-usable way to make one named Codex account profile for a live-test
 * campaign, read it back, and remove it again.
 *
 * `providerAccountProfiles` is closed to the safe agent tools and the only profile creator is the account page, so an
 * agent on the installed coordinator had no way to supply the campaign's named Codex profile. This service is the
 * narrow substitute. It can only create a Codex profile whose expected identity is on a fixed approved list, enabled
 * and `allow-routed` (the device-login route refuses any other profile) and with no standing sign-in approval; it
 * starts no sign-in. The profile is marked `liveTestFixture`, so automatic account selection never picks it for any
 * work; it runs only when named. Only a Plan Queue worker or checker of a running live-test run (or capability repair)
 * may use this service, and every fixture belongs to that queue item: it is written to disk before the profile is made,
 * belongs to the session that made it, and can be removed only through its record, and only while the stored profile is
 * still the one it created. It never touches the existing sign-in, any other profile, or any login file outside the
 * fixture's own folder.
 *
 * A fixture ends by explicit removal or at expiry. It survives its owner and a restart (a campaign spans sessions);
 * a later session of the same item can take over one whose owner has ended with `claim`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  AccountAutomationPolicy,
  ProviderAccountProfile,
} from '../../../shared/types/provider-account.types';
import { PROVIDER_ACCOUNT_PROFILE_ID_PATTERN } from '../../../shared/types/provider-account.types';
import {
  CODEX_TEST_PROFILE_APPROVED_IDENTITIES,
  CODEX_TEST_PROFILE_DEFAULT_TTL_MINUTES,
  CODEX_TEST_PROFILE_LABEL_PREFIX,
  CODEX_TEST_PROFILE_MAX_FIXTURES,
  CODEX_TEST_PROFILE_MAX_TTL_MINUTES,
  type CodexTestProfileCreateReceipt,
  type CodexTestProfileFixtureView,
  type CodexTestProfileOperations,
  type CodexTestProfileReadBack,
  type CodexTestProfileRemoveReason,
  type CodexTestProfileRemoveReceipt,
  type CodexTestProfileStatus,
} from '../../../shared/types/codex-test-profile.types';
import { getLogger } from '../../logging/logger';

const logger = getLogger('CodexTestProfile');

export interface CodexTestProfileStore {
  listProfiles(provider: 'codex'): ProviderAccountProfile[];
  getProfile(provider: 'codex', profileId: string): ProviderAccountProfile | null;
  createProfile(input: {
    provider: 'codex';
    label: string;
    automationPolicy: AccountAutomationPolicy;
    expectedIdentity: string;
    liveTestFixture: true;
  }): ProviderAccountProfile;
  removeProfile(provider: 'codex', profileId: string, profilesInUse: readonly string[]): void;
}

/** The live-test queue item a caller works for. */
export interface CodexTestProfileScope {
  runId: string;
  itemId: string;
}

export interface CodexTestProfileDeps {
  store: CodexTestProfileStore;
  /** JSON file holding the live fixtures. Its folder is created when missing. */
  filePath: string;
  /** The live-test item the session works for, or null when it is not a worker or checker of a running live-test run. */
  scopeOf(instanceId: string): CodexTestProfileScope | null;
  /** Whether the session that owns a fixture is still running. */
  isInstanceLive(instanceId: string): boolean;
  /** Codex account profile ids that a live session is using right now. */
  profilesInUse(): string[];
  /** Whether this computer's own folder for the profile holds a sign-in file. Existence only. */
  homeHasSignIn(profileId: string): boolean;
  /** Deletes this computer's own folder for the profile when it exists; true when something was deleted. */
  removeHome(profileId: string): boolean;
  /** Drops cached sign-in decisions for the profile. */
  invalidateBinding(profileId: string): void;
  now?: () => number;
  newFixtureId?: () => string;
}

interface Fixture {
  id: string;
  /** The queue item that made the fixture; only sessions of this item see or take over its fixtures. */
  runId: string;
  itemId: string;
  ownerInstanceId: string;
  createdAt: number;
  expiresAt: number;
  label: string;
  expectedIdentity: string;
  /** Null from the moment the record is written until the profile exists: a crash in between is reconciled at start. */
  profileId: string | null;
}

const LABEL_SUFFIX_PATTERN = /^[a-z0-9][a-z0-9-]{0,23}$/;

function parseFixture(candidate: unknown): [string, Fixture] {
  const fixture = candidate as Partial<Fixture> | null;
  const valid = fixture !== null && typeof fixture === 'object'
    && typeof fixture.id === 'string' && fixture.id.length > 0
    && typeof fixture.runId === 'string' && fixture.runId.length > 0
    && typeof fixture.itemId === 'string' && fixture.itemId.length > 0
    && typeof fixture.ownerInstanceId === 'string'
    && typeof fixture.createdAt === 'number' && typeof fixture.expiresAt === 'number'
    && typeof fixture.label === 'string' && fixture.label.startsWith(CODEX_TEST_PROFILE_LABEL_PREFIX)
    && typeof fixture.expectedIdentity === 'string' && CODEX_TEST_PROFILE_APPROVED_IDENTITIES.includes(fixture.expectedIdentity)
    && (fixture.profileId === null
      || (typeof fixture.profileId === 'string' && PROVIDER_ACCOUNT_PROFILE_ID_PATTERN.test(fixture.profileId)));
  if (!valid) throw new Error('malformed fixture');
  return [fixture.id!, fixture as Fixture];
}

export class CodexTestProfileService implements CodexTestProfileOperations {
  private readonly fixtures = new Map<string, Fixture>();
  /** Fixtures being removed. A second remove of the same one waits for nothing and is refused. */
  private readonly ending = new Set<string>();

  constructor(private readonly deps: CodexTestProfileDeps) {
    this.load();
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  create(
    ownerInstanceId: string,
    input: { label?: string; expectedIdentity?: string; ttlMinutes?: number },
  ): CodexTestProfileCreateReceipt {
    const scope = this.requireScope(ownerInstanceId);
    const identity = this.approvedIdentity(input.expectedIdentity);
    const ttlMinutes = input.ttlMinutes ?? CODEX_TEST_PROFILE_DEFAULT_TTL_MINUTES;
    if (!Number.isInteger(ttlMinutes) || ttlMinutes < 1 || ttlMinutes > CODEX_TEST_PROFILE_MAX_TTL_MINUTES) {
      throw new Error(`ttlMinutes must be a whole number from 1 to ${CODEX_TEST_PROFILE_MAX_TTL_MINUTES}.`);
    }
    const suffix = input.label?.trim() ?? new Date(this.now()).toISOString().slice(0, 10).replace(/-/g, '');
    if (!LABEL_SUFFIX_PATTERN.test(suffix)) {
      throw new Error('label must be 1 to 24 lowercase letters, digits or dashes, starting with a letter or digit.');
    }
    if (this.fixtures.size >= CODEX_TEST_PROFILE_MAX_FIXTURES) {
      throw new Error(`At most ${CODEX_TEST_PROFILE_MAX_FIXTURES} live-test Codex profiles can exist at once. Remove one first.`);
    }
    // A fixture only joins a working account: without one it would be the pool's first, enabled with no confirmation.
    if (!this.deps.store.listProfiles('codex').some((profile) => profile.enabled && !profile.liveTestFixture)) {
      throw new Error('No enabled Codex account exists, so there is no working pool for a test profile to join.');
    }

    const now = this.now();
    const id = this.deps.newFixtureId?.() ?? randomUUID();
    const fixture: Fixture = {
      id,
      runId: scope.runId,
      itemId: scope.itemId,
      ownerInstanceId,
      createdAt: now,
      expiresAt: now + ttlMinutes * 60_000,
      // The id's first block makes the label unique, so a record written before the profile can be matched afterwards.
      label: `${CODEX_TEST_PROFILE_LABEL_PREFIX}${suffix}-${id.slice(0, 6)}`,
      expectedIdentity: identity,
      profileId: null,
    };

    // Write-ahead: the record reaches disk before the profile exists.
    this.fixtures.set(id, fixture);
    try {
      this.persist();
    } catch (error) {
      this.fixtures.delete(id);
      throw error;
    }

    let profile: ProviderAccountProfile;
    try {
      profile = this.deps.store.createProfile({
        provider: 'codex',
        label: fixture.label,
        // The device-login route only accepts an enabled, routable profile.
        automationPolicy: 'allow-routed',
        expectedIdentity: identity,
        liveTestFixture: true,
      });
    } catch (error) {
      this.fixtures.delete(id);
      this.persistQuietly('after a refused create');
      throw error;
    }
    // The record names the profile from here on, so anything that fails below can still be undone.
    fixture.profileId = profile.id;
    try {
      this.persist();
    } catch (error) {
      // An unrecorded profile could not be removed after a restart, so take it back before failing.
      this.takeBack(fixture, error);
    }
    if (!profile.enabled) {
      // The pool has not confirmed ownership, so the store made the profile disabled. It could not sign in, and this
      // tool must not give that confirmation itself: take the profile back and say what a person has to do.
      this.takeBack(fixture, new Error('No usable test profile was made: a second Codex account starts disabled until the Codex pool\'s ownership confirmation is given on the Accounts page. Ask James to confirm it there, then create again.'));
    }

    logger.info('codex_test_profile created', { fixtureId: id, ownerInstanceId, itemId: scope.itemId, profileId: profile.id, expiresAt: fixture.expiresAt });
    return { fixtureId: id, expiresAt: fixture.expiresAt, profile: this.readBack(profile) };
  }

  status(ownerInstanceId: string): CodexTestProfileStatus {
    const scope = this.requireScope(ownerInstanceId);
    const ofItem = [...this.fixtures.values()].filter((fixture) => fixture.itemId === scope.itemId);
    return {
      fixtures: ofItem.map((fixture) => this.view(fixture, ownerInstanceId)),
      otherFixtures: this.fixtures.size - ofItem.length,
    };
  }

  claim(ownerInstanceId: string, fixtureId: string): CodexTestProfileFixtureView {
    const scope = this.requireScope(ownerInstanceId);
    const fixture = this.fixtures.get(fixtureId);
    // One answer for every refusal, so ids of other items' or running sessions' fixtures cannot be probed.
    const refused = new Error(`No live-test Codex profile "${fixtureId}" can be claimed.`);
    if (!fixture || this.ending.has(fixtureId) || fixture.itemId !== scope.itemId) throw refused;
    if (fixture.ownerInstanceId !== ownerInstanceId) {
      if (this.deps.isInstanceLive(fixture.ownerInstanceId)) throw refused;
      const previousOwner = fixture.ownerInstanceId;
      fixture.ownerInstanceId = ownerInstanceId;
      try {
        this.persist();
      } catch (error) {
        // An unsaved takeover must not decide who may remove the fixture until the next restart.
        fixture.ownerInstanceId = previousOwner;
        throw error;
      }
      logger.info('codex_test_profile claimed', { fixtureId, ownerInstanceId, itemId: fixture.itemId });
    }
    return this.view(fixture, ownerInstanceId);
  }

  async remove(ownerInstanceId: string, fixtureId: string): Promise<CodexTestProfileRemoveReceipt> {
    this.requireScope(ownerInstanceId);
    const fixture = this.fixtures.get(fixtureId);
    // Same answer for "no such fixture" and "someone else's fixture" so ids cannot be probed.
    if (!fixture || fixture.ownerInstanceId !== ownerInstanceId) {
      throw new Error(`No live-test Codex profile "${fixtureId}" for this session.`);
    }
    return this.end(fixture, 'removed');
  }

  /**
   * Ends every fixture that is due: expired, without its profile, or half-made. Run at app start, so what fell due while
   * the app was off goes at once, and then on a timer, so anything that could not be ended is tried again. Other fixtures
   * stay (the campaign outlives a restart).
   */
  async sweep(): Promise<number> {
    let ended = 0;
    for (const fixture of [...this.fixtures.values()]) {
      if (this.ending.has(fixture.id)) continue;
      try {
        if (fixture.profileId === null) this.settleHalfMade(fixture);
        const profileGone = fixture.profileId !== null && !this.deps.store.getProfile('codex', fixture.profileId);
        // The time is read here, after a half-made record has just been made due.
        const reason: CodexTestProfileRemoveReason | null = fixture.expiresAt <= this.now() ? 'expired' : (profileGone ? 'profile-gone' : null);
        if (!reason) continue;
        await this.end(fixture, reason);
        ended += 1;
      } catch (error) {
        logger.warn('codex_test_profile sweep could not end a fixture', {
          fixtureId: fixture.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return ended;
  }

  /**
   * A record still without a profile id is a create that never returned (`create` does not yield, so none is in flight
   * here). It is made due, naming the profile the create made if it made one. A profile that only shares the label is
   * not adopted: it is left alone and the record expires.
   */
  private settleHalfMade(fixture: Fixture): void {
    const made = this.deps.store.listProfiles('codex').find((profile) => profile.label === fixture.label);
    if (made) {
      if (made.isLegacy || !made.liveTestFixture || made.expectedIdentity !== fixture.expectedIdentity) return;
      fixture.profileId = made.id;
    }
    // Saved as due, so a removal that fails now is tried again instead of waiting for the original expiry.
    fixture.expiresAt = this.now();
    this.persistQuietly('while settling a half-made record');
  }

  private requireScope(instanceId: string): CodexTestProfileScope {
    const scope = this.deps.scopeOf(instanceId);
    if (!scope) {
      throw new Error('codex_test_profile is for Plan Queue live-test workers and checkers in a running live-test run or capability repair only.');
    }
    return scope;
  }

  /**
   * Undoes a create that cannot be used. When the profile cannot be removed either, the record is kept and made due,
   * so the next sweep tries again, and the caller is told the profile is still there.
   */
  private takeBack(fixture: Fixture, cause: unknown): never {
    const reason = cause instanceof Error ? cause.message : String(cause);
    try {
      this.deps.store.removeProfile('codex', fixture.profileId!, []);
    } catch (error) {
      fixture.expiresAt = this.now();
      this.persistQuietly('after a failed roll-back');
      logger.error('codex_test_profile could not roll back a profile', error instanceof Error ? error : new Error(String(error)), { fixtureId: fixture.id });
      throw new Error(`${reason} The profile "${fixture.label}" could not be removed again, so it is still there; Harness tries again within a minute (fixtureId ${fixture.id}).`);
    }
    this.fixtures.delete(fixture.id);
    this.persistQuietly('after a rolled-back create');
    throw new Error(`${reason} Nothing was left behind.`);
  }

  private approvedIdentity(requested: string | undefined): string {
    const approved = CODEX_TEST_PROFILE_APPROVED_IDENTITIES;
    if (requested === undefined) {
      if (approved.length === 1) return approved[0]!;
      throw new Error('Name the expected identity: more than one is approved.');
    }
    const match = approved.find((identity) => identity.toLowerCase() === requested.trim().toLowerCase());
    if (!match) throw new Error('That identity is not approved for a live-test Codex profile.');
    return match;
  }

  private matchesRecord(fixture: Fixture, profile: ProviderAccountProfile): boolean {
    return profile.provider === 'codex' && !profile.isLegacy && profile.liveTestFixture === true
      && profile.id === fixture.profileId && profile.label === fixture.label
      && profile.expectedIdentity === fixture.expectedIdentity;
  }

  private readBack(profile: ProviderAccountProfile): CodexTestProfileReadBack {
    return {
      profileId: profile.id,
      label: profile.label,
      expectedIdentity: profile.expectedIdentity,
      enabled: profile.enabled,
      automationPolicy: profile.automationPolicy,
      isLegacy: profile.isLegacy,
      signInApproved: profile.signInApprovedAt !== undefined,
      coordinatorHomeSignedIn: this.homeHasSignIn(profile.id),
    };
  }

  private view(fixture: Fixture, callerInstanceId: string): CodexTestProfileFixtureView {
    const profile = fixture.profileId === null ? null : this.deps.store.getProfile('codex', fixture.profileId);
    return {
      fixtureId: fixture.id,
      createdAt: fixture.createdAt,
      expiresAt: fixture.expiresAt,
      ownedByYou: fixture.ownerInstanceId === callerInstanceId,
      ownerGone: !this.deps.isInstanceLive(fixture.ownerInstanceId),
      profile: profile ? this.readBack(profile) : null,
      matchesRecord: profile ? this.matchesRecord(fixture, profile) : false,
    };
  }

  private async end(fixture: Fixture, reason: CodexTestProfileRemoveReason): Promise<CodexTestProfileRemoveReceipt> {
    if (this.ending.has(fixture.id)) throw new Error('This live-test Codex profile is already being removed.');
    this.ending.add(fixture.id);
    try {
      const profileId = fixture.profileId;
      const profile = profileId === null ? null : this.deps.store.getProfile('codex', profileId);
      if (profile && !this.matchesRecord(fixture, profile)) {
        if (reason === 'removed') {
          throw new Error('The stored profile no longer matches this fixture (it was renamed or re-identified), so it was not removed.');
        }
        // An expired record whose profile was changed by hand: forget the record and leave the profile to a person.
        logger.warn('codex_test_profile dropped a record whose profile no longer matches', { fixtureId: fixture.id, profileId });
        this.fixtures.delete(fixture.id);
        this.persist();
        return { fixtureId: fixture.id, profileId: profileId ?? '', reason, profileRemoved: false, coordinatorHomeRemoved: false };
      }
      if (profile && this.deps.profilesInUse().includes(profile.id)) {
        throw new Error('A running session is using this test profile. End that session first.');
      }
      if (profile) this.deps.store.removeProfile('codex', profile.id, []);
      let coordinatorHomeRemoved = false;
      if (profileId !== null) {
        this.deps.invalidateBinding(profileId);
        coordinatorHomeRemoved = this.removeHome(fixture.id, profileId);
      }
      this.fixtures.delete(fixture.id);
      try {
        this.persist();
      } catch (error) {
        // The profile is already gone, and a stale record only means "profile-gone" at the next sweep.
        logger.error('codex_test_profile could not update its file after a removal', error instanceof Error ? error : new Error(String(error)), { fixtureId: fixture.id });
      }
      logger.info('codex_test_profile ended', { fixtureId: fixture.id, profileId, reason, profileRemoved: profile !== null, coordinatorHomeRemoved });
      return {
        fixtureId: fixture.id,
        profileId: profileId ?? '',
        reason: profile === null && reason === 'removed' ? 'profile-gone' : reason,
        profileRemoved: profile !== null,
        coordinatorHomeRemoved,
      };
    } finally {
      this.ending.delete(fixture.id);
    }
  }

  /** Throws without the folder's path (the caller is an agent). The record stays, so the sweep tries again. */
  private removeHome(fixtureId: string, profileId: string): boolean {
    try {
      return this.deps.removeHome(profileId);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? 'unknown error';
      throw new Error(`The test profile's folder on this computer could not be deleted (${code}). Its record is kept and Harness tries again within a minute (fixtureId ${fixtureId}).`, { cause: error });
    }
  }

  /** Null when this computer's folder cannot be looked at: a read-back says so rather than failing as a whole. */
  private homeHasSignIn(profileId: string): boolean | null {
    try {
      return this.deps.homeHasSignIn(profileId);
    } catch (error) {
      logger.warn('codex_test_profile could not check a profile folder', { profileId, error: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  private persistQuietly(context: string): void {
    try {
      this.persist();
    } catch (error) {
      logger.warn(`codex_test_profile could not update its file ${context}`, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private persist(): void {
    const body = JSON.stringify({ version: 1, fixtures: [...this.fixtures.values()] }, null, 2);
    const tmp = `${this.deps.filePath}.${process.pid}.tmp`;
    fs.mkdirSync(path.dirname(this.deps.filePath), { recursive: true });
    fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.deps.filePath);
  }

  private load(): void {
    let raw: string;
    try {
      raw = fs.readFileSync(this.deps.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    try {
      const parsed = JSON.parse(raw) as { fixtures?: unknown };
      if (!Array.isArray(parsed.fixtures)) throw new Error('fixtures is not a list');
      for (const candidate of parsed.fixtures) {
        this.fixtures.set(...parseFixture(candidate));
      }
    } catch (error) {
      // A record that cannot be trusted must never decide which profile gets removed.
      // Keep the file for a person to read and start empty.
      const aside = `${this.deps.filePath}.corrupt-${this.now()}`;
      fs.renameSync(this.deps.filePath, aside);
      this.fixtures.clear();
      logger.error('codex_test_profile file was unreadable and was set aside', error instanceof Error ? error : new Error(String(error)), { aside });
    }
  }
}
