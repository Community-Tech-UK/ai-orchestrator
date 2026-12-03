import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationRun, CreateAutomationInput } from '../../shared/types/automation.types';
import type { SpareUsageDependencies } from './spare-usage-service-types';

const hoisted = vi.hoisted(() => ({
  userData: '',
  order: [] as string[],
  services: [] as Array<{ deps: SpareUsageDependencies; start: ReturnType<typeof vi.fn>; shutdown: ReturnType<typeof vi.fn> }>,
  startError: null as Error | null,
  admission: { allowed: true } as { allowed: boolean; detail?: string },
}));

vi.mock('electron', () => ({ app: { getPath: () => hoisted.userData } }));
vi.mock('../automations', () => ({
  getAutomationStore: () => ({
    create: async (input: unknown, next: unknown) => { hoisted.order.push(`create:${JSON.stringify(next)}`); return { id: 'auto-1', input }; },
    delete: async () => { hoisted.order.push('store.delete'); return { runningInstanceIds: ['inst-1'] }; },
  }),
  getAutomationRunner: () => ({ untrackInstances: (ids: string[]) => { hoisted.order.push(`untrack:${ids.join(',')}`); } }),
  getAutomationScheduler: () => ({ deactivate: (id: string) => { hoisted.order.push(`deactivate:${id}`); } }),
}));
vi.mock('../automations/automation-events', () => ({
  getAutomationEvents: () => ({
    emitChanged: (event: { type: string }) => { hoisted.order.push(`announce:${event.type}`); },
    emitRunChanged: () => undefined,
    on: () => undefined,
    off: () => undefined,
  }),
}));
vi.mock('../core/config/settings-manager', () => ({ getSettingsManager: () => ({ get: () => false, getAll: () => ({}) }) }));
vi.mock('../core/system/provider-quota-service', () => ({ getProviderQuotaService: () => ({ getSnapshot: () => null, refresh: async () => null, on: () => undefined, off: () => undefined }) }));
vi.mock('../instance/lifecycle/initial-prompt-dispatch', () => ({ hasConfiguredInitialPrompt: (session: { first?: boolean }) => session.first }));
vi.mock('../observation/active-loop-chat', () => ({ isActiveLoopChat: () => false }));
vi.mock('../plan-queue/linear/linear-folder-links-singleton', () => ({ getLinearFolderLinkService: () => ({ readAll: async () => [] }) }));
vi.mock('../providers/account-pool/provider-account-store', () => ({ getProviderAccountStore: () => ({ listProfiles: () => [] }) }));
vi.mock('../work-admission/work-admission', () => ({ getWorkAdmission: () => ({ check: () => hoisted.admission }) }));
vi.mock('./spare-time-confirm-singleton', () => ({ getSpareTimeConfirmService: () => ({}) }));
vi.mock('./spare-time-ticket-store-singleton', () => ({ getSpareTimeTicketStore: () => null }));
vi.mock('./spare-usage-service', () => ({
  SpareUsageService: class {
    start = vi.fn(async () => { if (hoisted.startError) throw hoisted.startError; });
    shutdown = vi.fn();
    private listeners = new Map<string, () => void>();
    on = vi.fn((event: string, listener: () => void) => { this.listeners.set(event, listener); });
    emit(event: string) { this.listeners.get(event)?.(); }
    constructor(public deps: unknown) { hoisted.services.push(this as never); }
  },
}));

import { _resetSpareTimeChangesForTesting, onSpareTimeChanged } from './spare-time-changes';
import {
  _resetSpareUsageServiceForTesting,
  getSpareUsageService,
  startSpareUsageService,
  stopSpareUsageService,
} from './spare-usage-service-singleton';

const instanceManager = {
  getInstance: (id: string) => (id === 'with-prompt' ? { first: true } : { first: false }),
  getAllInstances: () => [],
  terminateInstance: vi.fn(async () => undefined),
  on: vi.fn(),
  off: vi.fn(),
} as never;

beforeEach(async () => {
  hoisted.userData = await mkdtemp(path.join(os.tmpdir(), 'spare-usage-singleton-'));
  hoisted.order.length = 0;
  hoisted.services.length = 0;
  hoisted.startError = null;
  hoisted.admission = { allowed: true };
});
afterEach(async () => {
  _resetSpareUsageServiceForTesting();
  await rm(hoisted.userData, { recursive: true, force: true });
});

describe('starting and stopping with the app', () => {
  it('starts one service and stops it at quit', async () => {
    expect(getSpareUsageService()).toBeNull();
    await startSpareUsageService(instanceManager);
    expect(hoisted.services).toHaveLength(1);
    expect(hoisted.services[0].start).toHaveBeenCalledOnce();
    expect(getSpareUsageService()).toBe(hoisted.services[0]);
    stopSpareUsageService();
    expect(hoisted.services[0].shutdown).toHaveBeenCalledOnce();
  });

  it('stops the earlier service when it is started again', async () => {
    await startSpareUsageService(instanceManager);
    await startSpareUsageService(instanceManager);
    expect(hoisted.services[0].shutdown).toHaveBeenCalledOnce();
    expect(getSpareUsageService()).toBe(hoisted.services[1]);
  });

  it('passes the service\'s changed announcements on to the Spare time page', async () => {
    const heard = vi.fn();
    onSpareTimeChanged(heard);
    await startSpareUsageService(instanceManager);
    (hoisted.services[0] as unknown as { emit(event: string): void }).emit('changed');
    expect(heard).toHaveBeenCalledOnce();
    _resetSpareTimeChangesForTesting();
  });

  it('handles its own errors, so a failure never stops Harness opening', async () => {
    hoisted.startError = new Error('database is locked');
    await expect(startSpareUsageService(instanceManager)).resolves.toBeUndefined();
  });

  it('stopping with nothing started does nothing', () => {
    expect(() => stopSpareUsageService()).not.toThrow();
  });

  it('is stopped at both places the Plan Queue is stopped at quit, and started right after it in the late start-up list', () => {
    const index = readFileSync(path.join(__dirname, '..', 'index.ts'), 'utf-8');
    const planQueueStops = index.match(/getPlanQueueCoordinator\(\)\.shutdown\(\); \} catch \{[^}]*\}\n\s*try \{ stopSpareUsageService\(\)/g) ?? [];
    expect(index.match(/getPlanQueueCoordinator\(\)\.shutdown\(\)/g)).toHaveLength(2);
    expect(planQueueStops).toHaveLength(2);

    const late = readFileSync(path.join(__dirname, '..', 'app', 'late-runtime-initialization-steps.ts'), 'utf-8');
    const names = [...late.matchAll(/name: '([^']+)'/g)].map((match) => match[1]);
    expect(names.indexOf('Spare usage service')).toBe(names.indexOf('Plan queue coordinator') + 1);
    expect(late).toContain("{ name: 'Spare usage service', fn: () => startSpareUsageService(instanceManager) },");
  });
});

describe('the real wiring', () => {
  const runWith = (outputFullRef: string | null): AutomationRun => ({ outputFullRef } as AutomationRun);

  async function deps(): Promise<SpareUsageDependencies> {
    await startSpareUsageService(instanceManager);
    return hoisted.services[0].deps;
  }

  it('creates the job\'s automation with no next fire time and announces it as the page\'s create does', async () => {
    const wired = await deps();
    const automation = await wired.automations.create({ name: 'job' } as CreateAutomationInput);
    expect(automation.id).toBe('auto-1');
    expect(hoisted.order).toEqual(['create:null', 'announce:created']);
  });

  it('deletes an automation with the page\'s own four steps, in order', async () => {
    const wired = await deps();
    await wired.automations.remove('auto-1');
    expect(hoisted.order).toEqual(['store.delete', 'untrack:inst-1', 'deactivate:auto-1', 'announce:deleted']);
  });

  it('checks the same two gates the runner applies, and gives the reason when one is closed', async () => {
    const wired = await deps();
    expect(wired.admission()).toEqual({ allowed: true });
    hoisted.admission = { allowed: false, detail: 'Waiting for running work to finish at the current workload.' };
    expect(wired.admission()).toEqual({ allowed: false, reason: 'Waiting for running work to finish at the current workload.' });
  });

  it('reads a run\'s final answer only from the runner\'s own output folder', async () => {
    const wired = await deps();
    const folder = path.join(hoisted.userData, 'automation-run-output');
    await mkdir(folder, { recursive: true });
    const inside = path.join(folder, 'run-1.json');
    const outside = path.join(hoisted.userData, 'elsewhere.json');
    await writeFile(inside, JSON.stringify({ lastAssistantOutput: 'The answer.' }));
    await writeFile(outside, JSON.stringify({ lastAssistantOutput: 'Not this.' }));
    const empty = path.join(folder, 'run-2.json');
    await writeFile(empty, JSON.stringify({ lastAssistantOutput: '  ' }));
    await writeFile(path.join(folder, 'run-3.json'), 'not json');

    await expect(wired.readAnswer(runWith(inside))).resolves.toBe('The answer.');
    await expect(wired.readAnswer(runWith(outside))).resolves.toBeNull();
    await expect(wired.readAnswer(runWith(path.join(folder, '..', 'elsewhere.json')))).resolves.toBeNull();
    await expect(wired.readAnswer(runWith(empty))).resolves.toBeNull();
    await expect(wired.readAnswer(runWith(path.join(folder, 'run-3.json')))).resolves.toBeNull();
    await expect(wired.readAnswer(runWith(path.join(folder, 'missing.json')))).resolves.toBeNull();
    await expect(wired.readAnswer(runWith(null))).resolves.toBeNull();
  });

  it('says a session has a first message only when it was created with one', async () => {
    const wired = await deps();
    expect(wired.instances.hasFirstMessage('with-prompt')).toBe(true);
    expect(wired.instances.hasFirstMessage('plain')).toBe(false);
  });
});
