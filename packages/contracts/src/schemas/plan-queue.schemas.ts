/**
 * Plan Queue Zod schemas — IPC payloads, MCP tool arguments and DTOs.
 *
 * The queue runs one worker instance per plan/livetest document and has a
 * separate verifier instance judge it. See
 * docs/plans/2026-09-18-plan-queue_spec_completed.md.
 */
import { z } from 'zod';
import { PlanQueueCapabilityGapSchema } from './plan-queue-capability.schemas';
import { PlanQueueLinearRunQuerySchema } from './plan-queue-linear-run.schemas';
import { PlanQueueDecisionSchema, PlanQueueQuestionSchema, PlanQueueTriageRecordSchema } from './plan-queue-triage.schemas';
export * from './plan-queue-capability.schemas';
export * from './plan-queue-goal.schemas';

// The saved per-folder checklist and the folder list, in their own file to keep this one under the size limit.
export * from './plan-queue-folders.schemas';
export * from './plan-queue-linear.schemas';
export * from './plan-queue-linear-links.schemas';
export * from './plan-queue-linear-teams.schemas';
export * from './plan-queue-linear-connection.schemas';
export * from './plan-queue-linear-run.schemas';
export * from './plan-queue-linear-preview.schemas';
export * from './plan-queue-ticket-ask.schemas';
export * from './plan-queue-triage.schemas';
export * from './plan-queue-set-aside.schemas';

// -------------------------------------------------------------------------
// Enum schemas
// -------------------------------------------------------------------------

export const PlanQueueKindSchema = z.enum(['plans', 'livetests', 'tickets', 'goals']);
/** Where an item's work comes from: markdown files, Linear tickets or a goal's rounds (`plan-queue-work-source.ts`). */
export const PlanQueueSourceKindSchema = z.enum(['markdown', 'linear', 'goal']);

export const PlanQueueRunStatusSchema = z.enum(['running', 'paused', 'completed', 'cancelled']);

export const PlanQueueItemStateSchema = z.enum([
  'discovered',
  'needs-answer',
  'queued',
  'preparing',
  'working',
  'fixing',
  'awaiting-slot',
  'verifying',
  'landing',
  'landed',
  'parked',
  'skipped',
]);

export const PlanQueueParkReasonSchema = z.enum([
  'round-limit',
  'verifier-unreliable',
  'no-diverse-verifier',
  'worker-error',
  'triage-failed',
  'worktree-error',
  'merge-conflict',
  'land-blocked',
  'provider-limit',
  'cancelled',
  'no-progress',
  'restart-loop',
  'stuck-on-same-finding',
  'check-hung',
  'missing-document',
  'stopped-by-harness',
  'needs-setup', 'needs-james',
  // The job would undo a change made directly on the base branch after its plan was written; only James may land it.
  'undoes-direct-change',
]);

export const PlanQueueRoleSchema = z.enum(['triage', 'worker', 'verifier']);

const PlanQueueReasoningEffortSchema = z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'workflow']);

/** Provider-level options shared by route validation and the editor. Codex models narrow these further. */
export const PLAN_QUEUE_PROVIDER_EFFORTS: Readonly<Record<string, readonly z.infer<typeof PlanQueueReasoningEffortSchema>[]>> = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max', 'workflow'],
  codex: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  copilot: ['low', 'medium', 'high', 'xhigh'],
};

export const PlanQueueFindingSeveritySchema = z.enum(['critical', 'high', 'medium', 'low']);

/** What a finding needs: a code fix, missing setup (`environment`), or an answer only James has. Stored findings without one read as `code`. */
export const PlanQueueFindingKindSchema = z.enum(['code', 'environment', 'needs-human']);

/** Why a check a livetest worker left open is still open. */
export const PlanQueueNeedJamesClassSchema = z.enum(['real', 'policy-gated', 'stale']);

// -------------------------------------------------------------------------
// Value schemas
// -------------------------------------------------------------------------

const IdSchema = z.string().min(1).max(200);
const PathSchema = z.string().min(1).max(4000);

export const PlanQueueFindingSchema = z.object({
  severity: PlanQueueFindingSeveritySchema,
  kind: PlanQueueFindingKindSchema.optional(), // absent = `code`; the flow stores `code` when the verifier gives none
  missing: z.string().trim().min(1).max(2000).optional(),
  summary: z.string().min(1).max(2000),
  /** How sure the verifier is, 0-100 (docs/prompt-engineering-house-style.md). */
  confidence: z.number().int().min(0).max(100),
  file: z.string().max(4000).optional(),
  evidence: z.string().max(8000).optional(),
  // Loose on purpose: a long label must never cost a verdict.
  fault: z.string().trim().min(3).max(80).optional(), // the kind of mistake, in two or three words
  lesson: z.string().trim().min(20).max(400).optional(), // what a later worker should do; absent for a one-off
});

export const PlanQueueGateRunSchema = z.object({
  command: z.string().min(1).max(2000),
  exitCode: z.number().int(),
  head: z.string().max(64).optional(),
  testedTree: z.string().min(1).max(64).optional(),
  checkGroup: z.object({
    id: IdSchema,
    baseTip: z.string().min(1).max(64),
    memberItemIds: z.array(IdSchema).min(2).max(8),
  }).optional(),
  durationMs: z.number().nonnegative().optional(),
  timedOut: z.boolean().optional(),
  ranOn: z.string().max(200).optional(),
  tail: z.string().max(2048).optional(),
  classification: z.enum(['passed', 'failed', 'no-tests-found', 'not-recognised']).optional(),
  baseline: z.enum(['new', 'also-failing-on-base']).optional(),
  failingTests: z.array(z.string().min(1).max(300)).max(20).optional(),
});

export const PlanQueueNeedJamesEntrySchema = z.object({
  check: z.string().min(1).max(2000),
  classification: PlanQueueNeedJamesClassSchema,
  reason: z.string().min(1).max(4000),
});

/** A check the verifier left for live validation: its title as in the worker's report, and why. */
export const PlanQueueDeferredCheckRefSchema = z.object({ title: z.string().trim().min(1).max(500), whyDeferred: z.string().trim().min(1).max(4000) });

/**
 * A plan sentence that a change made directly on the base branch has overtaken: the agent kept the change instead of
 * following the sentence. Never a finding, and never fails a round (docs/plans/2026-11-16-queue-must-not-undo-james-changes_plan.md).
 */
export const PlanQueueStalePlanTextSchema = z.object({
  commit: z.string().trim().regex(/^[0-9a-f]{7,40}$/i, 'a commit hash'),
  step: z.number().int().positive().max(1000).nullable().optional(),
  sentence: z.string().trim().min(1).max(2000),
});
const StalePlanTextListSchema = z.array(PlanQueueStalePlanTextSchema).max(50).optional();

export const PlanQueueVerdictSchema = z.object({
  verdict: z.enum(['PASS', 'FAIL']),
  findings: z.array(PlanQueueFindingSchema).max(100).default([]),
  gatesRun: z.array(PlanQueueGateRunSchema).max(50).default([]),
  /**
   * Whether the document may be renamed to its `_completed` name. Always true
   * for a passing plan. A livetest can PASS (its evidence is honest) while
   * checks remain open, in which case this is false and the name stays.
   */
  documentComplete: z.boolean().default(true),
  /** Livetest runs only: every check left as "needs James", classified. */
  needJames: z.array(PlanQueueNeedJamesEntrySchema).max(200).default([]),
  /** Optional only for verdicts persisted by earlier app versions. */
  notChecked: z.array(z.string().trim().min(1).max(2000)).max(200).optional(),
  /** Plans only: what a PASS leaves for live validation, and how many criteria it judged (the deferral share). Absent on older verdicts. */
  deferredChecks: z.array(PlanQueueDeferredCheckRefSchema).max(50).optional(), criteriaTotal: z.number().int().positive().max(1000).optional(),
  stalePlanText: StalePlanTextListSchema,
});

/**
 * A spec file inside the project, by its path from the project's top: never an option, a full path, or a path with a
 * `.`, `..` or empty step, so the text checked here is the text that runs.
 */
const RerunSpecPathSchema = z.string().max(500).regex(
  /^(?!-)(?!(?:.*\/)?\.{0,2}(?:\/|$))[^\\:\0\r\n]+\.(?:spec|test)\.[cm]?[jt]sx?$/,
  'each entry must be a spec file path relative to the project, such as src/main/example.spec.ts');

/** What a worker says it did when it reports its work ready (`plan_queue_report_ready`). */
export const PlanQueueWorkerReportSchema = z.object({
  capabilityGaps: z.array(PlanQueueCapabilityGapSchema).max(8).optional(),
  /** Two or three plain sentences for a human. */
  summary: z.string().trim().min(1).max(4000),
  /** Notes on what was built. */
  asBuilt: z.string().trim().min(1).max(20000),
  /** The commands the worker ran, with their exit codes. */
  checksRun: z.array(z.object({ command: z.string().min(1).max(2000), exitCode: z.number().int() })).max(100),
  /** Checks that need a rebuilt app, a person or an outside service, written down with their reason. */
  deferredChecks: z.array(z.object({
    title: z.string().trim().min(1).max(500),
    steps: z.string().trim().min(1).max(8000),
    expectedResult: z.string().trim().min(1).max(4000),
    whyDeferred: z.string().trim().min(1).max(4000),
  })).max(50),
  /** Problems found outside the job's scope. */
  followUps: z.array(z.string().trim().min(1).max(2000)).max(50),
  /** Everything the step asks for is already on the base branch and nothing was changed. Optional: reports stored before it still parse. */
  nothingToChange: z.boolean().optional(),
  stalePlanText: StalePlanTextListSchema,
  /** Spec files Harness is asked to run, before checking the work, on the computer where the post-merge check failed. */
  rerunSpecs: z.array(RerunSpecPathSchema).max(20).optional(),
});

/**
 * One provider/account choice for queue sessions. `accountProfileIds` fences a
 * Claude/Codex/OpenCode session to those pool accounts (the pool still picks
 * among them and may only fail over inside them); absent = the pool's own
 * automatic choice. `copilotProfileId` pins a Copilot account; absent = the
 * Copilot routing rules decide.
 */
export const PlanQueueRouteChoiceSchema = z.object({
  provider: z.string().trim().min(1).max(50),
  model: z.string().trim().min(1).max(200).optional(),
  /** Missing preserves the app default on existing routes; null explicitly selects the CLI default. */
  reasoningEffort: PlanQueueReasoningEffortSchema.nullable().optional(),
  accountProfileIds: z.array(z.string().min(1).max(100)).max(20).optional(),
  copilotProfileId: z.string().min(1).max(100).optional(),
}).strict();

/**
 * Which providers and accounts a run's sessions may use. `workers` is ranked:
 * each new worker session starts on the first choice with usage left. An
 * empty `workers` list = the session that starts the run (its provider, model
 * and account). An empty `verifiers` list = automatic checker selection.
 */
export const PlanQueueRoutingSchema = z.object({
  workers: z.array(PlanQueueRouteChoiceSchema).max(10),
  verifiers: z.array(PlanQueueRouteChoiceSchema).max(10),
  /**
   * Where a document goes, once, when its worker fails every verification
   * round. Absent = park it and wait for James.
   */
  stepUp: PlanQueueRouteChoiceSchema.optional(),
  /**
   * Set by the coordinator on a run's routing, never in the saved setting:
   * where the checker list came from. Only James's saved choice ('saved') may
   * replace the licence-pinned work Copilot seat in a protected folder; a
   * per-run list ('run') comes from an agent's tool call and may not.
   */
  checkersChosenBy: z.enum(['saved', 'run']).optional(),
}).strict();

export const DEFAULT_PLAN_QUEUE_ROUTING: PlanQueueRouting = { workers: [], verifiers: [] };

/**
 * One signed-in account. The provider is part of the reference because pool
 * profile ids and Copilot profile ids are separate namespaces.
 */
export const PlanQueueAccountRefSchema = z.object({
  provider: z.enum(['claude', 'codex', 'opencode', 'copilot']),
  accountId: z.string().min(1).max(100),
}).strict();

/**
 * James's account rules for Plan Queue sessions. `never` is a hard rule; `last`
 * is a preference that uses the account only when nothing else can run. An
 * account can be on one list, once.
 */
export const PlanQueueAccountRulesSchema = z.object({
  never: z.array(PlanQueueAccountRefSchema).max(50),
  last: z.array(PlanQueueAccountRefSchema).max(50),
}).strict().refine((rules) => {
  const keys = [...rules.never, ...rules.last].map((ref) => `${ref.provider}:${ref.accountId}`);
  return new Set(keys).size === keys.length;
}, { message: 'An account can be on the never-use list or the use-last list, once.' });

export const DEFAULT_PLAN_QUEUE_ACCOUNT_RULES: PlanQueueAccountRules = { never: [], last: [] };


export const PlanQueueRunConfigSchema = z.object({
  /** Explicit repair authority, limited to this run's canonical repository. Absent means handoff only. */
  capabilityRepairRepository: z.string().min(1).max(4000).optional(),
  /** Limits that authority to these jobs of the run, as "Go with your recommendations" gives it. Absent means every job. */
  capabilityRepairItemIds: z.array(z.string().min(1).max(200)).max(2000).optional(),
  /** Coordinator-owned: the blocked repair this ordinary run builds the missing prerequisite for. */
  correctsRepairId: z.string().min(1).max(200).optional(),
  /** Coordinator-owned derived-run identity. Never accepted from an agent's start arguments. */
  capabilityRepairId: z.string().min(1).max(200).optional(),
  /** Original account restrictions remain in force if global rules are later relaxed. */
  capabilityRepairAccountRules: PlanQueueAccountRulesSchema.optional(),
  /** Provider exclusions when the source run began; absent on older persisted runs. */
  startingProviderExclusions: z.array(z.string().trim().min(1).max(50)).max(50).optional(),
  /** Coordinator-owned exclusions inherited by a derived repair, alongside current settings. */
  capabilityRepairExcludedProviders: z.array(z.string().trim().min(1).max(50)).max(50).optional(),
  /**
   * Coordinator-owned: a session working on a Linear ticket started the run, so its sessions get no Linear tools either
   * and run only on Claude or Codex. Never accepted from an agent's start arguments.
   */
  linearRunSession: z.literal(true).optional(),
  /**
   * Coordinator-owned: the Linear teams of the ticket runs a capability repair is for. Its sessions use only the providers
   * every one of these teams allows, read live, as a ticket run's do. Never accepted from an agent's start arguments.
   */
  capabilityRepairLinearTeams: z.array(z.object({ teamId: z.string().min(1).max(200), teamKey: z.string().min(1).max(100) }).strict()).min(1).max(200).optional(),
  glob: z.string().max(1000).optional(),
  workerSlots: z.number().int().min(1).max(8),
  verificationSlots: z.number().int().min(1).max(8),
  checkBatchSize: z.number().int().min(1).max(8).optional(),
  maxRounds: z.number().int().min(1).max(10),
  maxLoadAverage: z.number().positive().max(1000),
  /** Deterministic commands the coordinator runs after merging a moved `main`. */
  postMergeGate: z.array(z.string().min(1).max(2000)).max(10),
  /** Checks Harness runs before independent review (the canonical checklist by default). */
  verifierGates: z.array(z.string().min(1).max(2000)).max(20),
  relaxSettings: z.boolean(),
  /** Branch verified work lands on; fixed when the run starts. */
  baseBranch: z.string().min(1).max(500).optional(),
  /** The starting session's route, retained when its session is gone or the run changes routing. */
  startingSessionRoute: z.object({
    provider: z.string().optional(), currentModel: z.string().optional(),
    accountProfileId: z.string().optional(), copilotAccountProfileId: z.string().optional(),
  }).optional(),
  /** Effective providers and accounts for future sessions. Absent on older runs. */
  routing: PlanQueueRoutingSchema.optional(),
  /** Every job of this run stays on this Mac (its browser and Harness tools), even when another computer takes Plan Queue jobs. Absent on older runs means false. */
  keepOnThisMac: z.boolean().optional(),
  /** The Linear query of a `tickets` run: ids and hashes only, never ticket text. Set only by the Linear start (the Plan Queue page's, or `aio-mcp plan-queue start-tickets`) and the spare-time start. */
  linear: PlanQueueLinearRunQuerySchema.optional(),
  /** Harness ends the run itself at this time (epoch milliseconds): the nightly live-check run. Absent on every other run. */
  scheduledWindow: z.object({ endsAt: z.number().int() }).optional(),
  /** The last cancel was Harness's own (an end time, a spare-time stop, a repair nothing waited for any more), not a person's. */
  cancelledByHarness: z.boolean().optional(),
});

// -------------------------------------------------------------------------
// DTOs (main → renderer)
// -------------------------------------------------------------------------

export const PlanQueueSpendSchema = z.object({ tokens: z.number().int().nonnegative(), costUsd: z.number().nonnegative().finite(), exactUsd: z.number().nonnegative().finite(), unpricedTokens: z.number().int().nonnegative().optional() });

/** What the scheduler found on its latest pass when it did not start a job's checks. */
export const PlanQueueCheckWaitSchema = z.enum([
  'other-checks', 'computer-busy', 'harness-held', 'run-on-hold', 'tidying-up', 'trying-later', 'checked-together', 'no-free-folder',
]);

/**
 * A step the queue runs itself, with no session to show for it: its own checks, the landing checks, or a wait for
 * either. `startedAt` comes from stored history, so it is still right after a restart; null when no row records it.
 * `checkWait` is absent until the scheduler has looked at the job.
 */
export const PlanQueueItemStageSchema = z.object({
  name: z.enum(['checks', 'landing', 'waiting-for-checks', 'waiting-to-land', 'waiting-for-edits']),
  startedAt: z.number().int().nullable(),
  checkWait: PlanQueueCheckWaitSchema.optional(),
  /** The scheduler's specific reason when it could not choose a computer for these checks. */
  routeWait: z.string().min(1).max(500).optional(),
});

export const PlanQueueRoundActivitySchema = z.object({
  round: z.number().int().positive(),
  workerInstanceId: IdSchema,
  recordedAt: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  outputCharacters: z.number().int().nonnegative(),
  statusOnlyTurns: z.number().int().min(0).max(1),
});

/** Most characters of an item's planning note; older lines are dropped first (`appendPlanningNote`). */
export const PLANNING_NOTE_LIMIT = 4000;

export const PlanQueueItemDtoSchema = z.object({
  /** Last 100 observed worker turns; absent on older app versions. */
  roundActivity: z.array(PlanQueueRoundActivitySchema).max(100).optional(),
  spend: PlanQueueSpendSchema.nullable().optional(),
  id: IdSchema,
  runId: IdSchema,
  /** The source's reference for the work: the absolute path of the document for markdown. */
  sourceRef: PathSchema,
  /** Absent means markdown. */
  sourceKind: PlanQueueSourceKindSchema.optional(),
  /** The name to show for the work when its reference is not a file name (a ticket's identifier and approved title). */
  title: z.string().max(300).optional(),
  /** Present for one step of a plan that runs one job per step: its number, its place among the run's jobs for the plan, and the step it waits for. */
  step: z.object({
    number: z.number().int().min(0),
    position: z.number().int().min(1),
    of: z.number().int().min(1),
    waitingFor: z.number().int().min(0).nullable(),
  }).optional(),
  state: PlanQueueItemStateSchema,
  round: z.number().int().min(0),
  /** Rounds checked across every attempt at this document, sent only when more than `round`. */
  totalRounds: z.number().int().min(0).optional(),
  erroredRounds: z.number().int().min(0),
  branchName: z.string().max(500).nullable(),
  worktreePath: z.string().max(4000).nullable(),
  baseCommit: z.string().max(64).nullable(),
  checkpointCommit: z.string().max(64).nullable(),
  landedCommit: z.string().max(64).nullable(),
  workerInstanceId: z.string().max(200).nullable(),
  verifierInstanceId: z.string().max(200).nullable(),
  question: PlanQueueQuestionSchema.nullable(),
  answer: z.string().max(2000).nullable(),
  /** What James answered while the job was set aside, in his own words, oldest first; absent when nothing. */
  jamesAnswers: z.array(z.object({ question: z.string().max(2000), words: z.string().max(2000), at: z.number().int() })).max(50).optional(),
  /** His answers cover everything this set-aside job was waiting for him to say. */
  jamesAnswered: z.boolean().optional(),
  parkReason: PlanQueueParkReasonSchema.nullable(),
  detail: z.string().max(8000).nullable(),
  /** What Harness did with planning files the worker left in its work folder; outlasts `detail`. Absent when none. */
  planningNote: z.string().max(PLANNING_NOTE_LIMIT).optional(),
  /** Set by Discard; the job leaves the Set aside list. */
  discardedAt: z.number().int().nullable().optional(),
  discardedBy: z.string().max(500).nullable().optional(),
  /** When Undo stops being possible; null when no work was kept. */
  discardRefExpiresAt: z.number().int().nullable().optional(),
  heldAt: z.number().int().nullable().optional(),
  /** Present on a held job waiting for its provider's usage or for an account that can start it, not paused by James. `nextTry` is a 24-hour clock time. */
  heldFor: z.object({ kind: z.enum(['usage', 'account']), nextTry: z.string().max(20).nullable() }).optional(),
  pendingInstruction: z.string().nullable().optional(),
  /** When the document was handed to the run's step-up worker; null = never. */
  steppedUpAt: z.number().int().nullable().optional(),
  /** Present only while the item is in a step with no session (PlanQueueItemStageSchema). */
  stage: PlanQueueItemStageSchema.nullable().optional(),
  verdict: PlanQueueVerdictSchema.nullable(),
  /** The worker's own completion report for its latest turn; null until it reports. */
  workerReport: PlanQueueWorkerReportSchema.nullable().optional(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});

/** Share of a measured group, with the counts behind it. `share` is 0 to 1, or null when nothing was measured. */
const HealthShareSchema = z.object({ count: z.number().int().nonnegative(), of: z.number().int().nonnegative(), share: z.number().min(0).max(1).nullable() });
/** A median over timed events, in milliseconds; null when none were recorded. */
const HealthTimeSchema = z.object({ count: z.number().int().nonnegative(), medianMs: z.number().nonnegative().nullable() });

/**
 * "Queue health": measures computed from the stored events and verdicts over a recent window.
 * Finished attempts only; work still in flight is not counted against the queue.
 */
export const PlanQueueHealthSchema = z.object({
  windowDays: z.number().int().positive(),
  since: z.number().int().nonnegative(),
  attemptsLanded: HealthShareSchema,
  documentsLanded: HealthShareSchema,
  passesNotLanded: HealthShareSchema,
  firstCheckPassed: HealthShareSchema,
  freeSlotToStart: HealthTimeSchema,
  checkTime: HealthTimeSchema,
  /** Checks that ran out of time, out of every check that reached a verdict or ran out of time. */
  timedOutChecks: HealthShareSchema,
  landingTime: HealthTimeSchema.extend({
    syncMs: z.number().nonnegative().nullable(), mergeCheckMs: z.number().nonnegative().nullable(),
    commitCheckMs: z.number().nonnegative().nullable(), publishMs: z.number().nonnegative().nullable(),
  }),
  waiting: z.object({ waitingMs: z.number().nonnegative(), workingMs: z.number().nonnegative(), share: z.number().min(0).max(1).nullable() }),
  setAsideRounds: z.object({ items: z.number().int().nonnegative(), rounds: z.number().int().nonnegative() }),
  /** Jobs on the Set aside list now (not limited to the window). */
  setAsideNow: z.number().int().nonnegative(),
  /** Tests that failed in more than one document, most documents first. */
  repeatFailingTests: z.array(z.object({ test: z.string().min(1).max(300), jobs: z.number().int().min(2) })).max(5),
  /** Findings first raised in round 3 or later, by severity. */
  lateFindings: z.record(PlanQueueFindingSeveritySchema, z.number().int().nonnegative()),
  /** Where full test runs went. Absent when no test machine is set up. */
  testMachine: z.object({
    label: z.string().min(1).max(100),
    /** Of all full runs, those that ran on the test machine. */
    ranThere: HealthShareSchema,
    /** Of full runs that tried the test machine, those that ended up on the Mac. */
    movedToMac: HealthShareSchema,
    /** The latest run couldn't reach the test machine, so tests are running on the Mac. */
    unreachable: z.boolean(),
    /** Of iPhone builds and simulator jobs, those that ran on the test Mac rather than here. */
    iphone: HealthShareSchema,
  }).optional(),
});

export const PlanQueueRunDtoSchema = z.object({
  spend: PlanQueueSpendSchema.nullable().optional(),
  checks: z.object({ runs: z.number().int().nonnegative(), jobs: z.number().int().nonnegative() }).optional(),
  id: IdSchema,
  parentInstanceId: IdSchema,
  /** The parent session's Linear mark keeps the browser and desktop from this run's sessions; a move ends it. */
  ownerWithholdsBrowser: z.boolean().optional(),
  kind: PlanQueueKindSchema,
  workspaceCwd: PathSchema,
  status: PlanQueueRunStatusSchema,
  /** Why the run has stopped starting new work after a shared failure. */
  holdReason: z.string().max(2000).nullable().optional(),
  config: PlanQueueRunConfigSchema,
  workerProvider: z.string().max(100).nullable(),
  /** The effective worker model, including older runs without config.routing. */
  workerModel: z.string().max(200).nullable().optional(),
  /** Settings this run relaxed, while they are in force. */
  relaxedSettings: z.array(z.string().max(200)),
  startedAt: z.number().int(),
  endedAt: z.number().int().nullable(),
  items: z.array(PlanQueueItemDtoSchema),
});

export const PlanQueueAlertSchema = z.object({
  kind: z.enum(['unowned-worktree', 'missing-worktree', 'invalid-worktree', 'unowned-branch']),
  path: z.string().max(4000).optional(),
  branchName: z.string().max(500).optional(),
  itemId: z.string().max(200).optional(),
  reason: z.string().min(1).max(1000).optional(),
  /** Advice only; never grants permission to discard or recover a checkout. */
  suggestedAction: z.string().min(1).max(1000).optional(),
});

// -------------------------------------------------------------------------
// IPC / tool payload schemas
// -------------------------------------------------------------------------

export const PlanQueueStartPayloadSchema = z.object({
  parentInstanceId: IdSchema,
  kind: PlanQueueKindSchema,
  workspaceCwd: PathSchema,
  glob: z.string().max(1000).optional(),
  config: PlanQueueRunConfigSchema.partial().optional(),
});

export const PlanQueuePreviewPayloadSchema = PlanQueueStartPayloadSchema.pick({ workspaceCwd: true, kind: true, glob: true });
export const PlanQueueDiscoveryPreviewSchema = z.object({
  found: z.number().int().nonnegative(),
  hiddenCopies: z.number().int().nonnegative().nullable(),
  hiddenCountComplete: z.boolean(),
});
export type PlanQueueDiscoveryPreview = z.infer<typeof PlanQueueDiscoveryPreviewSchema>;
export type PlanQueuePreviewPayload = z.infer<typeof PlanQueuePreviewPayloadSchema>;

export const PlanQueueGetPayloadSchema = z.object({ runId: IdSchema });

export const PlanQueueDiffstatPayloadSchema = z.object({ itemId: IdSchema });

export const PlanQueueListPayloadSchema = z.object({
  limit: z.number().int().min(1).max(200).optional(),
});

/** James picks one of the question's options, or, when none fits, answers in his own words. */
export const PlanQueueAnswerPayloadSchema = z.union([
  z.object({ itemId: IdSchema, optionId: z.string().min(1).max(50) }).strict(),
  z.object({ itemId: IdSchema, ownAnswer: z.string().trim().min(1).max(2000) }).strict(),
]);

export const PlanQueueControlPayloadSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('pause-all') }),
  z.object({ action: z.literal('resume-all') }),
  z.object({ action: z.literal('set-routing'), runId: IdSchema, routing: PlanQueueRoutingSchema, moveInProgress: z.boolean().optional() }),
  z.object({ action: z.literal('pause'), runId: IdSchema }),
  z.object({ action: z.literal('resume'), runId: IdSchema }),
  z.object({ action: z.literal('cancel'), runId: IdSchema }),
  z.object({ action: z.literal('adopt'), runId: IdSchema }),
  z.object({ action: z.literal('request-handover'), runId: IdSchema }),
  z.object({ action: z.literal('handover'), runId: IdSchema, targetInstanceId: IdSchema }),
  z.object({ action: z.literal('skip-item'), itemId: IdSchema }),
  z.object({ action: z.literal('recheck-readiness'), itemId: IdSchema }),
  z.object({ action: z.literal('resume-item'), itemId: IdSchema }),
  z.object({ action: z.literal('land-anyway'), itemId: IdSchema }),
  z.object({ action: z.literal('retry-landing'), itemId: IdSchema }),
  z.object({ action: z.literal('discard-item'), itemId: IdSchema }),
  z.object({ action: z.literal('restore-discarded'), itemId: IdSchema }),
]);

/** `plan_queue_report_verdict` arguments (snake_case, like the other MCP tools). */
export const PlanQueueReportVerdictArgsSchema = z.object({
  item_id: IdSchema,
  verdict: z.enum(['PASS', 'FAIL']),
  findings: z.array(PlanQueueFindingSchema).max(100).default([]),
  gates_run: z.array(PlanQueueGateRunSchema).max(50).default([]),
  document_complete: z.boolean().default(true),
  need_james: z.array(PlanQueueNeedJamesEntrySchema).max(200).default([]),
  deferred_checks: PlanQueueVerdictSchema.shape.deferredChecks, criteria_total: PlanQueueVerdictSchema.shape.criteriaTotal,
  stale_plan_text: StalePlanTextListSchema,
  not_checked: z.array(z.string().trim().min(1).max(2000).refine(
    value => !/^(?:todo|n\/?a|not run)[.!]?$/i.test(value),
    'Explain what was not checked and why.',
  )).max(200),
});

/** `plan_queue_report_ready` arguments (snake_case at the top level, like the other MCP tools). */
export const PlanQueueReportReadyArgsSchema = z.object({
  capability_gaps: PlanQueueWorkerReportSchema.shape.capabilityGaps,
  item_id: IdSchema,
  summary: PlanQueueWorkerReportSchema.shape.summary,
  as_built: PlanQueueWorkerReportSchema.shape.asBuilt,
  checks_run: PlanQueueWorkerReportSchema.shape.checksRun,
  deferred_checks: PlanQueueWorkerReportSchema.shape.deferredChecks,
  follow_ups: PlanQueueWorkerReportSchema.shape.followUps,
  nothing_to_change: PlanQueueWorkerReportSchema.shape.nothingToChange,
  stale_plan_text: StalePlanTextListSchema,
  rerun_specs: PlanQueueWorkerReportSchema.shape.rerunSpecs,
});

export const PlanQueueReportTriageArgsSchema = z.object({
  run_id: IdSchema,
  records: z.array(PlanQueueTriageRecordSchema).min(1).max(500),
});

/** `RouteChoice` in the MCP tools' snake_case. */
export const PlanQueueRouteChoiceArgsSchema = z.object({
  provider: z.string().trim().min(1).max(50),
  model: z.string().trim().min(1).max(200).optional(),
  effort: PlanQueueReasoningEffortSchema.nullable().optional(),
  account_ids: z.array(z.string().min(1).max(100)).max(20).optional(),
  copilot_account_id: z.string().min(1).max(100).optional(),
}).strict();

/** Strict like the tool's advertised schema: a stale `worker` argument is refused, never silently dropped. */
export const PlanQueueStartArgsSchema = z.object({
  capability_repair_repository: z.string().trim().min(1).max(4000).optional(),
  /** The set-aside repair job this run builds the missing prerequisite for. */
  corrects_item_id: IdSchema.optional(),
  kind: PlanQueueKindSchema,
  glob: z.string().max(1000).optional(),
  worker_slots: z.number().int().min(1).max(8).optional(),
  verification_slots: z.number().int().min(1).max(8).optional(),
  check_batch_size: z.number().int().min(1).max(8).optional(),
  max_rounds: z.number().int().min(1).max(10).optional(),
  relax_settings: z.boolean().optional(),
  /** Keep every job of this run on this Mac, for plans that need its browser or Harness tools. */
  keep_on_this_mac: z.boolean().optional(),
  verifier_gates: z.array(z.string().min(1).max(2000)).max(20).optional(),
  post_merge_gate: z.array(z.string().min(1).max(2000)).max(10).optional(),
  /** Worker choices for this run, in preference order; used only when James saved no worker list. */
  workers: z.array(PlanQueueRouteChoiceArgsSchema).max(10).optional(),
  /** Checker choices for this run, in preference order; used only when James saved no checker list. */
  verifiers: z.array(PlanQueueRouteChoiceArgsSchema).max(10).optional(),
  /** Where a stuck document goes once; used only when James saved no step-up choice. */
  step_up: PlanQueueRouteChoiceArgsSchema.optional(),
  /** Start the run in this project folder (an absolute path) instead of the session's own; only a folder on James's saved Plan Queue folder list or linked by him to a Linear project. */
  workspace: z.string().min(1).max(4000).optional(),
  /** Clock time (24-hour HH:MM) at which Harness ends a livetests run on its own: the nightly live-check run. Read in the calling scheduled job's time zone, else the app's. */
  window_ends_at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
}).strict();

export const PlanQueueStatusArgsSchema = z.object({
  run_id: IdSchema.optional(),
  evidence: z.boolean().optional(),
  sinceVersion: z.string().min(1).max(100).optional(),
});

export const PlanQueueAnswerArgsSchema = z.object({
  item_id: IdSchema,
  option_id: z.string().min(1).max(50),
});

export const PlanQueueControlArgsSchema = z.discriminatedUnion('action', [z.object({
  action: z.enum(['pause', 'resume', 'cancel', 'adopt', 'request-handover', 'skip-item', 'recheck-readiness', 'resume-item', 'land-anyway', 'retry-landing', 'discard-item', 'restore-discarded']),
  run_id: IdSchema.optional(),
  item_id: IdSchema.optional(),
}), z.object({
  action: z.literal('set-routing'),
  run_id: IdSchema,
  routing: z.object({
    workers: z.array(PlanQueueRouteChoiceArgsSchema).max(10),
    verifiers: z.array(PlanQueueRouteChoiceArgsSchema).max(10),
    step_up: PlanQueueRouteChoiceArgsSchema.optional(),
  }).strict(),
  move_in_progress: z.boolean().optional(),
}), z.object({
  action: z.literal('handover'), run_id: IdSchema, target_instance_id: IdSchema,
}).strict(), z.object({ action: z.literal('put-checker-back'), provider: z.string().trim().min(1).max(64) }).strict()]);

/** One run changed; `run` is null once it no longer exists. */
export const PlanQueueStateChangedEventSchema = z.object({
  runId: IdSchema,
  run: PlanQueueRunDtoSchema.nullable(),
});

// -------------------------------------------------------------------------
// Types
// -------------------------------------------------------------------------

export type PlanQueueKind = z.infer<typeof PlanQueueKindSchema>;
export type PlanQueueSourceKind = z.infer<typeof PlanQueueSourceKindSchema>;
export type PlanQueueRunStatus = z.infer<typeof PlanQueueRunStatusSchema>;
export type PlanQueueItemState = z.infer<typeof PlanQueueItemStateSchema>;
export type PlanQueueParkReason = z.infer<typeof PlanQueueParkReasonSchema>;
export type PlanQueueRole = z.infer<typeof PlanQueueRoleSchema>;
export type PlanQueueFinding = z.infer<typeof PlanQueueFindingSchema>;
export type PlanQueueVerdict = z.infer<typeof PlanQueueVerdictSchema>;
export type PlanQueueWorkerReport = z.infer<typeof PlanQueueWorkerReportSchema>;
export type PlanQueueQuestion = z.infer<typeof PlanQueueQuestionSchema>;
export type PlanQueueAnswerPayload = z.infer<typeof PlanQueueAnswerPayloadSchema>;
/** What James answered: an option, or his own words. */
export type PlanQueueAnswerChoice = { optionId: string } | { ownAnswer: string };
export type PlanQueueDecision = z.infer<typeof PlanQueueDecisionSchema>;
export type PlanQueueTriageRecord = z.infer<typeof PlanQueueTriageRecordSchema>;
export type PlanQueueRunConfig = z.infer<typeof PlanQueueRunConfigSchema>;
export type PlanQueueRouteChoice = z.infer<typeof PlanQueueRouteChoiceSchema>;
export type PlanQueueRouting = z.infer<typeof PlanQueueRoutingSchema>;
export type PlanQueueAccountRef = z.infer<typeof PlanQueueAccountRefSchema>;
export type PlanQueueAccountRules = z.infer<typeof PlanQueueAccountRulesSchema>;
export type PlanQueueRouteChoiceArgs = z.infer<typeof PlanQueueRouteChoiceArgsSchema>;
export type PlanQueueCheckWait = z.infer<typeof PlanQueueCheckWaitSchema>;
export type PlanQueueItemStage = z.infer<typeof PlanQueueItemStageSchema>;
export type PlanQueueItemDto = z.infer<typeof PlanQueueItemDtoSchema>;
export type PlanQueueRoundActivity = z.infer<typeof PlanQueueRoundActivitySchema>;
export type PlanQueueRunDto = z.infer<typeof PlanQueueRunDtoSchema>;
export type PlanQueueAlert = z.infer<typeof PlanQueueAlertSchema>;
export type PlanQueueHealth = z.infer<typeof PlanQueueHealthSchema>;
export type PlanQueueStartPayload = z.infer<typeof PlanQueueStartPayloadSchema>;
export type PlanQueueControlPayload = z.infer<typeof PlanQueueControlPayloadSchema>;
export type PlanQueueStateChangedEvent = z.infer<typeof PlanQueueStateChangedEventSchema>;
export type PlanQueueNeedJamesEntry = z.infer<typeof PlanQueueNeedJamesEntrySchema>;
export type PlanQueueReportVerdictArgs = z.infer<typeof PlanQueueReportVerdictArgsSchema>;
export type PlanQueueReportReadyArgs = z.infer<typeof PlanQueueReportReadyArgsSchema>;
export type PlanQueueReportTriageArgs = z.infer<typeof PlanQueueReportTriageArgsSchema>;
export type PlanQueueStartArgs = z.infer<typeof PlanQueueStartArgsSchema>;
export type PlanQueueControlArgs = z.infer<typeof PlanQueueControlArgsSchema>;

/** The canonical verification checklist from AGENTS.md. */
const CANONICAL_GATES = [
  'npx tsc --noEmit',
  // The npm script, not bare `tsc -p tsconfig.spec.json`: only TypeScript 7 fits the
  // spec program in memory without a raised heap, and a bare `tsc` may be TypeScript 6.
  'npm run typecheck:spec',
  'npm run lint',
  'npm run check:ts-max-loc',
  'npm run check:ui-hints',
  'npm run build:main',
  'npm run build:renderer',
  'npm run test:quiet',
];

// Linear tickets are code work like a plan, so a run of them has the plan numbers and gates.
const TICKET_RUN_CONFIG: PlanQueueRunConfig = {
  workerSlots: 3,
  verificationSlots: 2,
  checkBatchSize: 4,
  maxRounds: 3,
  maxLoadAverage: 30,
  postMergeGate: ['npx tsc --noEmit', 'npm run typecheck:spec'],
  verifierGates: CANONICAL_GATES,
  relaxSettings: false,
};

export const DEFAULT_PLAN_QUEUE_CONFIG: Record<PlanQueueKind, PlanQueueRunConfig> = {
  plans: {
    workerSlots: 3,
    verificationSlots: 2,
    checkBatchSize: 4,
    maxRounds: 3,
    maxLoadAverage: 30,
    postMergeGate: ['npx tsc --noEmit', 'npm run typecheck:spec'],
    verifierGates: CANONICAL_GATES,
    relaxSettings: false,
  },
  livetests: {
    workerSlots: 1,
    verificationSlots: 1,
    checkBatchSize: 1,
    maxRounds: 3,
    maxLoadAverage: 30,
    postMergeGate: ['npx tsc --noEmit', 'npm run typecheck:spec'],
    // A livetest mostly edits documents; the verifier judges evidence, and any
    // tracked code change still has to type-check and lint.
    verifierGates: ['npx tsc --noEmit', 'npm run lint'],
    relaxSettings: false,
  },
  tickets: TICKET_RUN_CONFIG,
  // A batch size of 1 keeps a goal's job out of group checks, so the base branch is always merged in before them.
  goals: { ...TICKET_RUN_CONFIG, checkBatchSize: 1 },
};
