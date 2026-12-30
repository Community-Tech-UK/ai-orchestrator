/**
 * Plan Queue MCP tools.
 *
 * Ordinary sessions can resume runs and parked items across projects. The
 * coordinator checks caller identity and keeps owner-only actions separate.
 * See plan-queue-control-authority.ts for the full rules.
 * `plan_queue_status` is read-only and open to every session, including the
 * queue's own. `plan_queue_report_triage`, `plan_queue_report_verdict` and
 * `plan_queue_report_ready` are for the instances the queue spawns, and are
 * accepted only from the instance the coordinator registered for that role — a
 * worker can never report its own verdict, and only an item's current worker can
 * report it ready. The `plan_queue_set_aside*` tools answer the session sorting out
 * the project's Set aside list: the agent James starts from the Set aside tab, or a session
 * he told to take over (`plan_queue_set_aside_take_over`). The coordinator is reached through injected operations (wired in
 * orchestrator-tools-step.ts), so this module stays free of main-process
 * singletons and is safe to load in the aio-mcp forwarder.
 */

import {
  PlanQueueReportCapabilityGapArgsSchema, PlanQueueReportCapabilityProbeArgsSchema, PlanQueueCapabilityControlArgsSchema, PlanQueueReportCapabilityCheckArgsSchema,
  PlanQueueCapabilityGapSchema,
  type PlanQueueReportCapabilityGapArgs, type PlanQueueReportCapabilityProbeArgs, type PlanQueueCapabilityControlArgs, type PlanQueueReportCapabilityCheckArgs,
  PlanQueueAnswerArgsSchema,
  PlanQueueControlArgsSchema,
  PlanQueueReportReadyArgsSchema,
  PlanQueueReportTriageArgsSchema,
  PlanQueueReportVerdictArgsSchema,
  PlanQueueSetAsideArgsSchema,
  PlanQueueSetAsideReportArgsSchema,
  PlanQueueSetAsideAnswerArgsSchema,
  PlanQueueSetAsideTakeOverArgsSchema,
  PlanQueueStartArgsSchema,
  PlanQueueStatusArgsSchema,
  type PlanQueueControlArgs,
  type PlanQueueReportReadyArgs,
  type PlanQueueReportTriageArgs,
  type PlanQueueReportVerdictArgs,
  type PlanQueueSetAsideArgs,
  type PlanQueueSetAsideReportArgs,
  type PlanQueueSetAsideAnswerArgs,
  type PlanQueueSetAsideTakeOverArgs,
  type PlanQueueStartArgs,
} from '@contracts/schemas/plan-queue';
import type { McpServerToolDefinition } from './mcp-server-tools';
import { versionedToolStatus } from './status-version';
import { CAPABILITY_TOOL_SPECS } from './plan-queue-capability-tools';
import { SET_ASIDE_TOOL_SPECS } from './plan-queue-set-aside-tools';
import {
  LIVETEST_CHILD_TOOL_SPECS, LivetestChildStartArgsSchema, LivetestChildReadArgsSchema, LivetestChildMessageArgsSchema, LivetestChildRemoveArgsSchema,
  type LivetestChildStartArgs, type LivetestChildReadArgs, type LivetestChildMessageArgs, type LivetestChildRemoveArgs,
} from './plan-queue-livetest-child-tools';
import { z } from 'zod';

export interface PlanQueueToolOperations {
  reportCapabilityGap(caller: string, args: PlanQueueReportCapabilityGapArgs): Promise<unknown>;
  reportCapabilityProbe(caller: string, args: PlanQueueReportCapabilityProbeArgs): Promise<unknown>;
  reportCapabilityCheck(caller: string, args: PlanQueueReportCapabilityCheckArgs): unknown;
  authorizeCapabilityRepairs(caller: string, args: PlanQueueCapabilityControlArgs): Promise<unknown>;
  /** Disposable hardened sessions for live-test workers and checkers; the service checks the caller and ownership. */
  livetestChildStart(caller: string, args: LivetestChildStartArgs): Promise<unknown>;
  livetestChildRead(caller: string, args: LivetestChildReadArgs): unknown;
  livetestChildMessage(caller: string, args: LivetestChildMessageArgs): unknown;
  livetestChildRemove(caller: string, args: LivetestChildRemoveArgs): Promise<unknown>;
  start(callerInstanceId: string, args: PlanQueueStartArgs): Promise<unknown>;
  status(callerInstanceId: string, runId?: string, evidence?: boolean): unknown;
  answer(callerInstanceId: string, itemId: string, optionId: string): Promise<unknown>;
  control(callerInstanceId: string, args: PlanQueueControlArgs): Promise<unknown>;
  /** `aio-mcp plan-queue discard`: `discard-item` for each job, under the same rules. */
  discardItems(callerInstanceId: string, itemIds: readonly string[]): Promise<{ discarded: string[]; leftInPlace: { itemId: string; what: string[] }[]; failed: { itemId: string; error: string }[] }>;
  reportVerdict(callerInstanceId: string, args: PlanQueueReportVerdictArgs): unknown;
  reportTriage(callerInstanceId: string, args: PlanQueueReportTriageArgs): unknown;
  reportReady(callerInstanceId: string, args: PlanQueueReportReadyArgs): unknown;
  setAside(callerInstanceId: string, args: PlanQueueSetAsideArgs): Promise<unknown>;
  clearSetAside(callerInstanceId: string): Promise<unknown>;
  takeOverSetAside(callerInstanceId: string, args: PlanQueueSetAsideTakeOverArgs): Promise<unknown>;
  answerSetAside(callerInstanceId: string, args: PlanQueueSetAsideAnswerArgs): unknown;
  reportSetAside(callerInstanceId: string, args: PlanQueueSetAsideReportArgs): Promise<unknown>;
  /** `aio-mcp plan-queue move`: hands the run to the target with James's authority, as the panel does. */
  moveRun(callerInstanceId: string, runId: string, targetInstanceId: string): Promise<{ ownerInstanceId: string }>;
  /** True for workers, verifiers and triage agents the queue spawned. */
  isQueueInstance(instanceId: string): boolean;
}

export interface PlanQueueToolContext {
  instanceId?: string | null;
  planQueueTools?: PlanQueueToolOperations | null;
}

/** `stale_plan_text`, the same on the worker's report and the checker's verdict (PlanQueueStalePlanTextSchema). */
const STALE_PLAN_TEXT_INPUT = {
  type: 'array',
  maxItems: 50,
  description: 'Plan sentences a change listed under direct_changes overtook (you kept the change). Not findings.',
  items: {
    type: 'object',
    properties: { commit: { type: 'string' }, step: { type: 'integer', minimum: 1 }, sentence: { type: 'string' } },
    required: ['commit', 'sentence'],
    additionalProperties: false,
  },
};

const FINDING_ITEMS = {
  type: 'object',
  properties: {
    severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
    kind: { type: 'string', enum: ['code', 'environment', 'needs-human'], description: 'code (default): a worker can fix it. environment: missing setup, or a gate that cannot run here. needs-human: only James can give it. No code finding in a FAIL sets the item aside.' },
    missing: { type: 'string', description: 'Required unless code: the exact missing setting, command, device or approval.' },
    summary: { type: 'string', description: 'One sentence stating the defect.' },
    confidence: { type: 'integer', minimum: 0, maximum: 100, description: 'How sure you are that this is a real defect.' },
    file: { type: 'string', description: 'Evidence location, normally file:line.' },
    evidence: { type: 'string', description: 'What shows the defect is real.' },
    // The lengths are stated because a value outside them refuses the whole verdict.
    fault: { type: 'string', description: 'Two or three words for the kind of mistake (3 to 80 characters).' },
    lesson: { type: 'string', description: 'One general sentence a later worker could act on (20 to 400 characters). Omit for a one-off.' },
  },
  required: ['severity', 'summary', 'confidence'],
  additionalProperties: false,
};

const DECISION_SCHEMA = {
  description: 'Classify readiness: technical recommendations are answered automatically; human-authority and human-input remain questions. Absent metadata preserves a legacy manual question. This metadata never grants new authority.',
  oneOf: [
    {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['technical'] },
        recommendedOptionId: { type: 'string', minLength: 1, maxLength: 50, description: 'An existing non-skip option ID. The coordinator selects it automatically.' },
        reason: { type: 'string', minLength: 1, maxLength: 4000 },
        evidence: { type: 'string', minLength: 1, maxLength: 8000, description: 'Concrete evidence supporting this routine technical choice, normally source locations.' },
      },
      required: ['kind', 'recommendedOptionId', 'reason', 'evidence'],
      additionalProperties: false,
    },
    ...(['human-authority', 'human-input'] as const).map((kind) => ({
      type: 'object',
      properties: {
        kind: { type: 'string', enum: [kind] },
        reason: { type: 'string', minLength: 1, maxLength: 4000, description: 'The specific authority still required or human fact that available evidence cannot resolve.' },
      },
      required: ['kind', 'reason'],
      additionalProperties: false,
    })),
  ],
};

/** One provider/account choice for `plan_queue_start` (mirrors PlanQueueRouteChoiceArgsSchema). */
const ROUTE_CHOICE_SCHEMA = {
  type: 'object',
  properties: {
    provider: { type: 'string', description: 'CLI id, for example "claude", "codex" or "copilot".' },
    model: { type: 'string', description: 'Optional model id. Omit for the provider\'s default.' },
    effort: { type: ['string', 'null'], enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'workflow', null], description: 'Optional thinking level. Omit for the Harness default; null selects the provider default.' },
    account_ids: { type: 'array', items: { type: 'string' }, maxItems: 20, description: 'Claude, Codex or OpenCode account ids (Settings → Accounts) the session may use, including after a usage-limit switch. Omit for the account pool\'s own choice.' },
    copilot_account_id: { type: 'string', description: 'Copilot account id. Omit to let the Copilot account rules decide.' },
  },
  required: ['provider'],
  additionalProperties: false,
} as const;

const STEP_UP_DESCRIPTION = 'Provider, model and accounts a document is handed to once, when its worker fails every verification round. Used only when James saved no step-up choice on the Plan Queue page. Pass only when James asked.';

/** Name, description and input schema per tool; shared with the stdio forwarder. */
export const PLAN_QUEUE_TOOL_SPECS = {
  ...CAPABILITY_TOOL_SPECS,
  ...LIVETEST_CHILD_TOOL_SPECS,
  plan_queue_start: {
    description:
      'Work through plan or livetest documents in this workspace, one visibly nested worker session per document, each in its own git worktree, judged by an independent verifier on a different provider, and landed on the current branch as one local squash commit per verified document (never pushed). Use it when James asks to "work through the plans" or "run the livetests", or as the Set aside agent to run a plan that fixes what keeps jobs failing. This session becomes the parent: evidence-backed technical readiness decisions are selected automatically; questions requiring human authority or facts wait for James on the Plan Queue page (plan_queue_status lists them) unless his settings send them to this session, and you receive a summary when the run ends. Returns the discovered documents before any worker starts.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['plans', 'livetests'], description: '"plans" for *_plan.md documents, "livetests" for *_livetest.md documents.' },
        capability_repair_repository: { type: 'string', description: 'When the user’s task includes fixing missing test controls, explicitly authorise repairs in this run’s own repository. Cross-project scope is refused. Existing runs use plan_queue_authorize_capability_repairs.' },
        glob: { type: 'string', description: 'Optional repo-relative filter, for example "docs/plans/2026-09-*". Defaults to every matching document under docs/.' },
        worker_slots: { type: 'integer', minimum: 1, maximum: 8, description: 'Documents worked at once. Default 3 for plans, 1 for livetests.' },
        verification_slots: { type: 'integer', minimum: 1, maximum: 8, description: 'Jobs being checked at once for this run; runs in this project folder share the largest effective limit. A checklist on another computer counts against that computer\'s own limit instead, so this limits checks on this computer, which runs one checklist at a time, and stops new checks while enough reviews run. Reviews of jobs checked elsewhere can briefly exceed it. Workload minimums, machine-wide limits and load checks also apply. Default 2 for plans.' },
        check_batch_size: { type: 'integer', minimum: 1, maximum: 8, description: 'Maximum jobs checked together when they share a project, base branch and checklist. Use 1 to check each job separately. Default 4 for new plan runs, 1 for livetests.' },
        max_rounds: { type: 'integer', minimum: 1, maximum: 10, description: 'Verification rounds before an item is parked, or handed to the step-up worker when one is set. Default 3.' },
        relax_settings: { type: 'boolean', description: 'Temporarily relax computerUseAutonomyLevel and providersExcludedFromAutomation for this run only. Only when James asked for it.' },
        keep_on_this_mac: { type: 'boolean', description: 'Keep every job of this run on this Mac, even when another computer takes Plan Queue jobs. Use it for plans that need this Mac\'s browser or Harness tools. Default false.' },
        verifier_gates: { type: 'array', items: { type: 'string' }, description: 'Commands Harness runs before independent review. Defaults to this app\'s canonical checklist only when the project folder is this app\'s own repository (and defines those npm scripts); every other project defaults to none, so pass its own commands or leave the list empty for the reviewer to follow its documented checks. Pass the project\'s own commands to name them; a checklist James saved for the folder on the Plan Queue page always wins over this. An empty list disables automatic command checks; the reviewer must still assess every acceptance criterion and say what was not checked.' },
        post_merge_gate: { type: 'array', items: { type: 'string' }, description: 'Commands the coordinator runs after merging a moved base branch into an item. Defaults to the two TypeScript checks only when the project folder is this app\'s own repository and can run them; every other project defaults to none. A checklist James saved for the folder always wins over this.' },
        workers: { type: 'array', maxItems: 10, items: ROUTE_CHOICE_SCHEMA, description: 'Providers, models and accounts the workers may use, in preference order: each new worker session starts on the first with usage left. Used only when James saved no worker list on the Plan Queue page; his list always wins. Omit to use his list, else this session\'s own provider, model and account. Pass only when James asked for specific providers or accounts.' },
        verifiers: { type: 'array', maxItems: 10, items: ROUTE_CHOICE_SCHEMA, description: 'Checkers this run may use, in preference order: each check uses the first that can run with usage left. Used only when James saved no checker list; his list always wins. Omit to use his list, else automatic selection. Pass only when James asked for specific checkers.' },
        step_up: { ...ROUTE_CHOICE_SCHEMA, description: STEP_UP_DESCRIPTION },
        workspace: { type: 'string', description: 'Start the run in this project folder (the full path of its Git project\'s top folder) instead of this session\'s own folder. Allowed only for a folder on James\'s Plan Queue folder list, or one he has linked to a project in his issue tracker on that page (when he asks, add one with `$AIO_MCP settings set planQueueFolders`); others are refused. Omit to use this session\'s own folder.' },
        corrects_item_id: { type: 'string', description: 'Set aside agent only: the own job of the repair this run unblocks. Harness starts that repair again by itself when the run has merged.' },
        window_ends_at: { type: 'string', description: 'Clock time (24-hour, HH:MM), in the scheduled job\'s time zone, at which Harness ends this run on its own. Only for livetests runs.' },
      },
      required: ['kind'],
      additionalProperties: false,
    },
  },
  plan_queue_status: {
    description: 'Show a Plan Queue run: each document\'s state, verification round, open question, park reason and verdict findings. Without run_id, lists every running or paused run and every finished run with parked documents, plus the ten most recent runs, deduplicated and newest first. The recent window caps only ordinary history. With run_id and evidence: true, also returns what proves how the run went, finished runs included: the exact words the Plan Queue page shows for it, each document\'s commits and check receipts (own commit, tested code, shared check group), its timeline of states, checklist runs, checker sessions, waits and landings, and per round (verdictRounds) each checker\'s accepted verdict call beside the stored verdict and whether they match. Use this instead of reading the database or asking James to look at the page. It is long, so ask only when you need it.',
    inputSchema: {
      type: 'object',
      properties: {
        run_id: { type: 'string', description: 'Run id returned by plan_queue_start.' },
        evidence: { type: 'boolean', description: 'Add the page wording, receipts and timeline for this run. Needs run_id.' },
        sinceVersion: { type: 'string', maxLength: 100, description: 'Previous status version; returns unchanged:true when no displayed state changed.' },
      },
      additionalProperties: false,
    },
  },
  plan_queue_answer: {
    description: 'Record an answer to a pending Plan Queue question. Evidence-backed technical recommendations are handled automatically by the coordinator. For human-authority, human-input or legacy unclassified questions, obtain James\'s answer and pass the chosen item_id and option_id. Apply existing standing authorization when investigating readiness; an automatic technical answer never grants new authority. Only the session that started the run may answer.',
    inputSchema: {
      type: 'object',
      properties: {
        item_id: { type: 'string', description: 'The item the question belongs to.' },
        option_id: { type: 'string', description: 'The id of the option James chose.' },
      },
      required: ['item_id', 'option_id'],
      additionalProperties: false,
    },
  },
  plan_queue_control: {
    description: "Any ordinary Harness session can resume a paused run (resume, run_id) or a parked job (resume-item, item_id) in any project, even after restart or if its owner is gone. No adoption or handover needed. Ownership, notifications and safety checks stay unchanged. Resuming one job leaves a paused run paused. Queue workers, checkers, triage and live-test children cannot resume work. No session controls runs reserved for Harness. Pause stops workers, triage and checkers and saves their work. Cancel ends the run. Owner only: pause, set-routing (run_id, routing, optional move_in_progress) for future sessions, recheck-readiness (item_id) to investigate an untouched question again without answering it or granting permission. Skip an unstarted job with skip-item or retry a verified merge with retry-landing. Land-anyway skips checks. Only use land-anyway when James asked in the current turn after the job parked, with no intervening input or automatic turn, as the owner, or as the Set aside agent following its instructions. Any non-queue session can discard-item or restore-discarded (item_id). Discard deletes a branch and keeps its work for 30 days. Only discard when James asked or you checked the work has landed. For several use `$AIO_MCP plan-queue discard <item_id>...`. If the owner is gone a non-queue session may adopt to receive questions and summaries, or cancel only when James asked. Use request-handover to ask a live owner to transfer ownership. Only the owner or panel can handover (run_id, target_instance_id), with all workers, checkers and triage stopped. A sleeping owner retains ownership. For a necessary transfer when the owner will not hand over, use `$AIO_MCP plan-queue move <run_id>` with James's authority and report which run moved and why. Use put-checker-back with provider to restore a reviewer Harness left out.",
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['pause', 'resume', 'cancel', 'adopt', 'request-handover', 'handover', 'set-routing', 'skip-item', 'recheck-readiness', 'resume-item', 'land-anyway', 'retry-landing', 'discard-item', 'restore-discarded', 'put-checker-back'] },
        run_id: { type: 'string', description: 'Required for pause, resume, cancel, adopt, request-handover, handover and set-routing.' },
        item_id: { type: 'string', description: 'Required for the item actions.' },
        provider: { type: 'string', maxLength: 64, description: 'Required for put-checker-back: the reviewer provider, for example antigravity.' },
        target_instance_id: { type: 'string', description: 'handover only: the existing non-Queue session receiving ownership. Only the current owner or panel may transfer it.' },
        routing: {
          type: 'object', description: "Required for set-routing. Replaces this run's routing for future sessions; workers and verifiers are in preference order, and workers:[] inherits the starting session. Does not change saved defaults. Parent only; an agent checker list cannot replace a protected work Copilot seat.",
          properties: {
            workers: { type: 'array', items: ROUTE_CHOICE_SCHEMA, maxItems: 10 },
            verifiers: { type: 'array', items: ROUTE_CHOICE_SCHEMA, maxItems: 10 },
            step_up: { ...ROUTE_CHOICE_SCHEMA, description: `${STEP_UP_DESCRIPTION} Omit to stop and wait for James.` },
          },
          required: ['workers', 'verifiers'], additionalProperties: false,
        },
        move_in_progress: { type: 'boolean', description: 'set-routing only. Stop, checkpoint and restart in-progress sessions using the new choice now. Defaults to false.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  ...SET_ASIDE_TOOL_SPECS,
  plan_queue_report_triage: {
    description: 'Plan Queue triage agents only: report one disposition per document (ready, needs-answer with classified decision metadata, skip with a reason, or live-only with a reason when the only open items are live checks already written in its _livetest.md file). Resolve routine choices and evidence gathering autonomously; the coordinator selects valid technical recommendations automatically. Reserve human-authority for missing approval and human-input for facts unavailable from investigation. Rejected from any other session.',
    inputSchema: {
      type: 'object',
      properties: {
        run_id: { type: 'string' },
        records: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              documentPath: { type: 'string', description: 'Absolute path of the document.' },
              sourceRef: { type: 'string', description: 'The source\'s own reference for the work, as listed in the batch; for a document it is the same absolute path. Give this or documentPath; when both are given, sourceRef is used.' },
              disposition: { type: 'string', enum: ['ready', 'needs-answer', 'skip', 'live-only'] },
              reason: { type: 'string', description: 'Required for skip and live-only.' },
              question: {
                type: 'object',
                description: 'Required for needs-answer.',
                properties: {
                  question: { type: 'string' },
                  options: {
                    type: 'array',
                    minItems: 2,
                    maxItems: 4,
                    description: 'Two to four options with unique IDs. Include skip. A technical recommendation must reference an existing non-skip ID.',
                    items: {
                      type: 'object',
                      properties: { id: { type: 'string' }, label: { type: 'string' } },
                      required: ['id', 'label'],
                      additionalProperties: false,
                    },
                  },
                  decision: DECISION_SCHEMA,
                },
                required: ['question', 'options'],
                additionalProperties: false,
              },
            },
            anyOf: [{ required: ['documentPath', 'disposition'] }, { required: ['sourceRef', 'disposition'] }],
            additionalProperties: false,
          },
        },
      },
      required: ['run_id', 'records'],
      additionalProperties: false,
    },
  },
  plan_queue_report_ready: {
    description: 'Plan Queue workers only: report that the work on your item is complete. Call it once when you have finished, after every command you started has ended, instead of just ending your turn. Rejected from any other session, including a worker of a different item.',
    inputSchema: {
      type: 'object',
      properties: {
        capability_gaps: { type: 'array', maxItems: 8, items: z.toJSONSchema(PlanQueueCapabilityGapSchema), description: 'Missing test abilities, investigated and redacted. Captured durably before this worker report is cleared. Omit when none.' },
        item_id: { type: 'string' },
        summary: { type: 'string', description: 'Two or three plain sentences for a human: what was done and what it means.' },
        as_built: { type: 'string', description: 'Notes on what was built.' },
        checks_run: {
          type: 'array',
          description: 'Each command you ran and its exit code. Use [] when you ran none.',
          items: {
            type: 'object',
            properties: { command: { type: 'string' }, exitCode: { type: 'integer' } },
            required: ['command', 'exitCode'],
            additionalProperties: false,
          },
        },
        deferred_checks: {
          type: 'array',
          description: 'Checks that need a rebuilt or restarted app, a human or an outside service, each written down with its reason. Use [] when none.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              steps: { type: 'string', description: 'The exact steps to run the check.' },
              expectedResult: { type: 'string' },
              whyDeferred: { type: 'string', description: 'Why it cannot run now.' },
            },
            required: ['title', 'steps', 'expectedResult', 'whyDeferred'],
            additionalProperties: false,
          },
        },
        follow_ups: { type: 'array', maxItems: 50, items: { type: 'string', minLength: 1, maxLength: 2000 }, description: 'Problems you found outside this job\'s scope. Use [] when none.' },
        nothing_to_change: { type: 'boolean', description: 'Set true only when everything your step asks for is already on the base branch and you changed nothing. Leave it out when you stopped because something the step needs is missing.' },
        stale_plan_text: STALE_PLAN_TEXT_INPUT,
        rerun_specs: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 500 }, description: 'Only when a failed check told you to use it: spec file paths, relative to the project, for Harness to run on the computer where that check failed, before it checks your work.' },
      },
      required: ['item_id', 'summary', 'as_built', 'checks_run', 'deferred_checks', 'follow_ups'],
      additionalProperties: false,
    },
  },
  plan_queue_report_verdict: {
    description: 'Plan Queue verifiers only: report the verdict on the item you were asked to verify. Rejected from any other session, including the item\'s own worker.',
    inputSchema: {
      type: 'object',
      properties: {
        item_id: { type: 'string' },
        verdict: { type: 'string', enum: ['PASS', 'FAIL'] },
        findings: { type: 'array', items: FINDING_ITEMS },
        gates_run: {
          type: 'array',
          items: {
            type: 'object',
            properties: { command: { type: 'string' }, exitCode: { type: 'integer' } },
            required: ['command', 'exitCode'],
            additionalProperties: false,
          },
        },
        document_complete: { type: 'boolean', description: 'Whether the document may be renamed to its _completed name. PASS with false is refused for a plan; false is for a livetest with checks still open.' },
        deferred_checks: {
          type: 'array',
          description: 'Plans, with PASS: checks only a rebuilt app, a person or an outside service can prove. Each must be in the worker\'s report and the _livetest.md, under the same title.',
          items: {
            type: 'object',
            properties: { title: { type: 'string' }, whyDeferred: { type: 'string' } },
            required: ['title', 'whyDeferred'],
            additionalProperties: false,
          },
        },
        stale_plan_text: STALE_PLAN_TEXT_INPUT,
        criteria_total: { type: 'integer', minimum: 1, description: 'With deferred_checks: all acceptance criteria you judged.' },
        not_checked: { type: 'array', maxItems: 200, items: { type: 'string', minLength: 1, maxLength: 2000 }, description: 'What you did not check and why. Use [] when every required check was performed; TODO, n/a and not run alone are refused.' },
        need_james: {
          type: 'array',
          description: 'Livetests only: every check left as needing James, classified.',
          items: {
            type: 'object',
            properties: {
              check: { type: 'string' },
              classification: { type: 'string', enum: ['real', 'policy-gated', 'stale'] },
              reason: { type: 'string' },
            },
            required: ['check', 'classification', 'reason'],
            additionalProperties: false,
          },
        },
      },
      required: ['item_id', 'verdict', 'not_checked'],
      additionalProperties: false,
    },
  },
} as const satisfies Record<string, { description: string; inputSchema: Record<string, unknown> }>;

export type PlanQueueToolName = keyof typeof PLAN_QUEUE_TOOL_SPECS;
export const PLAN_QUEUE_TOOL_NAMES = Object.keys(PLAN_QUEUE_TOOL_SPECS) as PlanQueueToolName[];

const RPC_PREFIX = 'orchestrator_tools.';

export function isPlanQueueRpcMethod(method: string): boolean {
  return method.startsWith(RPC_PREFIX) && (PLAN_QUEUE_TOOL_NAMES as string[]).includes(method.slice(RPC_PREFIX.length));
}

type Handler = (callerInstanceId: string, ops: PlanQueueToolOperations, args: unknown) => Promise<unknown> | unknown;

const HANDLERS: Record<PlanQueueToolName, Handler> = {
  plan_queue_report_capability_gap: (caller, ops, args) => ops.reportCapabilityGap(caller, PlanQueueReportCapabilityGapArgsSchema.parse(args)),
  plan_queue_report_capability_probe: (caller, ops, args) => ops.reportCapabilityProbe(caller, PlanQueueReportCapabilityProbeArgsSchema.parse(args)),
  plan_queue_report_capability_check: (caller, ops, args) => ops.reportCapabilityCheck(caller, PlanQueueReportCapabilityCheckArgsSchema.parse(args)),
  plan_queue_authorize_capability_repairs: (caller, ops, args) => ops.authorizeCapabilityRepairs(caller, PlanQueueCapabilityControlArgsSchema.parse(args)),
  plan_queue_livetest_child_start: (caller, ops, args) => ops.livetestChildStart(caller, LivetestChildStartArgsSchema.parse(args)),
  plan_queue_livetest_child_read: (caller, ops, args) => ops.livetestChildRead(caller, LivetestChildReadArgsSchema.parse(args)),
  plan_queue_livetest_child_message: (caller, ops, args) => ops.livetestChildMessage(caller, LivetestChildMessageArgsSchema.parse(args)),
  plan_queue_livetest_child_remove: (caller, ops, args) => ops.livetestChildRemove(caller, LivetestChildRemoveArgsSchema.parse(args)),
  plan_queue_start: (caller, ops, args) => ops.start(caller, PlanQueueStartArgsSchema.parse(args)),
  plan_queue_status: async (caller, ops, args) => {
    const parsed = PlanQueueStatusArgsSchema.parse(args ?? {});
    return versionedToolStatus(await ops.status(caller, parsed.run_id, parsed.evidence), parsed.sinceVersion);
  },
  plan_queue_answer: (caller, ops, args) => {
    const parsed = PlanQueueAnswerArgsSchema.parse(args);
    return ops.answer(caller, parsed.item_id, parsed.option_id);
  },
  plan_queue_control: (caller, ops, args) => ops.control(caller, PlanQueueControlArgsSchema.parse(args)),
  plan_queue_set_aside: (caller, ops, args) => ops.setAside(caller, PlanQueueSetAsideArgsSchema.parse(args ?? {})),
  plan_queue_set_aside_take_over: (caller, ops, args) => ops.takeOverSetAside(caller, PlanQueueSetAsideTakeOverArgsSchema.parse(args ?? {})),
  plan_queue_set_aside_clear: (caller, ops) => ops.clearSetAside(caller),
  plan_queue_set_aside_answer: (caller, ops, args) => ops.answerSetAside(caller, PlanQueueSetAsideAnswerArgsSchema.parse(args)),
  plan_queue_set_aside_report: (caller, ops, args) => ops.reportSetAside(caller, PlanQueueSetAsideReportArgsSchema.parse(args)),
  plan_queue_report_triage: (caller, ops, args) => ops.reportTriage(caller, PlanQueueReportTriageArgsSchema.parse(args)),
  plan_queue_report_ready: (caller, ops, args) => ops.reportReady(caller, PlanQueueReportReadyArgsSchema.parse(args)),
  plan_queue_report_verdict: (caller, ops, args) => ops.reportVerdict(caller, PlanQueueReportVerdictArgsSchema.parse(args)),
};

/** Tools a queue-spawned instance must not see: no queue inside a queue. */
const PARENT_ONLY: ReadonlySet<PlanQueueToolName> = new Set<PlanQueueToolName>(['plan_queue_start', 'plan_queue_set_aside', 'plan_queue_set_aside_take_over', 'plan_queue_set_aside_clear', 'plan_queue_set_aside_answer', 'plan_queue_set_aside_report', 'plan_queue_authorize_capability_repairs']);

/** Tools only a queue-spawned instance is offered: the service refuses anyone who is not a live-test worker or checker. */
const QUEUE_SPAWNED_ONLY: ReadonlySet<PlanQueueToolName> = new Set<PlanQueueToolName>(Object.keys(LIVETEST_CHILD_TOOL_SPECS) as PlanQueueToolName[]);

/**
 * Tools whose reply is passed through unchanged: three only read, and two return a
 * reply that can mean "call again" (`more` for the clear, `unmatched` for triage), so
 * an "Accepted. Do not send this again." message would be false for them.
 */
const REPLY_UNCHANGED: ReadonlySet<PlanQueueToolName> = new Set<PlanQueueToolName>([
  'plan_queue_status',
  'plan_queue_set_aside',
  'plan_queue_livetest_child_read',
  'plan_queue_set_aside_clear',
  'plan_queue_report_triage',
]);

const ACCEPTED_MESSAGE = 'Accepted. Do not send this again.';

function withNextStep(name: PlanQueueToolName, result: unknown): unknown {
  if (REPLY_UNCHANGED.has(name) || result === null || typeof result !== 'object' || Array.isArray(result)) return result;
  if (typeof (result as { message?: unknown }).message === 'string') return result;
  return { ...result, message: ACCEPTED_MESSAGE };
}

function refusalFor(error: unknown): Error {
  const reason = (error instanceof Error ? error.message : String(error)).replace(/[.\s]+$/, '');
  return new Error(`Refused: ${reason}. Do not retry unless the reason above has changed.`);
}

export function createPlanQueueToolDefinitions(context: PlanQueueToolContext): McpServerToolDefinition[] {
  const ops = context.planQueueTools;
  const callerId = context.instanceId;
  if (!ops || !callerId) return [];
  const queueSpawned = ops.isQueueInstance(callerId);
  return PLAN_QUEUE_TOOL_NAMES
    .filter((name) => !(queueSpawned && PARENT_ONLY.has(name)) && !(!queueSpawned && QUEUE_SPAWNED_ONLY.has(name)))
    .map((name) => ({
      name,
      description: PLAN_QUEUE_TOOL_SPECS[name].description,
      inputSchema: PLAN_QUEUE_TOOL_SPECS[name].inputSchema,
      handler: async (args: unknown) => {
        try {
          return withNextStep(name, await HANDLERS[name](callerId, ops, args));
        } catch (error) {
          throw refusalFor(error);
        }
      },
    }));
}
