import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';

type Response = { success: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } };
type Handler = (event: unknown, payload: unknown) => Promise<Response>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
const liveTest = vi.hoisted(() => ({ on: false, dataPath: '' as string | null }));

vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) } }));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../app/live-test-context', () => ({
  isHarnessLiveTest: () => liveTest.on,
  harnessLiveTestDataPath: () => liveTest.dataPath,
}));

import { deferUntilResponseUsageSettled } from '../../cli/adapters/deferred-response-usage';
import { _resetForTesting, offerCompletionToLiveTestUsageHold } from '../../instance/live-test-usage-hold';
import { registerLiveTestUsageHoldHandler } from './live-test-usage-hold-handlers';

interface FakeInstance {
  id: string; provider: string; workingDirectory: string; reasoningEffort?: string; sessionId: string;
  status: string; desiredRuntime?: object;
  executionLocation: { type: 'local' } | { type: 'remote'; nodeId: string };
}

describe('live-test usage hold handler', () => {
  let root: string;
  let dataPath: string;
  let inside: string;
  let outside: string;
  let escape: string;
  const instances = new Map<string, FakeInstance>();
  const removed: ((instanceId: string) => void)[] = [];
  const instanceManager = {
    getInstance: (id: string) => instances.get(id),
    on: (event: string, listener: (instanceId: string) => void) => { if (event === 'instance:removed') removed.push(listener); },
  } as never;
  const call = (payload: unknown) => handlers.get(IPC_CHANNELS.LIVE_TEST_USAGE_HOLD)!(null, payload);
  const armOn = (instanceId: string) => call({ action: 'arm', instanceId });
  /** A completed turn on its way to being booked: whether the control holds it, and what booking it would call. */
  const offerTurn = (instanceId: string) => {
    const response = { id: 't', role: 'assistant' as const, content: '', usage: { inputTokens: 1 } };
    offerCompletionToLiveTestUsageHold(instanceId, response, {
      provider: 'claude', reasoningEffort: 'max', sessionId: 's-1', executionLocation: { type: 'local' },
    });
    const booked = vi.fn();
    return { held: deferUntilResponseUsageSettled(response, booked), booked };
  };
  const holdTurn = (instanceId: string) => {
    const { held, booked } = offerTurn(instanceId);
    expect(held).toBe(true);
    return booked;
  };
  /** A session in a profile folder that `relink` later turns into a link leading out of the profile. */
  const addMovable = () => {
    const folder = join(dataPath, 'movable');
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder);
    instances.set('claude-movable', {
      id: 'claude-movable', provider: 'claude', workingDirectory: folder, reasoningEffort: 'max', sessionId: 's-1',
      status: 'idle', executionLocation: { type: 'local' },
    });
    return () => {
      rmSync(folder, { recursive: true });
      symlinkSync(outside, folder);
    };
  };

  /**
   * A session in a second profile folder, made the copy's verified profile, that `relink` later replaces with a link to
   * another folder holding a folder of the same name, so the session's path still resolves but outside the profile.
   */
  const addRelinkableProfile = () => {
    const profile = join(root, 'relinkable-profile');
    const target = join(root, 'relinkable-target');
    rmSync(profile, { recursive: true, force: true });
    rmSync(target, { recursive: true, force: true });
    mkdirSync(join(profile, 'work'), { recursive: true });
    mkdirSync(join(target, 'work'), { recursive: true });
    liveTest.dataPath = profile;
    instances.set('claude-relinkable', {
      id: 'claude-relinkable', provider: 'claude', workingDirectory: join(profile, 'work'), reasoningEffort: 'max',
      sessionId: 's-1', status: 'idle', executionLocation: { type: 'local' },
    });
    return () => {
      rmSync(profile, { recursive: true });
      symlinkSync(target, profile);
    };
  };

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'aio-usage-hold-spec-')));
    dataPath = join(root, 'data');
    inside = join(dataPath, 'work');
    outside = join(root, 'elsewhere');
    escape = join(dataPath, 'escape');
    mkdirSync(inside, { recursive: true });
    mkdirSync(outside);
    symlinkSync(outside, escape);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  beforeEach(() => {
    handlers.clear();
    removed.length = 0;
    instances.clear();
    _resetForTesting();
    const add = (id: string, provider: string, workingDirectory: string,
      executionLocation: FakeInstance['executionLocation'] = { type: 'local' }) =>
      instances.set(id, {
        id, provider, workingDirectory, reasoningEffort: 'max', sessionId: 's-1', status: 'idle', executionLocation,
      });
    add('claude-in', 'claude', inside);
    add('claude-out', 'claude', outside);
    add('claude-link', 'claude', escape);
    add('codex-in', 'codex', inside);
    add('claude-remote', 'claude', inside, { type: 'remote', nodeId: 'worker-1' });
    liveTest.on = true;
    liveTest.dataPath = dataPath;
    registerLiveTestUsageHoldHandler({ instanceManager });
  });
  afterEach(() => _resetForTesting());

  it('registers nothing in an ordinary app', () => {
    handlers.clear();
    removed.length = 0;
    liveTest.on = false;
    registerLiveTestUsageHoldHandler({ instanceManager });
    expect(handlers.size).toBe(0);
    expect(removed).toHaveLength(0);
  });

  it.each([
    ['a session that does not exist', 'nobody'],
    ['a session outside the profile', 'claude-out'],
    ['a linked folder that leaves the profile', 'claude-link'],
    ['a session that is not Claude', 'codex-in'],
    ['a session running on another computer whose folder path also exists here', 'claude-remote'],
  ])('refuses to arm %s', async (_name, instanceId) => {
    const result = await armOn(instanceId);
    expect(result.error?.code).toBe('LIVE_TEST_USAGE_HOLD_REFUSED');
    expect((await armOn('claude-in')).success).toBe(true);
  });

  it('rejects malformed payloads', async () => {
    for (const payload of [
      { action: 'arm', instanceId: 'claude-in', timeoutMs: 600001 },
      { action: 'arm', instanceId: 'claude-in', usage: {} },
      { action: 'release', holdId: 'not-a-uuid' },
    ]) {
      expect((await call(payload)).error?.code).toBe('VALIDATION_FAILED');
    }
  });

  it('refuses a second hold and a stale id', async () => {
    const first = await armOn('claude-in');
    expect((await armOn('claude-in')).error?.message).toContain('still armed or held');
    const stale = '00000000-0000-4000-8000-000000000000';
    for (const action of ['status', 'release', 'cancel']) {
      expect((await call({ action, holdId: stale })).success).toBe(false);
    }
    expect((await call({ action: 'status', holdId: first.data!['holdId'] })).data).toMatchObject({ state: 'armed' });
  });

  it('books the held turn only after the effort changes', async () => {
    const holdId = (await armOn('claude-in')).data!['holdId'];
    expect((await call({ action: 'release', holdId })).error?.message).toContain('No turn is being held');
    const booked = holdTurn('claude-in');
    expect((await call({ action: 'release', holdId })).error?.message).toContain('has not changed');
    expect(booked).not.toHaveBeenCalled();
    instances.get('claude-in')!.reasoningEffort = 'low';
    expect((await call({ action: 'release', holdId })).data).toMatchObject({
      state: 'released', effortAtHold: 'max', effortAtSettle: 'low', sessionIdAtHold: 's-1',
    });
    expect(booked).toHaveBeenCalledOnce();
  });

  it('does not hold a turn once the working folder has come to lead outside the profile', async () => {
    const relink = addMovable();
    const holdId = (await armOn('claude-movable')).data!['holdId'];
    relink();
    expect(offerTurn('claude-movable').held).toBe(false);
    expect((await call({ action: 'status', holdId })).data).toMatchObject({ state: 'armed', heldAt: null });
  });

  it.each([
    ['its folder now leads outside the profile', (relink: () => void) => relink()],
    ['it has switched to another provider', () => { instances.get('claude-movable')!.provider = 'codex'; }],
    ['it has moved to another computer', () => {
      instances.get('claude-movable')!.executionLocation = { type: 'remote', nodeId: 'worker-1' };
    }],
  ])('refuses to release once the session is no longer owned because %s', async (_name, change) => {
    const relink = addMovable();
    const holdId = (await armOn('claude-movable')).data!['holdId'];
    const booked = holdTurn('claude-movable');
    instances.get('claude-movable')!.reasoningEffort = 'low';
    change(relink);

    expect((await call({ action: 'release', holdId })).error?.message).toContain('no longer');
    expect(booked).not.toHaveBeenCalled();
    // Giving up still books the turn.
    await call({ action: 'cancel', holdId });
    expect(booked).toHaveBeenCalledOnce();
  });

  it('refuses to arm once the profile folder itself leads somewhere else', async () => {
    addRelinkableProfile()();
    expect((await armOn('claude-relinkable')).error?.message).toContain("inside this copy's own profile");
  });

  it('does not hold a turn once the profile folder itself leads somewhere else', async () => {
    const relink = addRelinkableProfile();
    const holdId = (await armOn('claude-relinkable')).data!['holdId'];
    relink();
    expect(offerTurn('claude-relinkable').held).toBe(false);
    expect((await call({ action: 'status', holdId })).data).toMatchObject({ state: 'armed', heldAt: null });
  });

  it('refuses to release once the profile folder itself leads somewhere else', async () => {
    const relink = addRelinkableProfile();
    const holdId = (await armOn('claude-relinkable')).data!['holdId'];
    const booked = holdTurn('claude-relinkable');
    instances.get('claude-relinkable')!.reasoningEffort = 'low';
    relink();
    expect((await call({ action: 'release', holdId })).error?.message).toContain('no longer');
    expect(booked).not.toHaveBeenCalled();
    await call({ action: 'cancel', holdId });
    expect(booked).toHaveBeenCalledOnce();
  });

  it.each([
    ['a change is queued', { desiredRuntime: { provider: 'claude' } }],
    ['the replacement session is starting', { status: 'initializing' }],
    ['the change left the session in error', { status: 'error' }],
    ['the session is working', { status: 'busy' }],
  ])('refuses to release while %s', async (_name, state) => {
    const holdId = (await armOn('claude-in')).data!['holdId'];
    const booked = holdTurn('claude-in');
    Object.assign(instances.get('claude-in')!, { reasoningEffort: 'low' }, state);
    expect((await call({ action: 'release', holdId })).error?.message).toContain('not finished');
    expect(booked).not.toHaveBeenCalled();
  });

  it.each(['cancel', 'removal'])('books the held turn on %s and frees the control', async (how) => {
    const holdId = (await armOn('claude-in')).data!['holdId'];
    const booked = holdTurn('claude-in');
    if (how === 'cancel') await call({ action: 'cancel', holdId });
    else {
      instances.delete('claude-in');
      for (const listener of removed) listener('claude-in');
      instances.set('claude-in', {
        id: 'claude-in', provider: 'claude', workingDirectory: inside, sessionId: 's-2', status: 'idle',
        executionLocation: { type: 'local' },
      });
    }
    expect(booked).toHaveBeenCalledOnce();
    expect((await call({ action: 'status', holdId })).data).toMatchObject({ state: 'cancelled' });
    expect((await armOn('claude-in')).success).toBe(true);
  });
});
