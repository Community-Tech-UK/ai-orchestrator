/**
 * A model, provider or Auto-approve change restarts the CLI. The restarted CLI
 * must be told the same governing instructions a freshly created session is
 * told (the instruction files, the guide, the permission note, the helper
 * rule), not only the agent's own text. A resumed session carries no brief,
 * lessons or map (it already had them); a new provider session carries all of
 * them. Plan 2026-12-06 step 9.
 */
import { EventEmitter } from 'events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliAdapter, UnifiedSpawnOptions } from '../../cli/adapters/adapter-factory';
import type { Instance } from '../../../shared/types/instance.types';
import { getAgentById } from '../../../shared/types/agent.types';
import { RuntimeReconciler } from './runtime-reconciler';
import type { RuntimeReconcilerDeps } from './runtime-reconciler.types';
import { _resetAdapterLoansForTesting } from './adapter-loan-registry';
import { buildSwapSystemPrompt, type SwapSystemPromptDeps } from './swap-system-prompt';
import { assembleInstanceSystemPrompt } from '../instance-system-prompt';
import { buildToolPermissionPrompt } from './tool-permission-prompt';
import { HARNESS_GUIDE } from '../../orchestration/harness-guidance';
import { CLAUDE_HELPER_REVIEWER_RULE } from '../../cli/adapters/claude-subagent-policy';

const mocks = vi.hoisted(() => ({
  continuity: {
    updateState: vi.fn().mockResolvedValue(undefined),
    writeThroughIdentityLocked: vi.fn().mockResolvedValue(undefined),
    takeStoppedHelpers: vi.fn().mockResolvedValue(null),
  },
  lessons: vi.fn(() => 'LESSONS-MARKER authored lessons for this project'),
  buildProjectBrief: vi.fn(),
  buildRepoMap: vi.fn(),
  // The repo-map trial reads this clock; far in the future, so the map is always given.
  trialNow: Date.parse('2099-01-01T00:00:00.000Z'),
  // Project-defined agents, as the registry finds them in the working directory.
  projectAgents: new Map<string, unknown>(),
}));

vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../session/session-queue-service', () => ({
  getSessionQueueService: () => ({ hasQueuedMessages: () => false }),
}));
vi.mock('../../session/session-continuity', () => ({
  getSessionContinuityManager: () => mocks.continuity,
  getSessionContinuityManagerIfInitialized: () => mocks.continuity,
}));
vi.mock('./model-change-provider-swap', async (original) => ({
  ...await original<typeof import('./model-change-provider-swap')>(),
  assertSwapTargetCliAvailable: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./create-validation-helpers', async (original) => ({
  ...await original<typeof import('./create-validation-helpers')>(),
  getKnownModelsForCli: async () => ['gpt-6-sol', 'gpt-6-astra', 'sonnet', 'opus'],
}));
vi.mock('../../providers/account-pool/provider-account-store', async (original) => ({
  ...await original<typeof import('../../providers/account-pool/provider-account-store')>(),
  getProviderAccountStore: () => ({ getPoolPolicy: () => ({}), getProfile: () => null }),
}));
vi.mock('../../agents/agent-registry', async () => {
  const { getAgentById, getDefaultAgent } = await import('../../../shared/types/agent.types');
  return {
    getAgentRegistry: () => ({
      resolveAgent: async (_dir: string, id?: string | null) => mocks.projectAgents.get(id ?? '') ?? (id ? getAgentById(id) : undefined) ?? getDefaultAgent(),
    }),
  };
});
vi.mock('../../core/system/session-policy-log', () => ({ recordRepoMapArm: vi.fn() }));
vi.mock('../../memory/repo-map-trial', async (original) => {
  const actual = await original<typeof import('../../memory/repo-map-trial')>();
  return { ...actual, repoMapTrialActive: () => actual.repoMapTrialActive(mocks.trialNow) };
});
vi.mock('../../core/config/settings-manager', () => ({
  getSettingsManager: () => ({
    getAll: () => ({ outputStyle: 'default', injectRepoMap: true, repoMapTokenBudget: 2000 }),
  }),
}));
vi.mock('../../mcp/mcp-manager', () => ({
  getMcpManager: () => ({
    exportRuntimeToolContextSnapshot: () => ({ servers: [], tools: [] }),
    hydrateRuntimeToolContextSelection: vi.fn(),
    formatRuntimeToolContext: vi.fn(),
  }),
}));
vi.mock('../context-worker-client', () => ({
  getContextWorkerClient: () => ({ buildProjectMemoryBrief: mocks.buildProjectBrief }),
}));
vi.mock('../../memory/repo-map-service', () => ({
  getRepoMapService: () => ({ buildRepoMap: mocks.buildRepoMap }),
}));
vi.mock('../../memory/project-memory-brief', () => ({
  getProjectMemoryBriefService: () => ({ buildBrief: vi.fn() }),
}));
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
const AGENT_TEXT = getAgentById('build')!.systemPrompt;
const FRESH_ONLY = [BRIEF, 'LESSONS-MARKER', MAP];

function swapDeps() {
  return {
    buildObservationContext: vi.fn().mockResolvedValue(''),
    buildWakeContextText: vi.fn().mockResolvedValue(WAKE),
    buildMcpRuntimeToolContextSelection: vi.fn().mockResolvedValue(null),
    deferEnricherPreamble: vi.fn(),
    loadPromptHierarchy: vi.fn().mockResolvedValue([INSTRUCTIONS]),
  } satisfies SwapSystemPromptDeps;
}

type Resume = 'resumes' | 'replays';

function harness(overrides: Partial<Instance> = {}, resume: Resume = 'resumes') {
  const instance = {
    id: 'inst-swap', status: 'idle', depth: 0, provider: 'codex', currentModel: 'gpt-6-sol', agentId: 'build',
    sessionId: 'old-session', workingDirectory: '/tmp/aio-swap', executionLocation: { type: 'local' },
    yoloMode: false, contextUsage: { used: 0, total: 200000, percentage: 0 },
    outputBuffer: [{ type: 'user', content: 'Example request' }, { type: 'assistant', content: 'Example reply' }],
    ...overrides,
  } as unknown as Instance;
  const adapter = Object.assign(new EventEmitter(), {
    spawn: vi.fn().mockResolvedValue(42), terminate: vi.fn().mockResolvedValue(undefined),
    sendInput: vi.fn().mockResolvedValue(undefined), queueNextPromptContext: vi.fn(),
  }) as unknown as CliAdapter;
  const spawned: UnifiedSpawnOptions[] = [];
  const prompts = swapDeps();
  const evaluateResumeHealth = vi.fn().mockResolvedValue('healthy');
  const deps = {
    getInstance: () => instance, getAdapter: () => undefined, setAdapter: vi.fn(), deleteAdapter: () => true,
    setupAdapterEvents: vi.fn(),
    transitionState: (inst: Instance, status: Instance['status']) => { inst.status = status; },
    resolveCliTypeForInstance: async (inst: Instance) => inst.provider as 'codex',
    getAdapterRuntimeCapabilities: () => ({ supportsResume: resume === 'resumes', supportsForkSession: false }),
    assertLocalModelRuntimeAvailable: vi.fn(), residentClaudeForSpawn: () => false,
    createRuntimeAdapter: vi.fn(async (_cliType: unknown, options: UnifiedSpawnOptions) => { spawned.push(options); return adapter; }),
    evaluateResumeHealth, waitForInputReadinessBoundary: vi.fn().mockResolvedValue(undefined),
    prepareStatusForAdapterInput: vi.fn(), buildReplayContinuityMessage: () => 'replay', buildFallbackHistory: async () => 'fallback',
    holdContinuityUntilAnswered: vi.fn(), emitModelSelectionDegradation: vi.fn(), emitSystemNotice: vi.fn(),
    emitRuntimeChanged: vi.fn(), emitYoloToggled: vi.fn(),
    getSettings: () => ({ defaultCli: 'auto' }) as ReturnType<RuntimeReconcilerDeps['getSettings']>,
    spawnConfigBuilder: {
      getMcpConfig: () => undefined, getChromeDevtoolsMcpOptions: () => undefined, getBrowserGatewayMcpOptions: () => undefined,
      getPermissionHookPath: () => undefined, getRtkSpawnConfig: () => undefined,
    } as unknown as RuntimeReconcilerDeps['spawnConfigBuilder'],
    queueUpdate: vi.fn(),
    swapSystemPrompt: (inst, agent, cliType, resumed) => buildSwapSystemPrompt(prompts, inst, agent, cliType, resumed),
  } satisfies RuntimeReconcilerDeps;
  return { instance, adapter, spawned, prompts, evaluateResumeHealth, reconciler: new RuntimeReconciler(deps) };
}

/** What a freshly created session of this instance is given, built by the real assembler. */
async function expectedPrompt(instance: Instance, prompts: SwapSystemPromptDeps, continuation: boolean) {
  const { loadPromptHierarchy: _unused, ...assemblerDeps } = prompts;
  return (await assembleInstanceSystemPrompt({
    instance, resolvedAgent: getAgentById(instance.agentId)!, resolvedProvider: instance.provider,
    config: { workingDirectory: instance.workingDirectory, provider: instance.provider, resume: continuation },
    instructionPrompts: [INSTRUCTIONS], initialUserMessageContent: undefined, deps: assemblerDeps,
  })).systemPrompt;
}

function expectGoverning(prompt: string | undefined, yolo = false) {
  expect(prompt).toContain(INSTRUCTIONS);
  expect(prompt).toContain(HARNESS_GUIDE);
  expect(prompt).toContain(buildToolPermissionPrompt(yolo));
  expect(prompt).toContain(AGENT_TEXT);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.projectAgents.clear();
  _resetAdapterLoansForTesting();
  mocks.buildProjectBrief.mockResolvedValue({
    text: BRIEF, sources: [], stats: { projectKey: 'k', candidatesScanned: 1, candidatesIncluded: 1, truncated: false },
  });
  mocks.buildRepoMap.mockResolvedValue({
    text: MAP, paths: [], stats: { filesIncluded: 1, filesConsidered: 1, tokensUsed: 10, truncated: false, fallback: false },
  });
});

describe('RuntimeReconciler.applyRuntimeChange: the restarted CLI gets the full instructions', () => {
  it('model swap that resumes: governing blocks and the wake block, no brief, lessons or map', async () => {
    const h = harness();
    await h.reconciler.applyRuntimeChange(h.instance.id, { provider: 'codex', model: 'gpt-6-astra' });
    const [options] = h.spawned;
    expect(options.resume).toBe(true);
    expectGoverning(options.systemPrompt);
    expect(options.systemPrompt).toContain(WAKE);
    for (const marker of FRESH_ONLY) expect(options.systemPrompt).not.toContain(marker);
    // Shown to the model, not counted as a new showing.
    expect(h.prompts.buildWakeContextText).toHaveBeenCalledWith('/tmp/aio-swap', false);
    expect(options.systemPrompt).toBe(await expectedPrompt(h.instance, h.prompts, true));
    expect(options.systemPrompt).not.toContain(CLAUDE_HELPER_REVIEWER_RULE);
  });

  it('Claude model swap (a new provider session): carries all four and the helper rule', async () => {
    const h = harness({ provider: 'claude', currentModel: 'sonnet' }, 'replays');
    await h.reconciler.applyRuntimeChange(h.instance.id, { provider: 'claude', model: 'opus' });
    const [options] = h.spawned;
    expect(options.resume).toBe(false);
    expectGoverning(options.systemPrompt);
    expect(options.systemPrompt).toContain(CLAUDE_HELPER_REVIEWER_RULE);
    for (const marker of [...FRESH_ONLY, WAKE]) expect(options.systemPrompt).toContain(marker);
    expect(h.prompts.buildWakeContextText).toHaveBeenCalledWith('/tmp/aio-swap', true);
    expect(options.systemPrompt).toBe(await expectedPrompt(h.instance, h.prompts, false));
  });

  it('provider swap: rebuilt for the new provider, instruction files read for it', async () => {
    const h = harness({ provider: 'codex' }, 'resumes');
    await h.reconciler.applyRuntimeChange(h.instance.id, { provider: 'claude', model: 'sonnet' });
    const [options] = h.spawned;
    expect(options.resume).toBe(false);
    expectGoverning(options.systemPrompt);
    expect(options.systemPrompt).toContain(CLAUDE_HELPER_REVIEWER_RULE);
    expect(h.prompts.loadPromptHierarchy).toHaveBeenCalledWith('/tmp/aio-swap', 'claude', { remote: false });
    expect(options.systemPrompt).toBe(await expectedPrompt(h.instance, h.prompts, false));
  });

  it('Auto-approve toggle that resumes: the permission note follows the new setting', async () => {
    const h = harness();
    await h.reconciler.applyRuntimeChange(h.instance.id, { provider: 'codex', yoloMode: true });
    const [options] = h.spawned;
    expect(options.resume).toBe(true);
    expectGoverning(options.systemPrompt, true);
    expect(options.systemPrompt).not.toContain(buildToolPermissionPrompt(false));
  });

  it('fresh fallback after a failed resume: the second spawn carries all four', async () => {
    const h = harness();
    vi.mocked(h.adapter.spawn).mockRejectedValueOnce(new Error('Example resume failure'));
    await h.reconciler.applyRuntimeChange(h.instance.id, { provider: 'codex', model: 'gpt-6-astra' });
    expect(h.spawned).toHaveLength(2);
    const [resumed, fallback] = h.spawned;
    expect(resumed.resume).toBe(true);
    for (const marker of FRESH_ONLY) expect(resumed.systemPrompt).not.toContain(marker);
    expect(fallback.resume).toBe(false);
    expectGoverning(fallback.systemPrompt);
    for (const marker of [...FRESH_ONLY, WAKE]) expect(fallback.systemPrompt).toContain(marker);
    expect(fallback.systemPrompt).toBe(await expectedPrompt(h.instance, h.prompts, false));
  });

  it('a project-defined agent keeps its own instructions on a model swap, not the default agent\'s', async () => {
    const custom = { ...getAgentById('build')!, id: 'project-reviewer', name: 'project-reviewer', systemPrompt: 'CUSTOM-AGENT-MARKER review only the diff.' };
    mocks.projectAgents.set('project-reviewer', custom);
    const h = harness({ agentId: 'project-reviewer' });
    await h.reconciler.applyRuntimeChange(h.instance.id, { provider: 'codex', model: 'gpt-6-astra' });
    const [options] = h.spawned;
    expect(options.systemPrompt).toContain('CUSTOM-AGENT-MARKER');
    expect(options.systemPrompt).not.toContain(AGENT_TEXT);
    expect(options.systemPrompt).toContain(INSTRUCTIONS);
  });
});
