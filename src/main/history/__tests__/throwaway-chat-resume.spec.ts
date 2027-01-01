import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Instance, InstanceCreateConfig, OutputMessage } from '../../../shared/types/instance.types';
import { getHiddenAutomationSessionIds } from '../../../shared/utils/hidden-automation-sessions';
import type { InstanceManager } from '../../instance/instance-manager';
import { SessionRevivalService } from '../../session/session-revival-service';
import { HistoryManager } from '../history-manager';
import { HistoryRestoreCoordinator } from '../history-restore-coordinator';

let profile: string;
vi.mock('electron', () => ({ app: { getPath: () => profile } }));
vi.mock('../../core/config/settings-manager', () => ({
  getSettingsManager: () => ({ getAll: () => ({ sessionHandoffStateEnabled: false }) }),
}));

let history: HistoryManager;
beforeEach(async () => {
  profile = mkdtempSync(join(tmpdir(), 'history-resume-'));
  history = new HistoryManager();
  await history.startupTasks;
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(profile, { recursive: true, force: true });
});

const opener: OutputMessage = {
  id: 'opening', type: 'system', timestamp: 1, content: 'Check the change',
  metadata: { internalInput: { actor: 'harness', source: 'project-session-agent' } },
};
async function archiveChat(overrides: Partial<Instance> = {}) {
  await history.archiveInstance({
    id: 'original', historyThreadId: 'thread', sessionId: 'native', provider: 'claude',
    workingDirectory: '/private/tmp/aio-review-check/nine', createdAt: 1, displayName: 'Review check',
    status: 'idle', metadata: { automationHidden: true },
    outputBuffer: [opener, { id: 'answer', type: 'assistant', timestamp: 2, content: 'Checked' }],
    ...overrides,
  } as Instance);
  return history.getEntries()[0];
}

async function reopen(reason: 'global-pause-resume' | 'history-restore' = 'global-pause-resume') {
  let restored: Instance | undefined;
  const manager = {
    getInstance: () => restored,
    createInstance: async (config: InstanceCreateConfig) => {
      restored = { ...config, id: 'new', status: 'idle', outputBuffer: config.initialOutputBuffer,
        contextUsage: { used: 1 } } as Instance;
      return restored;
    },
    queueContinuityPreamble: vi.fn(),
  } as unknown as InstanceManager;
  const historyRestore = new HistoryRestoreCoordinator({ history: () => history, postSpawnTimeoutMs: 0 });
  const service = new SessionRevivalService(manager, { history, historyRestore });
  const result = await service.revive({ historyEntryId: 'thread', reviveIfArchived: true, reason });
  expect(result.status).toBe('revived');
  return { instance: restored!, mode: result.restoreMode };
}

it.each(['native-resume', 'replay-fallback'])('keeps an agent check hidden on restart via %s', async mode => {
  const entry = await archiveChat();
  expect(entry.archivedAt).toBeTruthy();
  expect((await history.loadConversation(entry.id))?.entry.throwawayChat).toBe(true);
  if (mode === 'replay-fallback') await history.markNativeResumeFailed(entry.id);
  const restored = await reopen();
  expect(restored.mode).toBe(mode);
  const { instance } = restored;
  expect(getHiddenAutomationSessionIds([instance], false, null)).toEqual(new Set(['new']));
  expect(getHiddenAutomationSessionIds([instance], true, null)).toEqual(new Set());
  expect(getHiddenAutomationSessionIds([{ ...instance, status: 'waiting_for_permission' }], false, null)).toEqual(new Set());
  expect((await archiveChat(instance)).archivedAt).toBeTruthy();
});

it('keeps an explicit History reopen visible', async () => {
  await archiveChat();
  expect((await reopen('history-restore')).instance.metadata?.['automationHidden']).toBeUndefined();
});

it.each(['waiting_for_input', 'waiting_for_permission'] as const)(
  'keeps a check closed while %s visible on resume even after a manual archive', async status => {
    const entry = await archiveChat({ status });
    expect(entry.archivedAt).toBeUndefined();
    expect(await history.archiveEntry(entry.id)).toBe(true);
    expect((await history.loadConversation(entry.id))?.entry.archivedAt).toBeTruthy();
    expect((await reopen()).instance.metadata?.['automationHidden']).toBeUndefined();
  },
);

it.each([
  { status: 'waiting_for_input' as const },
  { status: 'error' as const },
  { metadata: { automationHidden: true, automationRevealed: true } },
  { metadata: { automationHidden: true, automationId: 'job' } },
  { metadata: undefined },
])('leaves a listed session visible after restart (%j)', async overrides => {
  expect((await archiveChat(overrides)).archivedAt).toBeUndefined();
  expect((await reopen()).instance.metadata?.['automationHidden']).toBeUndefined();
});

it.each([
  { kind: 'agent', delay: 0, hidden: true },
  { kind: 'agent', delay: 1, hidden: true },
  { kind: 'person', delay: 0, hidden: false },
  { kind: 'taken over', delay: 0, hidden: false },
  { kind: 'ordinary folder', delay: 0, hidden: false },
  { kind: 'manually archived', delay: 1000, hidden: false },
])(
  'recognises only older checks automatically archived at close ($kind, $delay ms)', async ({ kind, delay, hidden }) => {
    const entry = await archiveChat();
    const data = (await history.loadConversation(entry.id))!;
    delete data.entry.throwawayChat;
    data.entry.archivedAt = data.entry.endedAt + delay;
    if (kind === 'ordinary folder') data.entry.workingDirectory = '/projects/reviews';
    if (kind === 'person') data.messages.shift();
    if (kind === 'taken over') data.messages.push({ id: 'user', type: 'user', timestamp: 3, content: 'Continue' });
    vi.spyOn(history, 'loadConversation').mockResolvedValue(data);
    expect((await reopen()).instance.metadata?.['automationHidden']).toBe(hidden ? true : undefined);
  },
);
