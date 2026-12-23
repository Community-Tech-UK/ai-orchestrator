import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import { GlobalPauseStore } from './global-pause-store';
import { GlobalPauseService } from './global-pause-service';
import { GlobalPauseUnsafeError, type GlobalPauseRuntime, type PauseSessionSnapshot } from './global-pause-runtime.types';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';

describe('GlobalPauseService', () => {
  const rlmTemplate = useSqliteTemplate((db) => {
    db.pragma('foreign_keys = ON');
    createTables(db);
    createMigrationsTable(db);
    runMigrations(db);
  });
  let db: SqliteDriver;
  let store: GlobalPauseStore;
  let runtime: GlobalPauseRuntime;
  let service: GlobalPauseService;
  let now: number;
  const session: PauseSessionSnapshot = { id: 'chat', displayName: 'Chat', busy: true, lastRequest: 'Fix export', lastReply: 'Added guard', helperReplies: [] };
  beforeEach(() => {
    db = rlmTemplate.open(); db.pragma('foreign_keys = ON');
    store = new GlobalPauseStore(db); now = 100;
    runtime = { sessions: () => [session], engines: async () => [], pauseEngines: async () => undefined, stopHelpers: async () => undefined,
      interruptSession: async ({ id }) => { service.markStopped(id); return true; },
      collectNote: async () => 'Next step: build', resumeSession: async () => 'chat', resumeEngine: async () => undefined, level: () => 3 };
    service = new GlobalPauseService({ store, runtime, setAdmissionPhase: vi.fn(), now: () => now });
  });
  afterEach(() => { service.shutdown(); db.close(); });

  it('persists hold without expiring it or preventing manual chats', () => {
    service.hold('Held by James'); now += 20 * 86400000; service.sweep();
    expect(service.getState()).toMatchObject({ phase: 'holding', stale: true });
    expect(service.holdsAutomaticInput('chat')).toBe(false);
    service.release(); expect(store.getOpenBatch()).toBeNull();
  });
  it('holds sessions before collecting, then consumes notes exactly once on resume', async () => {
    runtime.collectNote = async () => {
      expect(service.holdsAutomaticInput('chat')).toBe(true);
      return 'Next step: build';
    };
    await service.pauseForRestart({ withNotes: true });
    expect(service.getState()).toMatchObject({ phase: 'ready', completedNotes: 1 });
    expect(service.getState().entries[0]).toMatchObject({ noteKind: 'agent', noteText: 'Next step: build' });
    const resume = vi.spyOn(runtime, 'resumeSession');
    await service.resume(); await service.resume();
    expect(resume).toHaveBeenCalledTimes(1);
    expect(service.getState().phase).toBe('none');
  });
  it('retains captured helper replies even when the provider writes a successful note', async () => {
    runtime.sessions = () => [{ ...session, helperReplies: ['Helper: Unique helper result: export still fails on row 23'] }];
    await service.pauseForRestart({ withNotes: true });
    const saved = service.getState().entries[0];
    expect(saved.noteKind).toBe('agent');
    expect(saved.noteText).toContain('Next step: build');
    expect(saved.noteText).toContain('Unique helper result: export still fails on row 23');
    const resume = vi.spyOn(runtime, 'resumeSession');
    await service.resume();
    expect(resume.mock.calls[0][0].noteText).toContain('Unique helper result: export still fails on row 23');
  });
  it('voids the note when James types while collection is in flight', async () => {
    runtime.collectNote = async () => { service.manualInput('chat'); return 'Stale note'; };
    await service.pauseForRestart({ withNotes: true });
    expect(service.getState().entries[0]).toMatchObject({ state: 'void', noteText: null });
    expect(service.holdsAutomaticInput('chat')).toBe(false);
  });
  it('leaves James new turn alone when he picks up a session while helpers stop', async () => {
    let helpersStarted!: () => void;
    let releaseHelpers!: () => void;
    const started = new Promise<void>((resolve) => { helpersStarted = resolve; });
    const stopped = new Promise<void>((resolve) => { releaseHelpers = resolve; });
    runtime.stopHelpers = async () => { helpersStarted(); await stopped; };
    const interrupt = vi.spyOn(runtime, 'interruptSession');
    const collect = vi.spyOn(runtime, 'collectNote');
    const pausing = service.pauseForRestart({ withNotes: true });
    await started;
    service.manualInput('chat');
    releaseHelpers();
    await pausing;
    expect(interrupt).not.toHaveBeenCalled();
    expect(collect).not.toHaveBeenCalled();
    expect(service.getState().entries[0]).toMatchObject({ state: 'void', noteText: null });
    expect(service.holdsAutomaticInput('chat')).toBe(false);
  });
  it('matches a new live session through its saved history identity before binding revival', async () => {
    runtime.sessions = () => [{ ...session, historyThreadId: 'saved-thread' }];
    Object.assign(runtime, { sessionIdentities: () => ['new-live-chat', 'saved-thread'] });
    await service.pauseForRestart({ withNotes: false });
    runtime.sessions = () => [{ ...session, id: 'new-live-chat', historyThreadId: 'saved-thread' }];
    expect(service.getState().heldInstanceIds).toEqual(['chat', 'new-live-chat']);
    expect(service.holdsAutomaticInput('new-live-chat')).toBe(true);
    service.manualInput('new-live-chat');
    expect(service.holdsAutomaticInput('chat')).toBe(false);
    expect(service.getState().entries[0].state).toBe('void');
  });
  it('recovers an interrupted collection with a basic note and waits for manual resume', async () => {
    const batch = store.createBatch('collecting', null, now);
    store.addEntry(batch.id, { kind: 'session', targetId: 'chat', displayName: 'Chat', wasBusy: true });
    service.bootstrap();
    expect(service.getState()).toMatchObject({ phase: 'ready', totalNotes: 1 });
    expect(service.getState().entries[0]).toMatchObject({ noteKind: 'basic', state: 'ready' });
  });
  it('expires notes after fourteen days while leaving recorded engines paused', async () => {
    runtime.engines = async () => [{ kind: 'queue-run', id: 'queue', displayName: 'Queue' }];
    await service.pauseForRestart({ withNotes: false });
    now += 14 * 86400000; service.sweep();
    expect(service.getState().phase).toBe('none');
    expect(service.getState().summary).toContain('stay paused');
  });
  it('isolates revival failures and resumes only recorded engines', async () => {
    runtime.engines = async () => [{ kind: 'loop', id: 'running-loop', displayName: 'Loop' }];
    runtime.resumeSession = async () => { throw new Error('Reopen from History by hand'); };
    const resumeEngine = vi.spyOn(runtime, 'resumeEngine');
    await service.pauseForRestart({ withNotes: false }); await service.resume();
    expect(resumeEngine).toHaveBeenCalledTimes(1);
    expect(service.getState().summary).toContain('1 could not resume');
  });
  it('preserves manual pickup if an in-flight resume then fails', async () => {
    runtime.resumeSession = async () => {
      service.manualInput('chat');
      throw new Error('Cancelled by manual pickup');
    };
    await service.pauseForRestart({ withNotes: false });
    await service.resume();
    expect(service.getState().entries).toEqual([]);
    expect(service.getState().summary).not.toContain('could not resume');
  });
  it('interrupts busy sessions even when notes are skipped', async () => {
    const interrupt = vi.spyOn(runtime, 'interruptSession');
    const collect = vi.spyOn(runtime, 'collectNote');
    await service.pauseForRestart({ withNotes: false });
    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(collect).not.toHaveBeenCalled();
    expect(service.getState().entries[0]).toMatchObject({ state: 'ready', noteKind: 'basic' });
  });
  it('reports stopping background work before the note-writing stage begins', async () => {
    let stop!: () => void;
    let engineStarted!: () => void;
    const started = new Promise<void>(resolve => { engineStarted = resolve; });
    runtime.pauseEngines = async () => { engineStarted(); await new Promise<void>(resolve => { stop = resolve; }); };
    const collect = vi.spyOn(runtime, 'collectNote');
    const pausing = service.pauseForRestart({ withNotes: true });
    await started;
    try {
      expect(service.getState()).toMatchObject({ phase: 'collecting', collectionStage: 'stopping-work', completedNotes: 0 });
      expect(collect).not.toHaveBeenCalled();
    } finally { stop(); await pausing; }
  });
  it('waits for an empty chat initialization without inventing a continuation task', async () => {
    runtime.sessions = () => [{ ...session, busy: false, waitingForInitialization: true, lastRequest: '', lastReply: '' }];
    const interrupt = vi.spyOn(runtime, 'interruptSession').mockRejectedValueOnce(new GlobalPauseUnsafeError('Initialization is still running'));
    const collect = vi.spyOn(runtime, 'collectNote');
    await expect(service.pauseForRestart({ withNotes: true })).rejects.toThrow('Initialization is still running');
    expect(service.getState().phase).toBe('collecting');
    interrupt.mockResolvedValue(false);
    await service.pauseForRestart({ withNotes: true });
    expect(service.getState().entries[0]).toMatchObject({ state: 'ready', wasBusy: false, noteKind: 'none', noteText: null });
    expect(collect).not.toHaveBeenCalled();
  });
  it('never says safe to restart when a note turn could not stop', async () => {
    runtime.collectNote = async () => { throw new GlobalPauseUnsafeError('Note turn is still running'); };
    await expect(service.pauseForRestart({ withNotes: true })).rejects.toThrow('still running');
    expect(service.getState().phase).toBe('collecting');
    expect(service.getState().summary).toContain('did not finish');
  });
  it('clears an obsolete failure summary when a repeated pause succeeds', async () => {
    vi.spyOn(runtime, 'pauseEngines').mockRejectedValueOnce(new Error('Checkpoint could not finish'));
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow('Checkpoint could not finish');
    expect(service.getState().summary).toContain('did not finish');
    expect(service.getState().collectionFailed).toBe(true);
    await service.pauseForRestart({ withNotes: false });
    expect(service.getState()).toMatchObject({ phase: 'ready', summary: null });
    expect(service.getState()).not.toHaveProperty('collectionFailed');
  });
  it('marks a failed pause for retry and broadcasts it, clearing the mark while the retry runs', async () => {
    const published: unknown[] = [];
    service.on('state-changed', state => published.push(state.collectionFailed));
    vi.spyOn(runtime, 'pauseEngines').mockRejectedValueOnce(new Error('Checkpoint could not finish'));
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow();
    expect(published.at(-1)).toBe(true);
    let release: (() => void) | undefined;
    vi.spyOn(runtime, 'pauseEngines').mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const retry = service.pauseForRestart({ withNotes: false });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    expect(service.getState()).toMatchObject({ phase: 'collecting' });
    expect(service.getState()).not.toHaveProperty('collectionFailed');
    release?.(); await retry;
    expect(service.getState().phase).toBe('ready');
  });
  it('releases sessions a failed pause never stopped, without telling them they were restarted', async () => {
    vi.spyOn(runtime, 'pauseEngines').mockRejectedValue(new Error('Checkpoint could not finish'));
    const resume = vi.spyOn(runtime, 'resumeSession');
    // A second failed attempt has still not stopped them.
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow();
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow();
    expect(service.holdsAutomaticInput('chat')).toBe(true);
    await service.resume();
    expect(resume).not.toHaveBeenCalled();
    expect(service.holdsAutomaticInput('chat')).toBe(false);
    expect(service.getState()).toMatchObject({ phase: 'none', entries: [] });
    expect(service.getState()).not.toHaveProperty('collectionFailed');
  });
  it('resumes only the sessions a failed pause had begun to stop', async () => {
    runtime.level = () => 1;
    runtime.sessions = () => [session, { ...session, id: 'stuck' }, { ...session, id: 'never-reached' }];
    runtime.interruptSession = async ({ id }) => { service.markStopped(id); if (id === 'stuck') throw new GlobalPauseUnsafeError('A session could not be stopped'); return true; };
    const resume = vi.spyOn(runtime, 'resumeSession');
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow('could not be stopped');
    // A later attempt that fails earlier must not forget what the first one stopped.
    vi.spyOn(runtime, 'pauseEngines').mockRejectedValueOnce(new Error('Checkpoint could not finish'));
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow('Checkpoint');
    await service.resume();
    expect(resume.mock.calls.map(([entry]) => entry.targetId).sort()).toEqual(['chat', 'stuck']);
  });
  it('counts a scheduled job and the session it runs in as stopped together', async () => {
    const job = (id: string, originalInstanceId: string) => ({ kind: 'automation-run' as const, id, displayName: id, originalInstanceId });
    runtime.sessions = () => [session, { ...session, id: 'other-chat' }];
    runtime.engines = async () => [job('stopped-job', 'chat'), job('running-job', 'other-chat')];
    runtime.pauseEngines = async () => { service.markStopped('chat'); throw new Error('Did not settle'); };
    const resume = vi.spyOn(runtime, 'resumeSession');
    const leftRunning: Record<string, boolean> = {};
    runtime.resumeEngine = async (entry) => { leftRunning[entry.targetId] = service.leftRunning(entry.id); };
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow('Did not settle');
    await service.resume();
    expect(resume.mock.calls.map(([entry]) => entry.targetId)).toEqual(['chat']);
    expect(leftRunning).toEqual({ 'stopped-job': false, 'running-job': true });
  });
  it('continues a chat, and the job in it, whose helper a failed pause ended', async () => {
    runtime.withAncestors = (id) => id === 'nested-helper' ? ['nested-helper', 'helper', 'chat'] : [id];
    runtime.sessions = () => [session, { ...session, id: 'other-chat' }];
    runtime.pauseEngines = async () => { service.markStopped('nested-helper'); throw new Error('A loop is still stopping'); };
    const resume = vi.spyOn(runtime, 'resumeSession');
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow('A loop');
    await service.resume();
    expect(resume.mock.calls.map(([entry]) => entry.targetId)).toEqual(['chat']);
  });
  it('leaves a session alone when James picked it up and the retry failed before reaching it', async () => {
    vi.spyOn(runtime, 'interruptSession').mockImplementationOnce(async ({ id }) => { service.markStopped(id); throw new GlobalPauseUnsafeError('A session could not be stopped'); });
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow('could not be stopped');
    service.manualInput('chat');
    vi.spyOn(runtime, 'pauseEngines').mockRejectedValueOnce(new Error('Checkpoint could not finish'));
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow('Checkpoint');
    const resume = vi.spyOn(runtime, 'resumeSession');
    await service.resume();
    expect(resume).not.toHaveBeenCalled();
  });
  it('neither wakes nor invents work for a session the failed pause reached but had nothing to stop in', async () => {
    let finished = false;
    runtime.level = () => 1;
    runtime.sessions = () => [{ ...session, id: 'finished', busy: !finished }, { ...session, id: 'asleep' }, { ...session, id: 'stuck' }];
    runtime.interruptSession = async ({ id }) => {
      if (id !== 'stuck') return id === 'finished';
      service.markStopped(id); throw new GlobalPauseUnsafeError('A session could not be stopped');
    };
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow('could not be stopped');
    finished = true;
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow('could not be stopped');
    expect(service.getState().entries.find((entry) => entry.targetId === 'finished')).toMatchObject({ wasBusy: false, noteText: null });
    const resume = vi.spyOn(runtime, 'resumeSession');
    await service.resume();
    expect(resume.mock.calls.map(([entry]) => entry.targetId)).toEqual(['stuck']);
  });
  it('does not tell a session it was stopped when the pause failed waiting for it to start', async () => {
    runtime.sessions = () => [{ ...session, waitingForInitialization: true, unavailableReason: 'The session was still starting. Its first message will wait for Resume.' }];
    vi.spyOn(runtime, 'interruptSession').mockRejectedValueOnce(new GlobalPauseUnsafeError('A session is still starting'));
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow('still starting');
    const resume = vi.spyOn(runtime, 'resumeSession');
    await service.resume();
    expect(resume).not.toHaveBeenCalled();
  });
  it('remembers on a retry which idle sessions the failed attempt stopped, and which finished by themselves', async () => {
    let busy = true;
    runtime.level = () => 1;
    runtime.sessions = () => [{ ...session, busy }, { ...session, id: 'finished', busy }];
    vi.spyOn(runtime, 'interruptSession').mockImplementationOnce(async ({ id }) => { service.markStopped(id); throw new GlobalPauseUnsafeError('A session could not be stopped'); });
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow('could not be stopped');
    busy = false;
    await service.pauseForRestart({ withNotes: false });
    const saved = Object.fromEntries(service.getState().entries.map((entry) => [entry.targetId, entry]));
    expect(saved['chat']).toMatchObject({ state: 'ready', wasBusy: true, noteKind: 'basic' });
    expect(saved['chat'].noteText).toContain('Fix export');
    expect(saved['finished']).toMatchObject({ state: 'ready', wasBusy: false, noteKind: 'none', noteText: null });
  });
  it('still wakes a never-stopped session that has a message waiting', async () => {
    runtime.sessions = () => [session, { ...session, id: 'starting' }];
    vi.spyOn(runtime, 'pauseEngines').mockRejectedValueOnce(new Error('Checkpoint could not finish'));
    const resume = vi.spyOn(runtime, 'resumeSession');
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow();
    service.addResumeNote('chat', 'The restart was called off.');
    service.markInitialPromptQueued('starting');
    await service.resume();
    expect(resume.mock.calls.map(([entry]) => entry.targetId).sort()).toEqual(['chat', 'starting']);
  });
  it('continues every session once Harness has restarted after a failed pause', async () => {
    vi.spyOn(runtime, 'pauseEngines').mockRejectedValueOnce(new Error('Checkpoint could not finish'));
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow();
    service.shutdown();
    service = new GlobalPauseService({ store, runtime, setAdmissionPhase: vi.fn(), now: () => now });
    service.bootstrap();
    const resume = vi.spyOn(runtime, 'resumeSession');
    await service.resume();
    expect(resume).toHaveBeenCalledTimes(1);
  });
  it('retries recorded engines after a failed checkpoint changes their running status', async () => {
    const queue = { kind: 'queue-run' as const, id: 'queue', displayName: 'Queue' };
    runtime.engines = async () => [queue];
    const pause = vi.spyOn(runtime, 'pauseEngines').mockImplementation(async entries => {
      runtime.engines = async () => [];
      if (entries.some(entry => entry.id === 'queue')) throw new Error('Checkout still blocked');
    });
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow('Checkout still blocked');
    await expect(service.pauseForRestart({ withNotes: false })).rejects.toThrow('Checkout still blocked');
    const recorded = { ...queue, originalInstanceId: null, historyThreadId: null, providerSessionId: null };
    expect(pause.mock.calls[1][0]).toEqual([recorded]);
    expect(service.getState().phase).toBe('collecting');
    pause.mockResolvedValue(undefined);
    await service.pauseForRestart({ withNotes: false });
    expect(pause.mock.calls[2][0]).toEqual([recorded]);
    expect(service.getState().phase).toBe('ready');
  });
  it.each([true, false])('rearms picked-up busy work on explicit repeat pause (notes %s)', async (withNotes) => {
    const interrupt = vi.spyOn(runtime, 'interruptSession');
    await service.pauseForRestart({ withNotes: true });
    const id = service.getState().entries[0].id;
    service.manualInput('chat');
    runtime.sessions = () => [{ ...session, lastRequest: 'New task', helperReplies: ['New helper progress'] }];
    runtime.collectNote = async () => 'Updated note';
    await service.pauseForRestart({ withNotes });
    expect(service.holdsAutomaticInput('chat')).toBe(true);
    expect(interrupt).toHaveBeenCalledTimes(2);
    expect(service.getState().entries[0]).toMatchObject({ id, wasBusy: true, state: 'ready', noteKind: withNotes ? 'agent' : 'basic' });
    expect(service.getState().entries[0].noteText).toContain(withNotes ? 'Updated note' : 'New task');
    expect(service.getState().entries[0].noteText).toContain('New helper progress');
  });
  it('refreshes picked-up idle and newly busy ready snapshots', async () => {
    await service.pauseForRestart({ withNotes: false });
    service.manualInput('chat');
    runtime.sessions = () => [{ ...session, busy: false, displayName: 'Renamed' }];
    await service.pauseForRestart({ withNotes: false });
    expect(service.getState().entries[0]).toMatchObject({ wasBusy: false, displayName: 'Renamed', noteText: null, state: 'ready' });
    runtime.sessions = () => [{ ...session, lastRequest: 'New busy task' }];
    await service.pauseForRestart({ withNotes: false });
    expect(service.getState().entries[0]).toMatchObject({ wasBusy: true, state: 'ready' });
    expect(service.getState().entries[0].noteText).toContain('New busy task');
  });
  it.each(['historyThreadId', 'providerSessionId'] as const)('reuses a saved entry for a new runtime identity matching %s', async (identity) => {
    runtime.sessions = () => [{ ...session, [identity]: 'shared-identity' }];
    await service.pauseForRestart({ withNotes: true });
    const original = service.getState().entries[0];
    runtime.sessions = () => [{ ...session, id: 'revived-chat', [identity]: 'shared-identity' }];
    await service.pauseForRestart({ withNotes: false });
    expect(service.getState().entries).toHaveLength(1);
    expect(service.getState().entries[0]).toMatchObject({ id: original.id, targetId: 'revived-chat', originalInstanceId: 'chat' });
    const resume = vi.spyOn(runtime, 'resumeSession');
    await service.resume();
    expect(resume).toHaveBeenCalledTimes(1);
  });
  it('preserves saved notes for absent sessions and untouched held idle sessions', async () => {
    runtime.sessions = () => [session, { ...session, id: 'absent' }];
    await service.pauseForRestart({ withNotes: true });
    const saved = service.getState().entries;
    runtime.sessions = () => [{ ...session, busy: false }];
    const collect = vi.spyOn(runtime, 'collectNote');
    await service.pauseForRestart({ withNotes: true });
    expect(service.getState().entries).toEqual(saved);
    expect(collect).not.toHaveBeenCalled();
  });
  it('preserves pickup triggered by the new collecting state notification', async () => {
    await service.pauseForRestart({ withNotes: true });
    let pickedUp = false;
    service.on('state-changed', (state) => {
      if (state.phase === 'collecting' && !pickedUp) { pickedUp = true; service.manualInput('chat'); }
    });
    await service.pauseForRestart({ withNotes: true });
    expect(service.getState().entries[0].state).toBe('void');
  });
  it('preserves a new pickup while a repeated pause waits for helpers', async () => {
    await service.pauseForRestart({ withNotes: true });
    service.manualInput('chat');
    let started!: () => void, stopped!: () => void;
    const waiting = new Promise<void>((resolve) => { started = resolve; });
    const release = new Promise<void>((resolve) => { stopped = resolve; });
    runtime.stopHelpers = async () => { started(); await release; };
    const interrupt = vi.spyOn(runtime, 'interruptSession');
    const pausing = service.pauseForRestart({ withNotes: true });
    await waiting;
    service.manualInput('chat'); stopped(); await pausing;
    expect(service.getState().entries[0].state).toBe('void');
    expect(interrupt).not.toHaveBeenCalled();
  });
  it('rearms only running engine snapshots and keeps absent paused engines recorded', async () => {
    runtime.engines = async () => [{ kind: 'loop', id: 'loop', displayName: 'Old loop' }, { kind: 'queue-run', id: 'queue', displayName: 'Queue' }];
    await service.pauseForRestart({ withNotes: false });
    service.voidTarget('loop', 'finished');
    runtime.engines = async () => [{ kind: 'loop', id: 'loop', displayName: 'Running again' }];
    await service.pauseForRestart({ withNotes: false });
    expect(service.getState().entries.find((entry) => entry.targetId === 'loop')).toMatchObject({ state: 'pending', displayName: 'Running again', voidReason: null });
    const resume = vi.spyOn(runtime, 'resumeEngine');
    await service.resume();
    expect(resume.mock.calls.map(([entry]) => entry.targetId).sort()).toEqual(['loop', 'queue']);
  });
  it('records new sessions into the existing batch when Pause is pressed again', async () => {
    await service.pauseForRestart({ withNotes: false });
    const batchId = service.getState().batchId;
    runtime.sessions = () => [session, { ...session, id: 'new-chat' }];
    await service.pauseForRestart({ withNotes: false });
    expect(service.getState().batchId).toBe(batchId);
    expect(service.holdsAutomaticInput('new-chat')).toBe(true);
    expect(service.getState().entries).toHaveLength(2);
  });
  it('waits for every note worker before exposing a failed collection for retry', async () => {
    runtime.sessions = () => [session, { ...session, id: 'other-chat' }];
    let releaseOther!: () => void;
    const waiting = new Promise<void>((resolve) => { releaseOther = resolve; });
    runtime.collectNote = async (snapshot) => {
      if (snapshot.id === 'chat') throw new GlobalPauseUnsafeError('Could not stop chat');
      await waiting;
      return 'Saved other note';
    };
    let finished = false;
    const collecting = service.pauseForRestart({ withNotes: true }).catch(() => { finished = true; });
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(finished).toBe(false);
    expect(service.getState().phase).toBe('collecting');
    releaseOther(); await collecting;
    expect(finished).toBe(true);
  });
  it('retains failed session names and reasons after consuming the batch', async () => {
    runtime.resumeSession = async () => { throw new Error('Reopen from History'); };
    await service.pauseForRestart({ withNotes: false }); await service.resume();
    expect(service.getState().entries[0]).toMatchObject({ displayName: 'Chat', state: 'failed', voidReason: 'Reopen from History', noteText: null });
    expect(service.holdsAutomaticInput('chat')).toBe(false);
  });
  it('keeps an already collected agent note when boot repairs a collecting batch', () => {
    const batch = store.createBatch('collecting', null);
    const entry = store.addEntry(batch.id, { kind: 'session', targetId: 'chat', displayName: 'Chat', wasBusy: true });
    store.setEntry(entry.id, { noteText: 'Agent note', noteKind: 'agent', state: 'ready' });
    service.bootstrap();
    expect(service.getState().entries[0]).toMatchObject({ noteText: 'Agent note', noteKind: 'agent' });
  });
  it('keeps the batch open when Harness quits part way through Resume, and resumes only the rest afterwards (LT-1332)', async () => {
    const second: PauseSessionSnapshot = { ...session, id: 'second', displayName: 'Second' };
    const third: PauseSessionSnapshot = { ...session, id: 'third', displayName: 'Third' };
    runtime.sessions = () => [session, second, third];
    runtime.level = () => 1;
    await service.pauseForRestart({ withNotes: false });
    const attempted: string[] = [];
    runtime.resumeSession = async (entry) => {
      attempted.push(entry.targetId);
      if (attempted.length === 1) return entry.targetId;
      // The second session's continuation reaches the provider, then the quit cuts its turn short.
      service.markContinuationDelivered(entry.id);
      service.beginShutdown();
      throw new Error('write EPIPE');
    };
    await service.resume();
    expect(attempted).toHaveLength(2);
    expect(service.getState()).toMatchObject({ phase: 'resuming', summary: null });
    const states = Object.fromEntries(service.getState().entries.map((entry) => [entry.targetId, entry.state]));
    expect(Object.fromEntries(attempted.map((id) => [id, states[id]]))).toEqual({ [attempted[0]]: 'resumed', [attempted[1]]: 'resumed' });
    const untouched = ['chat', 'second', 'third'].find((id) => !attempted.includes(id))!;
    expect(states[untouched]).toBe('ready');

    // Next launch: the same database, a new service.
    service.shutdown();
    const relaunched = new GlobalPauseService({ store, runtime: { ...runtime, resumeSession: vi.fn(async (entry) => entry.targetId) }, setAdmissionPhase: vi.fn(), now: () => now });
    relaunched.bootstrap();
    expect(relaunched.getState()).toMatchObject({ phase: 'resuming', resumeInterrupted: true });
    await relaunched.resume();
    expect(relaunched.getState()).toMatchObject({ phase: 'none', summary: 'Resumed 1 pieces of work.' });
    expect(relaunched.getState().entries).toEqual([]);
    relaunched.shutdown();
  });
  it('does not call a session failed when the quit, not the session, broke its resume', async () => {
    await service.pauseForRestart({ withNotes: false });
    runtime.resumeSession = async () => { service.beginShutdown(); throw new Error('Adapter not spawned - call spawn() first'); };
    await service.resume();
    expect(service.getState()).toMatchObject({ phase: 'resuming' });
    expect(service.getState().entries[0]).toMatchObject({ state: 'ready', voidReason: null });
  });
  it('reports a session that refuses its continuation after Resume has already finished', async () => {
    await service.pauseForRestart({ withNotes: false });
    const [entry] = service.getState().entries;
    await service.resume();
    expect(service.getState()).toMatchObject({ phase: 'none', summary: 'Resumed 1 pieces of work.' });
    service.continuationFailed(entry.id, 'thread not found');
    expect(service.getState().summary).toBe('Resumed 0 pieces of work; 1 could not resume. Reopen those sessions from History by hand.');
    expect(service.getState().entries).toEqual([expect.objectContaining({ id: entry.id, state: 'failed', voidReason: 'thread not found', noteText: null })]);
  });
  it('keeps a refusal that arrives while the entry is still settling, and carries on with the rest', async () => {
    runtime.engines = async () => [{ kind: 'queue-run', id: 'queue', displayName: 'Queue' }];
    await service.pauseForRestart({ withNotes: false });
    runtime.resumeSession = async (entry) => { service.markContinuationDelivered(entry.id); service.continuationFailed(entry.id, 'refused'); return entry.targetId; };
    const resumeEngine = vi.spyOn(runtime, 'resumeEngine');
    await service.resume();
    expect(resumeEngine).toHaveBeenCalledTimes(1);
    expect(service.getState().summary).toContain('Resumed 1 pieces of work; 1 could not resume.');
    expect(service.getState().entries).toEqual([expect.objectContaining({ state: 'failed', voidReason: 'refused' })]);
  });
  it('leaves a later pause, and a quit, untouched by a late refusal', async () => {
    await service.pauseForRestart({ withNotes: false });
    const [entry] = service.getState().entries;
    await service.resume();
    await service.pauseForRestart({ withNotes: false });
    service.continuationFailed(entry.id, 'refused');
    expect(service.getState()).toMatchObject({ phase: 'ready', entries: [{ state: 'ready' }] });
    const [second] = service.getState().entries;
    await service.resume();
    service.beginShutdown();
    service.continuationFailed(second.id, 'write EPIPE');
    expect(service.getState()).toMatchObject({ summary: 'Resumed 1 pieces of work.', entries: [] });
  });
  it('still corrects the summary when James has only held new work since', async () => {
    await service.pauseForRestart({ withNotes: false });
    const [entry] = service.getState().entries;
    await service.resume();
    service.hold();
    service.continuationFailed(entry.id, 'refused');
    expect(service.getState()).toMatchObject({ phase: 'holding', summary: expect.stringContaining('1 could not resume') });
  });
});
