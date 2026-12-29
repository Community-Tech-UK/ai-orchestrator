import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import { AutomationStore } from './automation-store';
import { AutomationRunner } from './automation-runner';
import { createAutomationToolImplementations } from './automation-tool-impl';
import { createAutomationToolDefinitions } from '../mcp/orchestrator-automation-tools';
import type { AutomationCallerAuthority } from './automation-agent-authority';
import { getAutomationEvents, resetAutomationEventsForTesting } from './automation-events';
import type { AutomationAttachmentService } from './automation-attachment-service';
import type { CreateAutomationInput, AutomationAction } from '../../shared/types/automation.types';
import type { Instance, InstanceCreateConfig } from '../../shared/types/instance.types';
import { getDefaultAgent } from '../../shared/types/agent.types';
import { buildInstanceRecord } from '../instance/lifecycle/instance-create-builder';
import { resolveSpawnReasoningEffort } from '../instance/lifecycle/reasoning-effort-resolution';
import type { InstanceManager } from '../instance/instance-manager';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';
import { getUnifiedModelCatalog, UnifiedModelCatalogService } from '../providers/unified-model-catalog-service';
import { listCodexModelsFromAppServer } from '../cli/adapters/codex/model-list';
import { boundAutomationSpawnOptions } from './automation-execution-authority';
import { WorkAdmission } from '../work-admission/work-admission';

const settings = vi.hoisted(() => ({ automationDefaultCli: 'claude' as const, automationDefaultModel: 'sonnet', modelPickerFavorites: ['claude:sonnet'] }));
vi.mock('../core/config/settings-manager', () => ({ getSettingsManager: () => ({ getAll: () => settings }) }));
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/aio-authority-runtime' } }));
vi.mock('../plugins/hook-emitter', () => ({ emitPluginHook: vi.fn() }));
vi.mock('../session/artifact-attribution-store', () => ({ getArtifactAttributionStore: () => ({ registerArtifact: vi.fn() }) }));
vi.mock('../channels/channel-manager', () => ({ getChannelManager: () => ({ getAdapter: vi.fn() }) }));

const NOW = Date.UTC(2026, 9, 20, 12);
describe('automation caller authority through MCP, persistence and real spawn defaults', () => {
  const rlmTemplate = useSqliteTemplate((db) => {
    createTables(db);
    createMigrationsTable(db);
    runMigrations(db);
  });
  let db: SqliteDriver;
  let store: AutomationStore;
  let caller: AutomationCallerAuthority | undefined;
  beforeEach(() => {
    vi.useFakeTimers(); vi.setSystemTime(NOW);
    settings.automationDefaultModel = 'sonnet'; settings.modelPickerFavorites = ['claude:sonnet'];
    db = rlmTemplate.open();
    store = new AutomationStore(db, { prepare: async () => [], replacePrepared: () => undefined, listForAutomation: async () => [] } as unknown as AutomationAttachmentService);
    caller = { provider: 'claude', currentModel: 'sonnet', reasoningEffort: 'low', yoloMode: false };
    resetAutomationEventsForTesting();
  });
  afterEach(() => {
    WorkAdmission._resetForTesting();
    UnifiedModelCatalogService._resetForTesting();
    vi.clearAllTimers(); vi.useRealTimers(); db.close();
  });
  function tools(callerInstanceId: string | null = 'caller') {
    const impl = createAutomationToolImplementations({ store, scheduler: { schedule: vi.fn(), deactivate: vi.fn() },
      runner: { untrackInstances: vi.fn() }, events: getAutomationEvents(),
      createWithScheduling: (input: CreateAutomationInput) => store.create(input, NOW + 600_000),
      handlePastOneTime: async () => undefined, resolveCaller: id => id === 'caller' ? caller : undefined,
      resolveWorkingDirectory: () => '/repo', resolveTimezone: () => 'UTC', now: () => NOW });
    return createAutomationToolDefinitions({ instanceId: callerInstanceId, ...impl });
  }
  async function invoke(name: string, args: Record<string, unknown>, id: string | null = 'caller') {
    // These cases are about authority, not how often a job runs, so the person has confirmed the cadence.
    const confirmed = name === 'create_automation' || name === 'update_automation' ? { confirmedByUser: true, ...args } : args;
    return tools(id).find(tool => tool.name === name)!.handler(confirmed);
  }
  async function seed(action: Partial<AutomationAction> = {}) {
    return store.create({ name: 'Existing job', schedule: { type: 'cron', expression: '*/10 * * * *', timezone: 'UTC' },
      action: { prompt: 'Original instructions', workingDirectory: '/repo', provider: 'claude', model: 'sonnet', reasoningEffort: 'low', yoloMode: false, ...action } }, NOW + 600_000);
  }
  async function spawn(id: string) {
    let spawned: Instance | undefined;
    const manager = Object.assign(new EventEmitter(), {
      createInstance: async (config: InstanceCreateConfig) => {
        spawned = buildInstanceRecord(config, getDefaultAgent(), { defaultYoloMode: true, getParent: () => undefined });
        spawned.reasoningEffort = resolveSpawnReasoningEffort(config, spawned.provider, spawned.currentModel);
        spawned.status = 'busy';
        return spawned;
      },
      getInstance: () => spawned, terminateInstance: async () => undefined,
    });
    const runner = new AutomationRunner(store, getAutomationEvents(), () => Date.now(), vi.fn(), undefined, undefined,
      () => settings, () => false, async (_r, _s, dispatch) => { await dispatch(); });
    runner.initialize(manager as unknown as InstanceManager);
    await runner.fire(id, { trigger: 'manual' });
    return spawned!;
  }

  it('runs an hourly Opus latest check at High from a live Codex Astra session after editing and reloading', async () => {
    const model = 'gpt-6.3-astra';
    const models = await listCodexModelsFromAppServer({ request: async () => ({ data: [{
      model, id: model, displayName: 'GPT-6.3 Astra', description: '', hidden: false, isDefault: false,
      defaultReasoningEffort: 'medium', supportedReasoningEfforts: [
        { reasoningEffort: 'medium', description: '' }, { reasoningEffort: 'high', description: '' },
      ],
    }] }) });
    const catalog = getUnifiedModelCatalog();
    catalog.onCliDiscoveryRefreshed('codex', models);
    vi.advanceTimersByTime(300);
    caller = { provider: 'codex', currentModel: model, reasoningEffort: 'high', yoloMode: false };
    await invoke('create_automation', { name: 'Monitor status', prompt: 'Check status', cron: '0 * * * *',
      provider: 'claude', model: 'Opus latest', reasoningEffort: 'high' });
    expect(catalog.getModelsByProvider('codex')).toContainEqual(expect.objectContaining({ id: model, tier: 'powerful' }));
    const [job] = await store.list();
    await invoke('update_automation', { id: job.id, prompt: 'Check status again' });
    const expected = { provider: 'claude', model: 'opus', reasoningEffort: 'high', yoloMode: false };
    const saved = (await store.get(job.id))!.action;
    expect(saved).toMatchObject({ ...expected, prompt: 'Check status again',
      executionAuthority: { ...expected, modelTier: 'powerful' } });
    const instance = await spawn(job.id);
    expect(instance).toMatchObject({ provider: 'claude', currentModel: 'opus', reasoningEffort: 'high', yoloMode: false });
    expect(boundAutomationSpawnOptions(instance.automationAuthority, instance.provider, {
      model: instance.currentModel, reasoningEffort: instance.reasoningEffort, yoloMode: instance.yoloMode,
    })).toMatchObject({ model: 'opus', reasoningEffort: 'high', fallbackModel: 'opus' });
    expect(caller.currentModel).toBe(model);
  });

  it('does not give a new GPT generation authority just because its name ends in Astra', async () => {
    const model = 'gpt-99-astra';
    const models = await listCodexModelsFromAppServer({ request: async () => ({ data: [{
      model, id: model, displayName: 'Astra', description: '', hidden: false, isDefault: false,
      defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'high', description: '' }],
    }] }) });
    getUnifiedModelCatalog().onCliDiscoveryRefreshed('codex', models);
    caller = { provider: 'codex', currentModel: model, reasoningEffort: 'high', yoloMode: false };
    await expect(invoke('create_automation', { name: 'Report', prompt: 'Report', cron: '0 * * * *',
      provider: 'claude', model: 'opus' })).rejects.toThrow(/gpt-99-astra.*no verified tier/);
    expect(await store.list()).toHaveLength(0);
  });

  it('directs an unlisted Claude version to a listed choice without promising a live refresh', async () => {
    await expect(invoke('create_automation', { name: 'Report', prompt: 'Report', cron: '0 * * * *',
      provider: 'claude', model: 'claude-opus-99' })).rejects.toThrow(/claude-opus-99.*built-in.*listed Claude/);
    expect(await store.list()).toHaveLength(0);
  });

  it.each(['ultra', 'workflow'])('rejects explicit %s without silently saving Max', async reasoningEffort => {
    caller = { provider: 'codex', currentModel: 'gpt-6-astra', reasoningEffort: 'ultra', yoloMode: false };
    const args = { name: 'Report', prompt: 'Report', cron: '0 * * * *', provider: 'codex', model: 'gpt-6-astra' };
    await expect(invoke('create_automation', { ...args, reasoningEffort })).rejects.toThrow(/Max/);
    expect(await store.list()).toHaveLength(0);
    await invoke('create_automation', args);
    const [job] = await store.list();
    expect(job.action.reasoningEffort).toBe('max');
    await expect(invoke('update_automation', { id: job.id, reasoningEffort })).rejects.toThrow(/Max/);
    expect((await store.get(job.id))?.action).toEqual(job.action);
  });

  it('keeps a newly discovered Codex target through an update and checks the latest tier at launch', async () => {
    caller = { provider: 'claude', currentModel: 'opus', reasoningEffort: 'high', yoloMode: false };
    const catalog = getUnifiedModelCatalog();
    const model = 'gpt-future';
    const entry = { id: model, name: 'New release', tier: 'balanced' } as const;
    catalog.onCliDiscoveryRefreshed('codex', [entry]);
    vi.advanceTimersByTime(300);
    const job = await seed();
    await invoke('update_automation', { id: job.id, provider: 'codex', model, reasoningEffort: 'medium' });
    const instance = await spawn(job.id);
    expect(instance).toMatchObject({ provider: 'codex', currentModel: model, reasoningEffort: 'medium',
      automationAuthority: { model, modelTier: 'balanced', reasoningEffort: 'medium' } });
    const launch = () => boundAutomationSpawnOptions(instance.automationAuthority, instance.provider, {
      model: instance.currentModel, reasoningEffort: instance.reasoningEffort, yoloMode: instance.yoloMode,
    });
    expect(launch()).toMatchObject({ model, reasoningEffort: 'medium' });
    catalog.onCliDiscoveryRefreshed('codex', [{ ...entry, tier: 'powerful' }]);
    expect(launch).toThrow(/model tier/);
    catalog.onCliDiscoveryRefreshed('codex', [{ ...entry, id: 'other' }]);
    expect(launch).toThrow(/gpt-future/);
  });

  it.each([
    { tier: 'balanced', patch: {}, reason: 'model' },
    { tier: 'powerful', patch: { reasoningEffort: 'xhigh' }, reason: 'effort' },
    { tier: 'powerful', patch: { yoloMode: true }, reason: 'auto-approval' },
  ] as const)('keeps the separate limits of a discovered caller ($reason)', async ({ tier, patch, reason }) => {
    const id = 'gpt-new-release';
    getUnifiedModelCatalog().onCliDiscoveryRefreshed('codex', [{ id, name: id, tier }]);
    caller = { provider: 'codex', currentModel: id, reasoningEffort: 'high', yoloMode: false };
    await expect(invoke('create_automation', { name: 'Report', prompt: 'Report', cron: '0 * * * *',
      provider: 'claude', model: 'opus', reasoningEffort: 'high', ...patch }))
      .rejects.toThrow(`${reason} above the calling session`);
    expect(await store.list()).toHaveLength(0);
  });

  it('rejects display-only, wrong-provider and estimated tiers even when a static alias looks similar', async () => {
    const catalog = getUnifiedModelCatalog();
    catalog.onCustomModelsChanged({ codex: ['gpt-9-astra'] });
    catalog.onCatalogOverrideChanged([{ id: 'gpt-9-sol', provider: 'codex', tier: 'powerful',
      source: 'catalog-override', origin: 'remote', discoveredAt: NOW }]);
    catalog.onCliDiscoveryRefreshed('claude', [{ id: 'shared-id', name: 'Shared', tier: 'powerful' }]);
    catalog.onCliDiscoveryRefreshed('codex', [{ id: 'gpt-5.5-preview', name: 'Preview', tier: 'balanced', tierIsEstimate: true }]);
    vi.advanceTimersByTime(300);
    for (const id of ['gpt-9-astra', 'gpt-9-sol', 'shared-id', 'gpt-5.5-preview']) {
      caller = { provider: 'codex', currentModel: id, reasoningEffort: 'high', yoloMode: false };
      await expect(invoke('create_automation', { name: 'Report', prompt: 'Report', cron: '0 * * * *',
        provider: 'claude', model: 'sonnet' })).rejects.toThrow(`this session's model "${id}"`);
    }
    caller = { provider: 'claude', currentModel: 'opus', reasoningEffort: 'high', yoloMode: false };
    await expect(invoke('create_automation', { name: 'Report', prompt: 'Report', cron: '0 * * * *',
      provider: 'codex', model: 'gpt-5.5-preview' })).rejects.toThrow(/job's model "gpt-5.5-preview"/);
    expect(await store.list()).toHaveLength(0);
  });

  it('resolves a requested tier from trusted live choices and saves the concrete model', async () => {
    getUnifiedModelCatalog().onCliDiscoveryRefreshed('codex', [
      { id: 'gpt-guess', name: 'Guess', tier: 'balanced', tierIsEstimate: true },
      { id: 'gpt-next', name: 'Next', tier: 'balanced' },
    ]);
    await invoke('create_automation', { name: 'Report', prompt: 'Report', cron: '0 * * * *',
      provider: 'codex', model: 'balanced', reasoningEffort: 'low' });
    const [job] = await store.list();
    expect(job.action).toMatchObject({ model: 'gpt-next', executionAuthority: { model: 'gpt-next', modelTier: 'balanced' } });
    expect(await spawn(job.id)).toMatchObject({ currentModel: 'gpt-next', reasoningEffort: 'low' });
    await expect(invoke('update_automation', { id: job.id, model: 'fast' })).rejects.toThrow(/fast/);
    expect((await store.get(job.id))?.action).toEqual(job.action);
  });

  it('does not give a provider-decided Codex session High without a reported default', async () => {
    const id = 'gpt-new-release';
    getUnifiedModelCatalog().onCliDiscoveryRefreshed('codex', [{ id, name: id, tier: 'powerful' }]);
    caller = { provider: 'codex', currentModel: id, yoloMode: false };
    await expect(invoke('create_automation', { name: 'Report', prompt: 'Report', cron: '0 * * * *',
      provider: 'claude', model: 'opus', reasoningEffort: 'high' })).rejects.toThrow(/verify.*effort/);
    expect(await store.list()).toHaveLength(0);
  });

  it('accepts an unambiguous live picker label for the job but never treats it as a caller id', async () => {
    const catalog = getUnifiedModelCatalog();
    const model = { id: 'gpt-next', name: 'Next release', tier: 'balanced' } as const;
    catalog.onCliDiscoveryRefreshed('codex', [model]);
    const args = { name: 'Report', prompt: 'Report', cron: '0 * * * *', provider: 'codex', model: model.name };
    await invoke('create_automation', args);
    const [job] = await store.list();
    expect(job.action.model).toBe(model.id);
    catalog.onCliDiscoveryRefreshed('codex', [model, { ...model, id: 'gpt-other' }]);
    await expect(invoke('update_automation', { id: job.id, model: model.name })).rejects.toThrow(/Next release/);
    caller = { provider: 'codex', currentModel: model.name, reasoningEffort: 'high', yoloMode: false };
    await expect(invoke('update_automation', { id: job.id, model: model.id })).rejects.toThrow(/this session's model/);
  });

  it('reports a listed model with only a display estimate separately from a missing model', async () => {
    const id = 'gpt-unclassified';
    getUnifiedModelCatalog().onCliDiscoveryRefreshed('codex', [{ id, name: id, tier: 'balanced', tierIsEstimate: true }]);
    caller = { provider: 'codex', currentModel: id, reasoningEffort: 'high', yoloMode: false };
    await expect(invoke('create_automation', { name: 'Report', prompt: 'Report', cron: '0 * * * *' }))
      .rejects.toThrow(/gpt-unclassified.*verified tier.*Automations/);
  });

  it('checks advertised efforts before saving and after discovery changes', async () => {
    const catalog = getUnifiedModelCatalog();
    const model = 'gpt-new-release';
    const entry = { id: model, name: model, tier: 'balanced' } as const;
    catalog.onCliDiscoveryRefreshed('codex', [{ ...entry, reasoning: { supportedEfforts: ['medium'], defaultEffort: 'medium' } }]);
    caller = { provider: 'codex', currentModel: model, yoloMode: false };
    const args = { name: 'Report', prompt: 'Report', cron: '0 * * * *' };
    await expect(invoke('create_automation', { ...args, reasoningEffort: 'high' })).rejects.toThrow(/effort above/);
    await invoke('create_automation', args);
    const [job] = await store.list();
    expect(job.action.reasoningEffort).toBe('medium');
    catalog.onCliDiscoveryRefreshed('codex', [{ ...entry, reasoning: { supportedEfforts: ['low'] } }]);
    expect(() => boundAutomationSpawnOptions(job.action.executionAuthority, 'codex', job.action)).toThrow(/"medium" effort/);
    caller = { provider: 'claude', currentModel: 'opus', reasoningEffort: 'high', yoloMode: false };
    await expect(invoke('update_automation', { id: job.id, reasoningEffort: 'high' })).rejects.toThrow(/"high" effort/);
    expect((await store.get(job.id))?.action).toEqual(job.action);
  });

  it('inherits an auto-approving caller when auto-approval is omitted, so unattended runs can use tools', async () => {
    caller = { provider: 'claude', currentModel: 'sonnet', reasoningEffort: 'low', yoloMode: true };
    await invoke('create_automation', { name: 'Record connector result', prompt: 'Edit the register', runAt: new Date(NOW + 3_600_000).toISOString() });
    const [job] = await store.list();
    expect(job.action).toMatchObject({ yoloMode: true, executionAuthority: { yoloMode: true } });
    expect((await spawn(job.id)).yoloMode).toBe(true);
  });

  it('pins omitted auto-approval before saving, even when instance creation defaults it on', async () => {
    await invoke('create_automation', { name: 'Monitor status', prompt: 'Check status', cron: '*/10 * * * *' });
    const [job] = await store.list();
    const instance = await spawn(job.id);
    expect(instance.yoloMode).toBe(false);
    expect(job.action.yoloMode).toBe(false);
    expect(instance).toMatchObject({ currentModel: 'sonnet', reasoningEffort: 'low' });
  });

  it('pins omitted model and effort during instruction replacement before favourites change', async () => {
    caller!.reasoningEffort = 'high';
    const job = await seed({ model: undefined, reasoningEffort: undefined, yoloMode: undefined });
    await invoke('update_automation', { id: job.id, prompt: 'Replacement instructions' });
    settings.automationDefaultModel = 'opus'; settings.modelPickerFavorites = ['claude:opus'];
    expect(await spawn(job.id)).toMatchObject({ currentModel: 'sonnet', reasoningEffort: 'high', yoloMode: false });
    expect((await store.get(job.id))?.action).toMatchObject({ model: 'sonnet', reasoningEffort: 'high', yoloMode: false });
  });

  it('pins omitted approval on a reused legacy job before returning the existing schedule', async () => {
    const job = await seed({ yoloMode: undefined });
    const result = await invoke('create_automation', { name: 'Monitor status', prompt: 'Original instructions', cron: '*/10 * * * *' });
    expect(result).toMatchObject({ id: job.id, reused: true });
    expect((await store.list())).toHaveLength(1);
    expect(await spawn(job.id)).toMatchObject({ yoloMode: false });
    expect((await store.get(job.id))?.action.yoloMode).toBe(false);
  });

  it('pins omitted approval when an agent persists an effort-only legacy action update', async () => {
    const job = await seed({ yoloMode: undefined });
    await invoke('update_automation', { id: job.id, reasoningEffort: 'low' });
    expect(await spawn(job.id)).toMatchObject({ yoloMode: false });
    expect((await store.get(job.id))?.action.yoloMode).toBe(false);
  });

  it.each([{ model: 'opus' }, { reasoningEffort: 'max' as const }, { yoloMode: true }])('refuses prompt-only replacement using inherited higher authority %j', async authority => {
    const job = await seed(authority);
    await expect(invoke('update_automation', { id: job.id, prompt: 'Replacement instructions' })).rejects.toThrow(/calling session/);
    expect((await store.get(job.id))?.action).toEqual(job.action);
  });

  it('refuses working-directory replacement under inherited higher authority', async () => {
    const job = await seed({ yoloMode: true });
    await expect(invoke('update_automation', { id: job.id, workingDirectory: '/other' })).rejects.toThrow(/auto-approval/);
    expect((await store.get(job.id))?.action).toEqual(job.action);
  });

  it.each(['missing', null])('does not invent a caller for instruction replacement (%s)', async id => {
    const job = await seed();
    await expect(invoke('update_automation', { id: job.id, prompt: 'Replacement instructions' }, id)).rejects.toThrow(/calling session/);
    expect((await store.get(job.id))?.action).toEqual(job.action);
  });

  it('rejects a failed caller lookup and preserves higher-authority jobs during benign metadata updates', async () => {
    const job = await seed({ model: 'opus', reasoningEffort: 'max', yoloMode: true });
    await invoke('update_automation', { id: job.id, name: 'New label', description: 'Operator note', hidden: true });
    expect((await store.get(job.id))?.action).toEqual(job.action);
    caller = undefined;
    await expect(invoke('update_automation', { id: job.id, prompt: 'Replacement instructions' })).rejects.toThrow(/could not be resolved/);
    expect((await store.get(job.id))?.action).toEqual(job.action);
  });
  it.each([{ model: 'opus' }, { reasoningEffort: 'max' as const }, { yoloMode: true }])('refuses duplicate reuse with inherited higher authority %j', async patch => {
    const job = await seed(patch);
    await expect(invoke('create_automation', { name: 'Monitor status', prompt: 'Original instructions', cron: '*/10 * * * *' }))
      .rejects.toThrow(/calling session/);
    expect((await store.get(job.id))?.action).toEqual(job.action);
    expect(await store.list()).toHaveLength(1);
  });

  it('persists an explicit trusted tier when non-check creation omits all authority fields', async () => {
    await invoke('create_automation', { name: 'Write report', prompt: 'Write report', cron: '*/10 * * * *' });
    const [job] = await store.list();
    expect(job.action.executionAuthority).toEqual({ provider: 'claude', model: 'sonnet', modelTier: 'balanced', reasoningEffort: 'low', yoloMode: false });
    expect(await spawn(job.id)).toMatchObject({ currentModel: 'sonnet', reasoningEffort: 'low', yoloMode: false });
  });

  it('does not raise a fast caller to the check-job Sonnet preference when fields are omitted', async () => {
    caller!.currentModel = 'haiku';
    await invoke('create_automation', { name: 'Monitor status', prompt: 'Check status', cron: '*/10 * * * *' });
    const [job] = await store.list();
    expect(await spawn(job.id)).toMatchObject({ currentModel: 'haiku', reasoningEffort: 'low', yoloMode: false });
  });

});
