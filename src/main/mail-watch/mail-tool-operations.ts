import type { MailCaller, MailWatchReceipt } from '../../shared/types/mail-watch.types';
import type { MailHomeBases } from '../home-base/home-base-service';
import type { MailToolOperations } from '../mcp/orchestrator-mail-tools';
import { MailRefusal } from './mail-refusal';
import { KEPT_BACK } from './mail-watch-rows';
import type { LocalMailWatchService } from './mail-watch-service';
import type { MailWatchStore } from './mail-watch-store';

export interface MailToolDeps {
  /** Throws until email watching has started. */
  host(): { service: LocalMailWatchService; store: MailWatchStore };
  /** Refuses, with a reason, a session that may not own a wait. */
  callerOf(instanceId: string): MailCaller;
  now?: () => number;
}

const MEANING: Record<MailWatchReceipt['state'], string> = {
  pending: 'Not checking at the moment. Harness is reading the mailbox for the first time or can\'t reach it. Check again before you rely on this wait.',
  watching: 'Harness is checking the mailbox. You can finish your turn.',
  matched: 'A match has arrived. Harness gives it to this session once this turn has finished, so finish your turn.',
  done: 'The match was handed to this session. Call mail_matches if you still need it.',
  expired: 'The time ran out.',
  cancelled: 'This wait was cancelled or can no longer continue. Nothing will arrive from it.',
  blocked: 'This wait can\'t continue. Nothing will arrive from it.',
};

const PAUSED = {
  everything: 'Not checking now, because Harness is paused. Checking starts again when it resumes. Don\'t rely on this wait until then.',
  folder: 'Not checking now, because the user paused this mailbox folder. Checking starts again when they resume it. Don\'t rely on this wait until then.',
};

const ASKING_AGAIN = 'Harness is asking the home base again, so if the user has just allowed another mailbox, try once more in a minute.';

function homeBaseNote(homeBases: MailHomeBases | null): string | null {
  if (!homeBases) return null;
  const { names, fault, note } = homeBases;
  if (!fault && names?.length) return ASKING_AGAIN;
  const problem = fault ?? note;
  return problem && `Tell the user: ${problem}`;
}

const iso = (at: number | null): string | null => (at === null ? null : new Date(at).toISOString());

/** The agent tools' view of email watching: mailbox names instead of references, and plain states. */
export function createMailToolOperations({ host, callerOf, now = Date.now }: MailToolDeps): MailToolOperations {
  const describe = (receipt: MailWatchReceipt) => {
    const { service, store } = host();
    const source = store.getSource(receipt.scopeRef);
    const pausedBy = source && (receipt.state === 'pending' || receipt.state === 'watching') ? service.pausedBy(source) : null;
    // A wait that began well is no use to rely on while its folder can't be read.
    const state = receipt.state === 'watching' && source?.health !== 'ok' ? 'pending' : receipt.state;
    return {
      watchId: receipt.watchId, mailbox: source?.label ?? null, purpose: receipt.purpose, state: pausedBy ? 'paused' : state,
      meaning: pausedBy ? PAUSED[pausedBy] : MEANING[state], ...(receipt.end ? { ended: receipt.end } : {}),
      endsAt: iso(receipt.expiresAt), checkedUpTo: iso(receipt.coveredThrough),
    };
  };
  return {
    wait(instanceId, args) {
      const caller = callerOf(instanceId);
      const { service, store } = host();
      const mailboxes = service.mailboxesFor(caller);
      const [source, another] = mailboxes.filter((entry) => entry.label.toLowerCase() === args.mailbox.trim().toLowerCase());
      if (!source) {
        const refusal = mailboxes.length ? `Choose one of these mailboxes: ${mailboxes.map((entry) => entry.label).join(', ')}.` : 'No mailbox is set up for this session to wait on.';
        throw new MailRefusal([refusal, homeBaseNote(service.lookForMailboxes())].filter(Boolean).join(' '));
      }
      if (another) throw new MailRefusal(`Two mailbox folders are called ${source.label}, so Harness can't tell which one you mean. Ask the user to rename one of the mail connections, or to turn one folder off in Automations, under Email.`);
      const { requestKey, purpose, filters, waitMinutes, lookBackSeconds, urgent } = args;
      // A repeat of a lost request must describe the same wait, so its end is the one first agreed.
      const earlier = store.findWatch(caller.ownerKey, requestKey);
      return describe(service.register(caller, {
        requestKey, scopeRef: source.scopeRef, route: 'wait', purpose, filters, expiresAt: earlier?.expires_at ?? now() + waitMinutes * 60_000,
        ...(lookBackSeconds === undefined ? {} : { lookBackSeconds }), ...(urgent === undefined ? {} : { urgent }),
      }));
    },
    status(instanceId, { watchId }) {
      const caller = callerOf(instanceId);
      const { service } = host();
      if (watchId) return describe(service.status(caller, watchId));
      const mailboxes = service.mailboxesFor(caller);
      const note = mailboxes.length === 0 ? homeBaseNote(service.lookForMailboxes()) : null;
      return {
        waits: service.waits(caller).slice(0, 20).map(describe),
        ...(note ? { note } : {}),
        mailboxes: mailboxes.map((entry) => {
          const pausedBy = service.pausedBy(entry);
          return { mailbox: entry.label, working: entry.health === 'ok' && !pausedBy, ...(pausedBy ? { paused: true } : {}), checkedUpTo: iso(entry.coveredThrough) };
        }),
      };
    },
    cancel: (instanceId, watchId) => describe(host().service.cancel(callerOf(instanceId), watchId)),
    matches(instanceId) {
      const caller = callerOf(instanceId);
      const { batchId, items, coverage, moreWaiting } = host().service.collect(caller);
      const coming = caller.kind === 'session' && items.length === 0 && host().service.waits(caller).some((wait) => wait.state === 'matched');
      return {
        batchId,
        matches: items.map((item) => ({
          matchId: item.matchId, batchId: item.batchId, purpose: item.purpose, receivedAt: iso(item.receivedAt), case: item.caseRef,
          ...(item.ownedElsewhere ? { note: 'Another rule is already dealing with this one. Mention it only.' } : {}),
          ...(item.keptBack ? { mailbox: item.keptBack.mailbox, cannotOpen: `Harness will not open this one, because ${KEPT_BACK[item.keptBack.reason]}. Tell the user that it came, when and to which mailbox, and report it as handled.` } : {}),
          ...(item.reported ? { reportedEarlier: item.reported } : {}),
        })),
        ...(coming ? { note: MEANING.matched } : {}),
        ...(moreWaiting ? { moreWaiting: `${moreWaiting} more did not fit in this review and will be in the next one. Say so in your report.` } : {}),
        ...(coverage ? { coverage: coverage.map((entry) => ({ ...entry, coveredThrough: iso(entry.coveredThrough) })) } : {}),
      };
    },
    async readMatch(instanceId, matchId, signal) {
      const { receivedAt, ...fields } = await host().service.readMatch(callerOf(instanceId), matchId, signal);
      return { ...fields, receivedAt: iso(receivedAt) };
    },
    acknowledge(instanceId, result) {
      host().service.acknowledge(callerOf(instanceId), result);
      return { recorded: result.items.length };
    },
  };
}
