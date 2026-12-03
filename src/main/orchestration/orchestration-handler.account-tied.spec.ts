/** A session marked as an account-tied job is judged as an automation runner, not a parent orchestrator (spare-usage plan, Step 3). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ consensusQuery: vi.fn(), createAutomation: vi.fn() }));
vi.mock('../core/config/settings-manager', () => ({ getSettingsManager: () => ({ getAll: () => ({}) }) }));
vi.mock('../logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }));
vi.mock('./consensus-coordinator', () => ({ getConsensusCoordinator: () => ({ query: mocks.consensusQuery }) }));
vi.mock('../automations/automation-create-service', () => ({ createAutomationWithScheduling: mocks.createAutomation }));
vi.mock('../session/session-admission-service', () => ({
  getSessionAdmissionService: () => ({
    admitAutomatedWrite: () => ({ kind: 'admitted', admissionId: 'adm' }), markDelivered: vi.fn(), markFailed: vi.fn(), registerRedeliveryHandler: vi.fn(),
  }),
}));

import { OrchestrationHandler } from './orchestration-handler';
import { evaluateOrchestrationCapability, inferRoleFromContext } from './role-capability-policy';

const block = (command: Record<string, unknown>): string => [':::ORCHESTRATOR_COMMAND:::', JSON.stringify(command), ':::END_COMMAND:::'].join('\n');

const COMMANDS: { name: string; command: Record<string, unknown>; event?: string }[] = [
  { name: 'spawn_child', command: { action: 'spawn_child', task: 'Look into it', provider: 'claude' }, event: 'spawn-child' },
  { name: 'consensus_query', command: { action: 'consensus_query', question: 'Is this right?', providers: ['gemini'] } },
  { name: 'create_automation', command: { action: 'create_automation', automation: {
    name: 'Daily', schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' }, action: { prompt: 'Check', provider: 'auto' } } } },
];

describe('commands from a session marked as an account-tied job', () => {
  let handler: OrchestrationHandler;
  let injected: string[];
  let spawned: unknown[];
  beforeEach(() => {
    mocks.consensusQuery.mockReset().mockResolvedValue({ consensus: '', agreement: 1, responses: [], dissent: [], edgeCases: [], totalDurationMs: 1, totalEstimatedCost: 0, successCount: 0, failureCount: 0 });
    mocks.createAutomation.mockReset().mockResolvedValue({ id: 'automation-1', name: 'Daily', schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' }, nextFireAt: 1 });
    handler = new OrchestrationHandler();
    handler.registerInstance('tied', '/tmp', null, true);
    handler.registerInstance('plain', '/tmp', null);
    injected = []; spawned = [];
    handler.on('inject-response', (_id: string, response: string) => { injected.push(response); });
    handler.on('spawn-child', (_parentId: string, command: unknown) => { spawned.push(command); });
  });

  it('is judged as an automation runner, whatever its parent, while an ordinary one keeps its role', () => {
    expect(inferRoleFromContext(null, true)).toBe('automation_runner');
    expect(inferRoleFromContext('some-parent', true)).toBe('automation_runner');
    expect(inferRoleFromContext(null)).toBe('parent_orchestrator');
    expect(inferRoleFromContext('some-parent', false)).toBe('worker');
  });

  it.each(COMMANDS)('refuses $name, in words that name the role, and does nothing', async ({ command }) => {
    handler.processOutput('tied', block(command));
    await new Promise(resolve => setTimeout(resolve, 0));
    const response = injected.find(item => item.includes(`Action: ${command['action']}`));
    expect(response).toContain('automation_runner');
    expect(response).toMatch(/cannot/);
    expect(spawned).toHaveLength(0);
    expect(mocks.consensusQuery).not.toHaveBeenCalled();
    expect(mocks.createAutomation).not.toHaveBeenCalled();
  });

  it.each(COMMANDS)('still lets an ordinary session send $name', async ({ command, event }) => {
    handler.processOutput('plain', block(command));
    await new Promise(resolve => setTimeout(resolve, 0));
    const response = injected.find(item => item.includes(`Action: ${command['action']}`) && item.includes('cannot'));
    expect(response).toBeUndefined();
    if (event === 'spawn-child') expect(spawned).toHaveLength(1);
    if (command['action'] === 'consensus_query') expect(mocks.consensusQuery).toHaveBeenCalledOnce();
    if (command['action'] === 'create_automation') expect(mocks.createAutomation).toHaveBeenCalledOnce();
  });

  it('evaluates the automation runner profile as unable to spawn, run consensus or create automations', () => {
    for (const command of COMMANDS) {
      expect(evaluateOrchestrationCapability('automation_runner', command.command as never).allowed).toBe(false);
    }
  });
});
