# Architecture Reference

Read this file when you need to understand the codebase structure, domain locations, or subsystem details.

## Key Directories

- `src/main/` - Electron main process (Node.js) — about 975 TypeScript files across provider, orchestration, diagnostics, persistence, and workspace domains
- `src/renderer/` - Angular frontend — about 410 TypeScript files under `src/renderer/app`, including overlay, picker, HUD, Doctor, and settings features
- `src/shared/` - Shared types (about 125 TypeScript files), constants, validation schemas
- `src/preload/` - Electron preload bridge with generated channel constants and typed domain factories (775 generated IPC channels)

## Main Process Domains

```
src/main/
├── agents/           # Agent management system
├── api/              # API handlers and routes
├── browser-automation/ # Browser automation features
├── chats/            # Durable top-level Chats and session-linked sidechats
├── cli/              # Multi-provider CLI adapters
│   └── adapters/     #   Claude, Codex, Antigravity, Copilot
├── commands/         # Command execution system
├── communication/    # Cross-instance token-based messaging
├── context/          # Context compaction, JIT loading, window guards
├── core/             # Config, health monitoring, cost tracking
├── diagnostics/      # Doctor reports, command/skill/instruction diagnostics, redacted artifact export
├── display-items/    # Main-side display marker renderers for transcript events
├── git/              # Git helpers used by workspace/session features
├── history/          # Conversation history tracking
├── hooks/            # Hook system (pre/post exec)
├── indexing/         # Code indexing and semantic search
├── instance/         # Instance lifecycle, communication, orchestration
├── ipc/              # IPC handlers for all features
├── learning/         # ML systems (GRPO, A/B testing)
├── logging/          # Structured logging with subsystem context
├── mcp/              # Model Context Protocol integration
├── memory/           # Memory system (episodic, procedural, semantic; retrieval-eval/ = WS16 quality harness)
├── observation/      # Observation/telemetry pipeline
├── orchestration/    # Multi-agent coordination (see below)
├── persistence/      # Data persistence (RLM database)
├── plan-queue/       # Plan Queue: one verified, worktree-isolated worker per plan/livetest document
├── plugins/          # Plugin system
├── prompt-history/   # Prompt recall persistence and delta emission
├── process/          # Supervisor tree, resource governor, pool, hibernation
├── providers/        # Provider registry, failover, model discovery
├── remote/           # Remote observer server
├── remote-node/      # Remote node pairing, service control, and filesystem bridge
├── repo-jobs/        # Repository job management
├── rlm/              # Recursive Language Model
├── routing/          # Message routing
├── security/         # Secret detection, path validation, redaction
├── session/          # Session continuity, checkpoints, recovery
├── session-watcher/  # Judges finished turns of the user's chat sessions: carry on, finished, or needs you
├── spare-usage/      # Spends an account's unused weekly usage on "Ready" Linear tickets in James's own teams near the reset
├── skills/           # Extensible skills framework
├── tasks/            # Background tasks, todo management
├── tools/            # External tools integration
├── usage/            # Command/session/model/prompt/resume usage and frecency tracking
├── util/             # Utilities
├── vcs/              # Version control integration
├── workflows/        # Workflow automation
└── workspace/        # Worktree management
```

## Memory Retrieval Quality And Governance (WS16)

- **Embeddings** (`src/main/rlm/embedding-service.ts`): a bundled local model, with a word hash as the fallback when it cannot run. Each process settles on one model at first use. Every stored vector records its model, and searches only read vectors from the active one, because scores from different models are not comparable. Thresholds are per model and per use (`rlm/embedding/embedding-model.ts`). `VectorStore` moves a store's older vectors onto the active model in the background the first time that store is searched; a search never waits for it. Code search stays keyword-based: embeddings did not beat it on this repo (see `docs/decisions/rejected/vector-index-engines.md`).
- **Retrieval eval harness** (`src/main/memory/retrieval-eval/`): pure metrics (Recall@k/NDCG@10), a versioned labeled dataset with a deterministic dev/held-out split, and a synthetic suite that scores the real codemem BM25 + lesson-digest engines against a committed baseline. Driven by `npm run bench:retrieval`. The harness never mutates real stores.
- **Query sanitizer**: over-long agent queries (>300 chars) are reduced to their search intent (last question → tail line → truncate) before FTS/embedding; the raw query is kept in the recall trace for offline comparison. Wired at `CodeRetrievalService.search`.
- **Recall traces** (`recall-trace-store.ts`): a bounded in-memory ring of what each surface (`rlm`/`codemem`/`lessons`) returned and which items were later USED (`markUsed`). Query text is hashed by default; raw/sanitized retained locally only.
- **Reinforcement-on-use**: `LessonStore.reinforceOnUse` bumps a lesson's `uses` (and reinforcements) when a later loop iteration echoes it (`lesson-use-detector.ts` — content-token coverage / id echo). `digest()` ranking honors it, and the loop coordinator credits surfaced lessons at termination (`loop-lesson-use-credit.ts`).
- **Provenance gate**: lessons carry `provenance` (`user-authored`|`agent-derived`|`imported`; default agent-derived). `memory-instruction-gate.ts` + the `memoryInstructionGate` setting (default ON) keep agent-derived memories out of system-prompt-tier assembly — they may only appear in labelled advisory blocks (e.g. the loop's untrusted prior-context).

## Multi-Agent Coordination Systems

Located in `src/main/orchestration/` (27 files):

1. **Multi-Verification** (`multi-verify-coordinator.ts`)
   - Spawns multiple agents to verify responses
   - Uses embedding-based semantic clustering
   - Caches results for efficiency

2. **Debate System** (`debate-coordinator.ts`)
   - Multi-round debates between agents
   - Critique and defense rounds
   - Consensus synthesis via `synthesis-agent.ts`

3. **Consensus** (`consensus-coordinator.ts`, `consensus.ts`)
   - Multi-agent agreement mechanisms
   - Voting-based consensus (`voting.ts`)

4. **Skills System** (`src/main/skills/`)
   - Progressive skill loading
   - Built-in orchestrator skills in `src/main/skills/builtin/`
   - Skills must be in subdirectories with `SKILL.md` files

5. **Default Invokers** (`default-invokers.ts`)
   - Wires LLM invocation handlers to debate, verification, review, and workflow events

6. **Orchestration HUD + verdicts**
   - HUD state and quick-action bundles are derived in orchestration services and consumed by renderer orchestration components
   - Verification verdicts are derived by `verification-verdict-deriver.ts` and pushed through `verification:verdict-ready` with raw responses preserved

7. **Loop Mode planning and audit envelope**
   - `loop-coordinator.ts` owns iteration scheduling, completion seams, preflight execution, final-audit gating, and state transitions.
   - Loop-owned artifacts are scoped under `.aio-loop-state/<loopRunId>/`: `LOOP_TASKS.md`, `ROADMAP.md`, `PRE_FLIGHT.md`, `AUDIT.md`, `repo-baseline.json`, and `phases/`.
   - Repo baselines are captured by `loop-repo-state.ts`; comparisons use single-revision working-tree diffs so tracked, staged, unstaged, and untracked files are visible while `.aio-loop-control/`, `.aio-loop-attachments/`, `.aio-loop-state/`, `.git/`, and `node_modules/` stay excluded.
   - Audit config modes are explicit: `finalAuditMode` is `off`, `observe`, or `gate`; `preflightMode` is `off`, `record`, or `block`; `planPacketMode` is `off` or `prompted`; `cleanlinessScan` controls added-line scans for conflict markers, focused tests, and debug statements.
   - Preflight runs once before the first child iteration when enabled. `record` stores `PRE_FLIGHT.md` and continues on red; `block` pauses before implementation if verification is red.
   - Completion authority remains machine-owned: verify/fresh-eyes evidence and existing gates are resolved by `evidence-resolver.ts`; each coordinator-owned verify/preflight execution is durably recorded in `verification_runs` with its canonical command, exit result, duration, and work hash. With `completion.evidenceLedger` enabled, a passing claim only clears the gate when the ledger contains a matching, current full execution; unavailable storage fails open for compatibility, while an available missing/mismatched row fails closed. The inspector reads the least-privilege `verification-runs:list` projection and marks recorded work hashes fresh or stale. In `gate` mode, `loop-final-audit.ts` can reject completion or stop as `completed-needs-review`. In `observe` mode, audit findings are persisted but do not change completion.
   - Plan packets are prompted during PLAN mode by `loop-stage-machine.ts` and parsed by `loop-plan-packet.ts` for final-audit coverage. Malformed packets require review; transcript markers from Supergoal or native `/goal` are not used.

8. **Cross-Session Messaging** (`src/main/instance/cross-session-messaging.ts`)
   - Lets one running CLI instance send a text message directly into another instance's session (with an optional file-path attachment), so agents can coordinate without going through a human relay.
   - Delivery is globally gated by the `interSessionMessaging` app setting (`enabled`, `allowCrossProject`, `maxHops`, `rateLimitPerMinute`); once on, live instances need no opt-in of their own. A person typing in an instance (main composer, chat or sidechat) starts a new relay chain for its hop count; instances it spawned share its chain until then. Rejections and hop-count/rate-limit outcomes are returned as a discriminated `CrossSessionMessageResult` (`delivered` / `rejected` / `not-found` / `ambiguous`).
   - `cross-session-messaging-rate-limiter.ts` enforces a per-source-instance sliding-window rate limit; provenance wrapping (`cross-session-messaging-provenance.ts`) tags delivered turns with `metadata.crossSessionMessage` (sender id/name, hop count) so the renderer can render a "From: sender" badge in `output-stream.component`.
   - Every attempt (delivered or rejected) is durably audited via `session-messages-schema.ts`, which reuses the existing `OperatorDatabase`/sqlite infra rather than introducing a new store.
   - Exposed to the renderer over two IPC channels in `src/main/ipc/handlers/instance-cross-session-messaging-handlers.ts` (list messageable sessions, send a message), and to CLIs/agents as MCP tools in `src/main/mcp/orchestrator-session-messaging-tools.ts`; the MCP path derives `sourceInstanceId` server-side from the trusted RPC connection context (never from LLM-supplied input) to prevent spoofed provenance.
   - Renderer surface: `CrossSessionMessagingStore` (signal store) backs a "Message this session…" context-menu action and compose dialog in `instance-list.component`, plus a dedicated "Cross-Session Messaging" Settings tab for the global toggles.

9. **Plan Queue** (`src/main/plan-queue/`)
   - Works through plan (`*_plan.md`) and live-check (`*_livetest.md`) documents or approved Linear tickets. The Plan Queue panel starts all three kinds of run. A parent session can start a document run with `plan_queue_start`. The command for tickets is `aio-mcp plan-queue start-tickets`.
   - A run Harness owns (`HARNESS_RUN_PARENT_ID`, `src/shared/utils/harness-started-run.ts`) has no session behind it: it is placed by its folder, the page shows its owner as "Harness" and a chat may adopt it. `StartRunInput.documents` (exact paths from the repository root) starts a run for named files, which queue in that order with no readiness check, still leaving out what a bulk start would. A named file must be spelled exactly as on disk; anything else comes back in `notFound`. When a run starts and Harness owns it or the run already holding the file, two spellings of one file count as the same file (`plan-queue-file-identity.ts`); runs from chats compare the paths they recorded.
   - `plan-queue-coordinator.ts` schedules work and owns completion and landing decisions. `plan-queue-bootstrap.ts` initializes and recovers it after the loop store opens. `plan-queue-pump.ts` applies the app's work folder limit across active queue jobs in all runs, including jobs on other computers and automatic landing retries in ended runs. Zero means unlimited. Folders kept for resting jobs do not count. The queue does its own counting outside WorktreeManager's count. Temporary base and combined check folders are bounded by check slots.
   - Each run has local worker and verification limits. Workload settings can raise their effective minimums. Runs in the same project folder share its largest effective verification limit and still keep their individual limits; a checklist on another computer counts against that computer's own limit instead, until its review starts here. That review waits for no place, so reviews can briefly exceed the limit, and no checklist starts until they are back under it. Machine-wide workload limits also apply. Only one job lands at a time. A worker on another computer uses that computer's job and session capacity. Once a turn is safely returned, its remote place can be reused while the saved work awaits review (`remote/queue-worker-places.ts`).
   - Jobs on other computers (`src/main/plan-queue/remote/`, worker side `src/worker-agent/queue-jobs/`, wire contract `src/main/remote-node/queue-job-rpc-schemas.ts`): a plan job may run its worker on a paired computer that has the Computers page's "Plan Queue jobs" switch on and has passed the project check. The job's folder here stays its home: each turn sends the folder's commit as a thin pack (`queue.receive`, `queue.prepare`), the agent works there with a planning folder and a per-turn report file (no Harness tools), and at the save the changes are collected (`queue.collect`), applied to the folder here as uncommitted changes, planning documents written back through the guarded document writer, and the unchanged `checkpoint` commits them. `PlanQueueItem.remote` (migration 055) records the computer, branch, last commit exchanged and turn. Placement is pure (`plan-queue-remote-placement.ts`); the turn steps are in `plan-queue-remote-turns.ts` and the away, pause, park and restart paths in `plan-queue-remote-flow.ts`. The coordinator keeps control of checks, landing and updates to the base branch. Ticket work, pinned runs, work on the computer connection and rounds resolving a local merge stay here. Repairs inherit restrictions from their originating jobs. Unclear work scope waits.
   - **Opt-in trial.** The Computers setting “Use this Mac once both other computers reach 80%” saves two paired computer identities separately from the shared backup choice. For eligible plan workers the scheduler prefers the lower fresh processor reading below 80%, subject to permissions, session and job capacity, approved accounts and a passing project check for the current base revision. Ordinary work can start here only after both computers independently report at least 80% twice in succession, subject to local admission. The exception is the few Mac-only tests of a full suite that ran on the PC: they go to the test Mac, or here one job at a time when it can't take them. A full job list, a missing report or a disconnected computer cannot supply that evidence. Readings expire after two reporting intervals (`queue-processor-samples.ts`). After a confirmed stop and a successful checkpoint, a retained copy releases its place. Sending the checkpoint back requires a new placement. An uncertain launch or incomplete handover keeps ownership with the original computer.
   - **Restricted sessions in the trial.** `queue-read-only-placement.ts` selects an approved worker with a compatible Claude sign-in. `queue-review.ts` supplies only the input for supported triage or review tasks. The coordinator checks the assignment and inputs and owns the verdict. `queue-live.ts` recognises only the exact synthetic checklist for counting fixtures in a disposable Harness copy. The coordinator keeps that copy open while the worker checks the first count and requests a second one. Only the fixed fixture-list operation can run. The same copy must return the same count and stop cleanly before the coordinator updates the document. This path still needs live proof on both computers. Other live checks need the coordinator’s controls and remain subject to local admission.
   - Combined checks (`plan-queue-check-groups.ts`): an admitted job synchronously claims compatible waiting jobs in the same project, with the same base branch, checklist and check computer. Repairs join first. New plan runs default to groups of four; livetests and older saved runs use one. One check slot owns the combined checklist; each job still gets its own checker. Green receipts retain each member's commit and the combined tested tree. New failures mark those commits for individual checks; a changed commit requires fresh evidence. Checklist history counts actual executions and distinct covered jobs in the parent summary and run card. Temporary base and combined checkouts use managed branches and durable ownership records; startup removes only proven dead-owner copies, leaving live or unrecognised folders alone.
   - Providers and accounts: `plan-queue-routing.ts` resolves each run's `config.routing` at start. Workers and checkers are ranked lists; for each role the saved `planQueueRouting` setting (edited on the Plan Queue page) wins, a per-run `plan_queue_start` list applies only where that saved list is empty, and with neither the workers take the parent session's provider, model and automation-allowed account. Choices the queue may not use refuse the run, including a worker choice no checker could judge or a CLI that is not installed. Each new worker or first-triage session takes the first worker choice with usage left (`plan-queue-route-usage.ts`: the account pool's own selection fenced to the choice's accounts, else the provider-limit ledger for the model the spawn's own `ModelSelectionResolver` picks, honouring a limit the provider has since lifted), with none left the one whose known limit lifts soonest; `plan-queue-spawn.ts` repeats that choice if routing changes while it reads usage. Checker lists are picked the same way in `plan-queue-verifier-select.ts`. An optional `stepUp` choice (saved or per-run `step_up`, same precedence and the same refusals, and explicit checkers must be able to judge it too) is where a document goes, once, when its worker fails every verification round: `plan-queue-step-up.ts` stops the worker, records `plan_queue_items.stepped_up_at` with the rounds reset (migration 25) before starting a worker on the step-up choice with the checker's findings, and tells the parent. Every later worker for that item carries `planQueueSteppedUp` metadata, which `queueWorkerChoices` routes to the run's step-up choice (or the ordinary workers once it is removed), so respawn, boot recovery, Pause/Resume and Resume of a parked item keep it; any other park reason, or a second failure, parks as before. Each item records the provider and model its worker ran on when a round ends (`plan_queue_items.worker_provider/worker_model`), so the checker is chosen against the real worker after that session is gone. Older runs, the saved setting and settings exports stored a single `worker`; `src/shared/utils/plan-queue-routing-upgrade.ts` reads them as one-choice lists wherever they are read. Every queue spawn passes through `routeQueueSpawn` at the coordinator's `createInstance` chokepoint: workers and triage route as `automation`, verifiers as `verification`, and pool sessions carry `allowedAccountProfileIds`, an account fence that the initial pool choice and every failover / pre-emptive switch respect. Explicit checker choices replace automatic verifier selection; in a protected work Copilot folder only James's saved choice (`checkersChosenBy: 'saved'`) may replace the licence-pinned seat, and a per-run list there refuses the run. Queue sessions get `failoverProviders: []` (no cross-provider hop), and a worker spawn re-checks the never-auto-pick list. `plan-queue-run-routing-change.ts` validates later edits with the same resolver and atomically saves the worker list (its first choice as the run's worker/model) and checkers; the original starting-session route is retained separately. The page can change active or resumable runs; MCP changes require the parent, and per-run checker lists still cannot override a protected work scope. Worker spawn routing reads provider/model/account fences from one snapshot. Checker and triage selection repeat if routing changes while selection is pending.
   - Each computer has its own limit on verification checklists, across runs (`plan-queue-checklist-turns.ts`): three on the Windows PC, one on a test Mac and one on this Mac, and never more than the test machine's places. The scheduler chooses the computer before a checklist starts: first a checklist that can only use a test Mac (Lantern HQ's, without the trial), then repairs (capability repairs and the runs that build what one needs), then the job whose work has been ready longest (`readyForChecksAt`, from the saved history, so a restart or a pause keeps its place). Repairs also get free worker places and work folders first. A turn ends when the commands finish. A reviewer is a separate session, counted here. `remote/queue-check-placement.ts` assigns supported Harness commands to one explicitly linked test machine with the required test or check permission: the first in the saved order with room, or the quieter one in the trial. Another project's whole checklist can go too when `PROJECT_CHECKLISTS` names its folder and exact commands and `remote-run.sh` has its recipe; Lantern HQ's is the only one. It goes to a test Mac, only without the trial, and waits rather than use this Mac while this Mac is switched off for checks. Every part of a checklist and its comparison with the base branch run there. The runners receive `AIO_QUEUE_CHECK_NODE`. The Mac-only tests follow a full run on the PC, on a test Mac or else here, one at a time. When nothing can be assigned (another project's checklist it doesn't know, or no linked test machine) the scripts choose as before and the checklist counts as running on this Mac. A command that could not run leaves the job waiting without using a round; a computer with no free place is left alone for two minutes, and one that broke off a checklist for five, while the job tries another. A job is set aside once computers have broken off its checks repeatedly, and jobs that shared the checklist are each checked alone first. The coordinator checks receipts against the work being reviewed (`plan-queue-verification.ts`, `plan-queue-gate-receipts.ts`). A checklist that times out judged no code: it uses no round, reaches no worker and runs again, and two in a row stop the job as `check-hung` (`plan-queue-check-timeouts.ts`).
   - Checks for each folder: `plan-queue-default-gates.ts` starts a run with this repository's checklists only when the folder is this repository (its git history starts with this repository's first commit, `THIS_REPOSITORY_ROOT_COMMIT`; a copied package name proves nothing) and defines the npm scripts they name; every other folder starts with none (the verifier then follows the project's documented checks). The saved `planQueueFolderChecklists` setting (closed to the safe `set_setting` tool by `readOnly`; edited in the Plan Queue page's Setup tab, or by a session James asks with `aio-mcp settings set`) holds a verifier list and a post-merge list per folder (a full path only; the schema refuses a relative one, since no run could start in it). `plan-queue-folder-checklists.ts` (`savedChecklistFor` and `resolveRunGates`, called from `startRun`) finds the entry for the folder the run was started in, else for the top of its Git project, and gives that folder's saved list exactly that list, replacing the `verifier_gates` and `post_merge_gate` a session passed (the tool answer says so); a folder with none takes the caller's gates over the defaults. The gates are stored on the run's config at start, so later edits to the setting reach only later runs.
   - Work sources: the queue deals in items and asks the item's source (`QueueWorkSource`, `plan-queue-work-source.ts`; found with `workSourceFor(item.sourceKind)` or `workSourceForRun(run)` in `plan-queue-work-sources.ts`) where the work comes from. Markdown (`plan-queue-markdown-source.ts`) owns document discovery, readiness, closing and parked notes. Ticket runs use `plan-queue-linear-source.ts` and references of the form `linear:<issue id>`. Harness checks the live ticket against the approved text before sessions start. Agents work from the approved brief without access to Linear tools. An item's stored reference is `PlanQueueItem.sourceRef` (the absolute path of the document for markdown; the `document_path` column keeps its legacy name and its `UNIQUE (run_id, document_path)` key). Migration 044 added `source_kind` and `sort_key` by plain `ADD COLUMN`; `sort_key` (`plan-queue-sort-key.ts`) is the order a run works its items in and is written only when the item is created. The interrupted-landing recogniser accepts `LANDING_COMMIT_PREFIXES` (`Plan`, `Livetest`, and `Ticket`).
   - Folder list: `plan_queue_start` takes an optional `workspace`, a full path to a project's top folder, which starts the run there instead of in the session's own folder. It is allowed only for a folder on the saved `planQueueFolders` setting or a folder linked to a Linear project in `planQueueLinearFolderLinks` (the two are read side by side and never copied into each other; `planQueueFolders` is edited in the Plan Queue page's Setup tab, or by a session James asks through the privileged `aio-mcp settings` CLI; the safe `set_setting` tool cannot change it); `plan-queue-saved-folders.ts` refuses any other folder, and a folder inside a project, with a plain reason before anything starts.
   - Per item: `plan-queue-discovery.ts` classifies documents by filename state; a triage instance reports readiness through `plan_queue_report_triage`; `needs-answer` items wait for James (panel radio controls or `plan_queue_answer` from the parent). A worker instance runs in the item's own `queue/*` branch and `.worktrees/queue/...` worktree and finishes by calling `plan_queue_report_ready` (`plan-queue-worker-report.ts`: stored on the item row, cleared when each worker turn starts; a turn that ends without it is reminded twice, then fails, but only for providers on `REPORT_REQUIRED_PROVIDERS`, which is empty until each provider's live check passes); each finished turn is checkpointed by the coordinator (`--no-verify`, so a hook can never refuse it). A verifier on a different provider (`plan-queue-verifier-select.ts` → `resolveCheckerPlan`) judges each round and reports through `plan_queue_report_verdict`, which only that verifier may call. Every finding has a kind (`plan-queue-deferred-checks.ts`): a FAIL with only `environment` or `needs-human` findings sets the item aside (`needs-setup` or `needs-james`) without a worker round, except that a plan job whose own checks passed and whose findings are all `environment` lands and the findings are written to the `_livetest.md` (`plan-queue-setup-landing.ts`, `plan-queue-findings-settle.ts`), and a live-check job whose findings all need James lands with its file left open; a plan's PASS is always closed, may defer checks that are in the worker's report and the `_livetest.md`, and a PASS that defers checks lands and the checks go to the `_livetest.md`. A worker whose conversation is saved is closed while its round waits for a check, and a FAIL reopens that conversation with the findings (a fresh worker on the branch when it cannot be reopened); a worker with no saved conversation stays open and gets the findings directly. PASS lands the branch as one squash commit built in the item worktree WITH the repository's pre-commit hook (`plan-queue-squash.ts`, `plan-queue-item-landing.ts`), carrying the coordinator-renamed `_completed` documents (`plan-queue-doc-close.ts`) in the same commit, then fast-forwards the base (`plan-queue-landing.ts`, `promoteIntegrationBranch` with `block-overlap` so untracked root documents do not block).
   - No-lost-work invariants (`plan-queue-worktree.ts`): the `plan_queue_items` row owns the worktree before it exists; removal requires a clean tree at the recorded checkpoint; branches are deleted only after landing or an explicit Discard. Every item ends `landed`, `parked` (branch kept, worktree removed, parked note appended to the document) or `skipped`. `plan-queue-item-flow.ts` serialises all side effects per item. `plan-queue-reconciler.ts` reports queue worktrees/branches with no owning row and never deletes.
   - Keeping a run going (December 2026): a discarded step is left out like a skipped one, so later steps stop waiting (`stepHold`, `plan-queue-sections.ts`). `plan_queue_step_landings` (`plan-queue-step-landings-store.ts`) records each landed step, so a run builds only steps not landed, edited or reopened, and a plan with none left gets one "close it" job (`PlanQueueItem.closeIt`). A job whose branch adds nothing lands without checks or a reviewer (event `no-change-landed`), and a job that changes only documents skips the code checks (`plan-queue-change-scope.ts`; review depth follows the change size). A job waiting for usage waits for the known reset when it is under two hours away and moves to another allowed provider after two hours (`plan-queue-usage-wait.ts`, `plan-queue-usage-move.ts`; events `usage-wait-began`, `usage-moved`, `usage-wait-long`); the two hours count one role's limits on one provider, mid-turn and then at a start, until that role finishes a turn or sends a verdict, or James pauses or resumes the job (event `usage-wait-cleared`). `plan_queue_checker_health` (`plan-queue-checker-health.ts`) leaves a reviewer out after two failed starts in a row, tries it once a day for 14 days, and holds it out until `put-checker-back`. A plan job whose checks passed and whose reviewer found only setup problems lands, and those problems are written as live checks in the plan's `_livetest.md` (`plan-queue-setup-landing.ts`, `plan-queue-livetest-notes.ts`; event `landed-on-setup-findings`); a live-check job whose findings all need James lands with its file left open. `plan_queue_start` takes `window_ends_at` for a `livetests` run: `plan-queue-run-window.ts` has Harness end the run at that clock time (in the calling scheduled job's zone, else the app's) from `pump()`, the live-check prompt requires `dev-app.js start --remote-only` for the disposable app while the worker agent stays here, `plan-queue-nightly-selection.ts` leaves out files that are waiting for James or an open defect, and each file gets one `nightly-file-result` event. A saved job, `Nightly live checks`, starts that run at 21:00 with `window_ends_at` `01:30`.
   - The launcher's opt-in `--queue-computer` and `--queue-run` arguments bind one disposable development copy to a named test machine and port. The launcher checks the saved route before requesting cleanup. The remote computer checks the copy identity while holding its start lock. This launcher support alone gives a remote agent no connection to the copy. Ordinary live-check prompts still ask the local agent to start and stop the app.
   - Land anyway without a PASS (`plan-queue-land-anyway-authority.ts`): the Plan Queue page always may; the run's parent session only in its reply to a message a person typed or spoke after the item parked (the park time comes from `PlanQueueHistoryStore.lastParkedAt`, not `updated_at`). `InputTurnRegistry` (`src/main/instance/input-turn-registry.ts`, in memory only) keeps each session's latest input of any kind, an adapter-reported turn count (`turn_started`, from the Claude CLI `init` and Codex app-server turn starts; for Claude, each message Harness writes carries a `uuid` and an `init` counts as Harness's only when the CLI's `command_lifecycle` `started` line before it names that uuid, so a turn the provider starts itself is never taken for the person's) and the count when the person's message's turn began; `sendInput`'s `origin: { kind: 'person', typedAt }` (message box, voice, the phone's send route, a message typed while busy and sent later or used to steer; never review/diff packets or question-card answers) is stored on the user message as `metadata.inputOrigin`. Queue workers, checkers, the stranded-run rescuer, other sessions and providers that cannot report turn starts are refused. The landing note names the actor and the event record keeps `land-anyway-authorised` with the message id (no text).
   - Following set-aside work (`plan-queue-set-aside-*.ts`): one press of "Go with your recommendations" is one saved request per project (`plan_queue_set_aside_requests`), covering the jobs set aside at that moment (`plan_queue_set_aside_members`), written before any session is started. `plan-queue-set-aside-store.ts` owns those rows; `-facts.ts` reads the jobs with their repairs (`plan-queue-capability-links.ts`) in a fixed number of reads; `-progress.ts` is a pure projection from those facts to a status, a reason and a next step per job, shared by the page, the agent and the follow-up, with the words in `src/shared/utils/plan-queue-set-aside-status.ts`. `-follow-up.ts` runs from the scheduler pass, looks only at requests whose jobs, repairs or agent changed, and never awaits a session: it messages the idle project agent about the jobs that need judgement, at most three times for the same unchanged facts (the last in a fresh session), resumes a repair once its prerequisite landed (`-prerequisites.ts`), and ends the request when every job has an outcome. `-scope.ts` checks the agent's right to act before every effect: in a turn Harness started it may act only on the request's jobs and linked repairs, and not on whole runs; in its reply to a message James typed it has an ordinary session's rights. `-report.ts` keeps the agent's reason for a job that stays open, and drops it when the job changes. An ordinary session James tells to sort out the jobs takes the request over (`takeOver` in `-service.ts` and `-follow-up.ts`): ownership moves in one step before anything is awaited, the row keeps when it moved (`takenOver`) and who had it (`former`), and `-scope.ts` refuses a call the session before it began earlier. `plan-queue-james-answer.ts` records what James said a repair was waiting for, checked word for word against the message he typed, in `plan_queue_james_answers`; the repair links read it, so the job stops waiting for him, and the worker and checker prompts carry it. Stopping ends the request and the repair authority it gave; queued and running jobs carry on. Work James stops, skips or discards after a press, or whose ticket he answers "Stop work on this ticket" for (a job, its run, or a repair it waits for; `personEndedAt` in `plan-queue-state.ts`) stays stopped until he presses again or tells the agent himself. A run Harness cancels itself, such as at a nightly end time, records `cancelledByHarness`: that decides nothing about its jobs, and a followed one stays set aside for the agent. Whether one job's stop was Harness's is read from that job's own last move, because resuming another job reopens the run. A person stopping the agent's turn holds the follow-up until they press again or set the agent going; an interruption by Harness (a pause, a tool loop, a usage limit) does not. Each snapshot has a revision that only rises, so the renderer's `PlanQueueSetAsideStore` ignores a late older one.
   - Persistence: `plan_queue_runs` / `plan_queue_items` (migration 17 in `loop-schema.ts`, same DB as loops and campaigns). Boot recovery restores relaxed settings, runs the reconciler, re-attaches or respawns workers, re-verifies interrupted verifications and resumes interrupted landings. Migration 23 adds nullable hold timestamps and pending instructions; migration 24 adds each item's nullable worker provider and model, recorded when a worker round ends; migration 25 adds the nullable step-up handover time. Pause stops sessions, checkpoints worker edits, restores interrupted checker trees and retains branches/worktrees in queued or awaiting-slot states. Paused recovery starts no sessions; Resume retries any unfinished hold before reopening scheduling. Landing finishes serially, while landing send-backs wait when paused. Run controls serialize Pause/Resume/Cancel and routing changes, with page-only Pause all/Resume all. Migration 71 adds the replay set of past jobs, in `plan_queue_replay_cases`, `plan_queue_replay_runs`, `plan_queue_replay_results` and `plan_queue_measure_state`, reached as `store.replay`, which holds the rules for what is kept (`plan-queue-replay-store.ts`).
   - Optional per-run relaxation (`plan-queue-relaxation.ts`) of exactly `computerUseAutonomyLevel` and `providersExcludedFromAutomation`, snapshotted on the run row before it is applied and restored at run end and on boot (a value changed by hand during the run is left alone).
   - Surfaces: MCP tools in `src/main/mcp/plan-queue-tools.ts`; IPC in `src/main/ipc/handlers/plan-queue-handlers.ts` (`plan-queue:*` channels); renderer panel under `src/renderer/app/features/plan-queue/`; queue-spawned instances carry `metadata.planQueueRole` for the rail marker. Idle workers hold a reclaim hold (`src/main/process/reclaim-holds.ts`) so the resource governor reclaims other idle instances first.
   - Linear run sessions: every session of a `tickets` run carries `metadata.linearRunSession` (`src/shared/utils/linear-run-session.ts`), set where every queue session is created (`spawnQueueInstance`) and on a marked session's live-test children, implied by every Set aside agent's folder marker, inherited by child sessions (`instance-create-builder.ts`), and carried through session continuity and History. `linear-run-session-scoping.ts` mirrors it per instance for spawn time. Such a session gets no Linear tools: Harness's Linear connectors are left out of its bundle and grant (`orchestrator-injection-reader.ts`, `workspace-mcp-connector-materialize.ts`, matched by address in `src/shared/utils/linear-reach.ts`), Claude denies every Linear server (`claude-linear-denials.ts`), Codex runs with `features.apps=false` and without Linear servers, and refuses to start under a project configuration that adds one or a plugin named for Linear, switched on or not (`codex-linear-servers.ts`; the home folder's own `.codex` is skipped unless it is a project root), OpenCode runs on version 1 with each Linear server switched off in its own `OPENCODE_CONFIG_CONTENT` layer and refuses to start if a higher configuration keeps one on or a plugin names Linear (`opencode-linear-run.ts`), Grok runs with its managed connectors off, refuses to start when a plugin brings a Linear server, and refuses every prompt once it reports loading one (`grok-linear-run.ts`, through the ACP adapter's `onAgentNotification`), Copilot runs only on a personal account and starts with `--disable-mcp-server` for each Linear server its own `copilot mcp list` reports for that account and folder, refusing to start if a second list still shows one on (`copilot/copilot-linear-run.ts`), the browser and desktop control are left out (`mcp-role-policy.ts`), and `createCliAdapter` refuses unsupported providers. Queue ticket workers stay on this Mac, and `run_on_node` refuses a Linear run caller. A separate live-test child can run remotely only through the restricted Claude path (`plan-queue-livetest-child.ts`, `remote-linear-run.ts`). Its caller must be local, the worker must support removing Linear tools, auto-approval is off and the child receives no approved Harness tools. Such a session cannot write scheduled jobs (`automation-agent-authority.ts`) or message a session that keeps Linear (`cross-session-messaging.ts`), including a helper it took over with a Plan Queue run (`instance-orchestration.ts`, `reachesLinearTools`); a Plan Queue run it starts records `linearRunSession` in its config and stays on `LINEAR_RUN_PROVIDERS` (`plan-queue-run-create.ts`, `spawnQueueInstance`), and so does a run it owns while it owns it, since the run's sessions start under it. The Plan Queue's Linear provider rules allow only `LINEAR_RUN_PROVIDERS`: Claude, Codex, OpenCode, Grok and Copilot (`plan-queue-linear-providers.ts`). `scripts/probe-linear-tools.ts` re-proves it with the installed CLIs. A `tickets` run starts from the Plan Queue page's Start or from `aio-mcp plan-queue start-tickets` (`plan-queue-ticket-command-start.ts`, reached by lazy import from `orchestrator-tools-rpc-plan-queue.ts`); both build the start from `linear/linear-start-sources.ts`, so the command makes every check the page makes, and the command also refuses a Linear run session and any queue session.

## Spare weekly usage

Located in `src/main/spare-usage/`. Near an account's weekly reset it works on the most urgent ticket in a ready status in James's own Linear teams, using that account's unused usage, one run per account. Only on this Mac.

- **Decision** (`spare-usage-decision.ts`, numbers in `spare-usage-constants.ts`): one pure function per account that says start, wait or stop, with a reason code. From 36 hours before the reset it keeps back a share of the week that shrinks to nothing at the reset. It never starts on stale readings, past the 5-hour and weekly limits, while paid extra credits are allowed, or within 30 minutes of James's own use.
- **Service** (`spare-usage-service.ts`, with `spare-usage-running.ts`; started from `late-runtime-initialization-steps.ts`): gathers the facts from quota readings and session events. A pass settles ended claims, applies the stop lines, re-reads running tickets (at most every 4 minutes), then starts. Starting reads the queue (`spare-time-queue.ts`) and then each candidate ticket live: it must still be in the team's ready status, in the same team and project, with a brief that fits. The Plan Queue then makes the run (`plan-queue-spare-time-run.ts`) and, in one transaction, the claim row and its two Linear writes (move to In Progress, comment). `useSpareUsage` on the account profile is the per-account switch, off by default. A leftover stage 1 automation is stopped and deleted at start-up.
- **Linear writes** (`spare-time-claim-store.ts`, `spare-time-outbox-store.ts`, `spare-time-outbox-sender.ts`, `spare-time-outcome.ts`): every write is recorded before it is sent and sent in order, so a crash or a Linear outage loses none and repeats none. A landed ticket goes to Ready for QA/Test with the commit; a stopped, edited or failed one goes back to Todo with its reason. Nothing is ever moved to Done. A write that keeps failing is given up after about a day (`OUTBOX_MAX_FAILURES`, shown on that ticket's row) so it cannot hold the ticket's later writes. An edit, a team or project change, or a person's move stops the run. A handed-back spare-time job cannot be resumed, merged again or landed from the page (`plan-queue-control-authority.ts`); approving the ticket again in Linear makes a new run.
- **Page** (`spare-time-view.ts`, `spare-time-handlers.ts`, `spare-time:*` channels; `spare-time-changes.ts` announces changes): the list and Stop are reachable only from the app's own window over IPC, never from an MCP tool or a session.
- **Surfaces:** the "Spare time" section of the Plan Queue page and the switch with its status line on Settings, Accounts, backed by `SpareTimeStore` in the renderer.

## Since you last looked (the away summary)

What happened while James was not looking: one notice row that opens a page. No model is called.

- **Built in main** (`src/main/since-last-looked/since-last-looked-summary.ts`) from records Harness already keeps, so every screen that shows it agrees: Plan Queue landings (`plan_queue_item_events`), ended loop runs (`orchestration/away-recap.ts`) and lines other features add with `addSinceLastLookedLine` (`since-last-looked/index.ts`).
- **One time** says when he last looked (`since_last_looked_state` in `loop-mode.db`; the first read stores a day ago). It moves forward only, when the page is left or the row is dismissed.
- **Row** (`shared/since-last-looked/since-last-looked-row.component.ts`, notice `since-last-looked`): counts what finished and the other things, not Needs you. It reads when the window starts and when it gets focus, never on a timer, and is hidden on the page itself. Nothing else fills it (the page's read is its own, and saving the looked time reads nothing), and leaving the page empties it whether or not the page could load, so it never appears while the window keeps focus.
- **Page** (`/since-last-looked`, `features/since-last-looked/`): what finished, the window's own Needs you list and the other things. It reads when it opens and when the window gets focus, so a page left open is not out of date. The row and the page share `SinceLastLookedStore` and the `since-last-looked:*` channels.
- **Needs you in main** is only a copy the window sends when its list changes (`needs-you-mirror.ts`); main never builds that list.

## Session-Linked Sidechats

Located in `src/main/chats/side-chat-*.ts`; `SideChatService` (`side-chat-service.ts`) layers sidechats over ordinary durable Chats.

- A sidechat is a normal `chats` row with its own ledger thread and runtime, plus a `side_chat_links` relation to its parent session or chat. Links, captured parent-context snapshots and policies live in the operator database (`side_chat_links`, `side_chat_context_snapshots`, `side_chat_policies` in `src/main/operator/operator-schema.ts`).
- Every question captures the parent's current context (`side-chat-parent-resolver.ts`, `side-chat-context.ts`) before anything is written to the ledger, so any provider can answer about the parent's actual instructions and progress without interrupting it.
- Every sidechat runtime spawns under the parent's effective permission policy, re-resolved before each dispatch (`side-chat-authority.ts`). Spawn-time restrictions cannot be edited in place, so after a parent permission change the sidechat's runtime is replaced before its next question is sent (refused as `busy` while an answer is still running).
- `side-chat-send-coordinator.ts` serialises sends per sidechat. A retry of a failed dispatch reuses the failed user turn's id, so the ledger updates that turn instead of recording the question twice. The failed-turn id is held in memory only.
- Unread and running state is persisted and surfaced while the panel is closed (`side-chat-attention.ts`): a badge on the session row and the workspace rail.
- Surfaces: `side-chat:*` IPC channels (`packages/contracts/src/channels/chat.channels.ts`, handled in `src/main/ipc/handlers/chat-handlers.ts`); renderer state in `src/renderer/app/core/state/side-chat.store.ts`; panel under `src/renderer/app/features/side-chat/`, toggled with the customisable `toggle-side-chat` keybinding (default ⌥⌘S).

## Provider System

Located in `src/main/providers/`:

- **ProviderRegistry** — registers all available providers
- **FailoverManager** — automatic failover between providers on error
- **ModelDiscovery** — detects available models across providers
- **UnifiedModelCatalogService** — the authoritative available-model surface for desktop and mobile pickers. It merges static provider defaults, models.dev enrichment, local/remote catalog overrides, user custom models, and CLI-discovered models; stale stored selections are resolved lazily to provider defaults with a visible session note. `npm run sync:model-catalog` refreshes the committed models.dev offline snapshot for pricing/context metadata and offline safety. The scheduled `model-catalog-watch.yml` workflow runs that refresh every six hours, opens or updates one durable issue with the exact diff, and fails on drift so catalogue changes cannot disappear as a transient CI warning. It remains unnecessary for a newly available model to appear when the CLI, custom-model, or override sources report it.
- **Model replacements** — `PROVIDER_MODEL_REPLACEMENTS` records deliberate, provider-scoped migrations; AIO never infers them from names or release dates. Persisted automation definitions, defaults, favourites, run snapshots, and history retain their original IDs for auditability, while automation spawn, local/remote instance creation, runtime changes, and general alias normalization resolve replacement chains lazily before catalogue validation. This keeps existing scheduled work executable when AIO retires an old model ID.
- Providers: Anthropic API (direct), Claude CLI, Codex CLI, Antigravity CLI

## CLI Adapters

Located in `src/main/cli/adapters/`:

- **Adapter entrypoints** (`*-cli-adapter.ts`) own provider lifecycle, process state, and event emission.
- **Provider helper directories** keep protocol details out of adapter entrypoints. For Codex, `src/main/cli/adapters/codex/` owns app-server transport, exec transcript parsing, stderr diagnostics, attachment capability checks, reasoning dedupe, session scanning, and session-isolated `CODEX_HOME` setup. Every AIO codex instance runs against a temp home whose session history (`sessions/`, `archived_sessions/`, `history.jsonl`, `session_index.jsonl`) redirects to the persistent `~/.ai-orchestrator/codex/` store, so orchestrator sessions never appear in the user's Codex app history; exec-mode homes additionally strip user MCP servers from `config.toml`.
- Adapter entrypoints should stay orchestration-focused. Prefer extracting pure parsing/formatting helpers or direct-testable coordinators before adding new long private-method blocks.
- **Provider event fidelity** — `adapter-runtime-event-bridge.ts` maps the shared adapter event vocabulary through a pure mapper before envelope publication. Interactive sessions and loop-owned adapters both publish through `InstanceManager`'s canonical ingress; raw-backed events are forked to the capture stream **before** renderer-facing status/context coalescing, so forensic capture retains every adapter ingress without changing UI backpressure. Non-rendering user-message echoes are capture-only to avoid transcript duplication. `ProviderEventCaptureService` batches those JSON-safe optional `raw` payloads to the conversation ledger's dedicated `provider_event_captures` table without requiring a chat thread, and drains via the application cleanup registry at shutdown. Capture is off unless the "Keep a detailed debug record of every AI message" setting is on; stored rows still expire after 30 days through jitter-scheduled maintenance, and can be exported as privacy-safe JSONL fixture/golden pairs with `tsx scripts/capture-provider-fixture.ts --db <conversation-ledger.db> --instance <id> --scenario <name>`; exports omit free-form session bodies and identifiers, redact paths/secrets, and fail closed when no safe replayable rows remain.

## MCP Multi-Provider

Global **Connectors** and provider-native tool-server settings are separate views. Connectors are injected into new local Claude, Codex, Copilot, Cursor, Grok and OpenCode sessions. Remote computers, Antigravity and the direct Anthropic API do not receive these connectors. Project-scoped workspace connectors keep their separate existing policy.

- `src/main/mcp/cli-mcp-config-service.ts` builds redacted multi-provider state and performs connector/provider-settings writes. `McpPageComponent` → `McpIpcService` → MCP handlers → this service is the renderer management path; state lives in `McpMultiProviderStore` and arrives through `mcp:multi-provider-state-changed`.
- `orchestrator-mcp-repository.ts` owns connector records in the existing `orchestrator_mcp_servers` table, including account/auth metadata and provider targets. `connector-storage.ts` copies old Shared rows once, preserving ciphertext and targets and logging refused collisions. The old `shared_mcp_servers` table remains for one release; Shared fan-out/drift classes and IPC are retired, and existing provider settings files are left alone.
- `orchestrator-injection-reader.ts` registers per-session connector grants and builds spawn configurations. Local programs retain direct stdio injection. Remote and Microsoft 365 connectors become `aio-mcp connector <name>` entries containing the parent socket and instance capability, without upstream credentials.
- `connector-forwarder.ts` serves stdio tools/resources/prompts and forwards remote operations through the official MCP SDK. `connector-remote-client.ts` uses current credentials supplied through the authenticated parent RPC callback and handles streaming HTTP or SSE. Cancellation closes pending socket calls; the executable stays alive until its stdio input closes.
- `connector-auth-service.ts` owns browser OAuth with PKCE, encrypted token/client-registration storage in `connector_auth`, central refresh, bearer sign-in and sign-out. Credentials are bound to their endpoint/auth configuration. `connector-oauth-loopback.ts` bounds the callback and validates state. Automations never open an interactive sign-in window.
- `orchestrator-tools-rpc-server.ts` authenticates the instance capability; `connector-rpc.ts` checks session grants and current connector state. Microsoft writes recheck connector/account/mail settings, writable policy and session generation after approval and token acquisition, immediately before HTTP dispatch. Graph requests have deadlines and cancellation; mutations are not retried after ambiguous failures.
- `src/main/graph/graph-connector-service.ts` owns the shared multi-account Graph auth/client composition. Each Microsoft connector binds one account; optional mail consent and the existing writable-account list govern its calendar/mail tools. Health tests make authenticated read-only requests. Calendar tools are absent from the always-on Harness tool set.
- `adapters/*-mcp-adapter.ts` retain provider-native file readers/writers; `write-safety-helper.ts` supplies atomic writes, backups and parent-permission checks. `secret-storage.ts` uses Electron safeStorage and refuses new secret persistence when encryption is unavailable; legacy quarantined records remain readable for migration.

Codex app-server homes merge injected servers over the user's servers; exec homes intentionally retain only injected servers. Connector names are unique and cannot use reserved bridge names.

## Process Management

Located in `src/main/process/`:

- **SupervisorTree** — Erlang OTP-inspired hierarchical supervision, auto-expand at 16 children
- **ResourceGovernor** — listens to MemoryMonitor events, pauses creation on warning, terminates idle on critical
- **HibernationManager** — idle instance detection with hysteresis cooldown, eviction scoring
- **PoolManager** — warm instance pool with configurable size, auto-eviction of stale instances
- **LoadBalancer** — weighted scoring (active tasks, context usage, memory pressure)
- **CircuitBreaker** — restart rate limiting and fault tolerance

All wired into `index.ts` at startup and cleaned up on shutdown.

## Command, Picker, And Usage Surfaces

- **Command registry** (`src/main/commands/`, `src/renderer/app/features/commands/`) merges built-in, stored, markdown, and skill-derived commands. Registry diagnostics feed Doctor.
- **Overlay shell** (`src/renderer/app/features/overlay/`) provides shared keyboard navigation and projection slots for command, session, model, agent, and resume pickers.
- **UsageTracker / UsageStore** (`src/main/usage/`, `src/renderer/app/core/state/usage.store.ts`) provides frecency scoring for commands and downstream pickers.
- **Prompt history** (`src/main/prompt-history/`, `src/renderer/app/core/state/prompt-history.store.ts`) persists per-instance prompt recall and reverse search.

## Diagnostics And Support Artifacts

- **DoctorService** (`src/main/diagnostics/doctor-service.ts`) composes startup, provider, CLI, browser automation, command, skill, and instruction diagnostics.
- **OperatorArtifactExporter** writes local zip bundles with centralized redaction in `src/main/diagnostics/redaction.ts`.
- **CLI update pill** state is polled in the main process and bridged to the renderer through diagnostics IPC.
- **Runbooks** live in `docs/runbooks/` and are opened from Doctor with `app:open-docs`.
- **Context attribution + cache analytics** (`src/main/context/context-attribution-service.ts`, `src/main/context/cache-analytics-service.ts`): the instance-detail context bar's "Usage" panel shows an on-demand per-source occupancy estimate (instruction files, injected MCP tool schemas honouring browser deferral, conversation, tool traffic, attachments, `other` remainder) using the same `shared/utils/token-estimate` family the compactor uses, plus a per-turn prompt-cache hit-ratio series fed from the turn-completion usage seam. A cache *break* (ratio collapse >50% vs the trailing median without the prompt shrinking) is annotated with the most recent correlated config event (model/provider change, permission-mode respawn, MCP-affecting settings change — wired via the `Context analytics` initialization step). Read-only observability over `diagnostics:context-attribution-get` / `diagnostics:cache-analytics-get`; it never alters what is sent to a provider, and never fabricates a total when the provider did not report one. Complementary to the provider-reported `promptWeightBreakdown` (API-key Anthropic provider only), which the provider-diagnostics panel renders separately.

## IPC And Contracts

- IPC channel names are sourced from `packages/contracts/src/channels/*` and generated into `src/preload/generated/channels.ts`.
- Schema subpath imports under `@contracts/schemas/*` must be synchronized across `tsconfig.json`, `tsconfig.electron.json`, `src/main/register-aliases.ts`, and `vitest.config.ts`.
- `scripts/check-contracts-aliases.ts` is part of `prebuild` and `prestart` to catch missing runtime aliases before packaging.

## Local AI Guard

Local AI Guard protects explicitly enrolled coordinator-local and worker-hosted
auxiliary-model endpoints. Application initialization constructs its fail-soft
singleton runtime before IPC registration. The runtime wires worker roster and
target lifecycle events into `LocalAiHealthScheduler`, whose probe results pass
through `LocalAiHealthEngine` before they can affect routing or incidents.

Durable state lives in the RLM SQLite database: targets, bounded health samples,
incidents and notification outbox state, paid-fallback approvals and routing
events, recovery attempts, and long-term daily aggregates. A restart reconstructs
targets and open incidents into a non-routable state; the current runtime
generation must obtain fresh probe evidence, including the two-success recovery
threshold, before `LocalAiRoutingGuard` admits work.

The model layer validates advertised identity plus loaded context capacity when
the provider exposes bounded metadata (`/api/ps` for Ollama or LM Studio native
model metadata). Required model failures protect every target role. Optional
models carry an explicit subset of target routing roles, and their failures
quarantine only that subset through worker RPC and coordinator translation.

Auxiliary routing integration is installed by `local-ai-runtime.ts`.
`AuxiliaryLlmService` retains compatibility for unmanaged endpoints, while an
enrolled endpoint must receive a fresh eligible verdict and an activity lease.
Failed local work invalidates routing immediately. Paid fallback authorization
is reserved atomically before dispatch; confirmation requests, budget decisions,
provider cost correlation, and incident impact all use the same durable routing
event.

The renderer boundary is a bounded Zod-validated snapshot and status-delta IPC
domain. `/local-ai` consumes it through a signal store for enrolment, target and
incident controls, pending fallback decisions, recovery, and 24-hour/7-day/30-day
effectiveness summaries. Raw database rows, endpoint credentials, prompts,
model output, and arbitrary repair commands never cross this boundary.

## Email Watching

One reader per approved mailbox folder, shared by everything interested in it. Every folder is off until it is turned on, first
for a trial that only counts matches. `src/main/app/mail-watch-step.ts` joins the parts; `src/main/mail-watch/` holds them.

- **Reading.** `mail-watch-runtime.ts` (one timer) asks `graph-mail-source.ts` or `imap-mail-source.ts` for one page of headers after
  the saved position. Readers decide and store nothing. The IMAP reader needs the local mail server's `read_mailbox_page` tool, and
  without it offers no mailboxes and refuses emailed sign-in codes.
- **Matching.** `mail-matcher.ts` is pure: one winner per message, plus any scheduled reviews. A tie, an unreadable sender
  or mail older than Harness's records goes to James; a likely sign-in email is opened by nobody,
  though a scheduled review is told that it came.
- **Storing.** `mail-watch-store.ts` commits a page's matches and the new position in one transaction. Filters and message details are
  encrypted and message ids are keyed fingerprints. No subject, address or body is stored in the clear, logged or shown.
- **Handing over.** `mail-delivery-store.ts` leases batches; nothing counts as delivered until the receiver has it. A waiting session
  is woken through `instance/instance-mail-wait.ts`; jobs go through `automations/automation-mail-*.ts` and `AutomationRunner.fire`, so
  pause, limits and admission apply as usual. Sign-in codes go only through `browser-gateway/browser-email-wait.ts`.
- **What a session may learn.** Email is untrusted. Prompts carry fixed text and a batch reference only. A session started by an email
  is read-only (`mail-triage-tools.ts`), enforced in Claude's arguments and again on each tool call. It stays so when reopened,
  copied, imported or recovered, and so does any session it starts. Loops, goals, sidechats, Auto-approve, other providers and taking
  its plan to a new session are refused, because none can be held to reading.
- **Jobs an email starts.** Their earlier timing is kept in `mail_started_jobs` and put back, switched off, when the rule ends. A rule
  stays until its folder has been read past its last day, so email from before then is never dropped unread.
- **Jobs that review email.** An ended rule's emails wait for the job's next review. If no review can collect them, James is asked.
- **Two computers.** A home base reads (`mail-device-access.ts`); a paired Harness asks it to wait and collects the result
  (`mail-watch-link.ts`). Only one of them reads a folder.
- **Controls.** `mail-watch-control.ts` serves the Automations page, the "Needs you" list and `/api/mail-watch-health`, which the Windows
  checker reads.

## Session Recovery

Located in `src/main/session/`:

- **SessionContinuityManager** — auto-save on configurable intervals, snapshot management, resume
- **SessionAutoSaveCoordinator** — isolated periodic dirty-state save scheduling, per-session timers, and post-resume deferral
- **CheckpointManager** — bridges error recovery with session continuity, transaction logging
- **FallbackHistory** — token-budget-aware fallback history for resume failures
- **SessionRepair** — recovery mechanisms for corrupted/failed sessions
- **SessionMutex** — per-instance async mutex for state protection
- **SessionArchive** — archival and retrieval of past sessions
- **SnapshotIndex** — fast in-memory snapshot lookups with atomic filesystem writes

Session tracking is wired into instance lifecycle: `startTracking()` on create, `stopTracking()` on remove, `shutdown()` before app exit.

### Abrupt-restart recovery

The crash-safety boundary is synchronous and deliberately precedes process
termination. `HarnessApp` delegates both shutdown stages to
`createHarnessShutdownOperations()`: its `cleanupSync()` operation calls
`SessionContinuityManager.shutdown()`, which atomically replaces each dirty
continuity state and its generation-bound recovery sidecar, then writes the
last-stop snapshot. The same production composition seam later enters the
asynchronous `terminate-instances` phase, which performs normal history
archival. A process loss between those phases is
therefore recoverable from continuity even when history contains only an older
prefix.

Startup recovery is bounded and read-only. `LastStopSnapshotManager` supplies
v2 shutdown hints (while migrating v1 hints conservatively), and
`SessionRecoveryCandidateService` merges those hints with recent lightweight
continuity metadata, stable history coverage, and current live logical
identities. Discovery limits fallback state reads, history coverage queries,
and ordinary results; it hydrates a full continuity state and history
conversation only when a recovery key is explicitly resolved. Listing a
candidate never rewrites or deletes its source artifacts and never starts an
agent process.

Recovery ownership is split as follows:

- `recoverable-session-selection.ts` owns canonical logical identity and
  deterministic snapshot selection.
- `session-recovery-candidate-service.ts` owns bounded discovery, coverage
  classification, caching, and live-instance exclusion.
- `recovery-transcript-reconciler.ts` owns lossless archived-prefix plus
  continuity-suffix ordering and deduplication.
- `continuity-revival.ts` and `ContinuityRecoveryCoordinator` own validation,
  unpublished replacement creation, readiness, publication, and rollback. A
  successful restore always has a new runtime instance ID.
- Session recovery IPC schemas/channels and handlers own validated requests and
  redacted typed failures; `session.preload.ts` is the renderer's only bridge.
- `SessionRecoveryStore`, the Resume Picker, and the startup recovery banner own
  renderer state and presentation. The banner and picker only expose an
  explicit user action; startup discovery never auto-resumes or re-sends work.

After successful publication, the replacement's logical identity excludes the
source candidate while it is live. Original continuity and history artifacts
remain intact; they are not consumed by recovery. Normal instance termination
hands the replacement transcript to `HistoryManager.archiveInstance()`, whose
stable-identity serialization and complete-message coverage check update the
canonical archive before candidate invalidation.

### Checkpoint rewind (user-facing)

Turn-granular git checkpoints (`src/main/session/git-checkpoint-store.ts` — hidden refs + isolated index + shadow-repo fallback) are user-reachable: the instance detail view embeds the checkpoint timeline (`src/renderer/app/features/checkpoints/checkpoint-timeline.component.ts`, mounted at `instance-detail.component.html` in the session panel), which lists per-session snapshots and offers a confirm-gated **Restore** (workspace files and, optionally, messages). Restores route through the session-recovery IPC; no separate affordance is needed.

## Instance Lifecycle

Located in `src/main/instance/`:

- **InstanceLifecycleManager** (`instance-lifecycle.ts`) — high-level creation, restart, hibernation, and respawn orchestration
- **Lifecycle coordinators** (`src/main/instance/lifecycle/`) — focused pieces for instance-record construction, spawning, session recovery, idle monitoring, interrupt respawn, runtime readiness, termination cleanup, and shared tool-permission spawn config
- **InstanceManager** (`instance-manager.ts`) — public API for instance operations
- **InstanceCommunication** — inter-instance messaging
- **InstanceOrchestration** — orchestration coordination per instance
- **InstanceContext** — context window management per instance
- **StuckProcessDetector** — two-stage timeout detection
- **WarmStartManager** — pre-spawned process pool for instant creation
- **InstanceStateMachine** — state transition validation (idle, busy, waiting, error, hibernated, initializing, waking)
- **Continuation runtime** (`instance-continuation-runtime.ts`) — the listeners that may send an automatic message when a turn ends (cut-off recovery, the announce-then-halt and "shall I carry on?" rule checks, background-work results, waiting check-ins and the session watcher). They only detect; `InstanceContinuationDispatch` is the one owner that admits and sends, so Stop, a typed message, pause and loops are handled in one place.

### What a new session starts with, and how its tokens are counted

- **Instructions** (`instance-system-prompt.ts`, `context/budgeted-system-prompt.ts`): a scheduled job (machine-started for the `automation` reason) gets the project brief only: no lessons, repository map or wake text. A chat and a Plan Queue worker get all four. The browser and desktop instruction blocks are left out for a queue worker that is not a live-check worker and for a scheduled job whose last ten runs touched neither (`lifecycle/lean-tool-guidance-scoping.ts`, `automations/automation-browser-use.ts`; one `Left out browser and desktop instructions` log line each; process-local, so a restored session carries them again).
- **Repository map**: built at the size the composer keeps for the provider (1,200 tokens for Claude, 800 for Codex; `repoMapTokenBudget` is only an upper bound, default 2,000). Only a `ready` code index adds a brief line, and the index takes projects of up to 20,000 files. The map is on a dated trial (`memory/repo-map-trial.ts`, ends 2027-01-20): a fresh root session gets it or not by its instance ID (the last character), and `npm run audit:repo-map` reads the result. After that date nothing is written and the map is injected as the setting says.
- **Wake hints** older than 30 days are not shown (`WAKE_HINT_MAX_AGE_MS`); they stay stored and on the Memory page.
- **Instruction files** are sent once where Harness can see the tool loads them itself: a project `AGENTS.md` is not sent again to a Claude session when no Claude instruction file exists in that folder or above, and OpenCode's global file is not sent again when the same file is also found as an `AGENTS.md` between the project and the home folder (`core/config/native-instruction-ownership.ts`). A remote session, or a file Harness cannot confirm, is still sent.
- **Changing model, provider or agent mode** rebuilds the full instructions through one helper (`lifecycle/swap-system-prompt.ts`) used by `runtime-reconciler.ts` and `agent-mode-change.ts`, so a swapped session spawns with the same blocks as a new one.
- **Queue instructions**: the missing-tool rules sit in the description of `plan_queue_report_capability_gap` (at most 2,048 characters), with a one-line pointer in the prompt. Queue prompt ceilings are in `context/prompt-budgets.spec.ts`.
- **Costs**: `cost-summary-builder.ts` takes each row's tokens from its per-model figures when it has them, so the headline totals, the per-session column and the "by model" table agree and include helper agents. `ClaudeSessionCostLedger` books a resumed turn as the difference between running totals, and a continued helper is counted from where its last count ended (`claude-subagent-usage.ts`). Cost rows carry `turnStart` (`turn-start-registry.ts`): what started the turn.

### Session watcher ("Keep sessions going without me")

Located in `src/main/session-watcher/`. On each finished turn of one of the user's own Claude chat sessions it asks Claude's fast model, as a one-shot call, whether the agent can carry on, the work is finished, or the user is needed.

- **Setting** `keepSessionsGoing`: `off` (default), `flag-only`, `planned-work`, `clear-choices`, `own-suggestions`. The safe `set_setting` tool refuses it (`readOnly()`); the privileged `aio-mcp settings` command writes it when James asks. A session can be switched off on its own (`Instance.watcherMuted`, kept through sleep, wake and an app restart; a conversation closed and reopened from history starts watched again).
- **Pipeline** (`session-watcher.ts`): gates (`watcher-gates.ts`), brief (`watcher-brief.ts`), judge (`watcher-judge.ts`, prompt in `watcher-judge-prompt.ts`), verdict parsing (`watcher-verdict.ts`), code checks the judge cannot override (`watcher-post-checks.ts`), then act.
- **Nothing the judge writes is sent or shown.** A carry-on is one of four fixed wordings (`watcher-replies.ts`) sent through the continuation dispatch as internal input `session-watcher`. A flag carries the agent's own question, checked to be word for word from its reply.
- **Rule-based answer**: the older answer to a "shall I carry on?" ending (`instance-announce-then-halt-continuation.ts`, internal input `continue-question-reply`) is part of the same setting. It asks `SessionWatcher.allowsRuleReply`, so it goes only to a session the watcher covers, at a level that replies, not to a muted session and not while the user is typing.
- **Needs you**: `watcher-attention.ts` keeps one flag per session and pushes the list to the renderer (`session-watcher` IPC channels); it appears as a `session-question` entry with a one-click "Yes, go ahead" where a yes answers the stop. The yes is the user's own answer, stored with `metadata.sessionWatcherApproval`.
- **Notices**: the desktop and phone "finished" senders call `routeFinishedNotice` (`watcher-notices.ts`): nothing after a carry-on, "needs you" with the question after a flag, the usual notice otherwise.
- **Log**: `<userData>/session-watcher/YYYY-MM-DD.jsonl` (`watcher-decision-log.ts`), counts and enums only. `npm run audit:session-watcher` reports on it; `npm run bench:session-watcher` replays the judge over archived stops (`scripts/session-watcher/`).

## CLAUDE.md Loading

Instance lifecycle automatically loads CLAUDE.md files:
- Global: `~/.claude/CLAUDE.md`
- Project: `.claude/CLAUDE.md`

Content is prepended to instance system prompts.
