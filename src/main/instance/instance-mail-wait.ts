import type { ProviderRuntimeEventEnvelope } from '@contracts/types/provider-runtime-events';
import type { Instance, InterruptOrigin } from '../../shared/types/instance.types';
import { turnStartKind } from '../../shared/turn-start';
import { getLogger } from '../logging/logger';
import { logPromptInjection } from '../logging/prompt-injection-log';
import type { ClaimedMailBatch, MailDeliveryStore } from '../mail-watch/mail-delivery-store';
import { RECIPIENT_GONE_AFTER_MS } from '../mail-watch/mail-delivery-store';
import { buildMailMatchPrompt, buildMovedOnNotice } from '../mail-watch/mail-wait-prompts';
import type { InstanceAnnounceThenHaltContinuationHost } from './instance-announce-then-halt-continuation';
import type { InstanceContinuationDispatch } from './instance-continuation-dispatch';
import { getInstanceTurnEnding } from './instance-turn-ending-state';
import { ENDINGS_THAT_HOLD_EMAIL } from './turn-ending-continuation-policy';

const logger = getLogger('InstanceMailWait');
/** A folder not read for this long can't be relied on to wake anyone, so the ordinary check-ins resume. */
const COVERAGE_STALE_MS = 5 * 60_000;
/** A session that is held or busy is looked at again on its next change, and this often in case one is missed. */
const RETRY_MS = 60_000;
/** A person pressed Stop, on the session or on a loop running in it. "Send now" only makes way for their message, and Harness also interrupts turns for its own reasons, which give up nothing. */
const STOPPED_BY_PERSON: ReadonlySet<InterruptOrigin> = new Set<InterruptOrigin>(['renderer-ipc', 'mobile-gateway', 'channel-command', 'thin-client', 'loop-stop']);
/** The session stopped with a fault, so nothing can be sent to it until a person restarts it. */
const BROKEN: ReadonlySet<Instance['status']> = new Set<Instance['status']>(['error', 'failed', 'cancelled']);
const RECEIVES: ReadonlySet<Instance['status']> = new Set<Instance['status']>(['idle', 'ready', 'hibernated']);
/** A session can close and reopen while it changes account or restarts. Only one that stays closed gives up its waits. */
const CLOSED_AFTER_MS = 60_000;

/**
 * The open conversation with this lasting id. Editing and resending a message replaces the session and keeps the id, and
 * the copy it replaced stays in memory where nobody can see it.
 */
export function findOpenConversation(sessions: readonly Instance[], threadId: string): Instance | undefined {
  return sessions.filter((entry) => entry.historyThreadId === threadId && entry.supersededBy === undefined
    && entry.status !== 'terminated' && entry.status !== 'superseded').at(-1);
}

/** What email watching supplies once it has started. Until then nothing here does anything. */
export interface MailWaitPort {
  deliveries: MailDeliveryStore;
  /** The open conversation with this lasting id, if there is one. */
  findSession(threadId: string): Instance | undefined;
  /** The permission for this folder still stands. */
  allowed(scopeRef: string): boolean;
  /** A provider limit is holding this session. */
  heldByProviderLimit(instanceId: string): boolean;
  /** Its account has reached a usage limit that no other account can take over from, although nothing has been refused here yet. */
  accountLimited(instanceId: string): boolean;
  /** Its conversation is being shortened. That can replace the process, with a summary written before anything sent now. */
  isCompacting(instanceId: string): boolean;
  /** Ends every wait of a conversation that was stopped or closed. */
  endWaits(threadId: string, why: 'cancelled' | 'session-ended'): void;
  /** The conversation has a new lasting id, and its waits go with it. */
  moveWaits(from: string, to: string): void;
  /** Look again now: something that was holding a hand-over may have changed. */
  wake(): void;
  now(): number;
}

/**
 * Hands an arrived email, or the news that a wait has ended, to the one conversation that asked. Every match is
 * already saved, so a busy, sleeping or restarting session only delays it.
 */
export class InstanceMailWait {
  private port: MailWaitPort | null = null;
  private started = false;
  /** Lasting ids of sessions seen so far, because a session that has just closed can no longer be asked. */
  private readonly threads = new Map<string, string>();
  private readonly closing = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly sending = new Set<string>();
  private readonly batchesInHand = new Set<string>();
  /** Refusing a hand-over can itself announce an update for the session. Until something has really changed, that waits for the next look. */
  private readonly refused = new Map<string, { until: number; state: string }>();
  /** The first look after a start finds every hand-over an earlier process left unfinished. */
  private recovered = false;
  /** Sessions with something waiting for them, so only their changes cause another look. */
  private readonly expected = new Set<string>();

  private readonly onInputStarted = ({ instanceId, autoContinuation }: { instanceId: string; autoContinuation: boolean }): void => {
    const threadId = this.threadOf(instanceId);
    if (autoContinuation || !threadId || !this.port) return;
    this.port.deliveries.setMovedOn(threadId, true, this.port.now());
    if (this.expected.has(instanceId)) this.port.wake();
  };
  private readonly onInterrupt = ({ instanceId, origin }: { instanceId: string; origin: InterruptOrigin }): void => {
    const threadId = this.threadOf(instanceId);
    if (threadId && STOPPED_BY_PERSON.has(origin)) this.port?.endWaits(threadId, 'cancelled');
  };
  private readonly onRemoved = (instanceId: string): void => {
    const threadId = this.threadOf(instanceId);
    this.threads.delete(instanceId);
    this.expected.delete(instanceId);
    this.refused.delete(instanceId);
    if (!threadId || !this.port || this.closing.has(threadId)) return;
    // Quitting Harness closes every session too, and never gets this far.
    const timer = setTimeout(() => {
      this.closing.delete(threadId);
      if (this.port && !this.port.findSession(threadId)) this.port.endWaits(threadId, 'session-ended');
    }, CLOSED_AFTER_MS);
    timer.unref?.();
    this.closing.set(threadId, timer);
  };
  private readonly onState = ({ instanceId }: { instanceId: string }): void => {
    this.threadOf(instanceId);
    this.lookAgain(instanceId);
  };
  private readonly onUpdates = ({ updates }: { updates: { instanceId: string }[] }): void => {
    for (const { instanceId } of updates) this.lookAgain(instanceId);
  };
  private readonly onProviderEvent = ({ instanceId, event }: ProviderRuntimeEventEnvelope): void => {
    if (event.kind === 'complete') this.lookAgain(instanceId);
  };

  constructor(private readonly host: InstanceAnnounceThenHaltContinuationHost, private readonly dispatch: InstanceContinuationDispatch) {}

  connect(port: MailWaitPort): void { this.port = port; this.recovered = false; }
  disconnect(): void {
    this.port = null;
    for (const timer of this.closing.values()) clearTimeout(timer);
    this.closing.clear();
    this.expected.clear();
    this.refused.clear();
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.host.on('instance:input-started', this.onInputStarted);
    this.host.on('instance:interrupt-requested', this.onInterrupt);
    this.host.on('instance:removed', this.onRemoved);
    this.host.on('instance:state-changed', this.onState);
    this.host.on('instance:batch-update', this.onUpdates);
    this.host.on('provider:normalized-event', this.onProviderEvent);
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.host.off('instance:input-started', this.onInputStarted);
    this.host.off('instance:interrupt-requested', this.onInterrupt);
    this.host.off('instance:removed', this.onRemoved);
    this.host.off('instance:state-changed', this.onState);
    this.host.off('instance:batch-update', this.onUpdates);
    this.host.off('provider:normalized-event', this.onProviderEvent);
    this.disconnect();
    this.threads.clear();
  }

  /** This session has a wait that will wake it, so nothing else should guess that it needs a nudge. */
  ownsWait(instanceId: string): boolean {
    const threadId = this.port && this.threadOf(instanceId);
    return threadId ? this.port!.deliveries.ownsWait(threadId, this.port!.now(), COVERAGE_STALE_MS) : false;
  }

  /** Compacting can restart a chat under a new lasting id and carry on with the same work. */
  conversationMoved(from: string, to: string): void {
    if (from === to || !this.port) return;
    this.port.moveWaits(from, to);
    this.port.wake();
  }

  /** A person started the session again from nothing, so what it was waiting for means nothing to it now. */
  conversationEnded(threadId: string): void { this.port?.endWaits(threadId, 'session-ended'); }

  /** It has stopped in a way that only a person can put right, so an email waits until one restarts it or writes to it. */
  needsPerson(instanceId: string): boolean {
    const status = this.host.getInstance(instanceId)?.status;
    if (status && BROKEN.has(status)) return true;
    const ending = getInstanceTurnEnding(instanceId);
    return ending !== undefined && ENDINGS_THAT_HOLD_EMAIL.has(ending) && !this.port?.heldByProviderLimit(instanceId);
  }

  /**
   * Hands over whatever is due. Returns when to look again, or null when nothing is waiting for a session. A send is not
   * waited for: a turn can take an hour, and other sessions' emails shouldn't queue behind it.
   */
  deliver(now: number): number | null {
    const { port } = this;
    if (!port || !this.started) return null;
    this.recover(port, now);
    this.reconcile(port, now);
    // One being sent now isn't listed as due, and has to be looked at again if that send is refused.
    let next: number | null = this.batchesInHand.size > 0 ? now + RETRY_MS : null;
    for (const due of port.deliveries.dueSessions(now)) {
      const instance = port.findSession(due.ownerKey);
      if (!instance) {
        if (now - due.oldest > RECIPIENT_GONE_AFTER_MS) port.deliveries.setAsideForMissingSession(due.ownerKey, now);
        else next = now + RETRY_MS;
        continue;
      }
      this.expected.add(instance.id);
      if (port.isCompacting(instance.id)) next = now + RETRY_MS;
      else if (due.movedOn) this.show(port, instance, due.ownerKey, now);
      else {
        next = now + RETRY_MS;
        void this.send(port, instance, due.ownerKey, now)
          .then((delivered) => { if (delivered) this.expected.delete(instance.id); })
          .catch((error: unknown) => logger.error('An email hand-over could not be recorded', error instanceof Error ? error : undefined, { instanceId: instance.id }));
      }
    }
    return next;
  }

  private show(port: MailWaitPort, instance: Instance, threadId: string, now: number): void {
    const batch = port.deliveries.claimForSession(threadId, true, port.allowed, now);
    if (!batch) return;
    this.host.emitSystemMessage?.(instance.id, buildMovedOnNotice(batch.items), { source: 'mail-match' });
    port.deliveries.confirmReceived(batch.batchId, now);
    this.expected.delete(instance.id);
  }

  private async send(port: MailWaitPort, instance: Instance, threadId: string, now: number): Promise<boolean> {
    const instanceId = instance.id;
    // A busy session is left alone: a message queued now would be revoked when its turn ends.
    if (!RECEIVES.has(instance.status) || this.sending.has(instanceId)
      || port.heldByProviderLimit(instanceId) || port.accountLimited(instanceId)) return false;
    const refused = this.refused.get(instanceId);
    if (refused && now < refused.until && refused.state === stateOf(instance)) return false;
    const batch = port.deliveries.claimForSession(threadId, false, port.allowed, now);
    if (!batch) return false;
    this.sending.add(instanceId);
    this.batchesInHand.add(batch.batchId);
    const progress = { tried: false, sent: false, delivered: false };
    try {
      const prompt = buildMailMatchPrompt(batch);
      const reservation = this.dispatch.reserve({
        instanceId, trigger: 'mail-match', requestCount: instance.requestCount, prompt, internalSource: 'mail-match',
        isCurrent: () => this.started && this.port === port && (progress.sent || (!port.isCompacting(instanceId) && port.deliveries.holds(batch))),
        onDispatch: () => {
          if (!port.deliveries.markDispatched(batch, port.now())) throw new Error('This email wait has ended.');
          progress.sent = true;
        },
        onDelivered: () => {
          progress.delivered = true;
          // Stopped since: the next start finds this hand-over unfinished and looks for it in the conversation.
          if (this.port !== port) return;
          port.deliveries.confirmReceived(batch.batchId, port.now());
        },
      });
      if (!reservation) return false;
      progress.tried = true;
      logPromptInjection('mailMatch', prompt, instanceId);
      await this.dispatch.dispatch(reservation, { settle: instance.status === 'idle' });
      return progress.delivered;
    } catch (error) {
      logger.warn('An email match could not be handed to its session', { instanceId, sent: progress.sent, error: error instanceof Error ? error.name : 'unknown' });
      return false;
    } finally {
      this.sending.delete(instanceId);
      this.batchesInHand.delete(batch.batchId);
      if (progress.delivered) this.refused.delete(instanceId);
      else if (progress.tried) this.refused.set(instanceId, { until: now + RETRY_MS, state: stateOf(instance) });
      if (!progress.delivered && this.port === port) this.settleUnconfirmed(port, batch, progress.sent);
    }
  }

  private settleUnconfirmed(port: MailWaitPort, batch: ClaimedMailBatch, sent: boolean): void {
    if (sent) port.deliveries.markUncertain(batch.batchId, port.now());
    else port.deliveries.releaseUnsent(batch.batchId, port.now());
  }

  private recover(port: MailWaitPort, now: number): void {
    for (const { batchId, dispatched } of port.deliveries.abandoned(now, !this.recovered)) {
      if (this.batchesInHand.has(batchId)) continue;
      if (dispatched) port.deliveries.markUncertain(batchId, now);
      else port.deliveries.releaseUnsent(batchId, now);
    }
    this.recovered = true;
  }

  /** An uncertain message that the agent answered did arrive. An answer to anything sent after it proves nothing. */
  private reconcile(port: MailWaitPort, now: number): void {
    for (const threadId of port.deliveries.uncertainOwners()) {
      const instance = port.findSession(threadId);
      if (!instance) continue;
      this.expected.add(instance.id);
      for (const batchId of port.deliveries.uncertainForSession(threadId)) {
        const sentAt = instance.outputBuffer.findIndex((message) => message.metadata?.internalInput?.source === 'mail-match' && message.content.includes(batchId));
        const next = sentAt < 0 ? undefined : instance.outputBuffer.slice(sentAt + 1).find((message) => message.type === 'assistant' || turnStartKind(message) !== null);
        if (next?.type === 'assistant') port.deliveries.confirmReceived(batchId, now);
      }
    }
  }

  private lookAgain(instanceId: string): void {
    // A busy session updates many times a second and can't be handed anything until it stops.
    if (this.expected.has(instanceId) && RECEIVES.has(this.host.getInstance(instanceId)?.status ?? 'idle')) this.port?.wake();
  }

  private threadOf(instanceId: string): string | undefined {
    const threadId = this.host.getInstance(instanceId)?.historyThreadId;
    if (threadId) this.threads.set(instanceId, threadId);
    return threadId ?? this.threads.get(instanceId);
  }
}

function stateOf({ status, requestCount, adapterGeneration }: Instance): string { return `${status}:${requestCount}:${adapterGeneration ?? 0}`; }
