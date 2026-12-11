/**
 * What the spare-usage service needs from the rest of the app, and what it tells the pages. The service holds no
 * Electron, database or Linear import of its own: `spare-usage-service-singleton.ts` supplies the real ones and the
 * tests supply fakes.
 */
import type { PlanQueueAccountRules, PlanQueueLinearTeam } from '@contracts/schemas/plan-queue';
import type { Automation, AutomationRun } from '../../shared/types/automation.types';
import type { Instance } from '../../shared/types/instance.types';
import type { ProviderAccountProfile } from '../../shared/types/provider-account.types';
import type { ProviderQuotaSnapshot } from '../../shared/types/provider-quota.types';
import type { OpenTicketAskKind } from '../plan-queue/plan-queue-linear-ticket-store';
import type { SpareTimeRunInput } from '../plan-queue/plan-queue-spare-time-run';
import type { LiveTicketRead } from '../plan-queue/plan-queue-ticket-guard';
import type { PlanQueueItem, PlanQueueRun } from '../plan-queue/plan-queue.types';
import type { SpareTimeClaimStore } from './spare-time-claim-store';
import type { SpareQueue } from './spare-time-queue';
import type { SpareUsageDecision } from './spare-usage-decision';

/**
 * The only automations the service still touches: the ones stage 1 tied to an account (an automation whose action names
 * `accountProfileId`). It finds them at start-up, stops their runs and deletes them. It creates none.
 */
export interface SpareUsageAutomations {
  /** Every automation whose action is tied to an account. */
  listTied(): Promise<Automation[]>;
  /** The page's own four steps, in order: delete, forget the sessions, deactivate the schedule, announce the delete. */
  remove(automationId: string): Promise<void>;
  runsOf(automationId: string): AutomationRun[];
  stopRun(runId: string, reason: string): boolean;
}

/** The part of a session the service reads. */
export type SpareUsageSession = Pick<Instance, 'id' | 'provider' | 'status' | 'accountProfileId' | 'accountRouteOrigin' | 'metadata' | 'parentId'>;

export interface SpareUsageInstances {
  get(instanceId: string): SpareUsageSession | undefined;
  all(): readonly SpareUsageSession[];
  /** The session was created with a first message (a person's or anyone's; the caller decides whether it counts). */
  hasFirstMessage(instanceId: string): boolean;
  /** Ends a session that is still alive. */
  stop(instanceId: string): Promise<void>;
  /** An extra "this chat is a machine's" check, for the shared unattended-work rule. */
  isMachineSession(instanceId: string): boolean;
  onInputStarted(listener: (event: { instanceId: string; autoContinuation: boolean }) => void): () => void;
  onCreated(listener: (instanceId: string) => void): () => void;
  /** A session's status changed. The account of a new session is known once it leaves 'initializing'. */
  onStateChanged(listener: (instanceId: string) => void): () => void;
}

/** What the held ticket table says about a claimed ticket: the text's hash as it was frozen, and where it belongs. */
export interface SpareTicketRecord {
  approvedHash: string;
  approvedTitle: string;
  teamId: string;
  projectId: string;
}

/** The Plan Queue, narrowed to what a spare-time claim needs. */
export interface SpareUsagePlanQueue {
  /** Makes the run and, in the same transaction, the claim and its Linear writes. Throws a refusal in Harness's own words. */
  startRun(input: SpareTimeRunInput): Promise<void>;
  /** Stops a run and sets its work aside, keeping the branch. */
  stopRun(runId: string, reason: string): Promise<void>;
  getRun(runId: string): PlanQueueRun | null | undefined;
  getItem(itemId: string): PlanQueueItem | null | undefined;
  /** The held text of the claimed ticket, or undefined when no row is held for the job. */
  ticketRecord(itemId: string): SpareTicketRecord | undefined;
  /** A run changed state. */
  onChanged(listener: () => void): () => void;
  /**
   * Told once for each job whose ticket changed, went or lost its text, when the Plan Queue's own check finds it before a
   * session is told. `null` takes the handler away.
   */
  setChangeHandler(handler: ((itemId: string, kind: OpenTicketAskKind) => void) | null): void;
}

export interface SpareUsageDependencies {
  now(): number;
  /** Null when the loop-store database is not available. */
  claims(): SpareTimeClaimStore | null;
  /** The tickets in a ready status, in order. Reads Linear: a read that fails throws. */
  queue: { read(options?: { refresh?: boolean }): Promise<SpareQueue> };
  linear: {
    /** One ticket as Linear holds it now (short identifier). Throws when Linear cannot be read. */
    readTicket(identifier: string): Promise<LiveTicketRead>;
    /** Tells the Linear connection a read failed, so it checks itself again. */
    noteReadFailure(): void;
  };
  outbox: {
    /** Sends every Linear write that is due, in order. Never throws for a Linear failure. */
    sendDue(): Promise<void>;
    /** The ticket's writes that are not yet sent. */
    openWrites(linearId: string): readonly { claimId: string; op: 'move' | 'comment' }[];
    /** The ticket's writes Harness gave up on after they kept failing. */
    gaveUpWrites(linearId: string): readonly { claimId: string; op: 'move' | 'comment' }[];
  };
  planQueue: SpareUsagePlanQueue;
  quota: {
    snapshot(provider: string, accountProfileId: string): ProviderQuotaSnapshot | null;
    /** A forced reading for one account. The result arrives as an update. */
    refresh(provider: string, accountProfileId: string): Promise<unknown>;
    onUpdated(listener: (snapshot: ProviderQuotaSnapshot) => void): () => void;
  };
  accounts(): readonly ProviderAccountProfile[];
  settings: {
    paidCreditsAllowed(): boolean;
    /** The model a spare run's worker of this provider starts on: the run names none, so a new session's default. */
    workerModel(provider: string): string | undefined;
    accountRules(): PlanQueueAccountRules;
    teams(): readonly PlanQueueLinearTeam[];
    /** Whether the team's rules let this provider see its ticket text. A team with no saved rules allows none. */
    providerAllowed(team: PlanQueueLinearTeam | undefined, provider: string): boolean;
  };
  automations: SpareUsageAutomations;
  instances: SpareUsageInstances;
  /** Whether "Pause everything" and the workload check let work start; the reason when they do not. */
  admission(): { allowed: true } | { allowed: false; reason: string };
}

/** One account as the Accounts page and the Spare time list show it. */
export interface SpareAccountStatus {
  provider: string;
  accountProfileId: string;
  label: string;
  decision: SpareUsageDecision;
  /** "Pause everything" or the workload check is closed; the sentence says which. */
  held: { reason: string } | null;
  /** The account may start work, but no approved ticket is waiting that its provider may see. */
  noApprovedTickets: boolean;
  /** Linear could not be read the last time it was asked; a plain sentence, never ticket text. */
  linearProblem: string | null;
  /** The claim table is unavailable, so the service does nothing. */
  noTicketStore: boolean;
  runningJobs: number;
  /** Tickets landed on this account since its week began. */
  finishedThisWeek: number;
}

export type StopTicketResult =
  | { kind: 'stopping' }
  | { kind: 'refused'; reason: string };
