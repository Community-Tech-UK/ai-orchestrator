import { describe, expect, it, vi } from 'vitest';
import type { CodexTestProfileOperations } from '../../shared/types/codex-test-profile.types';
import {
  createCodexTestProfileForwarderTools,
  createCodexTestProfileToolDefinitions,
} from './orchestrator-codex-test-profile-tools';

function wired(instanceId: string | null = 'inst-7') {
  const codexTestProfile: { [K in keyof CodexTestProfileOperations]: ReturnType<typeof vi.fn> } = {
    create: vi.fn(() => ({ fixtureId: 'f1', expiresAt: 5, profile: {} })),
    status: vi.fn(() => ({ fixtures: [], otherFixtures: 0 })),
    claim: vi.fn(() => ({ fixtureId: 'f1' })),
    remove: vi.fn(async () => ({ fixtureId: 'f1', profileId: 'p', reason: 'removed', profileRemoved: true, coordinatorHomeRemoved: false })),
  };
  const [tool] = createCodexTestProfileToolDefinitions({ instanceId, codexTestProfile: codexTestProfile as unknown as CodexTestProfileOperations });
  return { tool: tool!, codexTestProfile };
}

describe('codex_test_profile tool', () => {
  it('describes what it can and cannot do', () => {
    const { tool } = wired();
    expect(tool.name).toBe('codex_test_profile');
    expect(tool.description).toMatch(/creates no other account and signs nothing in/);
    expect(tool.description).toMatch(/fixed in code/);
    expect(tool.description).toMatch(/Never touches the existing sign-in/);
    const schema = tool.inputSchema as { properties: Record<string, { enum?: string[] }>; additionalProperties: boolean };
    expect(schema.properties['action']!.enum).toEqual(['create', 'status', 'claim', 'remove']);
    expect(schema.additionalProperties).toBe(false);
  });

  it('passes the calling session as the owner and each action\'s arguments through', async () => {
    const { tool, codexTestProfile } = wired('inst-7');
    await tool.handler({ action: 'create', label: ' run-a ', ttlMinutes: 30 });
    expect(codexTestProfile.create).toHaveBeenCalledWith('inst-7', { label: 'run-a', ttlMinutes: 30 });
    await tool.handler({ action: 'create' });
    expect(codexTestProfile.create).toHaveBeenLastCalledWith('inst-7', {});
    await tool.handler({ action: 'status' });
    expect(codexTestProfile.status).toHaveBeenCalledWith('inst-7');
    await tool.handler({ action: 'claim', fixtureId: 'f1' });
    expect(codexTestProfile.claim).toHaveBeenCalledWith('inst-7', 'f1');
    await tool.handler({ action: 'remove', fixtureId: 'f1' });
    expect(codexTestProfile.remove).toHaveBeenCalledWith('inst-7', 'f1');
  });

  it('rejects unknown actions, extra fields and out-of-range numbers before anything runs', async () => {
    const { tool, codexTestProfile } = wired();
    for (const bad of [
      { action: 'delete' },
      { action: 'status', fixtureId: 'f1' },
      { action: 'create', provider: 'claude' },
      { action: 'create', profileId: 'legacy' },
      { action: 'create', ttlMinutes: 0 },
      { action: 'create', ttlMinutes: 72 * 60 + 1 },
      { action: 'create', label: '' },
      { action: 'remove' },
      { action: 'remove', profileId: 'legacy' },
    ]) {
      await expect(tool.handler(bad)).rejects.toThrow();
    }
    for (const fn of Object.values(codexTestProfile)) expect(fn).not.toHaveBeenCalled();
  });

  it('fails plainly when the service is not wired or the caller is unknown', async () => {
    const [unwired] = createCodexTestProfileToolDefinitions({ instanceId: 'inst-7', codexTestProfile: null });
    await expect(unwired!.handler({ action: 'status' })).rejects.toThrow(/not wired/);
    const { tool, codexTestProfile } = wired(null);
    await expect(tool.handler({ action: 'status' })).rejects.toThrow(/could not be identified/);
    expect(codexTestProfile.status).not.toHaveBeenCalled();
  });

  it('forwards the same arguments over RPC from the aio-mcp side', async () => {
    const call = vi.fn(async () => ({ ok: true }));
    const [tool] = createCodexTestProfileForwarderTools({ call } as never);
    expect(tool!.description).toBe(wired().tool.description);
    await tool!.handler({ action: 'status' });
    expect(call).toHaveBeenCalledWith('orchestrator_tools.codex_test_profile', { action: 'status' });
    await expect(tool!.handler(null as never)).rejects.toThrow(/must be an object/);
  });
});
