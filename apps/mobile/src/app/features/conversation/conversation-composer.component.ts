import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { assertAttachmentsFit, AttachmentService, type AttachmentSource } from '../../core/attachment.service';
import { connectionHeadline } from '../../core/connection-status';
import { ConversationDraftRecoveryService, joinDraftText } from '../../core/conversation-draft-recovery.service';
import { DraftStore } from '../../core/draft-store';
import { GatewayClient } from '../../core/gateway-client.service';
import { HapticsService } from '../../core/haptics.service';
import { HostStore } from '../../core/host-store';
import type { MobileAttachmentDto, MobileQueuedMessageDto } from '../../core/models';
import { hasAcceptedInput, UnconfirmedInputError } from '../../core/mobile-optimistic-echo';
import { UnconfirmedInputs, type UnconfirmedInput } from '../../core/unconfirmed-inputs.store';
import { VoiceInputService } from '../../core/voice-input.service';
import { AttachMenuComponent } from '../../shared/attach-menu.component';
import { injectKeyboardInset } from '../../shared/keyboard-inset';
import { MobileIconComponent } from '../../shared/mobile-icon.component';
import { MobileSheetComponent } from '../../shared/mobile-sheet.component';
import { ComposerQueueComponent } from './composer-queue.component';

const NOTICE_TIMEOUT_MS = 6000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

@Component({
  standalone: true,
  selector: 'app-conversation-composer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, AttachMenuComponent, ComposerQueueComponent, MobileIconComponent, MobileSheetComponent],
  host: { '[style.margin-bottom.px]': 'keyboardInset()' },
  templateUrl: './conversation-composer.component.html',
  styleUrls: ['./conversation-composer.component.scss'],
})
export class ConversationComposerComponent {
  private readonly gateway = inject(GatewayClient);
  private readonly uncertain = inject(UnconfirmedInputs);
  protected readonly unconfirmed = computed(() => this.uncertain.forSession(this.contextKey()));
  private readonly files = inject(AttachmentService);
  private readonly drafts = inject(DraftStore);
  private readonly recovery = inject(ConversationDraftRecoveryService);
  private readonly haptics = inject(HapticsService);
  private readonly voice = inject(VoiceInputService);
  private readonly hosts = inject(HostStore);

  readonly instanceId = input.required<string>();
  readonly canInterrupt = input(false);
  readonly stopping = input(false);
  readonly status = input('');
  protected readonly canSteer = computed(() =>
    ['busy', 'processing', 'thinking_deeply', 'waiting_for_permission'].includes(this.status()));
  protected readonly queueSendMode = computed(() => {
    if (this.stopping() || this.interrupting() || this.gateway.pause().isPaused) return null;
    if (this.canSteer()) return 'steer';
    return ['idle', 'ready', 'waiting_for_input'].includes(this.status()) ? 'send' : null;
  });

  protected readonly draft = signal('');
  protected readonly forceCancelOpen = signal(false);
  protected readonly keyboardInset = injectKeyboardInset();
  protected readonly legacyDraftAvailable = signal(false);
  protected readonly attachments = signal<MobileAttachmentDto[]>([]);
  protected readonly attachBusy = signal(false);
  protected readonly canAttach = this.files.available;
  protected readonly canDictate = this.voice.available;
  protected readonly listening = this.voice.listening;
  protected readonly pendingAction = signal<'Sending' | 'Steering' | 'Queuing' | null>(null);
  protected readonly sending = computed(() => !!this.pendingAction());
  protected readonly interrupting = signal(false);
  protected readonly notice = signal<string | null>(null);
  protected readonly noticeIsError = signal(false);
  protected readonly queuePending = signal<string | null>(null);
  protected readonly online = this.gateway.online;
  protected readonly headline = computed(() => connectionHeadline(this.gateway.state()));
  protected readonly hostName = computed(() => this.hosts.activeHost()?.name ?? 'Host');
  protected readonly queued = computed(() => this.gateway.dataHostId() === this.hosts.activeHost()?.id
    ? this.gateway.snapshot()?.instances.find((instance) => instance.id === this.instanceId())?.queuedMessages ?? []
    : []);

  private readonly draftKeyId = signal('');
  private readonly contextKey = computed(() => JSON.stringify([
    'instance', this.hosts.activeHost()?.id ?? '', this.instanceId(),
  ]));
  private readonly draftEl = viewChild<ElementRef<HTMLTextAreaElement>>('draftEl');
  private loadingDraftKey = '';
  private draftGeneration = 0;
  private detachDraft: (() => void) | undefined;
  private destroyed = false;
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.persistDraftOnExit();
      this.detachDraft?.();
      this.destroyed = true;
      this.draftGeneration += 1;
      clearTimeout(this.noticeTimer);
      void this.voice.stop();
    });

    effect(() => {
      if (this.voice.listening()) this.draft.set(this.voice.text());
    });

    effect(() => {
      const key = this.contextKey();
      untracked(() => this.startDraftSession(key));
    });

    effect(() => this.persistDraft());

    effect(() => {
      const pending = this.unconfirmed();
      if (!pending.length || this.gateway.dataHostId() !== this.hosts.activeHost()?.id) return;
      const messages = this.gateway.messagesFor(this.instanceId());
      for (const item of pending) {
        if (this.queued().some(row => row.id === item.id) || hasAcceptedInput(messages, item.id)) {
          this.uncertain.remove(this.contextKey(), item.id);
        }
      }
    });

    afterRenderEffect(() => {
      this.draft();
      const element = this.draftEl()?.nativeElement;
      if (!element) return;
      queueMicrotask(() => {
        if (this.destroyed || !element.isConnected) return;
        element.style.height = 'auto';
        element.style.height = `${Math.min(element.scrollHeight, Math.max(72, window.innerHeight * 0.22))}px`;
      });
    });
  }

  async interrupt(escalate = false): Promise<void> {
    if (this.interrupting()) return;
    if (this.stopping()) {
      if (!escalate) return;
      this.forceCancelOpen.set(true);
      return;
    }
    await this.runInterrupt();
  }

  protected dismissForceCancel(): void { this.forceCancelOpen.set(false); }

  protected async confirmForceCancel(): Promise<void> {
    this.forceCancelOpen.set(false);
    await this.runInterrupt();
  }

  private async runInterrupt(): Promise<void> {
    this.haptics.heavyTap();
    this.interrupting.set(true);
    const current = this.operationScope();
    this.clearNotice();
    try {
      const { accepted } = await this.gateway.interrupt(this.instanceId());
      if (!current()) return;
      if (accepted) this.showNotice('Stopping…');
      else {
        this.haptics.error();
        this.showNotice('Nothing to stop — this session is not running a turn.', true);
      }
    } catch (error) {
      if (!current()) return;
      this.haptics.error();
      this.showNotice(`Stop failed: ${errorText(error)}`, true);
    } finally {
      if (current()) this.interrupting.set(false);
    }
  }

  showNotice(text: string, isError = false): void {
    this.notice.set(text);
    this.noticeIsError.set(isError);
    clearTimeout(this.noticeTimer);
    if (!isError) this.noticeTimer = setTimeout(() => this.notice.set(null), NOTICE_TIMEOUT_MS);
  }

  protected clearNotice(): void {
    clearTimeout(this.noticeTimer);
    this.notice.set(null);
  }

  protected onEnter(event: Event): void {
    const keyboard = event as KeyboardEvent;
    if (!keyboard.isComposing && keyboard.keyCode !== 229 && (keyboard.metaKey || keyboard.ctrlKey)) {
      event.preventDefault();
      void this.send(event);
    }
  }

  protected canSend(): boolean {
    return this.draft().trim().length > 0 || this.attachments().length > 0;
  }

  protected async addAttachment(source: AttachmentSource): Promise<void> {
    await this.attach(() => this.files.add(source));
  }

  protected async onPaste(event: ClipboardEvent): Promise<void> {
    await this.attach(() => this.files.attachmentsFromPasteEvent(event));
  }

  protected removeAttachment(attachment: MobileAttachmentDto): void {
    this.attachments.update((current) => current.filter((item) => item !== attachment));
  }

  protected async toggleDictation(): Promise<void> {
    const current = this.operationScope();
    if (this.voice.listening()) {
      const text = this.voice.text();
      const stopped = this.voice.stop();
      this.draft.set(text);
      await stopped;
      if (current()) this.haptics.tap();
      return;
    }
    this.haptics.tap();
    const started = await this.voice.start(this.draft());
    if (!current()) return;
    if (!started) {
      this.haptics.error();
      this.showNotice('Dictation could not start. Allow microphone and speech access in device Settings, or type your message.', true);
    }
  }

  protected async send(event: Event, steer = false): Promise<void> {
    event.preventDefault();
    if ('submitter' in event && (event as SubmitEvent).submitter) this.draftEl()?.nativeElement.blur();
    if (!this.canSend() || this.sending() || !this.online()) return;
    if (steer && this.queueSendMode() !== 'steer') return;
    const key = this.contextKey();
    const current = this.operationScope();
    this.pendingAction.set(steer ? 'Steering' : this.canSteer() ? 'Queuing' : 'Sending');
    let text = '';
    let attachments: MobileAttachmentDto[] = [];
    try {
      text = (this.voice.listening() ? this.voice.text() : this.draft()).trim();
      attachments = this.attachments();
      const stopped = this.voice.listening() ? this.voice.stop() : null;
      this.haptics.tap();
      this.draft.set('');
      this.attachments.set([]);
      this.persistDraft();
      this.clearNotice();
      if (stopped) await stopped;
      if (!current()) { await this.restoreDraft(key, text, attachments); return; }
      if (steer) {
        await this.gateway.steerInput(this.instanceId(), text, attachments.length ? attachments : undefined);
      } else {
        const result = await this.gateway.sendInput(
          this.instanceId(), text, attachments.length ? attachments : undefined,
        );
        if (current() && result.queued) this.showNotice('Queued. It will send when this session is free.');
      }
    } catch (error) {
      if (error instanceof UnconfirmedInputError) {
        await this.uncertain.keep(key, error.messageId, text, attachments);
        if (current()) this.haptics.error();
        return;
      }
      await this.restoreDraft(key, text, attachments);
      if (current()) {
        this.haptics.error();
        this.showNotice(`${steer ? 'Steer' : 'Send'} not confirmed: ${errorText(error)}`, true);
      }
    } finally {
      if (current()) this.pendingAction.set(null);
    }
  }

  protected async resolveUnconfirmed(item: UnconfirmedInput, recover: boolean): Promise<void> {
    if (!this.unconfirmed().includes(item)) return;
    const key = this.contextKey();
    const attachments = this.uncertain.remove(key, item.id);
    if (!recover) return;
    if (item.hasAttachments && !attachments.length) this.showNotice('Add the attachments again before sending.', true);
    await this.restoreDraft(key, item.text, attachments);
  }

  protected async changeQueue(item: MobileQueuedMessageDto, action: 'send' | 'recover' | 'remove'): Promise<void> {
    if (this.queuePending() || !this.queued().some(entry => entry.id === item.id)) return;
    if (action === 'send' && (!this.queueSendMode() || !this.online() || this.sending())) return;
    const key = this.contextKey();
    const current = this.operationScope();
    this.queuePending.set(item.id);
    this.haptics.tap();
    this.clearNotice();
    try {
      if (action === 'send') {
        this.pendingAction.set('Sending');
        await this.gateway.sendQueuedNow(this.instanceId(), item.id);
        if (current()) this.showNotice('Message sent.');
        return;
      }
      const restored = await this.gateway.cancelQueued(this.instanceId(), item.id);
      if (action === 'recover') await this.restoreDraft(key, restored.message, restored.attachments ?? []);
      if (current()) this.showNotice(action === 'remove' ? 'Queued message removed.' : 'Queued message added to your draft.');
    } catch (error) {
      const reason = action === 'send' ? 'Send not confirmed' : 'Could not change the queue';
      if (current()) this.showNotice(`${reason}: ${errorText(error)}`, true);
    } finally {
      if (current()) {
        this.queuePending.set(null);
        if (action === 'send') this.pendingAction.set(null);
      }
    }
  }

  protected async recoverLegacyDraft(): Promise<void> {
    const current = this.operationScope();
    await this.recovery.recoverLegacy(this.contextKey(), `instance:${this.instanceId()}`);
    if (current()) this.legacyDraftAvailable.set(false);
  }

  private startDraftSession(key: string): void {
    const generation = ++this.draftGeneration;
    this.detachDraft?.();
    void this.voice.stop();
    this.persistDraftOnExit();
    void this.uncertain.load(key);
    this.loadingDraftKey = key;
    this.draftKeyId.set('');
    this.draft.set('');
    this.attachments.set(this.drafts.attachments(key));
    this.attachBusy.set(false);
    this.legacyDraftAvailable.set(false);
    this.pendingAction.set(null);
    this.interrupting.set(false);
    this.queuePending.set(null);
    this.forceCancelOpen.set(false);
    this.clearNotice();
    const ready = this.drafts.load(key).then((text) => {
      if (this.destroyed || generation !== this.draftGeneration) return;
      if (text) this.draft.update((draft) => joinDraftText(draft, text));
      this.loadingDraftKey = '';
      this.draftKeyId.set(key);
    });
    this.detachDraft = this.recovery.attach(key, async (text, attachments) => {
      await ready;
      if (this.destroyed || generation !== this.draftGeneration || key !== this.contextKey()) return false;
      this.draft.update((draft) => joinDraftText(draft, text));
      this.attachments.update((current) => [...current, ...attachments]);
      this.persistDraft();
      return true;
    });
    void this.drafts.load(`instance:${this.instanceId()}`).then((text) => {
      if (!this.destroyed && generation === this.draftGeneration) this.legacyDraftAvailable.set(!!text);
    });
  }

  private async attach(pick: () => Promise<MobileAttachmentDto[]>): Promise<void> {
    if (this.attachBusy()) return;
    const key = this.contextKey();
    const current = this.operationScope();
    this.attachBusy.set(true);
    try {
      const attachments = await pick();
      // After moving to another conversation, attachments() is that one's; a late pick still goes to its own draft.
      if (current()) assertAttachmentsFit(this.attachments(), attachments);
      if (attachments.length) await this.restoreDraft(key, '', attachments);
    } catch (error) {
      if (current()) this.showNotice(errorText(error), true);
    } finally {
      if (current()) this.attachBusy.set(false);
    }
  }

  private operationScope(): () => boolean {
    const key = this.contextKey();
    const generation = this.draftGeneration;
    return () => !this.destroyed && key === this.contextKey() && generation === this.draftGeneration;
  }

  private persistDraft(): void {
    const key = this.draftKeyId();
    if (!key) return;
    this.drafts.save(key, this.draft());
    this.drafts.saveAttachments(key, this.attachments());
  }

  private persistDraftOnExit(): void {
    if (!this.loadingDraftKey) { this.persistDraft(); return; }
    const key = this.loadingDraftKey;
    this.loadingDraftKey = '';
    this.drafts.saveAttachments(key, this.attachments());
    void this.recovery.recover(key, this.draft(), []);
  }

  private async restoreDraft(key: string, text: string, attachments: MobileAttachmentDto[]): Promise<void> {
    await this.recovery.recover(key, text, attachments);
  }
}
