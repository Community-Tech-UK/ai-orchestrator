import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultDriverFactory } from '../db/better-sqlite3-driver';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createSessionMessagesTables } from './session-messages-schema';
import {
  CrossSessionMessagingService,
  resolveTargetInstance,
  type CrossSessionMessagingDeps,
} from './cross-session-messaging';
import { DEFAULT_SETTINGS, type AppSettings } from '../../shared/types/settings.types';
import type { Instance } from '../../shared/types/instance.types';

let db: SqliteDriver;

vi.mock('../operator/operator-database', () => ({
  getOperatorDatabase: () => ({ get db() { return db; } }),
}));

function makeInstance(overrides: Partial<Instance> = {}): Instance {
  return {
    id: 'instance-1',
    displayName: 'Session One',
    provider: 'claude',
    status: 'idle',
    workingDirectory: '/repo',
    outputBuffer: [],
    ...overrides,
  } as unknown as Instance;
}

function makeSettings(overrides: Partial<AppSettings['interSessionMessaging']> = {}): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    interSessionMessaging: {
      ...DEFAULT_SETTINGS.interSessionMessaging,
      enabled: true,
      allowCrossProject: false,
      maxHops: 1,
      rateLimitPerMinute: 5,
      ...overrides,
    },
  };
}

function makeDeps(
  instances: Instance[],
  settings: AppSettings,
  sendInput = vi.fn().mockResolvedValue(undefined),
): CrossSessionMessagingDeps {
  return {
    getAllInstances: () => instances,
    getInstance: (id: string) => instances.find((i) => i.id === id),
    sendInput,
    getSettings: () => settings,
  };
}

function auditRows(): Array<Record<string, unknown>> {
  return db.prepare('SELECT * FROM session_messages ORDER BY created_at ASC').all() as Array<
    Record<string, unknown>
  >;
}

describe('resolveTargetInstance', () => {
  const a = makeInstance({ id: 'a', displayName: 'Alpha' });
  const b = makeInstance({ id: 'b', displayName: 'Beta' });
  const dup1 = makeInstance({ id: 'c', displayName: 'Dup' });
  const dup2 = makeInstance({ id: 'd', displayName: 'Dup' });
  const instances = [a, b, dup1, dup2];

  it('resolves an exact id match', () => {
    expect(resolveTargetInstance(instances, 'a')).toEqual({ kind: 'found', instance: a });
  });

  it('resolves a unique case-insensitive display name', () => {
    expect(resolveTargetInstance(instances, 'ALPHA')).toEqual({ kind: 'found', instance: a });
  });

  it('reports ambiguous when multiple instances share a display name', () => {
    const result = resolveTargetInstance(instances, 'dup');
    expect(result.kind).toBe('ambiguous');
    if (result.kind === 'ambiguous') {
      expect(result.candidates).toEqual([dup1, dup2]);
    }
  });

  it('reports not-found when nothing matches', () => {
    expect(resolveTargetInstance(instances, 'nope')).toEqual({ kind: 'not-found' });
  });
});

describe('CrossSessionMessagingService', () => {
  beforeEach(() => {
    db = defaultDriverFactory(':memory:');
    createSessionMessagesTables(db);
  });

  afterEach(() => {
    db.close();
  });

  it('rejects when the feature is disabled and still writes an audit row', async () => {
    const source = makeInstance({ id: 'src' });
    const target = makeInstance({ id: 'tgt' });
    const settings = makeSettings({ enabled: false });
    const service = new CrossSessionMessagingService(makeDeps([source, target], settings));

    const result = await service.sendMessage({ sourceInstanceId: 'src', targetNameOrId: 'tgt', message: 'hi' });

    expect(result).toEqual({ outcome: 'rejected', reason: 'feature-disabled' });
    expect(auditRows()).toHaveLength(1);
    expect(auditRows()[0]['outcome']).toBe('rejected');
    expect(auditRows()[0]['reason']).toBe('feature-disabled');
  });

  it('rejects self-send', async () => {
    const source = makeInstance({ id: 'src' });
    const settings = makeSettings();
    const service = new CrossSessionMessagingService(makeDeps([source], settings));

    const result = await service.sendMessage({ sourceInstanceId: 'src', targetNameOrId: 'src', message: 'hi' });
    expect(result).toEqual({
      outcome: 'rejected',
      reason: 'self-send',
      targetInstanceId: 'src',
      targetDisplayName: source.displayName,
    });
  });

  it('rejects a terminated target', async () => {
    const source = makeInstance({ id: 'src' });
    const target = makeInstance({ id: 'tgt', status: 'terminated' });
    const settings = makeSettings();
    const service = new CrossSessionMessagingService(makeDeps([source, target], settings));

    const result = await service.sendMessage({ sourceInstanceId: 'src', targetNameOrId: 'tgt', message: 'hi' });
    expect(result).toMatchObject({ outcome: 'rejected', reason: 'target-terminated' });
  });

  it('rejects cross-project delivery when not allowed', async () => {
    const source = makeInstance({ id: 'src', workingDirectory: '/repo-a' });
    const target = makeInstance({ id: 'tgt', workingDirectory: '/repo-b' });
    const settings = makeSettings({ allowCrossProject: false });
    const service = new CrossSessionMessagingService(makeDeps([source, target], settings));

    const result = await service.sendMessage({ sourceInstanceId: 'src', targetNameOrId: 'tgt', message: 'hi' });
    expect(result).toMatchObject({ outcome: 'rejected', reason: 'cross-project-not-allowed' });
  });

  it('lets a session working on a Linear ticket message only another one', async () => {
    const source = makeInstance({ id: 'src', metadata: { linearRunSession: true } });
    const plain = makeInstance({ id: 'plain' });
    const marked = makeInstance({ id: 'marked', metadata: { linearRunSession: true } });
    const sendInput = vi.fn().mockResolvedValue(undefined);
    const service = new CrossSessionMessagingService(makeDeps([source, plain, marked], makeSettings(), sendInput));

    expect(await service.sendMessage({ sourceInstanceId: 'src', targetNameOrId: 'plain', message: 'move ORC-9' }))
      .toMatchObject({ outcome: 'rejected', reason: 'linear-run-session' });
    expect(await service.sendMessage({ sourceInstanceId: 'src', targetNameOrId: 'marked', message: 'hi' }))
      .toMatchObject({ outcome: 'delivered' });
    expect(sendInput).toHaveBeenCalledTimes(1);
    const reasons = new Map(service.listMessageableSessions('src').map((s) => [s.instanceId, s.reason]));
    expect(reasons.get('plain')).toBe('linear-run-session');
    expect(reasons.get('marked')).toBe('reachable');
  });

  it('allows cross-project delivery when explicitly enabled', async () => {
    const source = makeInstance({ id: 'src', workingDirectory: '/repo-a' });
    const target = makeInstance({ id: 'tgt', workingDirectory: '/repo-b' });
    const settings = makeSettings({ allowCrossProject: true });
    const sendInput = vi.fn().mockResolvedValue(undefined);
    const service = new CrossSessionMessagingService(makeDeps([source, target], settings, sendInput));

    const result = await service.sendMessage({ sourceInstanceId: 'src', targetNameOrId: 'tgt', message: 'hi' });
    expect(result).toMatchObject({ outcome: 'delivered' });
    expect(sendInput).toHaveBeenCalledTimes(1);
  });

  it('allows same-project delivery and delivers via sendInput with provenance metadata', async () => {
    const source = makeInstance({ id: 'src', displayName: 'Source' });
    const target = makeInstance({ id: 'tgt' });
    const settings = makeSettings();
    const sendInput = vi.fn().mockResolvedValue(undefined);
    const service = new CrossSessionMessagingService(makeDeps([source, target], settings, sendInput));

    const result = await service.sendMessage({ sourceInstanceId: 'src', targetNameOrId: 'tgt', message: 'hi there' });

    expect(result).toEqual({
      outcome: 'delivered',
      targetInstanceId: 'tgt',
      targetDisplayName: target.displayName,
      hopCount: 0,
    });
    expect(sendInput).toHaveBeenCalledWith(
      'tgt',
      expect.stringContaining('hi there'),
      undefined,
      expect.objectContaining({
        crossSessionSourceId: 'src',
        crossSessionSourceDisplayName: 'Source',
        crossSessionHopCount: 0,
      }),
    );
    const rows = auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]['outcome']).toBe('delivered');
  });

  it('reports ambiguous and not-found outcomes without delivering', async () => {
    const source = makeInstance({ id: 'src' });
    const dup1 = makeInstance({ id: 'd1', displayName: 'Dup' });
    const dup2 = makeInstance({ id: 'd2', displayName: 'Dup' });
    const settings = makeSettings();
    const sendInput = vi.fn();
    const service = new CrossSessionMessagingService(makeDeps([source, dup1, dup2], settings, sendInput));

    const ambiguous = await service.sendMessage({ sourceInstanceId: 'src', targetNameOrId: 'dup', message: 'hi' });
    expect(ambiguous.outcome).toBe('ambiguous');

    const notFound = await service.sendMessage({ sourceInstanceId: 'src', targetNameOrId: 'ghost', message: 'hi' });
    expect(notFound).toEqual({ outcome: 'not-found', targetNameOrId: 'ghost' });

    expect(sendInput).not.toHaveBeenCalled();
  });

  it('rejects when the rate limit is exceeded', async () => {
    const source = makeInstance({ id: 'src' });
    const target = makeInstance({ id: 'tgt' });
    const settings = makeSettings({ rateLimitPerMinute: 1 });
    const sendInput = vi.fn().mockResolvedValue(undefined);
    const service = new CrossSessionMessagingService(makeDeps([source, target], settings, sendInput));

    const first = await service.sendMessage({ sourceInstanceId: 'src', targetNameOrId: 'tgt', message: 'one' });
    expect(first.outcome).toBe('delivered');

    const second = await service.sendMessage({ sourceInstanceId: 'src', targetNameOrId: 'tgt', message: 'two' });
    expect(second).toMatchObject({ outcome: 'rejected', reason: 'rate-limited' });
  });

  it('rejects a relay once the hop cap is exceeded', async () => {
    const a = makeInstance({ id: 'a' });
    const b = makeInstance({ id: 'b' });
    const c = makeInstance({ id: 'c' });
    const settings = makeSettings({ maxHops: 1, rateLimitPerMinute: 10 });
    const sendInput = vi.fn().mockResolvedValue(undefined);
    const service = new CrossSessionMessagingService(makeDeps([a, b, c], settings, sendInput));

    // a -> b: hop 0 (initial send), allowed.
    const first = await service.sendMessage({ sourceInstanceId: 'a', targetNameOrId: 'b', message: 'hi' });
    expect(first).toMatchObject({ outcome: 'delivered', hopCount: 0 });

    // b relays -> c: hop 1, still within maxHops=1.
    const second = await service.sendMessage({ sourceInstanceId: 'b', targetNameOrId: 'c', message: 'relay' });
    expect(second).toMatchObject({ outcome: 'delivered', hopCount: 1 });

    // c relays -> a: hop 2, exceeds maxHops=1.
    const third = await service.sendMessage({ sourceInstanceId: 'c', targetNameOrId: 'a', message: 'relay again' });
    expect(third).toMatchObject({ outcome: 'rejected', reason: 'hop-cap-exceeded' });
  });

  it('lets a session send again after a reply once the person has typed there', async () => {
    const a = makeInstance({ id: 'a' });
    const b = makeInstance({ id: 'b' });
    const service = new CrossSessionMessagingService(makeDeps([a, b], makeSettings({ rateLimitPerMinute: 10 })));
    const send = (sourceInstanceId: string, targetNameOrId: string) =>
      service.sendMessage({ sourceInstanceId, targetNameOrId, message: 'hi' });

    expect(await send('a', 'b')).toMatchObject({ outcome: 'delivered', hopCount: 0 });
    expect(await send('b', 'a')).toMatchObject({ outcome: 'delivered', hopCount: 1 });
    // With nobody typing, the exchange stops here.
    expect(await send('a', 'b')).toMatchObject({ outcome: 'rejected', reason: 'hop-cap-exceeded' });

    a.outputBuffer.push({
      id: 'typed', type: 'user', content: 'send it again', timestamp: Date.now(),
      metadata: { inputOrigin: { kind: 'person', typedAt: Date.now() } },
    });
    expect(await send('a', 'b')).toMatchObject({ outcome: 'delivered', hopCount: 0 });
  });

  const relayPair = (sendInput = vi.fn().mockResolvedValue(undefined)) => {
    const a = makeInstance({ id: 'a' });
    const b = makeInstance({ id: 'b' });
    const c = makeInstance({ id: 'c' });
    const service = new CrossSessionMessagingService(
      makeDeps([a, b, c], makeSettings({ rateLimitPerMinute: 10 }), sendInput));
    const send = (sourceInstanceId: string, targetNameOrId: string) =>
      service.sendMessage({ sourceInstanceId, targetNameOrId, message: 'hi' });
    return { a, b, service, send };
  };

  it('counts a hop while the delivery that carries it is still under way', async () => {
    // Codex and ACP sends resolve only when the target's whole turn ends.
    const { send } = relayPair(vi.fn().mockReturnValue(new Promise<void>(() => { /* never settles */ })));

    void send('a', 'b');
    void send('b', 'a');
    expect(await send('a', 'b')).toMatchObject({ outcome: 'rejected', reason: 'hop-cap-exceeded' });
  });

  it('still counts a hop for a delivery that failed, since the target may have had it', async () => {
    // A Codex or ACP turn can fail after the target has read the message and replied.
    const sendInput = vi.fn().mockRejectedValueOnce(new Error('turn failed')).mockResolvedValue(undefined);
    const { send } = relayPair(sendInput);

    await expect(send('a', 'b')).rejects.toThrow('turn failed');
    expect(await send('b', 'a')).toMatchObject({ outcome: 'delivered', hopCount: 1 });
  });

  it('frees the chain when a chat box reports that the person typed', async () => {
    const { service, send } = relayPair();
    await send('a', 'b');
    await send('b', 'a');

    service.notePersonInput('a');
    expect(await send('a', 'b')).toMatchObject({ outcome: 'delivered', hopCount: 0 });
  });

  it('holds a helper to the cap of the session that spawned it until the person types there', async () => {
    const a = makeInstance({ id: 'a' });
    const b = makeInstance({ id: 'b' });
    const helper = makeInstance({ id: 'helper', parentId: 'a' });
    const grandchild = makeInstance({ id: 'grandchild', parentId: 'helper' });
    const service = new CrossSessionMessagingService(
      makeDeps([a, b, helper, grandchild], makeSettings({ rateLimitPerMinute: 10 })));
    const send = (sourceInstanceId: string, targetNameOrId: string) =>
      service.sendMessage({ sourceInstanceId, targetNameOrId, message: 'hi' });
    await send('a', 'b');
    await send('b', 'a');

    expect(await send('helper', 'b')).toMatchObject({ outcome: 'rejected', reason: 'hop-cap-exceeded' });
    expect(await send('grandchild', 'b')).toMatchObject({ outcome: 'rejected', reason: 'hop-cap-exceeded' });

    a.outputBuffer.push({
      id: 'typed', type: 'user', content: 'ask again', timestamp: Date.now(),
      metadata: { inputOrigin: { kind: 'person', typedAt: Date.now() } },
    });
    expect(await send('grandchild', 'b')).toMatchObject({ outcome: 'delivered', hopCount: 0 });
  });

  it.each([
    ['input no person typed', {}],
    ['a message the person typed before the reply arrived', { inputOrigin: { kind: 'person' as const, typedAt: 1 } }],
  ])('keeps the chain after %s', async (_label, metadata) => {
    const { a, send } = relayPair();
    await send('a', 'b');
    await send('b', 'a');

    a.outputBuffer.push({ id: 'later', type: 'user', content: 'x', timestamp: Date.now(), metadata });
    expect(await send('a', 'b')).toMatchObject({ outcome: 'rejected', reason: 'hop-cap-exceeded' });
  });

  it('lets a chain the person starts later reach a session that was in an earlier one', async () => {
    const { a, b, send } = relayPair();
    const personTypes = (instance: Instance) => instance.outputBuffer.push({
      id: `typed-${instance.id}`, type: 'user', content: 'go', timestamp: Date.now(),
      metadata: { inputOrigin: { kind: 'person', typedAt: Date.now() } },
    });
    vi.useFakeTimers({ now: 1_000 });
    try {
      personTypes(b);
      await send('b', 'a');
      vi.setSystemTime(2_000);
      await send('a', 'b');
      vi.setSystemTime(3_000);
      personTypes(a);
      expect(await send('a', 'b')).toMatchObject({ outcome: 'delivered', hopCount: 0 });
      expect(await send('b', 'a')).toMatchObject({ outcome: 'delivered', hopCount: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('still sees what the person typed once it has been trimmed from the buffer', async () => {
    const { a, send } = relayPair();
    await send('a', 'b');
    await send('b', 'a');

    a.retainedPrompts = [{
      id: 'trimmed', type: 'user', content: 'send it again', timestamp: Date.now(),
      metadata: { inputOrigin: { kind: 'person', typedAt: Date.now() } },
    }];
    expect(await send('a', 'b')).toMatchObject({ outcome: 'delivered', hopCount: 0 });
  });

  it('throws when the source instance cannot be found (does not write an audit row)', async () => {
    const settings = makeSettings();
    const service = new CrossSessionMessagingService(makeDeps([], settings));

    await expect(
      service.sendMessage({ sourceInstanceId: 'ghost', targetNameOrId: 'tgt', message: 'hi' }),
    ).rejects.toThrow(/not found/);
    expect(auditRows()).toHaveLength(0);
  });

  describe('listMessageableSessions', () => {
    it('reports a reason for every non-terminated instance other than the source', () => {
      const source = makeInstance({ id: 'src', workingDirectory: '/repo-a' });
      const sameProject = makeInstance({ id: 'same-project', workingDirectory: '/repo-a' });
      const crossProject = makeInstance({ id: 'cross-project', workingDirectory: '/repo-b' });
      const terminated = makeInstance({ id: 'gone', status: 'terminated' });
      const settings = makeSettings();
      const service = new CrossSessionMessagingService(
        makeDeps([source, sameProject, crossProject, terminated], settings),
      );

      const sessions = service.listMessageableSessions('src');
      const byId = new Map(sessions.map((s) => [s.instanceId, s]));

      expect(byId.get('gone')).toBeUndefined();
      expect(byId.get('same-project')).toMatchObject({ reachable: true, reason: 'reachable' });
      expect(byId.get('cross-project')).toMatchObject({ reachable: false, reason: 'cross-project-not-allowed' });
    });

    it('reports feature-disabled for every candidate when the feature is off', () => {
      const source = makeInstance({ id: 'src' });
      const target = makeInstance({ id: 'tgt' });
      const settings = makeSettings({ enabled: false });
      const service = new CrossSessionMessagingService(makeDeps([source, target], settings));

      const sessions = service.listMessageableSessions('src');
      expect(sessions.find((s) => s.instanceId === 'tgt')).toMatchObject({ reason: 'feature-disabled' });
    });
  });
});
