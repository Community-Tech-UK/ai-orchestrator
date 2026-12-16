/**
 * A local chat whose model says the conversation no longer fits is compacted and its request retried by Harness itself.
 * Real parts: the Ollama adapter talking HTTP to the live-test fake Ollama, the communication manager's send and error
 * paths, the overflow route, and the continuation dispatch that drops a turn's recovery when the instance enters `error`.
 * Only the context engine's restart-with-summary is a stand-in (it is not what is under test here).
 */
import type { CliAdapter } from '../cli/adapters/adapter-factory';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import Database from 'better-sqlite3';
import type { SqliteDriver } from '../db/sqlite-driver';
import type { Instance, InstanceStatus, OutputMessage } from '../../shared/types/instance.types';
import { InstanceCommunicationManager } from './instance-communication';
import { InstanceContinuationDispatch } from './instance-continuation-dispatch';
import { _resetSessionAdmissionServiceForTesting } from '../session/session-admission-service';
import { SessionAdmissionStore } from '../session/session-admission-store';
import { OllamaCliAdapter } from '../cli/adapters/ollama-cli-adapter';
import { compactForOverflow } from './overflow-compaction-route';

vi.mock('../logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }));
vi.mock('../hooks/hook-manager', () => ({ getHookManager: () => ({ triggerHooks: vi.fn(), triggerLifecycleHooks: vi.fn().mockResolvedValue({ blocked: false }) }) }));
vi.mock('../core/config/settings-manager', () => ({ getSettingsManager: () => ({ getAll: () => ({ outputBufferSize: 100, enableDiskStorage: false }), get: () => undefined }) }));
vi.mock('../memory/output-storage', () => ({ getOutputStorageManager: () => ({ storeMessages: vi.fn(), deleteInstance: vi.fn() }) }));
let db: Database.Database;
vi.mock('../persistence/rlm-database', () => ({ getRLMDatabase: () => ({ getRawDb: () => db as unknown as SqliteDriver }) }));

const require = createRequire(import.meta.url);
const standIn = require('../../../scripts/remote-checks/fake-ollama.js') as {
  createFakeOllama(options?: { model?: string; overflowOn?: number[] }): { server: Server; counts(): Record<string, number> };
};

const cleanups: (() => Promise<void> | void)[] = [];
beforeEach(() => { db = new Database(':memory:'); SessionAdmissionStore._resetForTesting(); _resetSessionAdmissionServiceForTesting(); });
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  _resetSessionAdmissionServiceForTesting(); SessionAdmissionStore._resetForTesting(); db.close();
});

async function localChat(overflowOn: number[]) {
  const { server, counts } = standIn.createFakeOllama({ model: 'livetest-local', overflowOn });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  const adapter = new OllamaCliAdapter({ model: 'livetest-local', host: '127.0.0.1', port: (server.address() as AddressInfo).port });
  await adapter.spawn();
  const instance = {
    // As in the app: Harness names the session, and adopts the adapter's own id when the adapter first answers, mid-turn.
    id: 'local-chat', parentId: null, launchMode: 'orchestrated', provider: 'ollama', sessionId: 'harness-session-1', providerSessionId: 'harness-session-1', adapterGeneration: 0,
    restartEpoch: 0, status: 'idle', requestCount: 0, lastActivity: 0, outputBuffer: [], errorCount: 0,
    contextUsage: { used: 0, total: 131_072, percentage: 0 },
  } as unknown as Instance;
  const host = new EventEmitter();
  const statuses: InstanceStatus[] = [];
  const continuations = new InstanceContinuationDispatch({ hasInhibitor: () => false } as never, {
    on: host.on.bind(host), off: host.off.bind(host), getInstance: () => instance, waitForInstanceSettled: async () => instance, sendInput: async () => undefined,
  });
  continuations.start();
  cleanups.push(() => continuations.stop());
  const cliAdapter = adapter as unknown as CliAdapter;
  const compactInstance = vi.fn(async () => ({ success: true, method: 'restart-with-summary' as const, resumeDelivered: false }));
  const communication = new InstanceCommunicationManager({
    getInstance: () => instance, getAdapter: () => cliAdapter, setAdapter: () => undefined, deleteAdapter: () => false,
    // What InstanceManager's lifecycle does: every status change is announced, and the continuation dispatch hears it.
    transitionState: (target, status) => {
      const previousStatus = target.status;
      target.status = status;
      statuses.push(status);
      host.emit('instance:state-changed', { instanceId: target.id, status, previousStatus, timestamp: Date.now() });
    },
    queueUpdate: () => undefined, processOrchestrationOutput: () => undefined, onInterruptedExit: async () => undefined,
    ingestToRLM: () => undefined, ingestToUnifiedMemory: () => undefined,
    compactContext: (instanceId, resumeTurn) => compactForOverflow({
      getInstance: () => instance, getAdapter: () => cliAdapter, compactBuffers: () => undefined, compactInstance, emitSystemNotice: () => undefined,
    }, instanceId, resumeTurn),
    emitProviderRuntimeEvent: () => undefined,
  });
  communication.setupAdapterEvents(instance.id, cliAdapter);
  cleanups.push(() => adapter.terminate());
  const output: OutputMessage[] = [];
  communication.on('output', ({ message }: { message: OutputMessage }) => output.push(message));
  const send = async (text: string) => {
    instance.requestCount += 1;
    await communication.sendInput(instance.id, text);
  };
  return { instance, counts, statuses, output, compactInstance, send, server };
}

describe('a local chat that overflows its context', () => {
  it('answers its first message as delivered, though the session takes the adapter\'s own id while it answers', async () => {
    const chat = await localChat([]);
    await chat.send('first question');
    expect(chat.instance.sessionId).not.toBe('harness-session-1');
    await vi.waitFor(() => expect(chat.instance.status).toBe('idle'));
    expect(chat.output.map(message => message.type)).toEqual(['assistant']);
  });

  it('is compacted and its request retried once by Harness, without the turn ever entering error', async () => {
    const chat = await localChat([2]);
    await chat.send('first question');
    await chat.send('second question');
    await vi.waitFor(() => expect(chat.counts()).toMatchObject({ chatRequests: 3, overflowsSent: 1 }));
    await vi.waitFor(() => expect(chat.instance.status).toBe('idle'));
    expect(chat.compactInstance).toHaveBeenCalledOnce();
    expect(chat.compactInstance.mock.calls[0]).toEqual(['local-chat', expect.objectContaining({
      trigger: 'overflow', resumeTurn: expect.objectContaining({ text: expect.stringContaining('second question') }),
    })]);
    const said = chat.output.map(message => `${message.type}: ${String(message.content)}`);
    expect(said.filter(line => line.startsWith('assistant:'))).toHaveLength(2);
    expect(said).toEqual(expect.arrayContaining(['system: Context is too long. Compacting conversation history...', 'system: Context compacted. Retrying the original request once.']));
    expect(said.findIndex(line => line.includes('Retrying the original request'))).toBeLessThan(said.lastIndexOf(said.filter(line => line.startsWith('assistant:')).at(-1)!));
    expect(chat.statuses).not.toContain('error');
  });

  it('still ends the turn in error when a failure is not one Harness can recover from', async () => {
    const chat = await localChat([]);
    await chat.send('first question');
    await new Promise<void>(resolve => { chat.server.close(() => resolve()); chat.server.closeAllConnections(); });
    await expect(chat.send('second question')).rejects.toThrow(/ECONNREFUSED|socket|connect/i);
    // The error handler marks it, then closes the adapter as before (which ends the local chat).
    await vi.waitFor(() => expect(chat.statuses).toContain('error'));
    expect(chat.statuses.indexOf('error')).toBe(chat.statuses.lastIndexOf('error'));
    expect(chat.compactInstance).not.toHaveBeenCalled();
    expect(chat.counts()).toMatchObject({ chatRequests: 1, overflowsSent: 0 });
  });
});
