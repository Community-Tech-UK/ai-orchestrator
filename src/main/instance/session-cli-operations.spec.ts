import { describe, expect, it, vi } from 'vitest';
import type { Instance } from '../../shared/types/instance.types';
import { LINEAR_SESSION_PROVIDER_FIXED, assertLinearSessionKeepsProvider } from './lifecycle/linear-session-provider-guard';
import { createSessionCliOperations, SESSION_CLI_NOT_FOUND, SESSION_CLI_NOT_YOURS, SESSION_CLI_QUEUE_SESSION } from './session-cli-operations';

function world(sessions: Record<string, Partial<Instance>>, apply: (instance: Instance) => Partial<Instance> = () => ({})) {
  const getInstance = (id: string) => sessions[id] as Instance | undefined;
  const requestModelChange = vi.fn(async (id: string, request: { provider?: string }) => {
    const instance = getInstance(id)!;
    // The composer's own step refuses a Linear ticket session before anything changes.
    if (request.provider && request.provider !== instance.provider) assertLinearSessionKeepsProvider(instance);
    return { ...instance, ...apply(instance) } as Instance;
  });
  return { operations: createSessionCliOperations({ getInstance, requestModelChange }), requestModelChange };
}

describe('aio-mcp session set-provider, in the app', () => {
  it('moves a session the caller started through the composer\'s step and says it moved now', async () => {
    const { operations, requestModelChange } = world({ child: { id: 'child', parentId: 'caller', provider: 'claude' } });
    await expect(operations.setProvider('caller', { sessionId: 'child', provider: 'codex', model: 'gpt-5' }))
      .resolves.toEqual({ sessionId: 'child', provider: 'codex', waitsForTurn: false });
    expect(requestModelChange).toHaveBeenCalledWith('child', { provider: 'codex', model: 'gpt-5' });
  });

  it('says a busy session moves when its turn ends', async () => {
    const { operations } = world({ child: { id: 'child', parentId: 'caller', provider: 'claude' } }, () => ({ desiredRuntime: { provider: 'codex' } } as Partial<Instance>));
    await expect(operations.setProvider('caller', { sessionId: 'child', provider: 'codex' }))
      .resolves.toEqual({ sessionId: 'child', provider: 'codex', waitsForTurn: true });
  });

  it('refuses a session the caller did not start, and one that does not exist, without changing anything', async () => {
    const { operations, requestModelChange } = world({ other: { id: 'other', parentId: 'someone-else', provider: 'claude' }, root: { id: 'root', parentId: null, provider: 'claude' } });
    await expect(operations.setProvider('caller', { sessionId: 'other', provider: 'codex' })).rejects.toThrow(SESSION_CLI_NOT_YOURS);
    await expect(operations.setProvider('caller', { sessionId: 'root', provider: 'codex' })).rejects.toThrow(SESSION_CLI_NOT_YOURS);
    await expect(operations.setProvider('caller', { sessionId: 'gone', provider: 'codex' })).rejects.toThrow(SESSION_CLI_NOT_FOUND('gone'));
    expect(requestModelChange).not.toHaveBeenCalled();
  });

  it('passes the composer\'s refusal for a child working on a Linear ticket back word for word', async () => {
    const { operations } = world({ child: { id: 'child', parentId: 'caller', provider: 'claude', metadata: { linearRunSession: true } } });
    await expect(operations.setProvider('caller', { sessionId: 'child', provider: 'codex' })).rejects.toThrow(LINEAR_SESSION_PROVIDER_FIXED);
  });

  it('refuses a Plan Queue session, whose run chose its provider, without changing anything', async () => {
    const { operations, requestModelChange } = world({
      checker: { id: 'checker', parentId: 'caller', provider: 'codex', metadata: { planQueueRunId: 'run-1', planQueueRole: 'verifier' } },
    });
    await expect(operations.setProvider('caller', { sessionId: 'checker', provider: 'claude' })).rejects.toThrow(SESSION_CLI_QUEUE_SESSION);
    await expect(operations.setProvider('caller', { sessionId: 'checker', provider: 'codex', model: 'other' })).rejects.toThrow(SESSION_CLI_QUEUE_SESSION);
    expect(requestModelChange).not.toHaveBeenCalled();
  });

  it('gives a Plan Queue worker on a Linear ticket the Linear refusal, in the composer\'s words', async () => {
    const { operations, requestModelChange } = world({
      worker: { id: 'worker', parentId: 'caller', provider: 'claude', metadata: { planQueueRunId: 'run-1', planQueueRole: 'worker', linearRunSession: true } },
    });
    await expect(operations.setProvider('caller', { sessionId: 'worker', provider: 'codex' })).rejects.toThrow(LINEAR_SESSION_PROVIDER_FIXED);
    await expect(operations.setProvider('caller', { sessionId: 'worker', provider: 'claude', model: 'opus' })).rejects.toThrow(SESSION_CLI_QUEUE_SESSION);
    expect(requestModelChange).not.toHaveBeenCalled();
  });
});
