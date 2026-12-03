/** A job tied to one account cannot be created, edited or deleted from the Automations page (spare-usage plan, Step 3). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';
import { AutomationCreatePayloadSchema, AutomationUpdatePayloadSchema } from '@contracts/schemas/automation';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import type { Automation } from '../../../shared/types/automation.types';
import type { SqliteDriver } from '../../db/sqlite-driver';
import { createMigrationsTable, createTables, runMigrations } from '../../persistence/rlm/rlm-schema';
import { AutomationStore } from '../../automations/automation-store';
import type { AutomationAttachmentService } from '../../automations/automation-attachment-service';
import { TIED_JOB_EDIT_REFUSAL } from '../../automations/automation-account-tied';

type Handler = (event: unknown, payload: unknown) => Promise<IpcResponse>;
const mocks = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  store: null as AutomationStore | null,
  schedule: vi.fn(), deactivate: vi.fn(), emitChanged: vi.fn(), handlePastOneTime: vi.fn(), create: vi.fn(), untrack: vi.fn(),
}));
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: Handler) => mocks.handlers.set(channel, handler) } }));
vi.mock('../../automations', async () => ({
  computeNextFireAt: (await import('../../automations/automation-schedule')).computeNextFireAt,
  getAutomationStore: () => mocks.store,
  getAutomationRunner: () => ({ untrackInstances: mocks.untrack }),
  getAutomationScheduler: () => ({ schedule: mocks.schedule, deactivate: mocks.deactivate }),
}));
vi.mock('../../automations/automation-events', () => ({ getAutomationEvents: () => ({ emitChanged: mocks.emitChanged }) }));
vi.mock('../../automations/automation-create-service', () => ({
  createAutomationWithScheduling: mocks.create, handlePastOneTimeAutomation: mocks.handlePastOneTime,
}));
vi.mock('../../security/task-preflight-service', () => ({ getTaskPreflightService: vi.fn() }));
vi.mock('../../automations/automation-templates', () => ({ listAutomationTemplates: vi.fn() }));

import { registerAutomationHandlers } from './automation-handlers';
import { useSqliteTemplate } from '../../db/sqlite-template.test-helpers';

describe('jobs tied to one account, through the Automations page', () => {
  const rlmTemplate = useSqliteTemplate((db) => {
    db.pragma('foreign_keys = ON');
    createTables(db);
    createMigrationsTable(db);
    runMigrations(db);
  });
  const now = 1_700_000_000_000;
  let db: SqliteDriver;
  let store: AutomationStore;
  let ordinary: Automation;
  let tied: Automation;

  beforeEach(async () => {
    vi.useFakeTimers(); vi.setSystemTime(now); vi.clearAllMocks(); mocks.handlers.clear();
    db = rlmTemplate.open(); db.pragma('foreign_keys = ON');
    store = new AutomationStore(db, { prepare: async () => [], replacePrepared: () => undefined,
      listForAutomation: async () => [] } as unknown as AutomationAttachmentService);
    mocks.store = store;
    mocks.create.mockResolvedValue(null);
    ordinary = await store.create({ name: 'Ordinary', schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
      action: { prompt: 'Check status', workingDirectory: '/repo' } }, now + 3_600_000, now);
    tied = await store.create({ name: 'Spare job', schedule: { type: 'oneTime', runAt: now + 365 * 86_400_000, timezone: 'UTC' }, missedRunPolicy: 'skip',
      action: { prompt: 'Research this', workingDirectory: '/repo', provider: 'claude', accountProfileId: 'acct-1' } }, null, now);
    registerAutomationHandlers();
  });
  afterEach(() => { db.close(); mocks.store = null; vi.useRealTimers(); });

  async function call(channel: string, payload: unknown): Promise<IpcResponse> {
    const handler = mocks.handlers.get(channel);
    if (!handler) throw new Error(`${channel} handler not registered`);
    return handler(undefined, payload);
  }

  it('does not accept the field when an automation is created: the stored action never carries it', async () => {
    await call(IPC_CHANNELS.AUTOMATION_CREATE, { name: 'Sneaky', schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
      action: { prompt: 'Do it', workingDirectory: '/repo', accountProfileId: 'acct-1' } });
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(mocks.create.mock.calls[0][0].action).not.toHaveProperty('accountProfileId');
  });

  it('does not accept the field in the create or update payload schemas either', () => {
    const created = AutomationCreatePayloadSchema.parse({ name: 'Sneaky', schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
      action: { prompt: 'Do it', workingDirectory: '/repo', accountProfileId: 'acct-1' } });
    expect(created.action).not.toHaveProperty('accountProfileId');
    const updated = AutomationUpdatePayloadSchema.parse({ id: 'x', updates: { action: { prompt: 'Do it', workingDirectory: '/repo', accountProfileId: 'acct-1' } } });
    expect(updated.updates.action).not.toHaveProperty('accountProfileId');
  });

  it('does not let an update add the field to an ordinary automation', async () => {
    const response = await call(IPC_CHANNELS.AUTOMATION_UPDATE, { id: ordinary.id,
      updates: { action: { prompt: 'Check status', workingDirectory: '/repo', accountProfileId: 'acct-1' } } });
    expect(response.success).toBe(true);
    expect((await store.get(ordinary.id))?.action).not.toHaveProperty('accountProfileId');
  });

  it('refuses to update a tied automation, in words that say where to stop it, and changes nothing', async () => {
    const response = await call(IPC_CHANNELS.AUTOMATION_UPDATE, { id: tied.id, updates: { name: 'Renamed', enabled: false } });
    expect(response).toMatchObject({ success: false, error: { code: 'AUTOMATION_UPDATE_FAILED', message: TIED_JOB_EDIT_REFUSAL } });
    expect(TIED_JOB_EDIT_REFUSAL).toBe('This job is run by Harness. Stop it from the Spare time list on the Plan Queue page.');
    expect(await store.get(tied.id)).toMatchObject({ name: 'Spare job', enabled: true });
    expect(mocks.schedule).not.toHaveBeenCalled();
  });

  it('refuses to delete a tied automation, and still deletes an ordinary one', async () => {
    const refused = await call(IPC_CHANNELS.AUTOMATION_DELETE, { id: tied.id });
    expect(refused).toMatchObject({ success: false, error: { code: 'AUTOMATION_DELETE_FAILED', message: TIED_JOB_EDIT_REFUSAL } });
    expect(await store.get(tied.id)).not.toBeNull();
    expect(mocks.deactivate).not.toHaveBeenCalled();
    const allowed = await call(IPC_CHANNELS.AUTOMATION_DELETE, { id: ordinary.id });
    expect(allowed).toMatchObject({ success: true });
    expect(await store.get(ordinary.id)).toBeNull();
  });
});
