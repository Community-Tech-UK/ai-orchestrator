import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'events';
import { generateKeyPairSync, X509Certificate } from 'crypto';
import { WebSocket } from 'ws';
import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import * as https from 'https';
import { generate } from 'selfsigned';
import {
  MobileGatewayServer,
  serializeInstance,
  buildProjects,
  serializeHistorySession,
  serializeHistoryMessage,
  serializeInstanceHistorySession,
  extractCertHostname,
  type GatewayInstanceSource,
  type GatewayPauseSource,
} from './mobile-gateway-server';
import type { GatewayRecentDirsSource } from './mobile-gateway-recent-dirs';
import { MobileDeviceRegistry, type MobileDevicePersistence } from './mobile-device-registry';
import { MobileApnsSender } from './mobile-apns-sender';
import { _resetIdempotencyStoreForTesting } from '../transport/idempotency-store';
import { MAX_QUEUED_PER_INSTANCE } from './mobile-input-queue';
import { getHiddenAutomationHistoryIds } from '../../shared/utils/hidden-automation-sessions';
import type { FileAttachment, Instance, InstanceCreateConfig } from '../../shared/types/instance.types';
import type { LoopState } from '../../shared/types/loop.types';
import type { PersonInputOrigin } from '../../shared/types/input-provenance.types';
import type { MobileMessageDto, MobileMessagesResumeDto, MobilePauseDto } from '../../shared/types/mobile-gateway.types';
import { AdapterOnLoanError } from '../instance/lifecycle/adapter-loan-registry';

function inst(partial: Partial<Instance>): Instance {
  return {
    id: 'i1',
    displayName: 'Agent',
    status: 'idle',
    provider: 'claude',
    workingDirectory: '/repo/alpha',
    createdAt: 1,
    lastActivity: 1,
    parentId: null,
    childrenIds: [],
    contextUsage: { used: 0, total: 0, percentage: 0 },
    outputBuffer: [],
    ...partial,
  } as unknown as Instance;
}

class FakeInstanceSource extends EventEmitter implements GatewayInstanceSource {
  instances: Instance[] = [];
  readonly orchestration = new (class extends EventEmitter {
    respondToUserAction = vi.fn();
  })();

  sendInput = vi.fn<
    (instanceId: string, message: string, attachments?: FileAttachment[], options?: { origin?: PersonInputOrigin }) => Promise<void>
  >(async () => undefined);
  steerInput = vi.fn(async () => undefined);
  interruptInstance = vi.fn(() => true);
  terminateInstance = vi.fn(async () => undefined);
  changeModel = vi.fn(async (id: string, model: string) => {
    const found = this.instances.find((i) => i.id === id);
    if (!found) throw new Error(`Instance ${id} not found`);
    found.currentModel = model;
    return found;
  });
  resumeAfterDeferredPermission = vi.fn(async () => undefined);
  recordInputRequiredPermissionDecision = vi.fn();
  clearPendingInputRequiredPermission = vi.fn();
  renameInstance = vi.fn((id: string, displayName: string) => {
    const found = this.instances.find((i) => i.id === id);
    if (found) found.displayName = displayName;
  });
  createInstance = vi.fn(async (config: InstanceCreateConfig) => {
    const created = inst({
      id: `new-${this.instances.length}`,
      workingDirectory: config.workingDirectory,
      displayName: config.initialPrompt?.slice(0, 20) || 'New',
    });
    this.instances.push(created);
    return created;
  });

  getAllInstances(): Instance[] {
    return this.instances;
  }
  getInstance(id: string): Instance | undefined {
    return this.instances.find((i) => i.id === id);
  }
  getOrchestrationHandler() {
    return this.orchestration;
  }
  restoreFromHistory = vi.fn(async (entryId: string) => ({
    instanceId: `restored-${entryId}`,
    sessionId: 'session',
    historyThreadId: entryId,
    restoreMode: 'native-resume' as const,
  }));
  wakeInstance = vi.fn(async () => undefined);
}

class FakePause extends EventEmitter implements GatewayPauseSource {
  state: MobilePauseDto = { isPaused: false, reasons: [], pausedAt: null, lastChange: 0 };
  toPayload(): MobilePauseDto {
    return this.state;
  }
  addReason(): void {
    this.state = { isPaused: true, reasons: ['user'], pausedAt: 100, lastChange: 200 };
    this.emit('change');
  }
  removeReason(): void {
    this.state = { isPaused: false, reasons: [], pausedAt: null, lastChange: 300 };
    this.emit('change');
  }
}

class FakeLoopSource extends EventEmitter {
  loops: Pick<LoopState, 'chatId' | 'status' | 'endedAt'>[] = [];

  getActiveLoops(): LoopState[] {
    return this.loops as LoopState[];
  }
}

const fakeRecentDirs: GatewayRecentDirsSource = {
  getDirectories: async (options) => {
    const recent = [
      { path: '/repo/alpha', displayName: 'alpha', lastAccessed: 500, isPinned: false },
      ...Array.from({ length: 80 }, (_, i) => ({ path: `/repo/${i}`, displayName: `${i}`, lastAccessed: 400 - i, isPinned: false })),
      { path: '/repo/beta', displayName: 'beta', lastAccessed: 4, isPinned: false, nodeId: 'node-1' },
    ];
    return options?.sortBy === 'manual' ? recent.reverse() : recent;
  },
};

function memPersistence(): MobileDevicePersistence {
  let store: string | undefined;
  let profiles: string | undefined;
  return {
    load: () => store,
    save: (j: string) => {
      store = j;
    },
    loadProfiles: () => profiles,
    saveProfiles: (j: string) => {
      profiles = j;
    },
  };
}

/** An APNs sender that records sends instead of hitting Apple. */
function fakeApnsSender(configured: boolean) {
  const posts: { deviceToken: string; payload: string }[] = [];
  const sender = new MobileApnsSender({
    now: () => 1_700_000_000_000,
    configProvider: () =>
      configured
        ? {
            keyP8: TEST_P8,
            keyId: 'ABCDE12345',
            teamId: 'TEAM123456',
            bundleId: 'com.example.app',
            production: false,
          }
        : { keyP8: '', keyId: '', teamId: '', bundleId: '', production: false },
    transport: {
      post: async (args) => {
        posts.push({ deviceToken: args.deviceToken, payload: args.payload });
        return { status: 200 };
      },
    },
  });
  return { sender, posts };
}

// A throwaway P-256 private key in PKCS#8 PEM, generated fresh for these tests.
const TEST_P8 = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({
  type: 'pkcs8',
  format: 'pem',
}) as string;

interface MessageCollector {
  next(timeoutMs?: number): Promise<Record<string, unknown>>;
}

/** Buffer messages from creation so we never miss the server's eager snapshot. */
function collectMessages(ws: WebSocket): MessageCollector {
  const queue: Record<string, unknown>[] = [];
  const waiters: ((msg: Record<string, unknown>) => void)[] = [];
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString()) as Record<string, unknown>;
    const waiter = waiters.shift();
    if (waiter) waiter(msg);
    else queue.push(msg);
  });
  return {
    next(timeoutMs = 2000) {
      const queued = queue.shift();
      if (queued) return Promise.resolve(queued);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout waiting for WS message')), timeoutMs);
        waiters.push((msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
      });
    },
  };
}

/** Await a WS frame of a given type, ignoring (and buffering) others. */
async function nextOfType(
  messages: MessageCollector,
  type: string,
  timeoutMs = 2000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const remaining = Math.max(50, deadline - Date.now());
    const msg = await messages.next(remaining);
    if (msg['type'] === type) return msg;
  }
}

describe('serializeInstance / buildProjects', () => {
  it('derives approval from status and groups by working directory', () => {
    const instances = [
      serializeInstance(inst({ id: 'a', workingDirectory: '/repo/alpha', status: 'busy' })),
      serializeInstance(inst({ id: 'b', workingDirectory: '/repo/alpha', status: 'waiting_for_permission' })),
      serializeInstance(inst({ id: 'c', workingDirectory: '/repo/beta', status: 'idle', lastActivity: 99 })),
      serializeInstance(inst({ id: 'd', workingDirectory: '/repo/gamma', status: 'idle' }), {
        isLooping: true,
      }),
    ];

    expect(instances[0].projectName).toBe('alpha');
    expect(instances[1].pendingApprovalCount).toBe(1);
    expect(instances[2].isLooping).toBe(false);
    expect(instances[3].isLooping).toBe(true);

    const projectsList = buildProjects(instances);
    const alpha = projectsList.find((p) => p.path === '/repo/alpha');
    const gamma = projectsList.find((p) => p.path === '/repo/gamma');
    expect(alpha?.sessionCount).toBe(2);
    expect(alpha?.busyCount).toBe(1);
    expect(alpha?.pendingApprovalCount).toBe(1);
    expect(gamma?.busyCount).toBe(1);
    // beta has the most recent activity, so it sorts first
    expect(projectsList[0].path).toBe('/repo/beta');
  });
});

describe('history serializers', () => {
  /** One archived entry on its own, through the same hidden-automation rule the history list applies. */
  const serializeEntry = (entry: Parameters<typeof serializeInstanceHistorySession>[0]) =>
    serializeInstanceHistorySession(entry, getHiddenAutomationHistoryIds([entry], () => false, false));

  it('marks chat sessions archived vs live and derives the project name', () => {
    const archived = serializeHistorySession({
      id: 'c1',
      name: 'Old refactor',
      provider: 'claude',
      model: 'opus',
      currentCwd: '/repo/alpha',
      createdAt: 10,
      lastActiveAt: 20,
      archivedAt: 30,
      currentInstanceId: null,
    });
    expect(archived.archived).toBe(true);
    expect(archived.live).toBe(false);
    expect(archived.instanceId).toBeUndefined();
    expect(archived.projectName).toBe('alpha');
    expect(archived.hiddenFromProjects).toBe(true);

    const live = serializeHistorySession({
      id: 'c2',
      name: 'Active',
      provider: 'codex',
      model: null,
      currentCwd: null,
      createdAt: 1,
      lastActiveAt: 2,
      archivedAt: null,
      currentInstanceId: 'i-live',
    });
    expect(live.live).toBe(true);
    expect(live.archived).toBe(false);
    expect(live.instanceId).toBe('i-live');
    expect(live.workingDirectory).toBe('');
    expect(live.projectName).toBe('No workspace');
    expect(live).not.toHaveProperty('hiddenFromProjects');
  });

  it('maps ledger roles onto phone message types', () => {
    expect(serializeHistoryMessage({ id: 'm1', role: 'assistant', content: 'hi', createdAt: 1 }).type).toBe('assistant');
    expect(serializeHistoryMessage({ id: 'm2', role: 'user', content: 'yo', createdAt: 2 }).type).toBe('user');
    expect(serializeHistoryMessage({ id: 'm3', role: 'tool', content: 'ran', createdAt: 3 }).type).toBe('tool_result');
    expect(serializeHistoryMessage({ id: 'm4', role: 'event', content: 'x', createdAt: 4 }).type).toBe('system');
    const mapped = serializeHistoryMessage({ id: 'm5', role: 'user', content: 'c', createdAt: 9 });
    expect(mapped.timestamp).toBe(9);
    expect(mapped.hasAttachments).toBe(false);
  });

  it('serializes an archived instance-history entry (always closed, title fallback)', () => {
    const titled = serializeEntry({
      id: 'e1',
      displayName: 'Agent 3',
      aiTitle: 'Fix the floor logic',
      provider: 'claude',
      currentModel: 'opus',
      workingDirectory: '/repo/one-more-floor',
      createdAt: 100,
      endedAt: 200,
    });
    // The stored name is what the session showed; a different AI title must
    // not rename it on the phone.
    expect(titled.name).toBe('Agent 3');
    expect(titled.projectName).toBe('one-more-floor');
    expect(titled.archived).toBe(true);
    expect(titled.live).toBe(false);
    expect(titled.lastActiveAt).toBe(200);

    // Falls back to the AI title when there is no stored name.
    expect(serializeEntry({
      id: 'e3',
      displayName: '',
      aiTitle: 'Fix the floor logic',
      workingDirectory: '',
      createdAt: 1,
      endedAt: 2,
    }).name).toBe('Fix the floor logic');

    // Falls back to firstUserMessage when there is neither.
    const fallback = serializeEntry({
      id: 'e2',
      displayName: '',
      firstUserMessage: 'add a lift',
      workingDirectory: '',
      createdAt: 1,
      endedAt: 2,
    });
    expect(fallback.name).toBe('add a lift');
    expect(fallback.projectName).toBe('No workspace');
    expect(fallback.provider).toBeNull();
  });

  it('marks archived sessions the desktop project rail keeps out, and only those', () => {
    const entry = { id: 'e', displayName: 'Session', workingDirectory: '/repo/aio', createdAt: 1, endedAt: 2 };
    const queueFolder = '/repo/aio/.worktrees/queue/2026-10-20-oct2-phased-tokens-a4de58';

    expect(serializeEntry(entry)).not.toHaveProperty('hiddenFromProjects');
    expect(serializeEntry({ ...entry, hideFromProjectRail: true }).hiddenFromProjects).toBe(true);
    expect(serializeEntry({ ...entry, isHiddenAutomation: true }).hiddenFromProjects).toBe(true);
    // Archived by the user on the desktop.
    expect(serializeEntry({ ...entry, archivedAt: 3 }).hiddenFromProjects).toBe(true);
    expect(serializeEntry({ ...entry, archivedAt: null })).not.toHaveProperty('hiddenFromProjects');
    // Imported from a Claude Code transcript: listed, but flagged so the phone can apply the project rule.
    const imported = serializeEntry({ ...entry, importSource: 'native-claude' });
    expect(imported.importedFromClaudeCode).toBe(true);
    expect(imported).not.toHaveProperty('hiddenFromProjects');
    expect(serializeEntry(entry)).not.toHaveProperty('importedFromClaudeCode');
    // A finished Plan Queue run without a parent session; History still lists it.
    expect(serializeEntry({ ...entry, workingDirectory: queueFolder, parentId: null }).hiddenFromProjects).toBe(true);
    expect(serializeEntry({ ...entry, workingDirectory: queueFolder, parentId: 'parent' })).not.toHaveProperty('hiddenFromProjects');
    // A loop worktree is grouped under its repository on the phone, not hidden.
    expect(serializeEntry({ ...entry, workingDirectory: '/repo/aio/.worktrees/loop-1' })).not.toHaveProperty('hiddenFromProjects');
  });

  it('marks archived sessions under a hidden automation, as the desktop project rail does', () => {
    const base = { displayName: 'Session', workingDirectory: '/repo/aio', createdAt: 1, endedAt: 2 };
    const entries = [
      { ...base, id: 'nightly-run', originalInstanceId: 'nightly', isHiddenAutomation: true },
      { ...base, id: 'old-worker', originalInstanceId: 'old-worker-id', parentId: 'nightly' },
      { ...base, id: 'live-run-helper', parentId: 'live-nightly' },
      { ...base, id: 'ordinary-child', parentId: 'someone-else' },
    ];
    const hidden = getHiddenAutomationHistoryIds(entries, (id) => id === 'live-nightly', false);
    const hiddenIds = entries.filter((e) => serializeInstanceHistorySession(e, hidden).hiddenFromProjects).map((e) => e.id);
    expect(hiddenIds).toEqual(['nightly-run', 'old-worker', 'live-run-helper']);
  });
});

describe('MobileGatewayServer', () => {
  let server: MobileGatewayServer;
  let source: FakeInstanceSource;
  let registry: MobileDeviceRegistry;
  let pause: FakePause;
  let loopSource: FakeLoopSource;
  let automationEvents: EventEmitter;
  let automationFire: ReturnType<typeof vi.fn>;
  let completionViewed: ReturnType<typeof vi.fn<(instanceId: string) => void>>;
  let port: number;

  function initServer(apnsConfigured = false): { posts: { deviceToken: string; payload: string }[] } {
    const { sender, posts } = fakeApnsSender(apnsConfigured);
    server.initialize({
      instanceManager: source,
      registry,
      pauseCoordinator: pause,
      recentDirs: fakeRecentDirs,
      apnsSender: sender,
      loopCoordinator: loopSource,
      automationStore: { list: async () => [], listLatestRuns: () => new Map(), getRun: () => null },
      automationRunner: { fire: automationFire } as never,
      automationEvents: automationEvents as never,
      automationModelDefaults: () => ({
        automationDefaultCli: 'auto', automationDefaultModel: '', modelPickerFavorites: [],
      }),
      onCompletionViewed: completionViewed,
    });
    return { posts };
  }

  beforeEach(async () => {
    _resetIdempotencyStoreForTesting();
    source = new FakeInstanceSource();
    completionViewed = vi.fn<(instanceId: string) => void>();
    source.instances = [inst({ id: 'a', status: 'busy' })];
    registry = new MobileDeviceRegistry(memPersistence());
    pause = new FakePause();
    loopSource = new FakeLoopSource();
    automationEvents = new EventEmitter();
    automationFire = vi.fn(async () => ({ status: 'skipped', reason: 'Preview policy' }));
    server = new MobileGatewayServer();
    initServer(false);
    const status = await server.start({ port: 0, bindInterface: 'all' });
    port = status.port!;
    expect(status.running).toBe(true);
    expect(port).toBeGreaterThan(0);
  });

  afterEach(async () => {
    await server.stop();
  });

  async function pairToken(): Promise<string> {
    const pairing = registry.issuePairing();
    const res = await fetch(`http://127.0.0.1:${port}/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pairingToken: pairing.pairingToken, label: 'Test iPhone' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token: string; deviceId: string };
    return body.token;
  }

  function authed(token: string, path: string, init?: RequestInit) {
    return fetch(`http://127.0.0.1:${port}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...init?.headers },
    });
  }

  it('serves /health without auth', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  it('rejects an invalid pairing token', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pairingToken: 'bogus' }),
    });
    expect(res.status).toBe(403);
  });

  it('lets a paired Harness start and list sessions but not approve, answer or pause anything', async () => {
    const pairing = registry.issuePairing({ role: 'operator' });
    const paired = await fetch(`http://127.0.0.1:${port}/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pairingToken: pairing.pairingToken, label: 'Main Harness' }),
    });
    const { token } = (await paired.json()) as { token: string };

    expect((await authed(token, '/api/instances')).status).toBe(200);
    for (const [method, path] of [['POST', '/api/pause'], ['POST', '/api/instances/i1/input'], ['GET', '/api/history'], ['POST', '/api/automations/x/run']] as const) {
      const refused = await authed(token, path, { method, body: method === 'POST' ? '{}' : undefined });
      expect(refused.status, `${method} ${path}`).toBe(403);
    }
    // A phone paired the ordinary way is not limited.
    expect((await authed(await pairToken(), '/api/history')).status).not.toBe(403);
  });

  it('requires a bearer token for /api/instances', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/instances`);
    expect(res.status).toBe(401);
  });

  it('authenticates automation reads and validates run-now before using the manual runner path', async () => {
    expect((await fetch(`http://127.0.0.1:${port}/api/automations`)).status).toBe(401);
    const token = await pairToken();
    const listed = await authed(token, '/api/automations');
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual([]);

    const invalid = await authed(token, '/api/automations/daily-review/run', {
      method: 'POST', body: JSON.stringify({ idempotencyKey: '' }),
    });
    expect(invalid.status).toBe(400);
    expect(automationFire).not.toHaveBeenCalled();

    const oversized = await authed(token, '/api/automations/daily-review/run', {
      method: 'POST', body: JSON.stringify({ idempotencyKey: 'mobile-run-1', padding: 'x'.repeat(3_000) }),
    });
    expect(oversized.status).toBe(400);
    expect(automationFire).not.toHaveBeenCalled();

    const malformedId = await authed(token, '/api/automations/%E0%A4%A/run', {
      method: 'POST', body: JSON.stringify({ idempotencyKey: 'mobile-run-1' }),
    });
    expect(malformedId.status).toBe(400);
    expect(automationFire).not.toHaveBeenCalled();

    const fired = await authed(token, '/api/automations/daily-review/run', {
      method: 'POST', body: JSON.stringify({ idempotencyKey: 'mobile-run-1' }),
    });
    expect(fired.status).toBe(200);
    expect(await fired.json()).toEqual({ status: 'skipped', reason: 'Preview policy' });
    expect(automationFire).toHaveBeenCalledWith('daily-review', {
      trigger: 'manual', idempotencyKey: 'mobile-run-1', triggerSource: { type: 'manual', id: 'mobile' },
    });
  });

  /**
   * End-to-end proof the DELETE route is actually dispatched, not merely that the
   * handler exists: removing a host on the phone must kill the token on the Mac,
   * otherwise the desktop's paired-device list keeps entries the user deleted.
   */
  it('lets a device revoke its own pairing, killing the token immediately', async () => {
    const token = await pairToken();
    expect((await authed(token, '/api/instances')).status).toBe(200);

    const res = await authed(token, '/api/devices/me', { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: true });

    // The whole point: the token is dead for every route from here on.
    expect((await authed(token, '/api/instances')).status).toBe(401);
    expect(registry.listDevices()).toHaveLength(0);
  });

  it('accepts the device naming its own id instead of "me"', async () => {
    const pairing = registry.issuePairing();
    const paired = await fetch(`http://127.0.0.1:${port}/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pairingToken: pairing.pairingToken, label: 'Test iPhone' }),
    });
    const body = (await paired.json()) as { token: string; deviceId: string };

    const res = await authed(body.token, `/api/devices/${body.deviceId}`, { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(registry.listDevices()).toHaveLength(0);
  });

  it('refuses to let one paired device revoke another', async () => {
    const victim = await pairToken();
    const attacker = await pairToken();

    const res = await authed(attacker, '/api/devices/some-other-device', { method: 'DELETE' });
    expect(res.status).toBe(403);

    // Both tokens must still work: nothing was revoked.
    expect((await authed(victim, '/api/instances')).status).toBe(200);
    expect((await authed(attacker, '/api/instances')).status).toBe(200);
    expect(registry.listDevices()).toHaveLength(2);
  });

  it('requires a bearer token to revoke', async () => {
    await pairToken();
    const res = await fetch(`http://127.0.0.1:${port}/api/devices/me`, { method: 'DELETE' });
    expect(res.status).toBe(401);
    expect(registry.listDevices()).toHaveLength(1);
  });

  it('pairs then lists instances with the device token', async () => {
    const token = await pairToken();
    const res = await authed(token, '/api/instances');
    expect(res.status).toBe(200);
    const instances = (await res.json()) as { id: string }[];
    expect(instances.map((i) => i.id)).toEqual(['a']);
  });

  it('marks live instances as looping when an active loop targets their chat id', async () => {
    source.instances = [
      inst({ id: 'a', status: 'idle', workingDirectory: '/repo/alpha' }),
      inst({ id: 'b', status: 'idle', workingDirectory: '/repo/alpha' }),
      inst({ id: 'c', status: 'idle', workingDirectory: '/repo/alpha' }),
    ];
    loopSource.loops = [
      { chatId: 'a', status: 'running', endedAt: null },
      { chatId: 'b', status: 'provider-limit', endedAt: null },
      { chatId: 'c', status: 'completed', endedAt: 123 },
    ];

    const token = await pairToken();
    const res = await authed(token, '/api/snapshot');
    const snapshot = (await res.json()) as {
      instances: { id: string; isLooping?: boolean }[];
      projects: { path: string; busyCount: number }[];
    };

    expect(snapshot.instances.find((i) => i.id === 'a')?.isLooping).toBe(true);
    expect(snapshot.instances.find((i) => i.id === 'b')?.isLooping).toBe(true);
    expect(snapshot.instances.find((i) => i.id === 'c')?.isLooping).toBe(false);
    expect(snapshot.projects.find((p) => p.path === '/repo/alpha')?.busyCount).toBe(2);
  });

  /**
   * The point of revoking a lost phone. The token is checked only at the upgrade,
   * so deleting it used to stop the NEXT connection while the socket the device
   * already held kept streaming output indefinitely.
   */
  it('closes a revoked device\'s live socket instead of only blocking new ones', async () => {
    source.instances = [inst({ id: 'a', status: 'idle' })];
    const pairing = registry.issuePairing();
    const paired = await fetch(`http://127.0.0.1:${port}/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pairingToken: pairing.pairingToken, label: 'Lost iPhone' }),
    });
    const { token, deviceId } = (await paired.json()) as { token: string; deviceId: string };

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
    const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)));
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    // Revoke exactly as the desktop's Paired devices list does.
    expect(registry.revokeDevice(deviceId)).toBe(true);

    // 4001 = "your pairing was revoked", not an incidental network drop.
    await expect(closed).resolves.toBe(4001);
  });

  it('leaves other devices connected when one is revoked', async () => {
    source.instances = [inst({ id: 'a', status: 'idle' })];
    const keepPairing = registry.issuePairing();
    const keepRes = await fetch(`http://127.0.0.1:${port}/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pairingToken: keepPairing.pairingToken, label: 'Keep' }),
    });
    const keep = (await keepRes.json()) as { token: string; deviceId: string };

    const dropPairing = registry.issuePairing();
    const dropRes = await fetch(`http://127.0.0.1:${port}/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pairingToken: dropPairing.pairingToken, label: 'Drop' }),
    });
    const drop = (await dropRes.json()) as { token: string; deviceId: string };

    const keepWs = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${keep.token}`);
    const dropWs = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${drop.token}`);
    const dropClosed = new Promise<number>((resolve) =>
      dropWs.once('close', (code) => resolve(code)),
    );
    let keepClosedCode: number | null = null;
    keepWs.once('close', (code) => {
      keepClosedCode = code;
    });
    await Promise.all([
      new Promise<void>((resolve, reject) => {
        keepWs.once('open', resolve);
        keepWs.once('error', reject);
      }),
      new Promise<void>((resolve, reject) => {
        dropWs.once('open', resolve);
        dropWs.once('error', reject);
      }),
    ]);

    try {
      registry.revokeDevice(drop.deviceId);
      await expect(dropClosed).resolves.toBe(4001);

      expect(keepClosedCode).toBeNull();
      expect(keepWs.readyState).toBe(WebSocket.OPEN);
    } finally {
      keepWs.close();
    }
  });

  it('broadcasts a refreshed snapshot when loop state changes', async () => {
    source.instances = [inst({ id: 'a', status: 'idle' })];
    const token = await pairToken();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
    const messages = collectMessages(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    try {
      const initial = await nextOfType(messages, 'snapshot');
      expect(((initial['data'] as { instances: { id: string; isLooping?: boolean }[] })
        .instances.find((i) => i.id === 'a')?.isLooping)).toBe(false);

      loopSource.loops = [{ chatId: 'a', status: 'paused', endedAt: null }];
      loopSource.emit('loop:state-changed', { loopRunId: 'loop-a' });

      const refreshed = await nextOfType(messages, 'snapshot');
      expect(((refreshed['data'] as { instances: { id: string; isLooping?: boolean }[] })
        .instances.find((i) => i.id === 'a')?.isLooping)).toBe(true);
    } finally {
      ws.close();
    }
  });

  it('reports push as unconfigured in status', async () => {
    expect(server.getStatus().pushConfigured).toBe(false);
  });

  // ---- Phase 1: messages + input + live output ----

  it('returns an instance transcript from the output buffer', async () => {
    source.instances = [
      inst({
        id: 'a',
        outputBuffer: [
          { id: 'm1', timestamp: 1, type: 'user', content: 'hi' },
          { id: 'm2', timestamp: 2, type: 'assistant', content: 'hello' },
        ],
      } as Partial<Instance>),
    ];
    const token = await pairToken();
    const res = await authed(token, '/api/instances/a/messages');
    expect(res.status).toBe(200);
    const msgs = (await res.json()) as { id: string; content: string }[];
    expect(msgs.map((m) => m.id)).toEqual(['m1', 'm2']);
  });

  it('404s messages for an unknown instance', async () => {
    const token = await pairToken();
    const res = await authed(token, '/api/instances/nope/messages');
    expect(res.status).toBe(404);
  });

  it('pages back through a 1000-message transcript beyond the replay cap', async () => {
    source.instances[0].outputBuffer = Array.from({ length: 1000 }, (_, index) => ({
      id: `page-${index}`, type: 'assistant', timestamp: index, content: `Message ${index}`,
    }));
    const token = await pairToken();
    const first = await authed(token, '/api/instances/a/messages?withCursor=1').then(res => res.json());
    expect(first.messages).toHaveLength(300);
    const seen = [...first.messages];
    let beforeSeq = first.messages[0].seq;
    for (let page = 0; page < 7; page++) {
      const response = await authed(token, `/api/instances/a/messages?beforeSeq=${beforeSeq}&limit=100`);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.messages).toHaveLength(100);
      expect(body.messages.at(-1).seq).toBe(beforeSeq - 1);
      beforeSeq = body.meta.nextBeforeSeq;
      seen.unshift(...body.messages);
      expect(body.meta.hasMore).toBe(page < 6);
    }
    expect(seen.map(message => message.seq)).toEqual(Array.from({ length: 1000 }, (_, i) => i));
  });

  it('authenticates and validates backward paging requests', async () => {
    expect((await fetch(`http://127.0.0.1:${port}/api/instances/a/messages?beforeSeq=700&limit=100`)).status).toBe(401);
    const token = await pairToken();
    for (const query of ['beforeSeq=nope', 'beforeSeq=-1', 'beforeSeq=1.5', 'beforeSeq=2&limit=0', 'beforeSeq=2&limit=101', 'beforeSeq=2&fromSeq=1']) {
      expect((await authed(token, `/api/instances/a/messages?${query}`)).status).toBe(400);
    }
  });

  // ---- seq / fromSeq resume (B2 transport-hardening) ----

  it('LT-196: a hidden tool_outcome mid-window neither ships to the client nor corrupts maxSeq', async () => {
    // `seq` is the pre-filter buffer index. Deriving `maxSeq` from the
    // post-filter count under-reports once a hidden message is dropped from
    // the middle of a window, and the client re-requests messages it already
    // has on its next resume.
    source.instances = [
      inst({
        id: 'a',
        outputBuffer: [
          { id: 'm0', timestamp: 1, type: 'user', content: 'zero' },
          {
            id: 'm1',
            timestamp: 2,
            type: 'tool_outcome',
            content: 'grep: unrecognized option --bogus-flag',
            metadata: { tool_use_id: 'toolu_1', is_error: true },
          },
          { id: 'm2', timestamp: 3, type: 'assistant', content: 'two' },
          { id: 'm3', timestamp: 4, type: 'assistant', content: 'three' },
        ],
      } as Partial<Instance>),
    ];
    const token = await pairToken();
    const res = await authed(token, '/api/instances/a/messages?fromSeq=0');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { messages: MobileMessageDto[]; meta: { maxSeq: number } };

    // The window starts at buffer index 1, which is the hidden record. It never
    // reaches the client, and the survivors keep their true buffer indices.
    // `MobileMessageDto['type']` does not include `tool_outcome` at all, so the
    // compiler already forbids one appearing here; the ids prove it was dropped.
    expect(body.messages.map((m) => m.id)).toEqual(['m2', 'm3']);
    expect(body.messages.map((m) => m.seq)).toEqual([2, 3]);

    // The resume cursor must be the last survivor's own seq (3). Derived from
    // the post-filter count it would be firstIdx + 2 - 1 = 2, and the client's
    // next request from seq 2 would redeliver m3.
    expect(body.meta.maxSeq).toBe(3);
  });

  it('attaches a stable seq to each message in the legacy (no fromSeq) path', async () => {
    source.instances = [
      inst({
        id: 'a',
        outputBuffer: [
          { id: 'm0', timestamp: 1, type: 'user', content: 'zero' },
          { id: 'm1', timestamp: 2, type: 'assistant', content: 'one' },
          { id: 'm2', timestamp: 3, type: 'assistant', content: 'two' },
        ],
      } as Partial<Instance>),
    ];
    const token = await pairToken();
    const res = await authed(token, '/api/instances/a/messages');
    expect(res.status).toBe(200);
    const msgs = (await res.json()) as MobileMessageDto[];
    // Plain array (legacy shape), each item carries seq = buffer index.
    expect(Array.isArray(msgs)).toBe(true);
    expect(msgs.map((m) => m.seq)).toEqual([0, 1, 2]);
    expect(msgs.map((m) => m.id)).toEqual(['m0', 'm1', 'm2']);
  });

  it('returns cursor generations in the opt-in full transcript envelope', async () => {
    source.instances = [inst({
      id: 'a',
      adapterGeneration: 4,
      outputBuffer: [
        { id: 'm0', timestamp: 1, type: 'assistant', content: 'zero' },
        { id: 'm1', timestamp: 2, type: 'assistant', content: 'one' },
      ],
    } as Partial<Instance>)];
    const token = await pairToken();

    const res = await authed(token, '/api/instances/a/messages?withCursor=1');
    const envelope = (await res.json()) as MobileMessagesResumeDto;

    expect(envelope.messages.map((message) => message.seq)).toEqual([0, 1]);
    expect(envelope.meta).toMatchObject({
      fromSeq: -1,
      returned: 2,
      hasMore: false,
      maxSeq: 1,
      bufferGeneration: 0,
      cursorEpoch: expect.any(String),
      adapterGeneration: 4,
      streamSeq: -1,
    });
  });

  it('seq on legacy path reflects the actual buffer start index when buffer > REPLAY_LIMIT', async () => {
    // Build a buffer of 305 messages to exceed MESSAGE_REPLAY_LIMIT (300).
    const bigBuffer = Array.from({ length: 305 }, (_, i) => ({
      id: `big-${i}`,
      timestamp: i,
      type: 'assistant' as const,
      content: `msg ${i}`,
    }));
    source.instances = [inst({ id: 'a', outputBuffer: bigBuffer } as Partial<Instance>)];
    const token = await pairToken();
    const res = await authed(token, '/api/instances/a/messages');
    const msgs = (await res.json()) as MobileMessageDto[];
    // Should return the last 300 (indices 5–304).
    expect(msgs).toHaveLength(300);
    expect(msgs[0].seq).toBe(5);
    expect(msgs[299].seq).toBe(304);
    expect(msgs[0].id).toBe('big-5');
    expect(msgs[299].id).toBe('big-304');
  });

  it('fromSeq=N returns only messages with buffer index > N, each with correct seq', async () => {
    source.instances = [
      inst({
        id: 'a',
        outputBuffer: [
          { id: 'm0', timestamp: 1, type: 'user', content: 'zero' },
          { id: 'm1', timestamp: 2, type: 'assistant', content: 'one' },
          { id: 'm2', timestamp: 3, type: 'assistant', content: 'two' },
          { id: 'm3', timestamp: 4, type: 'assistant', content: 'three' },
        ],
      } as Partial<Instance>),
    ];
    const token = await pairToken();
    const res = await authed(token, '/api/instances/a/messages?fromSeq=1');
    expect(res.status).toBe(200);
    const envelope = (await res.json()) as MobileMessagesResumeDto;
    // Envelope shape (not plain array).
    expect(Array.isArray(envelope)).toBe(false);
    expect(Array.isArray(envelope.messages)).toBe(true);
    // Only messages at indices 2 and 3 (> 1).
    expect(envelope.messages.map((m) => m.id)).toEqual(['m2', 'm3']);
    expect(envelope.messages.map((m) => m.seq)).toEqual([2, 3]);
    // Meta fields.
    expect(envelope.meta.fromSeq).toBe(1);
    expect(envelope.meta.returned).toBe(2);
    expect(envelope.meta.hasMore).toBe(false);
    expect(envelope.meta.maxSeq).toBe(3);
  });

  it('fromSeq=0 returns all messages except the first', async () => {
    source.instances = [
      inst({
        id: 'a',
        outputBuffer: [
          { id: 'm0', timestamp: 1, type: 'user', content: 'zero' },
          { id: 'm1', timestamp: 2, type: 'assistant', content: 'one' },
          { id: 'm2', timestamp: 3, type: 'assistant', content: 'two' },
        ],
      } as Partial<Instance>),
    ];
    const token = await pairToken();
    const res = await authed(token, '/api/instances/a/messages?fromSeq=0');
    const envelope = (await res.json()) as MobileMessagesResumeDto;
    expect(envelope.messages.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(envelope.meta.returned).toBe(2);
    expect(envelope.meta.hasMore).toBe(false);
    expect(envelope.meta.maxSeq).toBe(2);
  });

  it('includeFrom replays the last confirmed buffer entry for streaming revisions', async () => {
    source.instances = [inst({
      id: 'a',
      outputBuffer: [
        { id: 'stream', timestamp: 1, type: 'assistant', content: 'Hello' },
        { id: 'next', timestamp: 2, type: 'assistant', content: 'Next' },
      ],
    } as Partial<Instance>)];
    const token = await pairToken();

    const res = await authed(token, '/api/instances/a/messages?fromSeq=0&includeFrom=1');
    const envelope = (await res.json()) as MobileMessagesResumeDto;

    expect(envelope.messages.map((message) => message.seq)).toEqual([0, 1]);
    expect(envelope.messages.map((message) => message.content)).toEqual(['Hello', 'Next']);
  });

  it('fromSeq=N beyond the end returns empty messages without error', async () => {
    source.instances = [
      inst({
        id: 'a',
        outputBuffer: [
          { id: 'm0', timestamp: 1, type: 'user', content: 'zero' },
          { id: 'm1', timestamp: 2, type: 'assistant', content: 'one' },
        ],
      } as Partial<Instance>),
    ];
    const token = await pairToken();
    const res = await authed(token, '/api/instances/a/messages?fromSeq=99');
    expect(res.status).toBe(200);
    const envelope = (await res.json()) as MobileMessagesResumeDto;
    expect(envelope.messages).toHaveLength(0);
    expect(envelope.meta.returned).toBe(0);
    expect(envelope.meta.hasMore).toBe(false);
    // maxSeq falls back to fromSeq when nothing returned.
    expect(envelope.meta.maxSeq).toBe(99);
  });

  it('marks a reset when a previously populated output buffer becomes empty', async () => {
    source.instances = [inst({
      id: 'a',
      outputBuffer: [{ id: 'm0', timestamp: 1, type: 'assistant', content: 'zero' }],
    } as Partial<Instance>)];
    const token = await pairToken();
    await authed(token, '/api/instances/a/messages');
    source.instances[0].outputBuffer = [];

    const res = await authed(token, '/api/instances/a/messages?fromSeq=7');
    const envelope = (await res.json()) as MobileMessagesResumeDto;

    expect(envelope.messages).toEqual([]);
    expect(envelope.meta.bufferReset).toBe(true);
  });

  it('fromSeq with garbage value is handled safely (treated as 0)', async () => {
    source.instances = [
      inst({
        id: 'a',
        outputBuffer: [
          { id: 'm0', timestamp: 1, type: 'user', content: 'zero' },
          { id: 'm1', timestamp: 2, type: 'assistant', content: 'one' },
        ],
      } as Partial<Instance>),
    ];
    const token = await pairToken();
    // 'garbage' is not a valid number — falls back to fromSeq=0.
    const res = await authed(token, '/api/instances/a/messages?fromSeq=garbage');
    expect(res.status).toBe(200);
    const envelope = (await res.json()) as MobileMessagesResumeDto;
    // fromSeq=0 means return messages with index > 0, i.e. just m1.
    expect(envelope.messages.map((m) => m.id)).toEqual(['m1']);
    expect(envelope.meta.fromSeq).toBe(0);
  });

  it('fromSeq negative value is handled safely (treated as 0)', async () => {
    source.instances = [
      inst({
        id: 'a',
        outputBuffer: [
          { id: 'm0', timestamp: 1, type: 'user', content: 'zero' },
          { id: 'm1', timestamp: 2, type: 'assistant', content: 'one' },
        ],
      } as Partial<Instance>),
    ];
    const token = await pairToken();
    const res = await authed(token, '/api/instances/a/messages?fromSeq=-5');
    expect(res.status).toBe(200);
    const envelope = (await res.json()) as MobileMessagesResumeDto;
    // -5 is negative → treated as 0 → returns only index > 0, i.e. m1.
    expect(envelope.messages.map((m) => m.id)).toEqual(['m1']);
    expect(envelope.meta.fromSeq).toBe(0);
  });

  it('fromSeq truncates at MESSAGE_REPLAY_LIMIT and sets hasMore=true', async () => {
    // Build a buffer of 305 messages; fromSeq=-1 (treated as 0) would want all 305
    // but the limit caps at 300 from index 1 onward, which is still 304 messages.
    // Instead use a buffer of 305 and fromSeq=0 to want 304 messages (> 300 cap).
    const bigBuffer = Array.from({ length: 305 }, (_, i) => ({
      id: `t-${i}`,
      timestamp: i,
      type: 'assistant' as const,
      content: `msg ${i}`,
    }));
    source.instances = [inst({ id: 'a', outputBuffer: bigBuffer } as Partial<Instance>)];
    const token = await pairToken();
    // fromSeq=0 → want indices 1..304 (304 messages) → capped at 300 → hasMore=true.
    const res = await authed(token, '/api/instances/a/messages?fromSeq=0');
    expect(res.status).toBe(200);
    const envelope = (await res.json()) as MobileMessagesResumeDto;
    expect(envelope.messages).toHaveLength(300);
    expect(envelope.meta.hasMore).toBe(true);
    expect(envelope.meta.returned).toBe(300);
    // First returned is index 1, last is index 300.
    expect(envelope.messages[0].seq).toBe(1);
    expect(envelope.messages[299].seq).toBe(300);
  });

  it('queues a direct send that races an in-flight direct send for the same instance (LT-181)', async () => {
    // `instance.status` only flips to busy once the adapter's sendInputImpl
    // actually runs, so a second near-simultaneous phone send can still see
    // `idle`. Model that here with a controllable adapter promise: while the
    // first send is in flight (the fake source's status never changes), a
    // second request for the same instance must be parked, not thrown at the
    // adapter — otherwise it gets the raw "already has an active turn"
    // rejection instead of a queued response.
    source.instances = [inst({ id: 'a', status: 'idle' })];
    let resolveFirst: () => void = () => {};
    const firstGate = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });
    source.sendInput.mockImplementationOnce(() => firstGate);

    const token = await pairToken();
    const firstReq = authed(token, '/api/instances/a/input', {
      method: 'POST',
      body: JSON.stringify({ message: 'first' }),
    });
    await vi.waitFor(() => expect(source.sendInput).toHaveBeenCalledTimes(1));

    const secondRes = await authed(token, '/api/instances/a/input', {
      method: 'POST',
      body: JSON.stringify({ message: 'second' }),
    });
    const secondBody = (await secondRes.json()) as { queued?: boolean; queueId?: string };
    expect(secondBody.queued).toBe(true);
    expect(secondBody.queueId).toBeTruthy();
    // The second send must not have reached the adapter directly.
    expect(source.sendInput).toHaveBeenCalledTimes(1);

    resolveFirst();
    const firstRes = await firstReq;
    expect(firstRes.status).toBe(200);
    expect((await firstRes.json()).queued).toBeUndefined();
  });

  it('queues a direct send that races an in-flight QUEUE DELIVERY for the same instance (LT-181)', async () => {
    // The symmetric half of the race above: a queued message can drain (via
    // MobileInputQueue.deliverNext -> dispatchSend -> sendInput) at the exact
    // moment a fresh direct send arrives for the same instance. Before the
    // in-flight guard was routed through both callers, only direct-vs-direct
    // was covered — a direct send racing an in-flight *queue drain* still
    // reached the adapter a second time, because the drain path never marked
    // anything. Model it: queue a message while busy, flip the instance ready
    // so the queue starts delivering it, hold that delivery open, then fire a
    // fresh direct send for the same instance.
    source.instances = [inst({ id: 'a', status: 'busy' })];
    const token = await pairToken();

    const queuedRes = await authed(token, '/api/instances/a/input', {
      method: 'POST',
      body: JSON.stringify({ message: 'queued-first' }),
    });
    const parked = await queuedRes.json();
    expect(parked.queued).toBe(true);
    expect(source.sendInput).not.toHaveBeenCalled();

    let resolveDrain: () => void = () => {};
    const drainGate = new Promise<void>((resolve) => {
      resolveDrain = resolve;
    });
    source.sendInput.mockImplementationOnce(() => drainGate);

    // Ready edge: the queue's own drain now delivers 'queued-first', which
    // holds on drainGate — instance.status stays 'idle' throughout, exactly
    // like the real adapter before its status-flip event fires.
    source.instances[0].status = 'idle';
    source.emit('instance:state-update', { instanceId: 'a', status: 'idle' });
    await vi.waitFor(() => expect(source.sendInput).toHaveBeenCalledTimes(1));
    expect(source.sendInput).toHaveBeenNthCalledWith(1, 'a', 'queued-first', undefined, {
      userMessageId: parked.queueId, origin: { kind: 'person', typedAt: expect.any(Number) }, onProviderInputDelivered: expect.any(Function),
    });

    // A fresh direct send arrives while the drain above is still in flight.
    const directRes = await authed(token, '/api/instances/a/input', {
      method: 'POST',
      body: JSON.stringify({ message: 'direct-second' }),
    });
    const directBody = (await directRes.json()) as { queued?: boolean; queueId?: string };
    expect(directBody.queued).toBe(true);
    expect(directBody.queueId).toBeTruthy();
    // Must not have reached the adapter while the drain is still in flight.
    expect(source.sendInput).toHaveBeenCalledTimes(1);

    // Let the drain finish, then confirm the second message follows through
    // on the next ready edge, in order, with no adapter-level rejection ever
    // surfacing.
    resolveDrain();
    // Let deliverNext's post-delivery continuation (shift the delivered
    // head, clear the `draining` flag) actually run before triggering the
    // next ready edge -- otherwise the busy/idle emit below races the flag
    // clear and no-ops, same as the existing ordering test's double-emit.
    await new Promise((resolve) => setTimeout(resolve, 0));
    source.emit('instance:state-update', { instanceId: 'a', status: 'busy' });
    source.emit('instance:state-update', { instanceId: 'a', status: 'idle' });
    await vi.waitFor(() => expect(source.sendInput).toHaveBeenCalledTimes(2));
    expect(source.sendInput).toHaveBeenNthCalledWith(2, 'a', 'direct-second', undefined, {
      userMessageId: directBody.queueId, origin: { kind: 'person', typedAt: expect.any(Number) }, onProviderInputDelivered: expect.any(Function),
    });
  });

  it('routes input to sendInput when the session is ready', async () => {
    source.instances = [inst({ id: 'a', status: 'idle' })];
    const token = await pairToken();
    const res = await authed(token, '/api/instances/a/input', {
      method: 'POST',
      body: JSON.stringify({ message: 'do the thing' }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).queued).toBeUndefined();
    expect(source.sendInput).toHaveBeenCalledWith('a', 'do the thing', undefined, {
      origin: { kind: 'person', typedAt: expect.any(Number) }, onProviderInputDelivered: expect.any(Function),
    });
  });

  // ---- queue-while-busy (mobile parity with the desktop composer queue) ----

  it('queues input sent mid-turn instead of throwing it at the adapter', async () => {
    const token = await pairToken();
    const res = await authed(token, '/api/instances/a/input', {
      method: 'POST',
      body: JSON.stringify({ message: 'follow-up' }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { queued?: boolean; queueId?: string };
    expect(body.queued).toBe(true);
    expect(body.queueId).toBeTruthy();
    expect(source.sendInput).not.toHaveBeenCalled();

    const snapshot = await (await authed(token, '/api/snapshot')).json();
    expect(snapshot.instances[0].queuedMessages).toEqual([
      expect.objectContaining({ id: body.queueId, message: 'follow-up', hasAttachments: false }),
    ]);
  });

  it('delivers queued input on the next ready state edge', async () => {
    const token = await pairToken();
    await authed(token, '/api/instances/a/input', {
      method: 'POST',
      body: JSON.stringify({ message: 'first' }),
    });
    await authed(token, '/api/instances/a/input', {
      method: 'POST',
      body: JSON.stringify({ message: 'second' }),
    });
    expect(source.sendInput).not.toHaveBeenCalled();

    // One message per ready edge, mirroring the desktop queue: the delivered
    // turn takes the session busy again before the next one goes out.
    source.instances[0].status = 'idle';
    source.emit('instance:state-update', { instanceId: 'a', status: 'idle' });
    await vi.waitFor(() => expect(source.sendInput).toHaveBeenCalledTimes(1));

    source.emit('instance:state-update', { instanceId: 'a', status: 'busy' });
    source.emit('instance:state-update', { instanceId: 'a', status: 'idle' });
    await vi.waitFor(() => expect(source.sendInput).toHaveBeenCalledTimes(2));
    expect(source.sendInput.mock.calls.map((c) => c[1])).toEqual(['first', 'second']);
    const snapshot = await (await authed(token, '/api/snapshot')).json();
    expect(snapshot.instances[0].queuedMessages).toBeUndefined();
  });

  it('cancels a queued message and hands its text back', async () => {
    const token = await pairToken();
    const queuedRes = await authed(token, '/api/instances/a/input', {
      method: 'POST',
      body: JSON.stringify({ message: 'never mind' }),
    });
    const { queueId } = (await queuedRes.json()) as { queueId: string };

    const cancelled = await authed(token, `/api/instances/a/queue/${queueId}`, { method: 'DELETE' });
    expect(cancelled.status).toBe(200);
    expect((await cancelled.json()).message).toBe('never mind');

    const missing = await authed(token, `/api/instances/a/queue/${queueId}`, { method: 'DELETE' });
    expect(missing.status).toBe(404);

    source.instances[0].status = 'idle';
    source.emit('instance:state-update', { instanceId: 'a', status: 'idle' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(source.sendInput).not.toHaveBeenCalled();
  });

  it('refuses to queue past the per-instance cap rather than dropping messages', async () => {
    const token = await pairToken();
    for (let i = 0; i < MAX_QUEUED_PER_INSTANCE; i += 1) {
      const ok = await authed(token, '/api/instances/a/input', {
        method: 'POST',
        body: JSON.stringify({ message: `m${i}` }),
      });
      expect(ok.status).toBe(200);
    }
    const overflow = await authed(token, '/api/instances/a/input', {
      method: 'POST',
      body: JSON.stringify({ message: 'one too many' }),
    });
    expect(overflow.status).toBe(429);
  });

  it('drops a queue when its instance is removed', async () => {
    const token = await pairToken();
    await authed(token, '/api/instances/a/input', {
      method: 'POST',
      body: JSON.stringify({ message: 'orphan' }),
    });
    source.instances = [];
    source.emit('instance:removed', 'a');

    source.instances = [inst({ id: 'a', status: 'idle' })];
    source.emit('instance:state-update', { instanceId: 'a', status: 'idle' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(source.sendInput).not.toHaveBeenCalled();
  });

  it('rejects empty input', async () => {
    const token = await pairToken();
    const res = await authed(token, '/api/instances/a/input', {
      method: 'POST',
      body: JSON.stringify({ message: '' }),
    });
    expect(res.status).toBe(400);
  });

  it('streams a live instance-output frame on provider:normalized-event', async () => {
    const token = await pairToken();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
    const messages = collectMessages(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    try {
      await nextOfType(messages, 'snapshot');
      source.emit('provider:normalized-event', {
        eventId: 'e1',
        seq: 7,
        timestamp: 123,
        provider: 'claude',
        instanceId: 'a',
        event: { kind: 'output', content: 'streamed', messageType: 'assistant', messageId: 'mm1' },
      });
      const frame = await nextOfType(messages, 'instance-output');
      const data = frame['data'] as { instanceId: string; seq: number; message: { content: string } };
      expect(data.instanceId).toBe('a');
      expect(data.seq).toBe(7);
      expect(data.message.content).toBe('streamed');
    } finally {
      ws.close();
    }
  });

  // ---- Phase 2: prompts, respond, interrupt, terminate, pause ----

  it('records a prompt on instance:input-required and exposes it via /api/prompts', async () => {
    const token = await pairToken();
    source.emit('instance:input-required', {
      instanceId: 'a',
      requestId: 'req-1',
      prompt: 'Allow bash?',
      timestamp: 10,
      metadata: { type: 'deferred_permission', tool_name: 'Bash', tool_input: { command: 'ls' } },
    });
    const res = await authed(token, '/api/prompts');
    const prompts = (await res.json()) as { requestId: string; toolName: string }[];
    expect(prompts).toHaveLength(1);
    expect(prompts[0].requestId).toBe('req-1');
    expect(prompts[0].toolName).toBe('Bash');
  });

  it('broadcasts permission-prompt over WS and clears it after respond', async () => {
    const token = await pairToken();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
    const messages = collectMessages(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    try {
      await nextOfType(messages, 'snapshot');
      source.emit('instance:input-required', {
        instanceId: 'a',
        requestId: 'req-2',
        prompt: 'Allow Bash?',
        metadata: { type: 'deferred_permission', tool_name: 'Bash', tool_input: { command: 'rm' } },
      });
      const promptFrame = await nextOfType(messages, 'permission-prompt');
      expect((promptFrame['data'] as { requestId: string }).requestId).toBe('req-2');

      const res = await authed(token, '/api/instances/a/respond', {
        method: 'POST',
        body: JSON.stringify({ requestId: 'req-2', decisionAction: 'allow', decisionScope: 'once' }),
      });
      expect(res.status).toBe(200);
      expect(source.resumeAfterDeferredPermission).toHaveBeenCalledWith('a', true, undefined, { requestId: 'req-2', denyNote: undefined });
      expect(source.recordInputRequiredPermissionDecision).toHaveBeenCalledWith({
        instanceId: 'a',
        requestId: 'req-2',
        action: 'allow',
        scope: 'once',
      });
      const cleared = await nextOfType(messages, 'permission-cleared');
      expect((cleared['data'] as { requestId: string }).requestId).toBe('req-2');
    } finally {
      ws.close();
    }
  });

  it('clears a phone prompt that was settled without an answer (timeout)', async () => {
    const token = await pairToken();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
    const messages = collectMessages(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    try {
      await nextOfType(messages, 'snapshot');
      source.emit('instance:input-required', {
        instanceId: 'a',
        requestId: 'acp_permission:9',
        prompt: 'ACP agent requests permission to continue tool execution.',
        metadata: { type: 'acp_permission_request', transport: 'acp' },
      });
      await nextOfType(messages, 'permission-prompt');

      source.emit('instance:input-required-resolved', { instanceId: 'a', requestId: 'acp_permission:9', reason: 'timeout' });

      const cleared = await nextOfType(messages, 'permission-cleared');
      expect((cleared['data'] as { requestId: string }).requestId).toBe('acp_permission:9');
      const prompts = (await (await authed(token, '/api/prompts')).json()) as unknown[];
      expect(prompts).toHaveLength(0);
    } finally {
      ws.close();
    }
  });

  it('preserves user-action option ids and routes responses to orchestration', async () => {
    const token = await pairToken();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
    const messages = collectMessages(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    try {
      await nextOfType(messages, 'snapshot');
      source.orchestration.emit('user-action-request', {
        id: 'uar-1',
        instanceId: 'a',
        requestType: 'select_option',
        title: 'Tool Permission Required',
        message: 'Choose how to proceed',
        options: [
          { id: 'allow_session', label: 'Allow for session', description: 'Auto-allow in this session.' },
          { id: 'deny_once', label: 'Deny once', description: 'Block this call one time.' },
        ],
      });

      const promptFrame = await nextOfType(messages, 'permission-prompt');
      const prompt = promptFrame['data'] as {
        requestId: string;
        requestType: string;
        options: { id: string; label: string; description?: string }[];
      };
      expect(prompt.requestId).toBe('uar-1');
      expect(prompt.requestType).toBe('select_option');
      expect(prompt.options).toEqual([
        {
          id: 'allow_session',
          label: 'Allow for session',
          description: 'Auto-allow in this session.',
        },
        {
          id: 'deny_once',
          label: 'Deny once',
          description: 'Block this call one time.',
        },
      ]);

      const res = await authed(token, '/api/instances/a/respond', {
        method: 'POST',
        body: JSON.stringify({
          requestId: 'uar-1',
          decisionAction: 'allow',
          response: 'allow_session',
        }),
      });
      expect(res.status).toBe(200);
      expect(source.orchestration.respondToUserAction).toHaveBeenCalledWith(
        'uar-1',
        true,
        'allow_session',
      );
      expect(source.resumeAfterDeferredPermission).not.toHaveBeenCalledWith('a', true);
      const cleared = await nextOfType(messages, 'permission-cleared');
      expect((cleared['data'] as { requestId: string }).requestId).toBe('uar-1');
    } finally {
      ws.close();
    }
  });

  it('tells the phone when the card it answered had already closed, instead of reporting success', async () => {
    const token = await pairToken();
    source.orchestration.emit('user-action-request', {
      id: 'uar-late', instanceId: 'a', requestType: 'confirm', title: 'Proceed?', message: 'Run it?',
    });
    source.orchestration.respondToUserAction.mockReturnValueOnce('not-pending');

    const res = await authed(token, '/api/instances/a/respond', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'uar-late', decisionAction: 'allow' }),
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining('already closed') });
    // The phone must stop offering the card.
    const prompts = (await (await authed(token, '/api/prompts')).json()) as unknown[];
    expect(prompts).toHaveLength(0);
  });

  it('rejects respond without a valid decisionAction', async () => {
    const token = await pairToken();
    const res = await authed(token, '/api/instances/a/respond', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'x' }),
    });
    expect(res.status).toBe(400);
  });

  // ---- modify decision: updatedInput threading + fail-safe guard ----

  it('threads updatedInput to resumeAfterDeferredPermission on modify decision', async () => {
    const token = await pairToken();
    const replacement = { command: 'echo safe' };
    // Register a deferred_permission prompt so handleRespond can look it up
    source.emit('instance:input-required', {
      instanceId: 'a',
      requestId: 'req-modify-1',
      prompt: 'Allow Bash?',
      metadata: { type: 'deferred_permission', tool_name: 'Bash', tool_input: { command: 'rm -rf /' } },
    });

    const res = await authed(token, '/api/instances/a/respond', {
      method: 'POST',
      body: JSON.stringify({
        requestId: 'req-modify-1',
        decisionAction: 'modify',
        decisionScope: 'once',
        updatedInput: replacement,
      }),
    });
    expect(res.status).toBe(200);
    expect(source.resumeAfterDeferredPermission).toHaveBeenCalledWith('a', true, replacement, { requestId: 'req-modify-1', denyNote: undefined });
    // 'modify' maps to 'allow' for PermissionManager
    expect(source.recordInputRequiredPermissionDecision).toHaveBeenCalledWith({
      instanceId: 'a',
      requestId: 'req-modify-1',
      action: 'allow',
      scope: 'once',
    });
  });

  it('answers the selected live card from the phone while another card remains pending', async () => {
    const token = await pairToken();
    for (const requestId of ['live-one', 'live-two']) source.emit('instance:input-required', {
      instanceId: 'a', requestId, prompt: 'Allow WebFetch?',
      metadata: { type: 'deferred_permission', live: true, tool_name: 'WebFetch', tool_input: { url: 'https://example.com' } },
    });
    const response = await authed(token, '/api/instances/a/respond', { method: 'POST', body: JSON.stringify({
      requestId: 'live-two', decisionAction: 'deny', response: 'Use local data instead.',
    }) });
    expect(response.status).toBe(200);
    expect(source.resumeAfterDeferredPermission).toHaveBeenCalledWith('a', false, undefined, { requestId: 'live-two', denyNote: 'Use local data instead.' });
    const prompts = await (await authed(token, '/api/prompts')).json();
    expect(prompts.map((prompt: { requestId: string }) => prompt.requestId)).toEqual(['live-one']);
  });

  it('rejects modify without updatedInput (fail-safe: no silent degrade to allow)', async () => {
    const token = await pairToken();
    source.emit('instance:input-required', {
      instanceId: 'a',
      requestId: 'req-modify-bad',
      metadata: { type: 'deferred_permission', tool_name: 'Bash' },
    });

    const res = await authed(token, '/api/instances/a/respond', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'req-modify-bad', decisionAction: 'modify' }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain('updatedInput');
    expect(source.resumeAfterDeferredPermission).not.toHaveBeenCalled();
  });

  it('rejects modify with an empty updatedInput object (fail-safe)', async () => {
    const token = await pairToken();
    source.emit('instance:input-required', {
      instanceId: 'a',
      requestId: 'req-modify-empty',
      metadata: { type: 'deferred_permission', tool_name: 'Bash' },
    });

    const res = await authed(token, '/api/instances/a/respond', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'req-modify-empty', decisionAction: 'modify', updatedInput: {} }),
    });
    expect(res.status).toBe(400);
    expect(source.resumeAfterDeferredPermission).not.toHaveBeenCalled();
  });

  it('rejects modify with a non-object updatedInput (fail-safe)', async () => {
    const token = await pairToken();
    source.emit('instance:input-required', {
      instanceId: 'a',
      requestId: 'req-modify-arr',
      metadata: { type: 'deferred_permission', tool_name: 'Bash' },
    });

    const res = await authed(token, '/api/instances/a/respond', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'req-modify-arr', decisionAction: 'modify', updatedInput: ['not', 'an', 'object'] }),
    });
    expect(res.status).toBe(400);
    expect(source.resumeAfterDeferredPermission).not.toHaveBeenCalled();
  });

  it('clears prompts when the instance leaves a waiting status', async () => {
    const token = await pairToken();
    source.emit('instance:input-required', {
      instanceId: 'a',
      requestId: 'req-3',
      metadata: { type: 'deferred_permission', tool_name: 'Bash' },
    });
    expect((await (await authed(token, '/api/prompts')).json()).length).toBe(1);
    source.emit('instance:state-update', { instanceId: 'a', status: 'busy' });
    expect((await (await authed(token, '/api/prompts')).json()).length).toBe(0);
  });

  it('interrupts and terminates an instance', async () => {
    const token = await pairToken();
    const intr = await authed(token, '/api/instances/a/interrupt', { method: 'POST' });
    expect(intr.status).toBe(200);
    expect(source.interruptInstance).toHaveBeenCalledWith('a', 'mobile-gateway');

    const term = await authed(token, '/api/instances/a/terminate', {
      method: 'POST',
      body: JSON.stringify({ graceful: false }),
    });
    expect(term.status).toBe(200);
    expect(source.terminateInstance).toHaveBeenCalledWith('a', false);
  });

  // ---- B2 idempotency: at-most-once for input / interrupt / respond / terminate ----

  it('dedupes a retried input with the same idempotencyKey (queued once)', async () => {
    source.instances = [inst({ id: 'a', status: 'idle' })];
    const token = await pairToken();
    const first = await authed(token, '/api/instances/a/input', {
      method: 'POST',
      body: JSON.stringify({ message: 'do the thing', idempotencyKey: 'k-input-1' }),
    });
    expect(first.status).toBe(200);
    expect((await first.json()).duplicate).toBeUndefined();

    const retry = await authed(token, '/api/instances/a/input', {
      method: 'POST',
      body: JSON.stringify({ message: 'do the thing', idempotencyKey: 'k-input-1' }),
    });
    expect(retry.status).toBe(200);
    expect((await retry.json()).duplicate).toBe(true);
    // sendInput ran exactly once despite two deliveries.
    expect(source.sendInput).toHaveBeenCalledTimes(1);
  });

  it('still queues two distinct inputs without an idempotencyKey', async () => {
    source.instances = [inst({ id: 'a', status: 'idle' })];
    const token = await pairToken();
    await authed(token, '/api/instances/a/input', {
      method: 'POST',
      body: JSON.stringify({ message: 'one' }),
    });
    await authed(token, '/api/instances/a/input', {
      method: 'POST',
      body: JSON.stringify({ message: 'two' }),
    });
    expect(source.sendInput).toHaveBeenCalledTimes(2);
  });

  it('dedupes a retried interrupt with the same idempotencyKey (fired once)', async () => {
    const token = await pairToken();
    const first = await authed(token, '/api/instances/a/interrupt', {
      method: 'POST',
      body: JSON.stringify({ idempotencyKey: 'k-int-1' }),
    });
    expect(first.status).toBe(200);
    expect((await first.json()).duplicate).toBeUndefined();

    const retry = await authed(token, '/api/instances/a/interrupt', {
      method: 'POST',
      body: JSON.stringify({ idempotencyKey: 'k-int-1' }),
    });
    expect(retry.status).toBe(200);
    expect((await retry.json()).duplicate).toBe(true);
    expect(source.interruptInstance).toHaveBeenCalledTimes(1);
  });

  it('interrupt without a key still fires every time (back-compat)', async () => {
    const token = await pairToken();
    await authed(token, '/api/instances/a/interrupt', { method: 'POST' });
    await authed(token, '/api/instances/a/interrupt', { method: 'POST' });
    expect(source.interruptInstance).toHaveBeenCalledTimes(2);
  });

  it('dedupes a retried terminate with the same idempotencyKey (runs once)', async () => {
    const token = await pairToken();
    const first = await authed(token, '/api/instances/a/terminate', {
      method: 'POST',
      body: JSON.stringify({ graceful: false, idempotencyKey: 'k-term-1' }),
    });
    expect(first.status).toBe(200);
    const retry = await authed(token, '/api/instances/a/terminate', {
      method: 'POST',
      body: JSON.stringify({ graceful: false, idempotencyKey: 'k-term-1' }),
    });
    expect((await retry.json()).duplicate).toBe(true);
    expect(source.terminateInstance).toHaveBeenCalledTimes(1);
  });

  it('dedupes a retried respond by requestId (resumes once)', async () => {
    const token = await pairToken();
    source.emit('instance:input-required', {
      instanceId: 'a',
      requestId: 'req-idem',
      metadata: { type: 'deferred_permission', tool_name: 'Bash', tool_input: { command: 'ls' } },
    });
    const first = await authed(token, '/api/instances/a/respond', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'req-idem', decisionAction: 'allow' }),
    });
    expect(first.status).toBe(200);
    // The prompt is cleared after the first respond, so a retry would otherwise
    // 404 — the idempotency guard returns a clean duplicate:true instead.
    const retry = await authed(token, '/api/instances/a/respond', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'req-idem', decisionAction: 'allow' }),
    });
    expect(retry.status).toBe(200);
    expect((await retry.json()).duplicate).toBe(true);
    expect(source.resumeAfterDeferredPermission).toHaveBeenCalledTimes(1);
  });

  it('keys idempotency per instance — same key on different instances is independent', async () => {
    source.instances = [inst({ id: 'a' }), inst({ id: 'b' })];
    const token = await pairToken();
    await authed(token, '/api/instances/a/input', {
      method: 'POST',
      body: JSON.stringify({ message: 'x', idempotencyKey: 'shared' }),
    });
    const onB = await authed(token, '/api/instances/b/input', {
      method: 'POST',
      body: JSON.stringify({ message: 'x', idempotencyKey: 'shared' }),
    });
    // Same client key but different instance → not a duplicate.
    expect((await onB.json()).duplicate).toBeUndefined();
    expect(source.sendInput).toHaveBeenCalledTimes(2);
  });

  it('gets and sets pause state', async () => {
    const token = await pairToken();
    expect((await (await authed(token, '/api/pause')).json()).isPaused).toBe(false);
    const res = await authed(token, '/api/pause', {
      method: 'POST',
      body: JSON.stringify({ paused: true }),
    });
    const state = (await res.json()) as MobilePauseDto;
    expect(state.isPaused).toBe(true);
    expect(state.reasons).toContain('user');
  });

  it('records an APNs token only for the authenticated device', async () => {
    const token = await pairToken();
    const device = registry.listDevices()[0];
    const ok = await authed(token, `/api/devices/${device.deviceId}/apns-token`, {
      method: 'POST',
      body: JSON.stringify({ apnsToken: 'apns-xyz' }),
    });
    expect(ok.status).toBe(200);
    expect(registry.getDeviceById(device.deviceId)?.apnsToken).toBe('apns-xyz');

    const forbidden = await authed(token, `/api/devices/someone-else/apns-token`, {
      method: 'POST',
      body: JSON.stringify({ apnsToken: 'nope' }),
    });
    expect(forbidden.status).toBe(403);
  });

  // ---- Phase 3: create, rename, recent-dirs ----

  it('creates an instance', async () => {
    const token = await pairToken();
    const res = await authed(token, '/api/instances', {
      method: 'POST',
      body: JSON.stringify({ workingDirectory: '/repo/gamma', provider: 'claude', initialPrompt: 'go' }),
    });
    expect(res.status).toBe(200);
    expect(source.createInstance).toHaveBeenCalledWith(
      expect.objectContaining({ workingDirectory: '/repo/gamma', provider: 'claude', initialPrompt: 'go' }),
    );
  });

  it('marks a first message typed on the phone as typed by a person, and only when there is one', async () => {
    const token = await pairToken();
    await authed(token, '/api/instances', {
      method: 'POST',
      body: JSON.stringify({ workingDirectory: '/repo/gamma', initialPrompt: 'read [session: Other · other]' }),
    });
    await authed(token, '/api/instances', { method: 'POST', body: JSON.stringify({ workingDirectory: '/repo/gamma' }) });

    const calls = vi.mocked(source.createInstance).mock.calls;
    expect(calls.at(-2)?.[0].initialPromptOrigin).toEqual({ kind: 'person', typedAt: expect.any(Number) });
    expect(calls.at(-1)?.[0]).not.toHaveProperty('initialPromptOrigin');
  });

  it('forwards a valid mobile reasoning effort to createInstance', async () => {
    const token = await pairToken();
    const res = await authed(token, '/api/instances', {
      method: 'POST',
      body: JSON.stringify({
        workingDirectory: '/repo/gamma',
        provider: 'codex',
        reasoningEffort: 'xhigh',
      }),
    });
    expect(res.status).toBe(200);
    expect(source.createInstance).toHaveBeenCalledWith(
      expect.objectContaining({ reasoningEffort: 'xhigh' }),
    );
  });

  it('ignores an invalid mobile reasoning effort', async () => {
    const token = await pairToken();
    const res = await authed(token, '/api/instances', {
      method: 'POST',
      body: JSON.stringify({
        workingDirectory: '/repo/gamma',
        provider: 'codex',
        reasoningEffort: 'unlimited',
      }),
    });
    expect(res.status).toBe(200);
    expect(source.createInstance).toHaveBeenCalledWith(
      expect.objectContaining({ reasoningEffort: undefined }),
    );
  });

  it('starts on the account the phone picked and refuses one that is not an account id', async () => {
    const token = await pairToken();
    const res = await authed(token, '/api/instances', {
      method: 'POST',
      body: JSON.stringify({ workingDirectory: '/repo/gamma', provider: 'claude', accountProfileId: 'claudecomtech-7e12' }),
    });
    expect(res.status).toBe(200);
    expect(vi.mocked(source.createInstance).mock.calls.at(-1)?.[0].accountProfileId).toBe('claudecomtech-7e12');

    await authed(token, '/api/instances', { method: 'POST', body: JSON.stringify({ workingDirectory: '/repo/gamma' }) });
    expect(vi.mocked(source.createInstance).mock.calls.at(-1)?.[0]).not.toHaveProperty('accountProfileId');

    const calls = vi.mocked(source.createInstance).mock.calls.length;
    const bad = await authed(token, '/api/instances', {
      method: 'POST',
      body: JSON.stringify({ workingDirectory: '/repo/gamma', accountProfileId: '../other-home' }),
    });
    expect(bad.status).toBe(400);
    expect(source.createInstance).toHaveBeenCalledTimes(calls);
  });

  it('forwards initial-message attachments to createInstance', async () => {
    const token = await pairToken();
    const attachment = {
      name: 'shot.png',
      type: 'image/png',
      size: 4,
      data: 'data:image/png;base64,AAAA',
    };
    const res = await authed(token, '/api/instances', {
      method: 'POST',
      body: JSON.stringify({
        workingDirectory: '/repo/gamma',
        initialPrompt: 'look at this',
        attachments: [attachment],
      }),
    });
    expect(res.status).toBe(200);
    expect(source.createInstance).toHaveBeenCalledWith(
      expect.objectContaining({ attachments: [attachment] }),
    );
  });

  it('omits attachments when none are supplied', async () => {
    const token = await pairToken();
    await authed(token, '/api/instances', {
      method: 'POST',
      body: JSON.stringify({ workingDirectory: '/repo/gamma', initialPrompt: 'go' }),
    });
    expect(source.createInstance).toHaveBeenCalledWith(
      expect.objectContaining({ attachments: undefined }),
    );
  });

  it('requires workingDirectory to create', async () => {
    const token = await pairToken();
    const res = await authed(token, '/api/instances', { method: 'POST', body: JSON.stringify({}) });
    expect(res.status).toBe(400);
  });

  it('passes an explicit forceNodeId through to createInstance', async () => {
    const token = await pairToken();
    const res = await authed(token, '/api/instances', {
      method: 'POST',
      body: JSON.stringify({
        workingDirectory: '/repo/gamma',
        initialPrompt: 'run the tests',
        forceNodeId: 'node-123',
      }),
    });
    expect(res.status).toBe(200);
    expect(source.createInstance).toHaveBeenCalledWith(
      expect.objectContaining({ workingDirectory: '/repo/gamma', forceNodeId: 'node-123' }),
    );
  });

  it('resolves nodeName to a forceNodeId via the injected resolver', async () => {
    const nodeResolver = vi.fn((nameOrId: string) =>
      nameOrId === 'windows-pc' ? 'node-win' : null,
    );
    server.initialize({
      instanceManager: source,
      registry,
      pauseCoordinator: pause,
      recentDirs: fakeRecentDirs,
      nodeResolver,
    });
    const token = await pairToken();
    const res = await authed(token, '/api/instances', {
      method: 'POST',
      body: JSON.stringify({ workingDirectory: '/repo/gamma', nodeName: 'windows-pc' }),
    });
    expect(res.status).toBe(200);
    expect(nodeResolver).toHaveBeenCalledWith('windows-pc');
    expect(source.createInstance).toHaveBeenCalledWith(
      expect.objectContaining({ forceNodeId: 'node-win' }),
    );
  });

  it('returns 404 when nodeName cannot be resolved', async () => {
    server.initialize({
      instanceManager: source,
      registry,
      pauseCoordinator: pause,
      recentDirs: fakeRecentDirs,
      nodeResolver: () => null,
    });
    const token = await pairToken();
    const res = await authed(token, '/api/instances', {
      method: 'POST',
      body: JSON.stringify({ workingDirectory: '/repo/gamma', nodeName: 'ghost-pc' }),
    });
    expect(res.status).toBe(404);
    expect(source.createInstance).not.toHaveBeenCalled();
  });

  it('renames an instance', async () => {
    const token = await pairToken();
    const res = await authed(token, '/api/instances/a/rename', {
      method: 'POST',
      body: JSON.stringify({ displayName: 'Renamed' }),
    });
    expect(res.status).toBe(200);
    expect(source.renameInstance).toHaveBeenCalledWith('a', 'Renamed');
  });

  it('lists host recent directories, each with its place in the desktop project list', async () => {
    const token = await pairToken();
    const res = await authed(token, '/api/recent-dirs');
    const dirs = (await res.json()) as { path: string; projectOrder: number }[];
    expect(dirs).toHaveLength(82);
    expect(dirs[0]).toMatchObject({ path: '/repo/alpha', projectOrder: 81, onOtherComputer: false });
    // Opened longest ago, yet first on the desktop.
    expect(dirs[81]).toMatchObject({ path: '/repo/beta', projectOrder: 0, onOtherComputer: true });
  });

  // ---- Model catalog + mid-session model change ----

  it('serves a model catalog from the unified catalog with static fallback', async () => {
    const listDynamicModels = vi.fn(async () => {
      throw new Error('legacy dynamic lister should not be used when unified catalog is present');
    });
    const modelCatalog = {
      getModelsByProvider: vi.fn((provider: string) => {
        if (provider !== 'copilot') {
          return [];
        }
        return [{
          id: 'gpt-5.5',
          provider: 'copilot',
          name: 'Live GPT 5.5',
          tier: 'fast' as const,
          family: 'GPT',
          source: 'cli-discovered' as const,
          discoveredAt: 123,
        }];
      }),
    };
    server.initialize({
      instanceManager: source,
      registry,
      pauseCoordinator: pause,
      recentDirs: fakeRecentDirs,
      modelCatalog,
      listDynamicModels,
    } as unknown as Parameters<MobileGatewayServer['initialize']>[0]);

    const token = await pairToken();
    const res = await authed(token, '/api/models');
    expect(res.status).toBe(200);
    const catalog = (await res.json()) as Record<string, { id: string; name: string; tier: string; pinned?: boolean; family?: string }[]>;

    expect(catalog['auto']).toBeUndefined();
    expect(catalog['claude']?.[0]?.id).toBeTruthy();
    expect(catalog['copilot']).toEqual([
      { id: 'gpt-5.5', name: 'Live GPT 5.5', tier: 'fast', family: 'GPT' },
    ]);
    expect(catalog['cursor']?.some((model) => model.id === 'auto')).toBe(true);
    expect(modelCatalog.getModelsByProvider).toHaveBeenCalledWith('copilot');
    expect(modelCatalog.getModelsByProvider).toHaveBeenCalledWith('cursor');
    expect(listDynamicModels).not.toHaveBeenCalled();
  });

  it('changes the current model and returns the updated instance', async () => {
    source.instances = [inst({ id: 'a', currentModel: 'opus' })];
    const token = await pairToken();
    const res = await authed(token, '/api/instances/a/model', {
      method: 'POST',
      body: JSON.stringify({ model: 'sonnet[1m]' }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; model?: string };
    expect(body).toMatchObject({ id: 'a', model: 'sonnet[1m]' });
    expect(source.changeModel).toHaveBeenCalledWith('a', 'sonnet[1m]');
  });

  it('404s a model change for an unknown instance', async () => {
    const token = await pairToken();
    const res = await authed(token, '/api/instances/missing/model', {
      method: 'POST',
      body: JSON.stringify({ model: 'opus' }),
    });

    expect(res.status).toBe(404);
    expect(source.changeModel).not.toHaveBeenCalled();
  });

  it('maps model-switch unavailability to 409 with the backend message', async () => {
    source.changeModel.mockRejectedValueOnce(
      new Error('Model changes are only available when the session is ready or waiting for you. Right now it shows "Working".'),
    );
    const token = await pairToken();
    const res = await authed(token, '/api/instances/a/model', {
      method: 'POST',
      body: JSON.stringify({ model: 'opus' }),
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'Model changes are only available when the session is ready or waiting for you. Right now it shows "Working".',
    });
  });

  it('LT-020: maps a loop adapter loan to 409, not a 500', async () => {
    // A same-session loop is executing on this instance's adapter. That is a
    // "try again shortly", not a server error — and this path calls the
    // reconciler directly, so nothing queues the change on the user's behalf.
    source.changeModel.mockRejectedValueOnce(new AdapterOnLoanError('a'));
    const token = await pairToken();
    const res = await authed(token, '/api/instances/a/model', {
      method: 'POST',
      body: JSON.stringify({ model: 'opus' }),
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'This session is running a loop iteration. Try again when it finishes.',
    });
  });

  it('dedupes a retried model change with the same idempotencyKey', async () => {
    const token = await pairToken();
    const first = await authed(token, '/api/instances/a/model', {
      method: 'POST',
      body: JSON.stringify({ model: 'opus', idempotencyKey: 'k-model-1' }),
    });
    expect(first.status).toBe(200);

    const retry = await authed(token, '/api/instances/a/model', {
      method: 'POST',
      body: JSON.stringify({ model: 'opus', idempotencyKey: 'k-model-1' }),
    });

    expect(retry.status).toBe(200);
    expect((await retry.json()).duplicate).toBe(true);
    expect(source.changeModel).toHaveBeenCalledTimes(1);
  });

  // ---- WS snapshot + auth (Phase 0 regression) ----

  it('pushes a snapshot on WS connect and again on instance change', async () => {
    const token = await pairToken();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
    const messages = collectMessages(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    try {
      const first = await nextOfType(messages, 'snapshot');
      expect((first['data'] as { instances: unknown[] }).instances).toHaveLength(1);
      expect((first['data'] as { pause: MobilePauseDto }).pause.isPaused).toBe(false);

      source.instances = [...source.instances, inst({ id: 'b', status: 'idle' })];
      source.emit('instance:created');
      const second = await nextOfType(messages, 'snapshot');
      expect((second['data'] as { instances: unknown[] }).instances).toHaveLength(2);
    } finally {
      ws.close();
    }
  });

  it('refuses a WS upgrade without a valid token', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=nope`);
    const outcome = await new Promise<'open' | 'error'>((resolve) => {
      ws.once('open', () => resolve('open'));
      ws.once('error', () => resolve('error'));
    });
    expect(outcome).toBe('error');
    ws.close();
  });

  // ---- APNs push integration ----

  it('sends an APNs push when a prompt arrives and push is configured', async () => {
    await server.stop();
    const { posts } = initServer(true);
    const status = await server.start({ port: 0, bindInterface: 'all' });
    port = status.port!;
    expect(server.getStatus().pushConfigured).toBe(true);

    const token = await pairToken();
    const device = registry.listDevices()[0];
    await authed(token, `/api/devices/${device.deviceId}/apns-token`, {
      method: 'POST',
      body: JSON.stringify({ apnsToken: 'apns-device-1' }),
    });

    source.emit('instance:input-required', {
      instanceId: 'a',
      requestId: 'req-push',
      metadata: { type: 'deferred_permission', tool_name: 'Bash', tool_input: { command: 'ls' } },
    });
    // push is fire-and-forget; let the microtask/timer settle
    await new Promise((r) => setTimeout(r, 50));
    expect(posts).toHaveLength(1);
    expect(posts[0].deviceToken).toBe('apns-device-1');
    expect(JSON.parse(posts[0].payload).aps.alert.title).toContain('Bash');
  });

  it('attaches automation failure push handling for the gateway lifetime', async () => {
    const { posts } = await setupPushDevice();
    const failed = { automationId: 'daily-review', runId: 'run-failed', status: 'failed' };
    automationEvents.emit('automation:run-terminal', failed);
    automationEvents.emit('automation:run-terminal', failed);
    await vi.waitFor(() => expect(posts).toHaveLength(1));
    const payload = JSON.parse(posts[0]!.payload);
    expect(payload.aps.alert).toEqual({
      title: 'Automation failed', body: 'Open Harness to review the failed run.',
    });
    expect(payload).toMatchObject({
      kind: 'automation_failed', automationId: 'daily-review', runId: 'run-failed',
    });
  });

  async function setupPushDevice(): Promise<{ posts: { deviceToken: string; payload: string }[] }> {
    await server.stop();
    const result = initServer(true);
    const status = await server.start({ port: 0, bindInterface: 'all' });
    port = status.port!;
    const token = await pairToken();
    const device = registry.listDevices()[0];
    await authed(token, `/api/devices/${device.deviceId}/apns-token`, {
      method: 'POST',
      body: JSON.stringify({ apnsToken: 'apns-device-1' }),
    });
    return result;
  }

  it('sends a completion push when an instance transitions from working to idle', async () => {
    const { posts } = await setupPushDevice();

    source.emit('instance:state-update', { instanceId: 'a', status: 'busy' });
    source.emit('instance:state-update', { instanceId: 'a', status: 'idle' });
    await new Promise((r) => setTimeout(r, 50));

    expect(posts).toHaveLength(1);
    const payload = JSON.parse(posts[0].payload);
    expect(payload.aps.alert.title).toContain('finished');
    expect(payload.aps.category).toBe('AIO_COMPLETE');
    expect(payload.kind).toBe('completion');
  });

  it('does not send a completion push for idle without a prior working status', async () => {
    const { posts } = await setupPushDevice();
    source.instances.push(inst({ id: 'idle-only', status: 'idle' }));

    source.emit('instance:state-update', { instanceId: 'idle-only', status: 'idle' });
    source.emit('instance:state-update', { instanceId: 'idle-only', status: 'idle' });
    await new Promise((r) => setTimeout(r, 50));

    expect(posts).toHaveLength(0);
  });

  it('does not send a completion push when work pauses for user input', async () => {
    const { posts } = await setupPushDevice();

    source.emit('instance:state-update', { instanceId: 'a', status: 'busy' });
    source.emit('instance:state-update', { instanceId: 'a', status: 'waiting_for_input' });
    await new Promise((r) => setTimeout(r, 50));

    expect(posts).toHaveLength(0);
  });

  // ---- per-session unread completion dot (the mobile "blue dot") ----

  async function snapshotInstance(token: string, id: string) {
    const res = await authed(token, '/api/snapshot');
    const snap = (await res.json()) as { instances: { id: string; hasUnreadCompletion: boolean }[] };
    return snap.instances.find((i) => i.id === id);
  }

  it('raises hasUnreadCompletion on a working→idle transition', async () => {
    const token = await pairToken();
    source.emit('instance:state-update', { instanceId: 'a', status: 'busy' });
    source.emit('instance:state-update', { instanceId: 'a', status: 'idle' });
    expect((await snapshotInstance(token, 'a'))?.hasUnreadCompletion).toBe(true);
  });

  it.each([
    ['an automation run', { metadata: { automationId: 'auto-1', automationHidden: true } }],
    ['a visible automation run', { metadata: { automationId: 'auto-2', spendPurpose: 'automation' } }],
    ['a chat an agent opened in a temporary folder', { metadata: { automationHidden: true } }],
    ['a Plan Queue worker', { metadata: { planQueueRunId: 'run-1', planQueueRole: 'worker' } }],
    ['a child agent', { parentId: 'parent' }],
    ['an internal reviewer', { metadata: { spendPurpose: 'review', hideFromProjectRail: true } }],
    ['a channel reply', { metadata: { spendPurpose: 'channel' } }],
    ['a repo job', { metadata: { repoJobId: 'job-1', spendPurpose: 'repo-job' } }],
  ] as const)('does not flag or push %s finishing a turn', async (_label, partial) => {
    const { posts } = await setupPushDevice();
    const token = await pairToken();
    source.instances.push(inst({ id: 'background', status: 'busy', ...(partial as Partial<Instance>) }));

    source.emit('instance:state-update', { instanceId: 'background', status: 'busy' });
    source.emit('instance:state-update', { instanceId: 'background', status: 'idle' });
    await new Promise((r) => setTimeout(r, 50));

    expect(posts).toHaveLength(0);
    expect((await snapshotInstance(token, 'background'))?.hasUnreadCompletion ?? false).toBe(false);
  });

  it('flags an automation session once the operator has taken it over', async () => {
    const token = await pairToken();
    source.instances.push(inst({
      id: 'taken-over', status: 'busy',
      metadata: { automationId: 'auto-1', automationHidden: true, automationRevealed: true },
    }));
    source.emit('instance:state-update', { instanceId: 'taken-over', status: 'busy' });
    source.emit('instance:state-update', { instanceId: 'taken-over', status: 'idle' });
    expect((await snapshotInstance(token, 'taken-over'))?.hasUnreadCompletion).toBe(true);
  });

  it('does not flag a turn ending inside a running loop', async () => {
    const token = await pairToken();
    loopSource.loops = [{ chatId: 'a', status: 'running', endedAt: null }];
    source.emit('instance:state-update', { instanceId: 'a', status: 'busy' });
    source.emit('instance:state-update', { instanceId: 'a', status: 'idle' });
    expect((await snapshotInstance(token, 'a'))?.hasUnreadCompletion).toBe(false);
  });

  it('leaves sessions the desktop list hides out of the snapshot', async () => {
    const token = await pairToken();
    source.instances.push(
      inst({ id: 'hidden-run', status: 'idle', metadata: { automationId: 'auto-1', automationHidden: true } }),
      inst({ id: 'hidden-failed', status: 'failed', metadata: { automationId: 'auto-1', automationHidden: true } }),
      inst({ id: 'reviewer', status: 'idle', metadata: { hideFromProjectRail: true } }),
      inst({ id: 'queue-worker', status: 'idle', metadata: { planQueueRole: 'worker' } }),
    );
    const res = await authed(token, '/api/snapshot');
    const ids = ((await res.json()) as { instances: { id: string }[] }).instances.map((i) => i.id);
    expect(ids).toEqual(expect.arrayContaining(['a', 'hidden-failed', 'queue-worker']));
    expect(ids).not.toContain('hidden-run');
    expect(ids).not.toContain('reviewer');
  });

  it('leaves out the sessions a hidden automation started until one of them needs attention', async () => {
    const token = await pairToken();
    const nightly = inst({
      id: 'nightly', status: 'hibernated', childrenIds: ['queue-worker', 'queue-verifier'],
      metadata: { automationId: 'auto-1', automationHidden: true },
    });
    const worker = inst({ id: 'queue-worker', status: 'busy', parentId: 'nightly', metadata: { planQueueRole: 'worker' } });
    const verifier = inst({ id: 'queue-verifier', status: 'busy', parentId: 'nightly', metadata: { planQueueRole: 'verifier' } });
    source.instances.push(nightly, worker, verifier);
    const listed = async () => ((await (await authed(token, '/api/snapshot')).json()) as { instances: { id: string }[] })
      .instances.map((i) => i.id);

    const hidden = await listed();
    expect(hidden).not.toContain('nightly');
    expect(hidden).not.toContain('queue-worker');
    expect(hidden).not.toContain('queue-verifier');

    verifier.status = 'waiting_for_permission';
    expect(await listed()).toEqual(expect.arrayContaining(['nightly', 'queue-worker', 'queue-verifier']));
  });

  it('still lists a hidden session while it has a question waiting', async () => {
    const token = await pairToken();
    source.instances.push(inst({ id: 'reviewer', status: 'busy', metadata: { hideFromProjectRail: true } }));
    source.emit('instance:input-required', {
      instanceId: 'reviewer', requestId: 'req-hidden',
      metadata: { type: 'deferred_permission', tool_name: 'Bash', tool_input: { command: 'ls' } },
    });
    const res = await authed(token, '/api/snapshot');
    const ids = ((await res.json()) as { instances: { id: string }[] }).instances.map((i) => i.id);
    expect(ids).toContain('reviewer');
  });

  it('does not raise hasUnreadCompletion for idle without a prior working status', async () => {
    const token = await pairToken();
    source.instances.push(inst({ id: 'idle-only', status: 'idle' }));
    source.emit('instance:state-update', { instanceId: 'idle-only', status: 'idle' });
    expect((await snapshotInstance(token, 'idle-only'))?.hasUnreadCompletion).toBe(false);
  });

  it('clears hasUnreadCompletion once the phone fetches the transcript', async () => {
    const token = await pairToken();
    source.emit('instance:state-update', { instanceId: 'a', status: 'busy' });
    source.emit('instance:state-update', { instanceId: 'a', status: 'idle' });
    expect((await snapshotInstance(token, 'a'))?.hasUnreadCompletion).toBe(true);

    await authed(token, '/api/instances/a/messages');
    expect((await snapshotInstance(token, 'a'))?.hasUnreadCompletion).toBe(false);
  });

  it('clears hasUnreadCompletion when the phone dismisses it without opening the session', async () => {
    const token = await pairToken();
    source.emit('instance:state-update', { instanceId: 'a', status: 'busy' });
    source.emit('instance:state-update', { instanceId: 'a', status: 'idle' });
    expect((await snapshotInstance(token, 'a'))?.hasUnreadCompletion).toBe(true);

    const res = await authed(token, '/api/instances/a/viewed', { method: 'POST' });
    expect(res.status).toBe(200);
    expect((await snapshotInstance(token, 'a'))?.hasUnreadCompletion).toBe(false);
    expect((await authed(token, '/api/instances/missing/viewed', { method: 'POST' })).status).toBe(404);
  });

  it('tells the desktop when the phone opens or dismisses a session', async () => {
    const token = await pairToken();
    await authed(token, '/api/instances/a/messages');
    await authed(token, '/api/instances/a/viewed', { method: 'POST' });
    expect(completionViewed).toHaveBeenCalledWith('a');
    expect(completionViewed).toHaveBeenCalledTimes(2);
  });

  it('clears the phone item when the session is opened on the desktop, without echoing back', async () => {
    const token = await pairToken();
    source.emit('instance:state-update', { instanceId: 'a', status: 'busy' });
    source.emit('instance:state-update', { instanceId: 'a', status: 'idle' });
    expect((await snapshotInstance(token, 'a'))?.hasUnreadCompletion).toBe(true);

    server.markViewedOnDesktop('a');

    expect((await snapshotInstance(token, 'a'))?.hasUnreadCompletion).toBe(false);
    expect(completionViewed).not.toHaveBeenCalled();
  });

  it('clears a stale hasUnreadCompletion dot when a new turn starts', async () => {
    const token = await pairToken();
    source.emit('instance:state-update', { instanceId: 'a', status: 'busy' });
    source.emit('instance:state-update', { instanceId: 'a', status: 'idle' });
    source.emit('instance:state-update', { instanceId: 'a', status: 'busy' });
    expect((await snapshotInstance(token, 'a'))?.hasUnreadCompletion).toBe(false);
  });

  it('suppresses hasUnreadCompletion while a client reports it is viewing the session', async () => {
    const token = await pairToken();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
    const messages = collectMessages(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    try {
      await nextOfType(messages, 'snapshot');
      // Phone opens the conversation for 'a'.
      ws.send(JSON.stringify({ type: 'view', instanceId: 'a' }));
      await new Promise((r) => setTimeout(r, 20));

      // A turn completes while 'a' is being watched → no dot.
      source.emit('instance:state-update', { instanceId: 'a', status: 'busy' });
      source.emit('instance:state-update', { instanceId: 'a', status: 'idle' });
      expect((await snapshotInstance(token, 'a'))?.hasUnreadCompletion).toBe(false);

      // Phone leaves the conversation; the next completion does raise the dot.
      ws.send(JSON.stringify({ type: 'view', instanceId: null }));
      await new Promise((r) => setTimeout(r, 20));
      source.emit('instance:state-update', { instanceId: 'a', status: 'busy' });
      source.emit('instance:state-update', { instanceId: 'a', status: 'idle' });
      expect((await snapshotInstance(token, 'a'))?.hasUnreadCompletion).toBe(true);
    } finally {
      ws.close();
    }
  });

  it('raises the dot again once the viewing client disconnects', async () => {
    const token = await pairToken();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
    const messages = collectMessages(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    await nextOfType(messages, 'snapshot');
    ws.send(JSON.stringify({ type: 'view', instanceId: 'a' }));
    await new Promise((r) => setTimeout(r, 20));

    // Socket drops (phone roamed off the network).
    await new Promise<void>((resolve) => {
      ws.once('close', () => resolve());
      ws.close();
    });
    await new Promise((r) => setTimeout(r, 20));

    source.emit('instance:state-update', { instanceId: 'a', status: 'busy' });
    source.emit('instance:state-update', { instanceId: 'a', status: 'idle' });
    expect((await snapshotInstance(token, 'a'))?.hasUnreadCompletion).toBe(true);
  });

  it('reports secure=false and a ws:// tailnetUrl when no TLS is configured', () => {
    const status = server.getStatus();
    expect(status.secure).toBe(false);
    // boundInterface 'all' has no tailscale IP, so tailnetUrl is undefined here;
    // the scheme assertion is covered by the dedicated TLS suite below.
    expect(status.tlsHostname).toBeNull();
  });
});

// Throwaway TLS credentials generated once per test file, never stored in the repository.
let fixtureCert: string;
let fixtureKey: string;

beforeAll(async () => {
  const now = Date.now();
  const fixture = await generate([{ name: 'commonName', value: 'test-mac.tailnet.ts.net' }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    notBeforeDate: new Date(now - 60_000),
    notAfterDate: new Date(now + 24 * 60 * 60_000),
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: [
        { type: 2, value: 'test-mac.tailnet.ts.net' },
        { type: 7, ip: '127.0.0.1' },
      ] },
    ],
  });
  fixtureCert = fixture.cert;
  fixtureKey = fixture.private;
});

describe('extractCertHostname', () => {
  it('uses a short-lived EC-P256 fixture with DNS and loopback IP SANs', () => {
    const cert = new X509Certificate(fixtureCert);
    expect(cert.publicKey.asymmetricKeyType).toBe('ec');
    expect(cert.publicKey.asymmetricKeyDetails?.namedCurve).toBe('prime256v1');
    expect(cert.checkHost('test-mac.tailnet.ts.net')).toBe('test-mac.tailnet.ts.net');
    expect(cert.checkIP('127.0.0.1')).toBe('127.0.0.1');
    const notBefore = Date.parse(cert.validFrom);
    const notAfter = Date.parse(cert.validTo);
    expect(notBefore).toBeLessThanOrEqual(Date.now());
    expect(notAfter).toBeGreaterThan(Date.now());
    expect(notAfter - notBefore).toBeLessThanOrEqual(24 * 60 * 60_000 + 60_000);
  });

  it('returns the first DNS SAN from a PEM cert', () => {
    expect(extractCertHostname(fixtureCert)).toBe('test-mac.tailnet.ts.net');
  });

  it('returns null for non-cert input', () => {
    expect(extractCertHostname('not a cert')).toBeNull();
  });
});

describe('MobileGatewayServer TLS (wss)', () => {
  let server: MobileGatewayServer;
  let source: FakeInstanceSource;
  let registry: MobileDeviceRegistry;
  let dir: string;
  let certPath: string;
  let keyPath: string;

  beforeEach(() => {
    source = new FakeInstanceSource();
    registry = new MobileDeviceRegistry(memPersistence());
    server = new MobileGatewayServer();
    server.initialize({ instanceManager: source, registry });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-tls-'));
    certPath = path.join(dir, 'cert.pem');
    keyPath = path.join(dir, 'key.pem');
    fs.writeFileSync(certPath, fixtureCert);
    fs.writeFileSync(keyPath, fixtureKey, { mode: 0o600 });
    if (process.platform !== 'win32') expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
  });

  afterEach(async () => {
    try { await server.stop(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('serves https and reports secure status + wss tailnetUrl from the cert hostname', async () => {
    const status = await server.start({
      port: 0,
      bindInterface: 'all',
      tlsCertPath: certPath,
      tlsKeyPath: keyPath,
    });
    expect(status.secure).toBe(true);
    expect(status.tlsHostname).toBe('test-mac.tailnet.ts.net');

    // A real TLS handshake to /health (self-signed, so skip cert validation).
    const body = await new Promise<string>((resolve, reject) => {
      https
        .get(
          { host: '127.0.0.1', port: status.port!, path: '/health', rejectUnauthorized: false },
          (res) => {
            let data = '';
            res.on('data', (c) => (data += c));
            res.on('end', () => resolve(data));
          },
        )
        .on('error', reject);
    });
    expect(JSON.parse(body).ok).toBe(true);
  });

  it('falls back to plain ws when the cert path is unreadable', async () => {
    const status = await server.start({
      port: 0,
      bindInterface: 'all',
      tlsCertPath: path.join(dir, 'missing.pem'),
      tlsKeyPath: keyPath,
    });
    expect(status.secure).toBe(false);
    expect(status.tlsHostname).toBeNull();
  });
});
