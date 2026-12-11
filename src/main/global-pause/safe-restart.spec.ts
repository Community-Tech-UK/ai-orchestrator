import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { GlobalPauseEntry } from '@contracts/schemas/global-pause';
import type { SqliteDriver } from '../db/sqlite-driver';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import { GlobalPauseService } from './global-pause-service';
import { globalPauseResumePrompt } from './global-pause-prompts';
import { GlobalPauseStore } from './global-pause-store';
import { GlobalPauseUnsafeError, type GlobalPauseRuntime, type PauseSessionSnapshot } from './global-pause-runtime.types';
import { createFileSafeRestartStore, SafeRestartService, type SafeRestartRecord, type SafeRestartStore } from './safe-restart';

vi.mock('../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const REQUESTER = 'agent-session';
const AGENT = { kind: 'session', instanceId: REQUESTER } as const;
const OWNER = { kind: 'owner', via: 'menu' } as const;
const requesterSnapshot: PauseSessionSnapshot = { id: REQUESTER, displayName: 'Setup', busy: true, lastRequest: 'Restart Harness', lastReply: 'Asking for a restart', helperReplies: [] };

function memoryStore(): SafeRestartStore & { record: SafeRestartRecord | null } {
  const store = {
    record: null as SafeRestartRecord | null,
    read: () => store.record,
    write: (record: SafeRestartRecord) => { store.record = record; },
    clear: () => { store.record = null; },
  };
  return store;
}

describe('SafeRestartService with the real pause service', () => {
  const rlmTemplate = useSqliteTemplate((db) => {
    db.pragma('foreign_keys = ON');
    createTables(db);
    createMigrationsTable(db);
    runMigrations(db);
  });
  let db: SqliteDriver;
  let runtime: GlobalPauseRuntime;
  let resumeCalls: { entry: GlobalPauseEntry; addendum: string | undefined }[];
  let pause: GlobalPauseService;
  let store: ReturnType<typeof memoryStore>;
  let relaunch: Mock<() => void>;
  let enabled: boolean;
  let now: number;

  const newPause = (): GlobalPauseService => new GlobalPauseService({
    store: new GlobalPauseStore(db), runtime, setAdmissionPhase: vi.fn(), now: () => now,
  });
  const newRestart = (overrides: { stopTimeoutMs?: number; graceMs?: number } = {}): SafeRestartService => new SafeRestartService({
    pause, isEnabled: () => enabled, store, relaunch, now: () => now, ...overrides,
  });

  beforeEach(() => {
    db = rlmTemplate.open(); db.pragma('foreign_keys = ON');
    now = 1_000;
    enabled = true;
    store = memoryStore();
    relaunch = vi.fn<() => void>();
    resumeCalls = [];
    runtime = {
      sessions: () => [requesterSnapshot], engines: async () => [], pauseEngines: async () => undefined, stopHelpers: async () => undefined,
      interruptSession: async () => true, collectNote: async () => 'Next step: carry on',
      // The real runtime asks the pause service for the session's addendum when it wakes the session.
      resumeSession: async (entry) => { resumeCalls.push({ entry, addendum: pause.resumeNoteFor(entry) }); return entry.targetId; },
      resumeEngine: async () => undefined, level: () => 3,
    };
    pause = newPause();
  });
  afterEach(() => { pause.shutdown(); db.close(); });

  it('refuses at once, touching nothing, when the power is off', () => {
    enabled = false;
    expect(() => newRestart().request(AGENT)).toThrow('Safe restart is off');
    expect(store.record).toBeNull();
    expect(pause.getState().phase).toBe('none');
    expect(relaunch).not.toHaveBeenCalled();
  });

  it('refuses while a pause is already in progress or waiting for James', async () => {
    pause.hold('Held by James');
    expect(() => newRestart().request(AGENT)).toThrow('already paused (holding)');
    pause.release();
    await pause.pauseForRestart({ withNotes: false });
    expect(() => newRestart().request(AGENT)).toThrow('already paused (ready)');
    expect(relaunch).not.toHaveBeenCalled();
  });

  it('pauses with the window path, records who asked, then restarts once everything is saved', async () => {
    const pausing = vi.spyOn(pause, 'pauseForRestart');
    const restart = newRestart();
    expect(restart.request(AGENT)).toMatchObject({ accepted: true });
    expect(store.record).toEqual({ requesterId: REQUESTER, requestedAt: 1_000 });
    expect(() => restart.request(AGENT)).toThrow('already under way');
    await vi.waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1));
    expect(pausing).toHaveBeenCalledWith({ withNotes: true });
    expect(pause.getState().phase).toBe('ready');
    expect(pause.getState().entries[0]).toMatchObject({ targetId: REQUESTER, noteKind: 'agent' });
  });

  it('after the restart resumes everything and tells the session that asked', async () => {
    newRestart().request(AGENT);
    await vi.waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1));
    pause.shutdown();

    // The restart: a new process reads the same saved pause and waits for work to be resumed.
    now += 90_000;
    pause = newPause();
    pause.bootstrap();
    expect(pause.getState().phase).toBe('ready');
    await newRestart().completeAfterRestart();

    expect(resumeCalls).toHaveLength(1);
    expect(resumeCalls[0].addendum).toContain('Harness restarted as you asked');
    expect(pause.getState().phase).toBe('none');
    expect(store.record).toBeNull();
    expect(globalPauseResumePrompt(null, true, resumeCalls[0].addendum)).toContain('Harness restarted as you asked');
  });

  it('does not resume by itself when the record is old or no pause is waiting', async () => {
    await pause.pauseForRestart({ withNotes: false });
    store.write({ requesterId: REQUESTER, requestedAt: 1_000 });
    now += 31 * 60_000;
    await newRestart().completeAfterRestart();
    expect(resumeCalls).toHaveLength(0);
    expect(pause.getState().phase).toBe('ready');
    expect(store.record).toBeNull();

    pause.discard();
    store.write({ requesterId: REQUESTER, requestedAt: now });
    await newRestart().completeAfterRestart();
    expect(resumeCalls).toHaveLength(0);
    expect(store.record).toBeNull();
  });

  it('removes a record it cannot read instead of failing at every start', async () => {
    await pause.pauseForRestart({ withNotes: false });
    const clear = vi.fn();
    const broken: SafeRestartStore = { read: () => { throw new Error('Unexpected token'); }, write: vi.fn(), clear };
    await new SafeRestartService({ pause, isEnabled: () => true, store: broken, relaunch, now: () => now }).completeAfterRestart();
    expect(clear).toHaveBeenCalledTimes(1);
    expect(resumeCalls).toHaveLength(0);
  });

  it('does nothing at boot when no agent asked for the restart', async () => {
    await pause.pauseForRestart({ withNotes: false });
    await newRestart().completeAfterRestart();
    expect(resumeCalls).toHaveLength(0);
    expect(pause.getState().phase).toBe('ready');
  });

  it('puts the work back, wakes the session and allows a new request when a session will not stop at all', async () => {
    runtime.interruptSession = () => new Promise<boolean>(() => undefined);
    const restart = newRestart({ stopTimeoutMs: 40, graceMs: 40 });
    restart.request(AGENT);
    await vi.waitFor(() => expect(resumeCalls).toHaveLength(1), { timeout: 3_000 });
    expect(relaunch).not.toHaveBeenCalled();
    expect(resumeCalls[0].addendum).toContain('did not stop in time');
    await vi.waitFor(() => expect(pause.getState().phase).toBe('none'));
    expect(store.record).toBeNull();
    // The hung stop never finishing must not leave anything paused, nor block the next request.
    runtime.interruptSession = async () => true;
    expect(() => restart.request(AGENT)).not.toThrow();
    await vi.waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1));
  });

  it('refuses, resumes the work and tells the session when a session cannot be stopped', async () => {
    let failOnce = true;
    runtime.interruptSession = async () => {
      if (failOnce) { failOnce = false; throw new GlobalPauseUnsafeError('A session could not be stopped. Check it before restarting.'); }
      return true;
    };
    newRestart().request(AGENT);
    await vi.waitFor(() => expect(resumeCalls).toHaveLength(1));
    expect(relaunch).not.toHaveBeenCalled();
    expect(store.record).toBeNull();
    expect(resumeCalls[0].addendum).toContain('did not');
    expect(resumeCalls[0].addendum).toContain('A session could not be stopped');
    await vi.waitFor(() => expect(pause.getState().phase).toBe('none'));
  });
  describe('when James asks (owner requester)', () => {
    it('does not need the agent switch and records the owner, not a session', async () => {
      enabled = false;
      const pausing = vi.spyOn(pause, 'pauseForRestart');
      expect(newRestart().request(OWNER).message).toContain('Every session and queue run is being paused');
      expect(store.record).toEqual({ requesterId: 'owner:menu', requestedAt: 1_000 });
      await vi.waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1));
      expect(pausing).toHaveBeenCalledWith({ withNotes: true });
    });

    it('after the restart resumes everything without trying to wake a session called owner:menu', async () => {
      const addNote = vi.spyOn(pause, 'addResumeNote');
      newRestart().request(OWNER);
      await vi.waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1));
      pause.shutdown();

      now += 90_000;
      pause = newPause();
      const addNoteAfter = vi.spyOn(pause, 'addResumeNote');
      pause.bootstrap();
      await newRestart().completeAfterRestart();

      expect(addNote).not.toHaveBeenCalled();
      expect(addNoteAfter).not.toHaveBeenCalled();
      expect(resumeCalls).toHaveLength(1);
      expect(resumeCalls[0].addendum).toBeUndefined();
      expect(pause.getState().phase).toBe('none');
    });

    it('restarts straight away when the work is already paused and ready', async () => {
      await pause.pauseForRestart({ withNotes: false });
      const pausing = vi.spyOn(pause, 'pauseForRestart');
      expect(newRestart().request(OWNER).message).toContain('already paused');
      expect(relaunch).toHaveBeenCalledTimes(1);
      expect(pausing).not.toHaveBeenCalled();
      expect(store.record).toEqual({ requesterId: 'owner:menu', requestedAt: 1_000 });
    });

    it('still refuses while new work is only being held', () => {
      pause.hold('Held by James');
      expect(() => newRestart().request(OWNER)).toThrow('already paused (holding)');
      expect(relaunch).not.toHaveBeenCalled();
    });

    it('tells James, and leaves no session note behind, when a session will not stop', async () => {
      runtime.interruptSession = () => new Promise<boolean>(() => undefined);
      const addNote = vi.spyOn(pause, 'addResumeNote');
      const onRefused = vi.fn();
      newRestart({ stopTimeoutMs: 40, graceMs: 40 }).request(OWNER, onRefused);
      await vi.waitFor(() => expect(pause.getState().phase).toBe('none'), { timeout: 3_000 });
      expect(onRefused).toHaveBeenCalledWith('A session did not stop in time.');
      expect(relaunch).not.toHaveBeenCalled();
      expect(addNote).not.toHaveBeenCalled();
      expect(store.record).toBeNull();
    });
  });
});

describe('SafeRestartService time limits', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function fakePause(pauseForRestart: () => Promise<void>) {
    return {
      getState: vi.fn(() => ({ phase: 'none' as const })),
      pauseForRestart: vi.fn(pauseForRestart),
      skipNotes: vi.fn(),
      abandonCollection: vi.fn(),
      resume: vi.fn(async () => undefined),
      addResumeNote: vi.fn(),
    };
  }

  it('stops waiting for notes after the limit, and refuses if a session still will not stop', async () => {
    const pause = fakePause(() => new Promise<void>(() => undefined));
    const store = memoryStore();
    const relaunch = vi.fn();
    const restart = new SafeRestartService({ pause: pause as never, isEnabled: () => true, store, relaunch, stopTimeoutMs: 1_000, graceMs: 500 });
    restart.request(AGENT);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(pause.skipNotes).toHaveBeenCalledTimes(1);
    expect(pause.resume).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(500);
    expect(relaunch).not.toHaveBeenCalled();
    expect(pause.addResumeNote).toHaveBeenCalledWith(REQUESTER, expect.stringContaining('did not stop in time'));
    expect(pause.abandonCollection).toHaveBeenCalledTimes(1);
    expect(pause.resume).toHaveBeenCalledTimes(1);
    expect(store.record).toBeNull();
    // The refused request is finished, so a new one is allowed.
    expect(() => restart.request(AGENT)).not.toThrow();
  });
});

describe('file restart record', () => {
  let folder: string;
  beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'safe-restart-')); });
  afterEach(() => { rmSync(folder, { recursive: true, force: true }); });

  it('survives a restart and is removed once read and cleared', () => {
    const file = join(folder, 'nested', 'safe-restart-request.json');
    const first = createFileSafeRestartStore(file);
    expect(first.read()).toBeNull();
    first.write({ requesterId: REQUESTER, requestedAt: 5 });
    expect(createFileSafeRestartStore(file).read()).toEqual({ requesterId: REQUESTER, requestedAt: 5 });
    first.clear();
    expect(createFileSafeRestartStore(file).read()).toBeNull();
  });
});
