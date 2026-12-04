/**
 * What the spare-usage service needs from the rest of the app, and what it tells the pages. The service holds no
 * Electron, database or Linear import of its own: `spare-usage-service-singleton.ts` supplies the real ones and the
 * tests supply fakes.
 */
import type { PlanQueueAccountRules, PlanQueueLinearTeam } from '@contracts/schemas/plan-queue';
import type { Automation, AutomationFireOutcome, AutomationRun, CreateAutomationInput } from '../../shared/types/automation.types';
import type { Instance } from '../../shared/types/instance.types';
import type { ProviderAccountProfile } from '../../shared/types/provider-account.types';
import type { ProviderQuotaSnapshot } from '../../shared/types/provider-quota.types';
import type { AutomationFireOptions } from '../automations/automation-runner';
import type { SpareTimeConfirmService } from './spare-time-confirm';
import type { SpareTimeTicket, SpareTimeTicketStore } from './spare-time-ticket-store';
import type { SpareUsageDecision } from './spare-usage-decision';

/** The automation side: the store, the runner and the events, narrowed to what a spare job uses. */
export interface SpareUsageAutomations {
  /** Creates the job's automation with no next fire time (the scheduler never picks it up) and announces it as the Automations page's create does. */
  create(input: CreateAutomationInput): Promise<Automation>;
  get(automationId: string): Promise<Automation | null>;
  /** The page's own four steps, in order: delete, forget the sessions, deactivate the schedule, announce the delete. */
  remove(automationId: string): Promise<void>;
  /** Every automation whose action is tied to an account. */
  listTied(): Promise<Automation[]>;
  runsOf(automationId: string): AutomationRun[];
  getRun(runId: string): AutomationRun | null;
  /** Ends runs still waiting to start, so a held fire cannot start after its automation is deleted. */
  cancelPending(automationId: string): void;
  fire(automationId: string, options: AutomationFireOptions): Promise<AutomationFireOutcome>;
  stopRun(runId: string, reason: string): boolean;
  onRunTerminal(listener: () => void): () => void;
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

export interface SpareUsageDependencies {
  now(): number;
  /** Null when the loop-store database is not available. */
  store(): SpareTimeTicketStore | null;
  confirm: Pick<SpareTimeConfirmService, 'checkBeforeStart'>;
  quota: {
    snapshot(provider: string, accountProfileId: string): ProviderQuotaSnapshot | null;
    /** A forced reading for one account. The result arrives as an update. */
    refresh(provider: string, accountProfileId: string): Promise<unknown>;
    onUpdated(listener: (snapshot: ProviderQuotaSnapshot) => void): () => void;
  };
  accounts(): readonly ProviderAccountProfile[];
  settings: {
    paidCreditsAllowed(): boolean;
    accountRules(): PlanQueueAccountRules;
    teams(): readonly PlanQueueLinearTeam[];
  };
  automations: SpareUsageAutomations;
  instances: SpareUsageInstances;
  /** Whether "Pause everything" and the workload check let an automation run start; the reason when they do not. */
  admission(): { allowed: true } | { allowed: false; reason: string };
  /** Where the job works (the linked folder, or one of its own, made now). */
  resolveFolder(row: SpareTimeTicket): Promise<string>;
  /** The run's final answer from its output file, or null when the file is missing or unreadable. */
  readAnswer(run: AutomationRun): Promise<string | null>;
}

/** Why no new job starts on an account, beyond the decision's own reason. */
export type SpareUsageHold = 'paused' | 'workload' | null;

/** One account as the Accounts page and the Spare time list show it. */
export interface SpareAccountStatus {
  provider: string;
  accountProfileId: string;
  label: string;
  decision: SpareUsageDecision;
  /** "Pause everything" or the workload check is closed; the sentence says which. */
  held: { reason: string } | null;
  /** The account may start jobs, but no confirmed ticket is waiting that its provider may see. */
  noConfirmedTickets: boolean;
  /** Linear could not be read the last time a ticket was checked; a plain sentence, never ticket text. */
  linearProblem: string | null;
  /** The ticket table is unavailable, so the service does nothing. */
  noTicketStore: boolean;
  runningJobs: number;
  /** Tickets finished on this account since its week began. */
  finishedThisWeek: number;
}

export type StopTicketResult =
  | { kind: 'stopping' }
  | { kind: 'refused'; reason: string };
