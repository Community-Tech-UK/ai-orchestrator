/**
 * An agent-mode change restarts the CLI. The restarted CLI must be told the same
 * governing instructions a freshly created session is told, with the new agent's
 * text, not only the agent's own text. Plan 2026-12-06 step 9.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAgentById } from '../../../shared/types/agent.types';
import { buildInstanceRecord } from './instance-create-builder';
import type { CliAdapter } from '../../cli/adapters/adapter-factory';
import { changeAgentModeImpl, type AgentModeChangeDeps } from './agent-mode-change';
import { buildSwapSystemPrompt, type SwapSystemPromptDeps } from './swap-system-prompt';
import { buildToolPermissionPrompt } from './tool-permission-prompt';
import { HARNESS_GUIDE } from '../../orchestration/harness-guidance';
import { CLAUDE_HELPER_REVIEWER_RULE } from '../../cli/adapters/claude-subagent-policy';

const mocks = vi.hoisted(() => ({
  release: vi.fn(), acquire: vi.fn(), writeIdentity: vi.fn(), resolveAgent: vi.fn(),
  lessons: vi.fn(() => 'LESSONS-MARKER authored lessons for this project'),
  buildProjectBrief: vi.fn(), buildRepoMap: vi.fn(),
  // The repo-map trial reads this clock; far in the future, so the map is always given.
  trialNow: Date.parse('2099-01-01T00:00:00.000Z'),
}));

vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../session/session-mutex', () => ({ getSessionMutex: () => ({ acquire: mocks.acquire }) }));
vi.mock('../../session/session-continuity', () => ({ getSessionContinuityManager: () => ({ writeThroughIdentityLocked: mocks.writeIdentity }) }));
vi.mock('../../agents/agent-registry', () => ({ getAgentRegistry: () => ({ resolveAgent: mocks.resolveAgent }) }));
vi.mock('../../core/system/session-policy-log', () => ({ recordRepoMapArm: vi.fn() }));
vi.mock('../../memory/repo-map-trial', async (original) => {
  const actual = await original<typeof import('../../memory/repo-map-trial')>();
  return { ...actual, repoMapTrialActive: () => actual.repoMapTrialActive(mocks.trialNow) };
});
vi.mock('../../core/config/settings-manager', () => ({
  getSettingsManager: () => ({ getAll: () => ({ outputStyle: 'default', injectRepoMap: true, repoMapTokenBudget: 2000 }) }),
}));
vi.mock('../../mcp/mcp-manager', () => ({
  getMcpManager: () => ({
    exportRuntimeToolContextSnapshot: () => ({ servers: [], tools: [] }),
    hydrateRuntimeToolContextSelection: vi.fn(), formatRuntimeToolContext: vi.fn(),
  }),
}));
vi.mock('../context-worker-client', () => ({ getContextWorkerClient: () => ({ buildProjectMemoryBrief: mocks.buildProjectBrief }) }));
vi.mock('../../memory/repo-map-service', () => ({ getRepoMapService: () => ({ buildRepoMap: mocks.buildRepoMap }) }));
vi.mock('../../memory/project-memory-brief', () => ({ getProjectMemoryBriefService: () => ({ buildBrief: vi.fn() }) }));
vi.mock('../../memory/project-story-convention', () => ({ extractAuthoredLessons: mocks.lessons }));
vi.mock('../../memory/project-knowledge-coordinator', () => ({
  getProjectKnowledgeCoordinator: () => ({ ensureProjectKnown: vi.fn().mockResolvedValue(undefined) }),
}));
vi.mock('../../indexing/indexed-codebase-context', () => ({
  getIndexedCodebaseContextService: () => ({ buildContext: vi.fn().mockResolvedValue(null), formatContextBlock: vi.fn(() => null) }),
}));

const BRIEF = 'BRIEF-MARKER what this project is about';
const MAP = 'MAP-MARKER ranked repository map';
const WAKE = 'WAKE-MARKER background memory for the project and its ongoing work.';
const INSTRUCTIONS = 'INSTRUCTIONS-MARKER the project instruction file';
const FRESH_ONLY = [BRIEF, 'LESSONS-MARKER', MAP];
const NEW_AGENT_TEXT = getAgentById('build')!.systemPrompt;
const OLD_AGENT_TEXT = getAgentById('plan')!.systemPrompt;

function harness(resume: boolean) {
  const instance = buildInstanceRecord({ workingDirectory: '/fixture', provider: 'claude', agentId: 'plan' }, getAgentById('plan')!,
    { defaultYoloMode: false, getParent: () => undefined });
  instance.status = 'idle';
  instance.outputBuffer.push({ id: 'msg', type: 'user', content: 'task', timestamp: 1 });
  const old = { terminate: vi.fn().mockResolvedValue(undefined) } as unknown as CliAdapter;
  const adapter = { spawn: vi.fn().mockResolvedValue(123), sendInput: vi.fn().mockResolvedValue(undefined), terminate: vi.fn().mockResolvedValue(undefined), removeAllListeners: vi.fn() };
  const prompts = {
    buildObservationContext: vi.fn().mockResolvedValue(''),
    buildWakeContextText: vi.fn().mockResolvedValue(WAKE),
    buildMcpRuntimeToolContextSelection: vi.fn().mockResolvedValue(null),
    deferEnricherPreamble: vi.fn(),
    loadPromptHierarchy: vi.fn().mockResolvedValue([INSTRUCTIONS]),
  } satisfies SwapSystemPromptDeps;
  const deps: AgentModeChangeDeps = {
    getInstance: () => instance, getAdapter: () => old, deleteAdapter: vi.fn().mockReturnValue(true),
    setAdapter: vi.fn(), setupAdapterEvents: vi.fn(), queueUpdate: vi.fn(),
    transitionState: (inst, status) => { inst.status = status; },
    getAdapterRuntimeCapabilities: () => ({ supportsResume: resume, supportsForkSession: false }),
    resolveCliTypeForInstance: async () => 'claude', residentClaudeForSpawn: () => true,
    createRuntimeAdapter: vi.fn().mockResolvedValue(adapter), waitForResumeHealth: async () => true,
    waitForInputReadinessBoundary: async () => undefined, prepareStatusForAdapterInput: vi.fn(),
    buildFallbackHistory: async () => 'history', buildReplayContinuityMessage: () => 'replay', emitAgentChanged: vi.fn(),
    emitSystemNotice: vi.fn(), holdContinuityUntilAnswered: vi.fn(),
    swapSystemPrompt: (inst, agent, cliType, resumed) => buildSwapSystemPrompt(prompts, inst, agent, cliType, resumed),
    spawnConfigBuilder: { getMcpConfig: () => [], getChromeDevtoolsMcpOptions: () => null, getBrowserGatewayMcpOptions: () => null, getPermissionHookPath: () => undefined, getRtkSpawnConfig: () => undefined },
  };
  const spawned = () => vi.mocked(deps.createRuntimeAdapter).mock.calls.map(([, options]) => options);
  return { instance, adapter, prompts, deps, spawned };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.acquire.mockResolvedValue(mocks.release);
  mocks.resolveAgent.mockImplementation(async (_cwd: string, id: string) => getAgentById(id));
  mocks.buildProjectBrief.mockResolvedValue({
    text: BRIEF, sources: [], stats: { projectKey: 'k', candidatesScanned: 1, candidatesIncluded: 1, truncated: false },
  });
  mocks.buildRepoMap.mockResolvedValue({
    text: MAP, paths: [], stats: { filesIncluded: 1, filesConsidered: 1, tokensUsed: 10, truncated: false, fallback: false },
  });
});

function expectGoverning(prompt: string | undefined) {
  expect(prompt).toContain(INSTRUCTIONS);
  expect(prompt).toContain(HARNESS_GUIDE);
  expect(prompt).toContain(buildToolPermissionPrompt(false));
  expect(prompt).toContain(CLAUDE_HELPER_REVIEWER_RULE);
  expect(prompt).toContain(NEW_AGENT_TEXT);
  expect(prompt).not.toContain(OLD_AGENT_TEXT);
}

describe('changeAgentModeImpl: the restarted CLI gets the full instructions', () => {
  it('that resumes: governing blocks and the wake block, no brief, lessons or map', async () => {
    const h = harness(true);
    await changeAgentModeImpl(h.deps, h.instance.id, 'build');
    const [options] = h.spawned();
    expect(options.resume).toBe(true);
    expectGoverning(options.systemPrompt);
    expect(options.systemPrompt).toContain(WAKE);
    for (const marker of FRESH_ONLY) expect(options.systemPrompt).not.toContain(marker);
    expect(h.prompts.buildWakeContextText).toHaveBeenCalledWith('/fixture', false);
  });

  it('that starts a new provider session: carries all four', async () => {
    const h = harness(false);
    await changeAgentModeImpl(h.deps, h.instance.id, 'build');
    const [options] = h.spawned();
    expect(options.resume).toBe(false);
    expectGoverning(options.systemPrompt);
    for (const marker of [...FRESH_ONLY, WAKE]) expect(options.systemPrompt).toContain(marker);
    expect(h.prompts.buildWakeContextText).toHaveBeenCalledWith('/fixture', true);
  });

  it('fresh fallback after a failed resume: the second spawn carries all four', async () => {
    const h = harness(true);
    h.adapter.spawn.mockRejectedValueOnce(new Error('Example resume failure'));
    await changeAgentModeImpl(h.deps, h.instance.id, 'build');
    const [resumed, fallback] = h.spawned();
    expect(h.spawned()).toHaveLength(2);
    for (const marker of FRESH_ONLY) expect(resumed.systemPrompt).not.toContain(marker);
    expect(fallback.resume).toBe(false);
    expectGoverning(fallback.systemPrompt);
    for (const marker of [...FRESH_ONLY, WAKE]) expect(fallback.systemPrompt).toContain(marker);
  });
});
