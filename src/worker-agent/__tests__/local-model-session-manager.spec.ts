import { EventEmitter } from 'events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { LocalModelSessionManager, type LocalModelSessionManagerDeps } from '../local-model-session-manager';
import { OllamaCliAdapter } from '../../main/cli/adapters/ollama-cli-adapter';
import type { CliResponse, InterruptResult } from '../../main/cli/adapters/base-cli-adapter';
import type { FileAttachment, OutputMessage } from '../../shared/types/instance.types';
import type { LocalModelEndpointProvider } from '../../shared/types/local-model-runtime.types';

class MockLocalModelAdapter extends EventEmitter {
  spawn = vi.fn(async () => 123);
  sendInput = vi.fn(async (_message: string, _attachments?: FileAttachment[]) => undefined);
  terminate = vi.fn(async () => undefined);
  interrupt = vi.fn((): InterruptResult => ({ status: 'accepted' }));
  getEndpointProvider = vi.fn((): LocalModelEndpointProvider => 'ollama');
  getModelId = vi.fn(() => 'llama3.2');
}

vi.mock('../../main/logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }));

const servers: Server[] = [];

/** A loopback Ollama that lists one model and fails every chat request with HTTP 503. */
async function failingOllama(): Promise<number> {
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    request.resume();
    if (request.url === '/api/version') response.end(JSON.stringify({ version: '0.0.0-test' }));
    else if (request.url === '/api/tags') response.end(JSON.stringify({ models: [{ name: 'test-model:latest' }] }));
    else {
      response.statusCode = 503;
      response.end(JSON.stringify({ error: 'model is busy' }));
    }
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  return (server.address() as AddressInfo).port;
}

describe('LocalModelSessionManager', () => {
  let adapter: MockLocalModelAdapter;
  let createAdapter: Mock<NonNullable<LocalModelSessionManagerDeps['createAdapter']>>;
  let manager: LocalModelSessionManager;

  beforeEach(() => {
    adapter = new MockLocalModelAdapter();
    createAdapter = vi.fn(() => adapter);
    manager = new LocalModelSessionManager({ createAdapter, maxSessions: 1 });
  });

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  });

  // The coordinator only hears the worker's state changes, so a failed request must end the turn in the error state here,
  // or the chat stays busy. Real parts: the Ollama adapter talking HTTP to a loopback model.
  it('sends the error state after a failed request, so the chat is not left busy', async () => {
    const port = await failingOllama();
    const real = new LocalModelSessionManager({
      createAdapter: () => new OllamaCliAdapter({ model: 'test-model', host: '127.0.0.1', port }),
    });
    const states: string[] = [];
    const outputs: string[] = [];
    real.on('instance:stateChange', (_sessionId: string, state: string) => states.push(state));
    real.on('instance:output', (_sessionId: string, message: OutputMessage) => outputs.push(message.type));
    await real.start({ sessionId: 'lm-failing', endpointProvider: 'ollama', endpointId: 'ollama', modelId: 'test-model' });

    await expect(real.sendInput({ sessionId: 'lm-failing', message: 'hello' })).rejects.toThrow(/503/);

    expect(outputs).toContain('error');
    expect(states.at(-1)).toBe('error');
    await real.terminateAll();
  });

  it('starts a local model adapter session and forwards input', async () => {
    await manager.start({
      sessionId: 'lm-session-1',
      endpointProvider: 'ollama',
      endpointId: 'ollama',
      modelId: 'llama3.2',
      workingDirectory: '/workspace',
      systemPrompt: 'Be brief.',
    });

    expect(createAdapter).toHaveBeenCalledWith({
      sessionId: 'lm-session-1',
      endpointProvider: 'ollama',
      endpointId: 'ollama',
      modelId: 'llama3.2',
      workingDirectory: '/workspace',
      systemPrompt: 'Be brief.',
    });
    expect(adapter.spawn).toHaveBeenCalledOnce();

    await manager.sendInput({
      sessionId: 'lm-session-1',
      message: 'hello',
      attachments: [{ name: 'note.txt', type: 'text/plain', size: 5, data: 'hello' }],
    });

    expect(adapter.sendInput).toHaveBeenCalledWith(
      'hello',
      [{ name: 'note.txt', type: 'text/plain', size: 5, data: 'hello' }],
    );
  });

  it('bridges adapter runtime events as instance events using the session id', async () => {
    const outputHandler = vi.fn();
    const stateHandler = vi.fn();
    const completeHandler = vi.fn();
    const contextHandler = vi.fn();
    manager.on('instance:output', outputHandler);
    manager.on('instance:stateChange', stateHandler);
    manager.on('instance:complete', completeHandler);
    manager.on('instance:context', contextHandler);

    await manager.start({
      sessionId: 'lm-session-2',
      endpointProvider: 'ollama',
      endpointId: 'ollama',
      modelId: 'llama3.2',
    });

    const output: OutputMessage = {
      id: 'out-1',
      timestamp: 123,
      type: 'assistant',
      content: 'streamed text',
    };
    const complete: CliResponse = {
      id: 'response-1',
      role: 'assistant',
      content: 'done',
    };
    adapter.emit('output', output);
    adapter.emit('status', 'busy');
    adapter.emit('context', { used: 10, total: 100, percentage: 10 });
    adapter.emit('complete', complete);

    expect(outputHandler).toHaveBeenCalledWith('lm-session-2', output);
    expect(stateHandler).toHaveBeenCalledWith('lm-session-2', 'busy');
    expect(contextHandler).toHaveBeenCalledWith('lm-session-2', { used: 10, total: 100, percentage: 10 });
    expect(completeHandler).toHaveBeenCalledWith('lm-session-2', complete);
  });

  it('terminates sessions and releases capacity', async () => {
    await manager.start({
      sessionId: 'lm-session-3',
      endpointProvider: 'ollama',
      endpointId: 'ollama',
      modelId: 'llama3.2',
    });

    await expect(manager.start({
      sessionId: 'lm-session-4',
      endpointProvider: 'ollama',
      endpointId: 'ollama',
      modelId: 'llama3.2',
    })).rejects.toThrow('Worker at local model session capacity');

    await manager.terminate({ sessionId: 'lm-session-3' });

    expect(adapter.terminate).toHaveBeenCalledOnce();
    await expect(manager.start({
      sessionId: 'lm-session-4',
      endpointProvider: 'ollama',
      endpointId: 'ollama',
      modelId: 'llama3.2',
    })).resolves.toEqual({ sessionId: 'lm-session-4' });
  });
});
