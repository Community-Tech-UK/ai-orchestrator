import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileAttachment } from '../../../../shared/types/instance.types';
import { DraftService } from '../../core/services/draft.service';
import { ChatIpcService } from '../../core/services/ipc/chat-ipc.service';
import { ChatStore } from '../../core/state/chat.store';
import { ChatDetailComponent } from './chat-detail.component';

describe('ChatDetailComponent send', () => {
  const photo = new File(['jpeg'], 'photo.jpg', { type: 'image/jpeg' });
  const attached: FileAttachment = { name: 'photo.jpg', type: 'image/jpeg', size: 4, data: 'data:image/jpeg;base64,anBlZw==' };
  const detail = (id: string) => ({ chat: { id, archivedAt: null }, conversation: { messages: [] }, currentInstance: null });
  const ipc = {
    list: vi.fn(async () => ({ success: true, data: [] })),
    get: vi.fn(async (id: string) => ({ success: true, data: detail(id) })),
    getUiState: vi.fn(async () => ({ success: true, data: { selectedChatId: null, openChatIds: [], updatedAt: 0 } })),
    setUiState: vi.fn(async () => ({ success: true })),
    onChatEvent: vi.fn(() => () => undefined),
    sendMessage: vi.fn(),
  };
  let store: ChatStore;
  let drafts: DraftService;
  let page: ChatDetailComponent;
  let finishReading: (attachments: FileAttachment[]) => void;
  let failReading: (error: Error) => void;

  beforeEach(async () => {
    vi.clearAllMocks();
    ipc.sendMessage.mockImplementation(async (id: string) => ({ success: true, data: detail(id) }));
    TestBed.configureTestingModule({ providers: [ChatStore, DraftService, { provide: ChatIpcService, useValue: ipc }] });
    store = TestBed.inject(ChatStore);
    drafts = TestBed.inject(DraftService);
    await store.select('chat-1');
    page = Object.assign(Object.create(ChatDetailComponent.prototype) as object, {
      chat: () => store.selectedDetail()?.chat ?? null,
      chatDraftKey: () => `chat:${store.selectedChatId()}`,
      draftService: drafts,
      chatStore: store,
      fileAttachment: { prependPendingFolders: (message: string) => message },
      instanceListStore: { fileToAttachments: () => new Promise<FileAttachment[]>((resolve, reject) => { finishReading = resolve; failReading = reject; }) },
    }) as unknown as ChatDetailComponent;
    drafts.addPendingFiles('chat:chat-1', [photo]);
    drafts.addPendingFolder('chat:chat-1', '/sent');
  });

  afterEach(() => TestBed.resetTestingModule());

  it('sends to the chat it was written in when another is opened while its file is read', async () => {
    const sending = page.onSendMessage('Look at this');
    await store.select('chat-2');
    finishReading([attached]);
    await sending;

    expect(ipc.sendMessage).toHaveBeenCalledExactlyOnceWith('chat-1', 'Look at this', [attached]);
    expect(drafts.getPendingFiles('chat:chat-1')).toEqual([]);
    expect(drafts.getPendingFolders('chat:chat-1')).toEqual([]);
  });

  it('holds the message box from the start, so a second message cannot overtake it', async () => {
    const sending = page.onSendMessage('Look at this');
    expect(store.sending()).toBe(true);
    finishReading([attached]);
    await sending;
    expect(store.sending()).toBe(false);
  });

  it('keeps files and folders added after Send', async () => {
    const next = new File(['png'], 'next.png', { type: 'image/png' });
    const sending = page.onSendMessage('Look at this');
    drafts.addPendingFiles('chat:chat-1', [next]);
    drafts.addPendingFolder('chat:chat-1', '/next');
    finishReading([attached]);
    await sending;

    expect(drafts.getPendingFiles('chat:chat-1')).toEqual([next]);
    expect(drafts.getPendingFolders('chat:chat-1')).toEqual(['/next']);
  });

  it('keeps everything attached and says why when a file cannot be read', async () => {
    const sending = page.onSendMessage('Look at this');
    failReading(new Error('Image is too large'));
    await sending;

    expect(ipc.sendMessage).not.toHaveBeenCalled();
    expect(store.error()).toBe('Image is too large');
    expect(store.sending()).toBe(false);
    expect(drafts.getPendingFiles('chat:chat-1')).toEqual([photo]);
  });

  it('keeps everything attached when the same send error comes back twice', async () => {
    ipc.sendMessage.mockResolvedValue({ success: false, error: { message: 'provider offline' } });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const sending = page.onSendMessage('Look at this');
      finishReading([attached]);
      await sending;
    }

    expect(store.error()).toBe('provider offline');
    expect(drafts.getPendingFiles('chat:chat-1')).toEqual([photo]);
    expect(drafts.getPendingFolders('chat:chat-1')).toEqual(['/sent']);
  });
});
