import { describe, expect, it, vi } from 'vitest';
import type { AccountTrialOperations } from '../../shared/types/account-trial.types';
import {
  createAccountTrialForwarderTools,
  createAccountTrialToolDefinitions,
} from './orchestrator-account-trial-tools';

function wired(instanceId: string | null = 'inst-7') {
  const accountTrial: { [K in keyof AccountTrialOperations]: ReturnType<typeof vi.fn> } = {
    reserve: vi.fn(() => ({ leaseId: 'l1', expiresAt: 5, profiles: [] })),
    startSession: vi.fn(async () => ({ instanceId: 'arm-1', leaseId: 'l1' })),
    readSession: vi.fn(async () => ({ leaseId: 'l1', instanceId: 'arm-1', status: 'busy', tokens: null, notice: '', totalItems: 0, items: [], olderCursor: null, truncated: false })),
    stopSession: vi.fn(async () => ({ leaseId: 'l1', instanceId: 'arm-1', stopped: true as const })),
    sendMessage: vi.fn(async () => ({ leaseId: 'l1', instanceId: 'arm-1', accepted: true as const })),
    release: vi.fn(async () => ({ leaseId: 'l1', reason: 'released', complete: true, profiles: [], sessions: [] })),
    status: vi.fn(() => ({ leases: [], otherActiveLeases: 0 })),
  };
  const [tool] = createAccountTrialToolDefinitions({ instanceId, accountTrial: accountTrial as unknown as AccountTrialOperations });
  return { tool: tool!, accountTrial };
}

describe('account_trial tool', () => {
  it('describes what it can and cannot do', () => {
    const { tool } = wired();
    expect(tool.name).toBe('account_trial');
    expect(tool.description).toMatch(/manual-only/);
    expect(tool.description).toMatch(/Never creates, signs in, enables or removes an account/);
    expect(tool.description).toMatch(/legacy/);
    expect(tool.description).toMatch(/CLI is up, not when the first turn ends/);
    expect(tool.description).toMatch(/send \{leaseId,instanceId,message\}/);
    expect(tool.description).toMatch(/not when it replies/);
    expect(tool.description).toContain('session set-provider');
    expect(tool.description).toContain('session set-account');
    expect(tool.description).toContain('session set-auto-approve <id> on|off');
    expect(tool.description).toContain('only when the user asked for that switch');
    expect(tool.description).toContain('never for reading or diagnosis');
    const properties = (tool.inputSchema as { properties: Record<string, unknown> }).properties;
    expect((properties['action'] as { enum: string[] }).enum).toContain('send');
    expect(properties['message']).toEqual({ type: 'string' });
  });

  it('passes the calling session as the owner and each action\'s arguments through', async () => {
    const { tool, accountTrial } = wired('inst-7');
    await tool.handler({ action: 'reserve', profiles: [{ provider: 'claude', profileId: 'legacy' }], ttlMinutes: 30 });
    expect(accountTrial.reserve).toHaveBeenCalledWith('inst-7', { profiles: [{ provider: 'claude', profileId: 'legacy' }], ttlMinutes: 30 });
    await tool.handler({ action: 'reserve', profiles: [{ provider: 'codex', profileId: 'legacy' }] });
    expect(accountTrial.reserve).toHaveBeenLastCalledWith('inst-7', { profiles: [{ provider: 'codex', profileId: 'legacy' }] });
    await tool.handler({
      action: 'start_session', leaseId: 'l1', provider: 'claude', profileId: 'legacy', prompt: 'go', model: ' m ', workingDirectory: '/tmp/arm', name: ' A ',
    });
    expect(accountTrial.startSession).toHaveBeenCalledWith('inst-7', {
      leaseId: 'l1', provider: 'claude', profileId: 'legacy', prompt: 'go', model: 'm', workingDirectory: '/tmp/arm', name: 'A',
    });
    await tool.handler({ action: 'read', leaseId: 'l1', instanceId: 'arm-1', view: 'activity', cursor: 4, limit: 10 });
    expect(accountTrial.readSession).toHaveBeenCalledWith('inst-7', { leaseId: 'l1', instanceId: 'arm-1', view: 'activity', cursor: 4, limit: 10 });
    await tool.handler({ action: 'read', leaseId: 'l1', instanceId: 'arm-1' });
    expect(accountTrial.readSession).toHaveBeenLastCalledWith('inst-7', { leaseId: 'l1', instanceId: 'arm-1' });
    await tool.handler({ action: 'stop', leaseId: 'l1', instanceId: 'arm-1' });
    expect(accountTrial.stopSession).toHaveBeenCalledWith('inst-7', { leaseId: 'l1', instanceId: 'arm-1' });
    await tool.handler({ action: 'send', leaseId: 'l1', instanceId: 'arm-1', message: 'Reply with the single word CONTINUED' });
    expect(accountTrial.sendMessage).toHaveBeenCalledWith('inst-7', { leaseId: 'l1', instanceId: 'arm-1', message: 'Reply with the single word CONTINUED' });
    await tool.handler({ action: 'release', leaseId: 'l1' });
    expect(accountTrial.release).toHaveBeenCalledWith('inst-7', 'l1');
    await tool.handler({ action: 'status' });
    expect(accountTrial.status).toHaveBeenCalledWith('inst-7');
  });

  it('rejects unknown actions, extra keys, a smuggled owner, policy values and bad shapes', async () => {
    const { tool, accountTrial } = wired();
    const bad: unknown[] = [
      {},
      { action: 'delete' },
      { action: 'status', ownerInstanceId: 'someone-else' },
      { action: 'reserve', profiles: [] },
      { action: 'reserve', profiles: [{ provider: 'claude', profileId: 'legacy' }], policy: 'allow-routed' },
      { action: 'reserve', profiles: [{ provider: 'claude', profileId: 'legacy', automationPolicy: 'allow-routed' }] },
      { action: 'reserve', profiles: [{ provider: 'gemini', profileId: 'legacy' }] },
      { action: 'reserve', profiles: [{ provider: 'claude', profileId: '../etc' }] },
      { action: 'reserve', profiles: Array.from({ length: 7 }, (_, i) => ({ provider: 'claude', profileId: `p${i}` })) },
      { action: 'reserve', profiles: [{ provider: 'claude', profileId: 'legacy' }], ttlMinutes: 721 },
      { action: 'reserve', profiles: [{ provider: 'claude', profileId: 'legacy' }], ttlMinutes: 1.5 },
      { action: 'start_session', leaseId: 'l1', provider: 'claude', profileId: 'legacy' },
      { action: 'start_session', leaseId: 'l1', provider: 'claude', profileId: 'legacy', prompt: '' },
      { action: 'start_session', leaseId: 'l1', provider: 'claude', profileId: 'legacy', prompt: 'x', workingDirectory: 'relative/dir' },
      { action: 'start_session', leaseId: 'l1', provider: 'claude', profileId: 'legacy', prompt: 'x', yoloMode: true },
      { action: 'release' },
      { action: 'release', leaseId: '' },
      { action: 'read', leaseId: 'l1' },
      { action: 'read', instanceId: 'arm-1' },
      { action: 'read', leaseId: 'l1', instanceId: '' },
      { action: 'read', leaseId: 'l1', instanceId: 'arm-1', limit: 51 },
      { action: 'read', leaseId: 'l1', instanceId: 'arm-1', cursor: -1 },
      { action: 'read', leaseId: 'l1', instanceId: 'arm-1', session: 'self' },
      { action: 'stop', leaseId: 'l1' },
      { action: 'stop', leaseId: 'l1', instanceId: 'arm-1', graceful: false },
      { action: 'send', leaseId: 'l1', instanceId: 'arm-1' },
      { action: 'send', leaseId: 'l1', instanceId: 'arm-1', message: '' },
      { action: 'send', leaseId: 'l1', instanceId: 'arm-1', message: 'x'.repeat(50_001) },
      { action: 'send', leaseId: 'l1', message: 'hi' },
      { action: 'send', instanceId: 'arm-1', message: 'hi' },
      { action: 'send', leaseId: 'l1', instanceId: 'arm-1', message: 'hi', attachments: [] },
      { action: 'send', leaseId: 'l1', instanceId: 'arm-1', message: 'hi', ownerInstanceId: 'someone-else' },
    ];
    for (const args of bad) await expect(tool.handler(args as Record<string, unknown>)).rejects.toThrow();
    for (const fn of Object.values(accountTrial)) expect(fn).not.toHaveBeenCalled();
  });

  it('is unavailable without the lease service or without a caller id', async () => {
    const [unwired] = createAccountTrialToolDefinitions({ instanceId: 'inst-7', accountTrial: null });
    await expect(unwired!.handler({ action: 'status' })).rejects.toThrow(/not wired/);
    const { tool } = wired(null);
    await expect(tool.handler({ action: 'status' })).rejects.toThrow(/could not be identified/);
  });

  it('forwards to the Harness process over the same-name RPC method', async () => {
    const call = vi.fn(async () => ({ ok: true }));
    const [forwarded] = createAccountTrialForwarderTools({ call });
    expect(forwarded!.name).toBe('account_trial');
    await forwarded!.handler({ action: 'status' });
    expect(call).toHaveBeenCalledWith('orchestrator_tools.account_trial', { action: 'status' });
    const send = { action: 'send', leaseId: 'l1', instanceId: 'arm-1', message: 'go on' };
    await forwarded!.handler(send);
    expect(call).toHaveBeenLastCalledWith('orchestrator_tools.account_trial', send);
    expect((forwarded!.inputSchema as { properties: Record<string, unknown> }).properties['message']).toEqual({ type: 'string' });
    await expect(forwarded!.handler([] as never)).rejects.toThrow(/must be an object/);
  });
});
