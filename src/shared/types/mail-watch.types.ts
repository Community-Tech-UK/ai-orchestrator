import type {
  MailCommand, MailDeliveryOutcome, MailDeliveryResult, MailPreviewMessage, MailRuleDraft, MailWatchAction, MailWatchFilters, MailWatchRequest,
} from '@contracts/schemas/mail-watch';

export type { MailCommand, MailDeliveryOutcome, MailDeliveryResult, MailPreviewMessage, MailRuleDraft, MailWatchAction, MailWatchFilters, MailWatchRequest };

export type MailRoute = MailWatchRequest['route'];
export type MailPurpose = MailWatchRequest['purpose'];
export type MailProvider = 'graph' | 'imap';

/**
 * How far a folder is trusted to act. `trial` reads and counts what would have matched and never delivers;
 * `live` delivers. A folder nobody switched on is `off`.
 */
export type MailSourceMode = 'off' | 'trial' | 'live';
export type MailSourceHealth =
  | 'starting' | 'ok' | 'retrying' | 'permission-lost' | 'folder-missing' | 'resyncing' | 'storage-blocked';

/** One approved folder of one mailbox. `scopeRef` is the only name other parts of Harness use for it. */
export interface MailFolderScope {
  scopeRef: string;
  provider: MailProvider;
  connectorId: string;
  accountKey: string;
  folderId: string;
  grantVersion: number;
}

/** What people and agents may see about a folder. No address, and nothing from any message. */
export interface MailSourceStatus {
  scopeRef: string;
  label: string;
  provider: MailProvider;
  mode: MailSourceMode;
  paused: boolean;
  health: MailSourceHealth;
  healthReason: string | null;
  /** Every message received before this moment has been checked. Null until the first complete read. */
  coveredThrough: number | null;
  lastAttemptAt: number | null;
  activeWatches: number;
  /** Trial only: how many messages would have gone somewhere. */
  observedMatches: number;
}

/** Header data held in memory while one page is matched. Never stored, logged or shown. */
export interface MailEnvelope {
  key: string;
  change: 'arrival' | 'changed' | 'removed';
  receivedAt: number | null;
  from: string | null;
  recipients: string[];
  subject: string | null;
  internetMessageId: string | null;
  conversationId: string | null;
  isDraft: boolean;
}

/** Provider-specific and opaque outside its reader. Stored encrypted because it can hold a continuation address. */
export type MailPosition = Record<string, string | number | boolean>;

export interface MailPage {
  rows: MailEnvelope[];
  next: MailPosition;
  complete: boolean;
  /** The provider may have left messages out of this read, so it can't show that a folder was clear. */
  truncated?: boolean;
}

/** Who is asking, supplied by Harness from the authenticated call and never by the request. */
export interface MailCaller {
  kind: 'session' | 'job' | 'device' | 'operator';
  /** Stable across a restart: a conversation's own id, a job's id or a paired device's id. */
  ownerKey: string;
  instanceId?: string;
  runId?: string;
}

export type MailWatchState = 'pending' | 'watching' | 'matched' | 'done' | 'expired' | 'cancelled' | 'blocked';
export type MailWatchEnd = 'matched' | 'no-match' | 'incomplete-check' | 'cancelled' | 'permission-lost' | 'session-ended';

export interface MailWatchReceipt {
  watchId: string;
  scopeRef: string;
  route: MailRoute;
  purpose: MailPurpose;
  state: MailWatchState;
  end: MailWatchEnd | null;
  startsAt: number;
  expiresAt: number | null;
  coveredThrough: number | null;
}

/**
 * `held` waits for its hours or a pause; `claimed` has an attempt in flight; `received` means the recipient has it;
 * `completed` means the recipient's work finished; `uncertain` and `review` need a person; `observed` is a trial count.
 */
export type MailDeliveryState =
  | 'held' | 'pending' | 'claimed' | 'received' | 'completed' | 'uncertain' | 'review' | 'cancelled' | 'observed';

export interface MailMatchSummary {
  matchId: string;
  batchId: string | null;
  purpose: MailPurpose;
  receivedAt: number | null;
  /** Groups messages about one case without saying what the case is. */
  caseRef: string | null;
  state: MailDeliveryState;
  /** Another rule already owns the work for this message; a review may still mention it. */
  ownedElsewhere: boolean;
  /** What was last reported about it, including by an earlier attempt of the same job that did not finish. */
  reported?: MailDeliveryOutcome;
  /** Harness will not open this one. A review can only say that it came, and where. */
  keptBack?: { reason: MailKeptBackReason; mailbox: string };
}

export type MailKeptBackReason = 'possible-sign-in-code' | 'headers-unclear';

/** The only message details a matched recipient gets from Harness itself. */
export interface MailApprovedFields {
  matchId: string;
  purpose: MailPurpose;
  receivedAt: number | null;
  reference: string | null;
  buildOutcome: 'succeeded' | 'failed' | 'unknown' | null;
  /** Lets a recipient that already has this mailbox open the message with its own tools; absent otherwise. */
  messageId?: string;
}

export interface MailReviewItem {
  matchId: string;
  scopeRef: string;
  purpose: MailPurpose;
  receivedAt: number | null;
  reason: MailReviewReason;
  watchIds: string[];
}

export type MailReviewReason =
  | 'two-rules-match' | 'headers-unclear' | 'possible-sign-in-code' | 'possible-copy' | 'found-after-reset' | 'arrived-long-ago'
  | 'recipient-gone' | 'rule-ended' | 'delivery-uncertain' | 'not-finished';

/** One folder behind a scheduled review, and how much of it was actually read. */
export interface MailCoverage {
  mailbox: string;
  /** Every message received before this has been checked. */
  coveredThrough: number | null;
  /** True only when the folder was read right up to the review's cut-off. Otherwise never call it empty. */
  complete: boolean;
}

export interface MailCollection {
  batchId: string | null;
  items: MailMatchSummary[];
  /** Present for a scheduled review. */
  coverage?: MailCoverage[];
  /** Emails that did not fit in this scheduled review and join the next one. */
  moreWaiting?: number;
}

export interface MailWatchService {
  register(caller: MailCaller, input: MailWatchRequest): MailWatchReceipt;
  status(caller: MailCaller, watchId: string): MailWatchReceipt;
  cancel(caller: MailCaller, watchId: string): MailWatchReceipt;
  collect(caller: MailCaller): MailCollection;
  readMatch(caller: MailCaller, matchId: string, signal: AbortSignal): Promise<MailApprovedFields>;
  acknowledge(caller: MailCaller, result: MailDeliveryResult): void;
}

// ---- What the Automations page and a conversation show. No address, and nothing taken from an email. ----

export interface MailFolderView extends MailSourceStatus {
  /** The paired home base that reads this folder, or null when this computer does. */
  readBy: string | null;
  /** Matches not yet handed over. */
  waiting: number;
  oldestWaitingAt: number | null;
  /** `to` is a job's name, or null for a session. */
  /** `dismissed` when James gave it to nobody. */
  lastMatch: { at: number; to: string | null; state: MailDeliveryState | 'dismissed' } | null;
  /** How long the last interruption took to clear. */
  lastRecoveryMs: number | null;
}

export interface MailRuleView {
  watchId: string;
  jobId: string;
  /** Null when the job no longer exists. */
  jobName: string | null;
  route: 'project' | 'digest';
  scopeRef: string;
  purpose: MailPurpose;
  /** `trial` counts matches only, and its job still runs as it did before. */
  mode: MailSourceMode;
  paused: boolean;
  expiresAt: number | null;
  waiting: number;
  oldestWaitingAt: number | null;
  observedMatches: number;
}

export interface MailWaitView {
  watchId: string;
  mailbox: string;
  purpose: MailPurpose;
  /** `watching` only once the folder has been read; `matched` means an email is on its way to the session. */
  state: Extract<MailWatchState, 'pending' | 'watching' | 'matched'>;
  expiresAt: number;
  /** The open session that is waiting, if it is open. */
  instanceId: string | null;
  /** Set for a wait made on a paired computer. */
  deviceName: string | null;
}

/** A message only James can place. */
export interface MailReviewView extends MailReviewItem {
  mailbox: string;
  /** The rules it could go to. Empty when it can only be dismissed. */
  choices: { watchId: string; label: string }[];
}

export type MailFaultKind =
  | 'connection-lost' | 'permission-changed' | 'folder-missing' | 'cannot-save' | 'not-checked' | 'reader-stopped'
  | 'may-have-missed' | 'queue-old' | 'too-many-starts' | 'job-off' | 'cannot-collect' | 'session-stuck' | 'session-limited' | 'not-started' | 'home-base-link' | 'cannot-read-saved';

export interface MailFault {
  /** The same fault keeps its id until it clears. */
  id: string;
  kind: MailFaultKind;
  /** What happened and what to do, ready to show. */
  message: string;
  since: number;
  scopeRef?: string;
  jobId?: string;
}

/** What the "Needs you" list shows about email. */
export interface MailAttention {
  faults: MailFault[];
  /** Emails waiting for James to decide who gets them, and since when. */
  reviews: number;
  reviewsSince: number | null;
}

export interface MailWatchTotals {
  /** Matches handed over in the last 30 days, and the middle and slowest time each took from being found. */
  handedOver: number;
  typicalHandOverMs: number | null;
  slowestHandOverMs: number | null;
  /** The same email found again and not acted on twice. */
  duplicatesPrevented: number;
  /** Reviews that found nothing new, so no AI was started. */
  emptyReviewsSkipped: number;
}

export interface MailWatchOverview {
  folders: MailFolderView[];
  /** Mail connections on this computer whose folders can be added. */
  connections: { connectorId: string; name: string }[];
  /** Paired home bases. When there is one, folders are added there and not here. */
  homeBases: string[];
  /** Why a paired home base can't read email for this computer, ready to show. */
  homeBaseNote: string | null;
  rules: MailRuleView[];
  waits: MailWaitView[];
  reviews: MailReviewView[];
  faults: MailFault[];
  /** Paired computers, and the folders each may wait on. */
  devices: { deviceId: string; label: string; folders: string[] }[];
  totals: MailWatchTotals;
}

export interface MailPreviewResult {
  outcome: 'nothing' | 'one' | 'review';
  /** One plain sentence saying what would happen. */
  summary: string;
  /** Each rule or wait that matched, and which parts of the message it matched on. */
  matched: { watchId: string; label: string; because: string[]; acts: boolean }[];
}

/** What the command line is told. Names and counts only: no address, subject or filter. */
export interface MailCommandReply {
  /** What was done, or what would happen to an invented message. Null when only looking. */
  message: string | null;
  /** Null unless looking: listing them asks the local mail server, which can be slow. */
  connections: { connectorId: string; name: string }[] | null;
  /** All of Harness is paused, so nothing is read or handed over, and no problem is listed. */
  isPaused: boolean;
  folders: Pick<MailFolderView, 'scopeRef' | 'label' | 'readBy' | 'mode' | 'paused' | 'health' | 'coveredThrough' | 'activeWatches' | 'observedMatches' | 'waiting'>[];
  rules: Pick<MailRuleView, 'watchId' | 'jobId' | 'jobName' | 'route' | 'scopeRef' | 'purpose' | 'mode' | 'paused' | 'expiresAt' | 'observedMatches' | 'waiting'>[];
  problems: { message: string; since: number }[];
}
