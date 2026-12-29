import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InstanceStore } from '../../core/state/instance.store';
import { RemoteNodeStore } from '../../core/state/remote-node.store';
import { SettingsStore } from '../../core/state/settings.store';
import { OrchestrationIpcService, RecentDirectoriesIpcService, VcsIpcService } from '../../core/services/ipc';
import { WorkspaceIpcService } from '../../core/services/ipc/workspace-ipc.service';
import { NewSessionDraftService } from '../../core/services/new-session-draft.service';
import { ProviderStateService } from '../../core/services/provider-state.service';
import { ScratchDirectoryService } from '../../core/services/scratch-directory.service';
import { FileAttachmentService } from './file-attachment.service';
import { NOT_SENT_AFTER_MOVING } from './input-panel-new-session-submit';
import { WelcomeCoordinatorService } from './welcome-coordinator.service';

const WORK = 'C:\\Users\\dev\\Documents\\Work';

/** Runs the coordinator against the real draft service, which stores folders with forward slashes. */
describe('WelcomeCoordinatorService with real drafts', () => {
  let service: WelcomeCoordinatorService;
  let drafts: NewSessionDraftService;
  const node = { platform: 'win32', roots: [WORK] };
  const createWithMessage = vi.fn(), createBlank = vi.fn(), addDirectory = vi.fn();

  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    node.platform = 'win32'; node.roots = [WORK];
    createWithMessage.mockResolvedValue({ ok: true, instanceId: 'inst-new' });
    createBlank.mockResolvedValue('inst-new');
    addDirectory.mockResolvedValue(undefined);
    TestBed.configureTestingModule({ providers: [
      { provide: InstanceStore, useValue: { createInstanceWithMessageResult: createWithMessage, createInstanceAndReturnId: createBlank, setError: vi.fn() } },
      { provide: RemoteNodeStore, useValue: { nodeById: () => ({ id: 'node-1', status: 'connected', connected: true, platform: node.platform,
        capabilities: { workingDirectories: node.roots } }) } },
      { provide: SettingsStore, useValue: { get: () => undefined } },
      { provide: RecentDirectoriesIpcService, useValue: { addDirectory } },
      { provide: VcsIpcService, useValue: {} },
      { provide: OrchestrationIpcService, useValue: {} },
      { provide: WorkspaceIpcService, useValue: { hintActive: vi.fn().mockResolvedValue(true) } },
      { provide: ScratchDirectoryService, useValue: { init: vi.fn().mockResolvedValue(undefined), isScratch: () => false } },
      { provide: ProviderStateService, useValue: { getProviderForCreation: () => 'claude', getModelForCreation: () => undefined,
        getLaunchModeForProvider: () => 'orchestrated', getLastModelForProvider: () => undefined } },
      { provide: FileAttachmentService, useValue: { prependPendingFolders: (text: string, folders: string[]) => [...folders, text].join('|') } },
    ] });
    drafts = TestBed.inject(NewSessionDraftService);
    service = TestBed.inject(WelcomeCoordinatorService);
  });

  describe('the folder on another computer', () => {
    const launchedFolder = async (folder: string) => {
      drafts.open(folder, 'node-1');
      TestBed.tick();
      await service.submitWelcomeMessage('Go', vi.fn());
      expect(addDirectory).toHaveBeenCalledWith(createWithMessage.mock.calls[0][0].workingDirectory, { nodeId: 'node-1' });
      return createWithMessage.mock.calls[0][0].workingDirectory as string;
    };

    it.each([
      ['a folder inside the shared one', `${WORK}\\app\\web`, `${WORK}\\app\\web`],
      ['the shared folder itself', WORK, WORK],
      ['a folder on a shared whole drive', 'D:\\app', 'D:\\app', 'D:\\'],
      ['another letter case, which Windows ignores', 'c:\\users\\dev\\documents\\work\\app', 'c:\\users\\dev\\documents\\work\\app'],
    ])('starts in the chosen Windows folder, written the Windows way: %s', async (_name, chosen, expected, root = WORK) => {
      node.roots = [root];
      expect(await launchedFolder(chosen)).toBe(expected);
    });

    it('does not take a folder that only starts with the same letters as shared', async () => {
      expect(await launchedFolder(`${WORK}-old\\app`)).toBe(WORK);
    });

    it.each([
      ['leaves a folder as it is', '/Users/dev/work/app', '/Users/dev/work/app'],
      ['keeps letter case apart', '/Users/dev/Work/app', '/Users/dev/work'],
    ])('on a Mac or Linux computer %s', async (_name, chosen, expected) => {
      node.platform = 'darwin'; node.roots = ['/Users/dev/work'];
      expect(await launchedFolder(chosen)).toBe(expected);
    });
  });

  describe('moving to another project before the first session is confirmed', () => {
    const file = new File(['x'], 'b.txt');
    const moveToB = () => {
      drafts.open('/work/b', 'node-b');
      drafts.setPrompt('Half a thought');
      drafts.addPendingFolder('/work/b/docs');
      drafts.addPendingFiles([file]);
      TestBed.tick();
    };
    const expectBUntouched = () => {
      expect(drafts.workingDirectory()).toBe('/work/b');
      expect(drafts.prompt()).toBe('Half a thought');
      expect(drafts.pendingFolders()).toEqual(['/work/b/docs']);
      expect(drafts.pendingFiles()).toEqual([file]);
      expect(drafts.nodeId()).toBe('node-b');
      expect(service.welcomeSelectedNodeId()).toBe('node-b');
    };

    it('clears the message that was sent and nothing in the other project', async () => {
      drafts.open('/work/a', null);
      drafts.setPrompt('First message');
      drafts.setSignalFenceOff(true);
      createWithMessage.mockImplementation(async () => { moveToB(); return { ok: true, instanceId: 'inst-new' }; });

      await service.submitWelcomeMessage('First message', vi.fn());

      expectBUntouched();
      drafts.open('/work/a');
      expect(drafts.prompt()).toBe('');
      expect(drafts.signalFenceOff()).toBe(false);
    });

    it('sends nothing when the other project was opened before the message was ready', async () => {
      drafts.open('/work/a', null);
      drafts.setPrompt('First message');
      const draftKey = drafts.activeKey();
      moveToB();

      const result = await service.submitWelcomeMessage('First message', vi.fn(), 'sub-1', { draftKey, files: [], pendingFolders: [] });

      expect(result).toEqual({ ok: false, error: NOT_SENT_AFTER_MOVING });
      expect(createWithMessage).not.toHaveBeenCalled();
      expectBUntouched();
      drafts.open('/work/a');
      expect(drafts.prompt()).toBe('First message');
    });

    it('takes the message out of the project a folderless draft moved into', async () => {
      drafts.open(null, 'node-1');
      drafts.setPrompt('First message');
      drafts.addPendingFiles([file]);
      createWithMessage.mockImplementation(async () => { drafts.setWorkingDirectory('/work/b'); return { ok: true, instanceId: 'inst-new' }; });
      node.platform = 'darwin';

      await service.submitWelcomeMessage('First message', vi.fn());

      expect(drafts.workingDirectory()).toBe('/work/b');
      expect(drafts.prompt()).toBe('');
      expect(drafts.pendingFiles()).toEqual([]);
      expect(drafts.nodeId()).toBeNull();
    });

    it('keeps what was written in the same project since the message was sent', async () => {
      drafts.open('/work/a', 'node-1');
      drafts.setPrompt('First message');
      createWithMessage.mockImplementation(async () => { drafts.setPrompt('First message, and more'); return { ok: true, instanceId: 'inst-new' }; });

      await service.submitWelcomeMessage('First message', vi.fn());

      expect(drafts.prompt()).toBe('First message, and more');
      expect(drafts.nodeId()).toBe('node-1');
    });

    it('keeps a file added since the message was sent', async () => {
      const added = new File(['added later'], 'later.txt');
      drafts.open('/work/a', null);
      drafts.setPrompt('First message');
      drafts.addPendingFiles([file]);
      createWithMessage.mockImplementation(async () => { drafts.addPendingFiles([added]); return { ok: true, instanceId: 'inst-new' }; });

      await service.submitWelcomeMessage('First message', vi.fn());

      expect(drafts.prompt()).toBe('');
      expect(drafts.pendingFiles()).toEqual([added]);
    });

    it('starts a loop with the folders attached to its own message', async () => {
      drafts.open('/work/a', null);
      drafts.addPendingFolder('/work/a/plans');
      createBlank.mockImplementation(async () => { moveToB(); return 'inst-new'; });
      const startLoop = vi.fn().mockResolvedValue({ ok: true });

      await service.onWelcomeStartSessionWithLoop('Do it', { initialPrompt: 'Do it', workspaceCwd: '/work/a' }, vi.fn(), startLoop);

      expect(startLoop.mock.calls[0][1].initialPrompt).toBe('/work/a/plans|Do it');
      expectBUntouched();
    });

    it('leaves the other project\'s computer chosen when the first session could not start', async () => {
      drafts.open('/work/a', null);
      createBlank.mockImplementation(async () => { moveToB(); return null; });

      await service.onWelcomeStartSessionWithLoop('Do it', { initialPrompt: 'Do it', workspaceCwd: '/work/a' }, vi.fn(), vi.fn());

      expectBUntouched();
    });
  });
});
