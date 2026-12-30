import type { MailEnvelope, MailFolderScope } from '../../shared/types/mail-watch.types';
import { getLogger } from '../logging/logger';
import { senderMatchesDomains } from './browser-email-code-reader';

const logger = getLogger('BrowserEmailWait');

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
/** How long after a sign-in starts its emailed code may still be used. */
export const SIGN_IN_WAIT_MS = 15 * MINUTE_MS;
/** A late or repeated code email still belongs to a sign-in that has ended. */
export const SIGN_IN_GRACE_MS = 10 * MINUTE_MS;
const FAST_CHECK_MS = 2 * MINUTE_MS;
/** A sign-in that never asked for a code only competes with another while its email could still be on its way. */
const EMAIL_ON_ITS_WAY_MS = 2 * MINUTE_MS;
/** The mail server's clock may run behind this computer's. Only used to keep mail out, never to accept a code. */
const CLOCK_ALLOWANCE_MS = 2 * MINUTE_MS;
/** A folder may be read long after its mail arrived, and a code in it must still be recognised. */
const REMEMBER_MS = 24 * 60 * MINUTE_MS;

/** Whose sign-in it is and where it is happening. */
export interface EmailSignIn {
  instanceId?: string;
  computerId?: string;
  profileId: string;
  targetId: string;
  vaultItemRef: string;
}

/** Where the code would be typed. */
export interface EmailCodePage {
  readonly pageOrigin: string;
  readonly frameOrigin: string;
  /** Address without its query, when the tab can report one. */
  readonly address?: string;
}

/** The sender domains still approved for this sign-in, or null when the approval is gone. */
export type ApprovedSenders = () => string[] | null;

export type EmailWaitRefusal = 'sign_in_changed' | 'two_sign_ins' | 'sign_in_ended';

/** The message is a fixed code, so it is safe to report. */
export class EmailWaitError extends Error {
  constructor(readonly code: EmailWaitRefusal) {
    super(`email_code_${code}`);
    this.name = 'EmailWaitError';
  }
}

export interface EmailWait {
  readonly signIn: EmailSignIn;
  /** Exactly one when the saved login names it, otherwise every mailbox the code could reach. */
  readonly mailboxes: readonly string[];
  /** Only mail received from this moment on can hold this sign-in's code. */
  readonly requestedAt: number;
}

interface LiveWait extends EmailWait {
  requestedAt: number;
  startedAt: number;
  senders: ApprovedSenders;
  /** The last approved senders, kept so mail stays out after the approval goes. */
  knownSenders: string[];
  page: EmailCodePage | null;
  fastUntil: number;
  filling: boolean;
  endedAt: number | null;
  arrived: boolean;
  wake: (() => void)[];
}

export interface EmailWatcherLink {
  /** The watched folders of a mailbox that this installation is reading now. */
  foldersOf(mailbox: string): string[];
  /** Check sooner: a sign-in has started waiting. */
  wake(): void;
}

/**
 * Sign-ins waiting for an emailed code. Held in memory only, so a restart ends them all. Nothing here holds a code, a
 * subject or a sender's address, and only the credential fill can start or use one.
 *
 * A code counts only if its mailbox received it after the sign-in began. When that can't be told, the wait ends, and
 * whatever arrived before that moment can never be used: the site has to send a fresh code.
 */
export class BrowserEmailWaits {
  private mailboxes: string[] = [];
  private watcher: EmailWatcherLink | null = null;
  private waits: LiveWait[] = [];

  constructor(
    private readonly now: () => number = () => Date.now(),
    /** Mail from before this can belong to a sign-in the restart ended. */
    private readonly runningSince = Date.now() - process.uptime() * SECOND_MS,
  ) {}

  setMailboxes(mailboxes: string[]): void { this.mailboxes = mailboxes; }

  connectWatcher(watcher: EmailWatcherLink | null): void { this.watcher = watcher; }

  /** A saved login was just typed, so any code the site emails from now on is for this sign-in. */
  start(signIn: EmailSignIn, startedAt: number, senders: ApprovedSenders, loginName?: string): void {
    const earlier = this.liveOn(signIn);
    const name = loginName?.trim().toLowerCase();
    const named = name === undefined
      // The password step of a login whose name was typed on the step before.
      ? earlier && sameSignIn(earlier.signIn, signIn) ? earlier.mailboxes : this.mailboxes
      : this.mailboxes.filter((mailbox) => mailbox.toLowerCase() === name);
    if (earlier) this.end(earlier);
    this.add(signIn, named.length > 0 ? named : this.mailboxes, wholeSecond(startedAt), senders);
  }

  /** The fill has reached the code box. Returns the wait it may use, or refuses when that is not certain. */
  open(signIn: EmailSignIn, page: EmailCodePage, senders: ApprovedSenders, since: number): EmailWait {
    let wait = this.liveOn(signIn);
    if (wait && (!sameSignIn(wait.signIn, signIn) || wait.filling || (wait.page && !samePage(wait.page, page)))) {
      this.refuse(wait, 'sign_in_changed');
    }
    if (!wait) {
      wait = this.add(signIn, this.mailboxes, 0, senders);
      wait.requestedAt = Math.max(wholeSecond(since), nextSecond(this.runningSince), ...this.usedUpBefore(wait));
    }
    wait.senders = senders;
    wait.page = page;
    this.approvedSenders(wait);
    this.refuseIfUnclear(wait);
    if (wait.fastUntil === 0) {
      wait.fastUntil = this.now() + FAST_CHECK_MS;
      this.watcher?.wake();
    }
    return wait;
  }

  /** Whether the central watcher is looking at this sign-in's one mailbox. */
  isWatched(wait: EmailWait): boolean {
    return wait.mailboxes.length === 1 && this.foldersOf(wait).length > 0;
  }

  /** Resolves when the watcher next sees mail for this sign-in, the wait ends, or time runs out. */
  async untilArrival(wait: EmailWait, forMs: number): Promise<void> {
    const live = this.require(wait);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, forMs);
      live.wake.push(() => { clearTimeout(timer); resolve(); });
    });
  }

  hasArrival(wait: EmailWait): boolean { return this.find(wait)?.arrived ?? false; }

  /** The last look before typing. Succeeds once per sign-in. */
  take(wait: EmailWait, page: EmailCodePage): void {
    const live = this.require(wait);
    if (live.filling || !live.page || !samePage(live.page, page)) this.refuse(live, 'sign_in_changed');
    this.refuseIfUnclear(live);
    live.filling = true;
  }

  isTaken(wait: EmailWait): boolean { return this.find(wait)?.filling ?? false; }

  /** Throws when the sign-in ended or lost its approval since. */
  assertLive(wait: EmailWait): void { this.require(wait); }

  end(wait: EmailWait): void {
    const live = this.find(wait);
    if (live && live.endedAt === null) this.finish(live, this.now());
  }

  endSession(instanceId: string): void {
    for (const wait of this.live()) if (wait.signIn.instanceId === instanceId) this.end(wait);
  }

  /**
   * Keeps mail from a site being signed in to away from every ordinary use, whatever its subject says. Judged by when the mail arrived, so a folder
   * read late gives the same answer. Remembers nothing about the message except that something came.
   */
  readonly claimForSignIn = (envelope: MailEnvelope, scope: MailFolderScope): boolean => {
    const live = new Set(this.live());
    const at = envelope.receivedAt ?? this.now();
    let claimed = false;
    for (const wait of this.waits) {
      if (wait.knownSenders.length === 0 || !this.foldersOf(wait).includes(scope.scopeRef)) continue;
      if (at < wait.requestedAt - CLOCK_ALLOWANCE_MS || at > (wait.endedAt ?? at) + SIGN_IN_GRACE_MS) continue;
      if (envelope.from === null || !senderMatchesDomains(envelope.from, wait.knownSenders)) continue;
      claimed = true;
      if (at >= wait.requestedAt && live.has(wait)) this.signalArrival(wait);
    }
    return claimed;
  };

  /** Folders to check quickly: only for a sign-in that is at its code box and knows its mailbox. */
  readonly signInScopes = (): string[] => [...new Set(this.live()
    .filter((wait) => wait.mailboxes.length === 1 && this.now() < wait.fastUntil)
    .flatMap((wait) => this.foldersOf(wait)))];

  private add(signIn: EmailSignIn, mailboxes: readonly string[], requestedAt: number, senders: ApprovedSenders): LiveWait {
    const wait: LiveWait = {
      signIn, mailboxes, requestedAt, startedAt: this.now(), senders, knownSenders: [], page: null, fastUntil: 0, filling: false,
      endedAt: null, arrived: false, wake: [],
    };
    this.approvedSenders(wait);
    this.waits.push(wait);
    return wait;
  }

  /** Waits still going, after ending any that ran out of time or lost their approval. */
  private live(): LiveWait[] {
    const now = this.now();
    this.waits = this.waits.filter((wait) => wait.endedAt === null || now - wait.endedAt < REMEMBER_MS);
    for (const wait of this.waits) {
      if (wait.endedAt !== null) continue;
      const deadline = wait.startedAt + SIGN_IN_WAIT_MS;
      if (now >= deadline) this.finish(wait, deadline);
      // A login typed before its codes were approved waits for that approval.
      else if (this.approvedSenders(wait) === null && wait.knownSenders.length > 0) this.finish(wait, now);
    }
    return this.waits.filter((wait) => wait.endedAt === null);
  }

  private approvedSenders(wait: LiveWait): string[] | null {
    const senders = wait.senders();
    if (senders) wait.knownSenders = senders;
    return senders;
  }

  private liveOn(tab: EmailSignIn): LiveWait | undefined {
    return this.live().find((wait) => sameTab(wait.signIn, tab));
  }

  private find(wait: EmailWait): LiveWait | undefined { return this.waits.find((candidate) => candidate === wait); }

  private require(wait: EmailWait): LiveWait {
    const live = this.live().find((candidate) => candidate === wait);
    if (!live) throw new EmailWaitError('sign_in_ended');
    return live;
  }

  /** Two sign-ins expecting mail from one site in one mailbox: neither can know whose code arrived, so both start again. */
  private refuseIfUnclear(wait: LiveWait): void {
    const rivals = this.live().filter((other) => other !== wait && couldShareMail(other, wait)
      && (other.page !== null || this.now() - other.requestedAt < EMAIL_ON_ITS_WAY_MS));
    if (rivals.length === 0) return;
    for (const rival of rivals) this.end(rival);
    this.refuse(wait, 'two_sign_ins');
  }

  private refuse(wait: LiveWait, code: EmailWaitRefusal): never {
    this.end(wait);
    throw new EmailWaitError(code);
  }

  /** When earlier sign-ins that could have had the same mail ended: anything received by then is spent. */
  private usedUpBefore(wait: LiveWait): number[] {
    return this.waits.filter((other) => other.endedAt !== null && (sameTab(other.signIn, wait.signIn) || (other.page && couldShareMail(other, wait))))
      .map((other) => nextSecond(other.endedAt!));
  }

  private finish(wait: LiveWait, at: number): void {
    wait.endedAt = at;
    this.wakeAll(wait);
  }

  private signalArrival(wait: LiveWait): void {
    wait.arrived = true;
    this.wakeAll(wait);
  }

  private wakeAll(wait: LiveWait): void { for (const wake of wait.wake.splice(0)) wake(); }

  private foldersOf(wait: EmailWait): string[] {
    try {
      return wait.mailboxes.flatMap((mailbox) => this.watcher?.foldersOf(mailbox) ?? []);
    } catch (error) {
      // Watching is only a help here. Without it the fill looks for itself.
      logger.warn('Email watching could not say which folders it reads', { error: error instanceof Error ? error.name : 'unknown' });
      return [];
    }
  }
}

/** Mail servers record whole seconds, so a message from the same second must not look older. */
function wholeSecond(at: number): number { return Math.floor(at / SECOND_MS) * SECOND_MS; }
function nextSecond(at: number): number { return wholeSecond(at) + SECOND_MS; }

function sameTab(a: EmailSignIn, b: EmailSignIn): boolean { return a.profileId === b.profileId && a.targetId === b.targetId; }

function sameSignIn(a: EmailSignIn, b: EmailSignIn): boolean {
  return sameTab(a, b) && a.instanceId === b.instanceId && a.computerId === b.computerId && a.vaultItemRef === b.vaultItemRef;
}

function samePage(a: EmailCodePage, b: EmailCodePage): boolean {
  return a.pageOrigin === b.pageOrigin && a.frameOrigin === b.frameOrigin && a.address === b.address;
}

function couldShareMail(a: LiveWait, b: LiveWait): boolean {
  const related = (one: string, other: string) => one === other || one.endsWith(`.${other}`) || other.endsWith(`.${one}`);
  return a.mailboxes.some((mailbox) => b.mailboxes.includes(mailbox))
    && a.knownSenders.some((sender) => b.knownSenders.some((other) => related(sender, other)));
}

let instance: BrowserEmailWaits | null = null;

export function getBrowserEmailWaits(): BrowserEmailWaits { return (instance ??= new BrowserEmailWaits()); }

export function _resetBrowserEmailWaitsForTesting(): void { instance = null; }
