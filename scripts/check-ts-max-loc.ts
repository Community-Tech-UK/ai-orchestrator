/**
 * check-ts-max-loc.ts
 *
 * Ratchet script that enforces TypeScript file size limits.
 *
 * - Test sources are skipped; broad behavior coverage should not be shaped by LOC ratchets.
 * - For production files NOT in the allowlist: a violation if the file exceeds MAX_LINES (700).
 *   New large files must be added to the allowlist intentionally — SLACK does NOT apply here.
 * - For production files IN the allowlist: a violation only once the file grows beyond its
 *   recorded ceiling PLUS a small SLACK tolerance. The recorded ceiling still documents the
 *   intended size and should be re-tightened opportunistically (e.g. after a refactor); the
 *   slack just stops a one- or two-line edit from breaking the build during active work.
 *   Files that have crept past their ceiling but are still within slack are reported as an
 *   informational notice, not a violation.
 *
 * Strictness:
 * - By default violations FAIL the process (exit 1). This is what CI uses.
 * - With `--warn` (or CHECK_TS_MAX_LOC_WARN=1) violations are printed but the process exits 0.
 *   The local git hooks (pre-commit/pre-push) run in this warn-only mode so a commit or push is
 *   never blocked purely by file size — CI remains the enforcing gate.
 *
 * Usage:
 *   tsx scripts/check-ts-max-loc.ts            # strict (CI): violations fail
 *   tsx scripts/check-ts-max-loc.ts --warn     # warn-only: violations reported, exit 0
 *   CHECK_TS_MAX_LOC_SLACK=100 tsx scripts/check-ts-max-loc.ts   # widen the allowlist tolerance
 *
 * To add a new large file: run the script, note the count, add an entry below.
 * To tighten a ceiling after refactoring: lower the number.
 */

import { listTrackedTypeScriptAndWarn } from './lib/ts-max-loc-files';
import { readFileSync } from 'fs';
import { resolve } from 'path';
const MAX_LINES = 700;
/**
 * Tolerance (in lines) added on top of each allowlisted file's recorded ceiling
 * before growth is treated as a violation. Gives breathing room during active
 * development so small edits to a large file don't break the build. Override with
 * the CHECK_TS_MAX_LOC_SLACK env var (e.g. set to 0 for the old exact-ratchet
 * behavior). Does NOT apply to the hard MAX_LINES limit for brand-new files.
 */
const SLACK = ((): number => {
  const raw = Number(process.env['CHECK_TS_MAX_LOC_SLACK']);
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 50;
})();

/**
 * When true, violations are reported but do NOT fail the process (exit 0).
 * Enabled via the `--warn` flag or CHECK_TS_MAX_LOC_WARN=1. Local git hooks use
 * this so commits/pushes are never blocked by size; CI runs strict (no flag).
 */
const WARN_ONLY =
  process.argv.includes('--warn') || /^(1|true|yes)$/i.test(process.env['CHECK_TS_MAX_LOC_WARN'] ?? '');

/**
 * Known large files and their current line-count ceilings.
 * The ceiling is the maximum the file is allowed to be. It must never grow.
 * Reduce the ceiling as the file is refactored.
 */
const ALLOWLIST: Record<string, number> = {
  // Main process — app
  // Split 2026-09-02: late boot steps extracted to late-runtime-initialization-steps.ts
  // (329 lines, under the hard 700 cap — drop from allowlist).
  // Benchmarks
  'benchmarks/external-benchmarks/swe-bench/adapter.ts': 795,
  'benchmarks/external-benchmarks/swe-bench/runner.ts': 888,
  'benchmarks/orchestrator-benchmark/runner.ts': 768,
  // Contracts
  'packages/contracts/src/schemas/session.schemas.ts': 743,
  // Sat at exactly 700 — the hard limit — so the next schema field of any kind
  // breaks the build. Allowlisted for LT-018's `occupancyReported`, which HAD to
  // be added: the schema is `.strict()`, so its absence rejected every
  // `instance:compact-status` completed event outright. Splitting this barrel is
  // the real fix and is worth doing on its own, not as a rider.
  'packages/contracts/src/schemas/instance.schemas.ts': 878,
  // Raised 703 -> 825 for the cross-session messaging feature: send/result/
  // list-messageable/toggle-consent schemas and types (2026-09-16).
  // Allowlisted for the loop-engine/Pi-Task-18 fields (ledger-stall bounds,
  // CompletionSignalEvidence.openCount, LoopState ledger +
  // justCompacted, follow-up pending-input kind) — type/schema round-trip.
  // Raised 807 -> 864 (Fable WS6 loopRecipe/maxTurnsPerIteration/singleLoopOverride
  // + WS7 scope-assessment + WS8 ledger-convergence schemas).
  // Raised 874 -> 885 (Workboard: LoopRunSummary.workspaceCwd + LoopListRunsPayloadSchema).
  'packages/contracts/src/schemas/loop.schemas.ts': 885,
  // Raised 1788 -> 1803 for the provider swap fields on the change-model and
  // state-update payloads (provider + pendingModelChange round-trip).
  'packages/contracts/src/types/transport.types.ts': 1803,
  // Shared browser contract types. Crossed 700 with the HTTP auth observation
  // + fill_http_auth result types and the httpAuthChallenge fields on tab/
  // target/reload payloads (2026-10-17).
  'packages/contracts/src/types/browser.types.ts': 731,
  // Main process — automations
  'src/main/automations/automation-store.ts': 898,
  // Added 2026-07-16 at 753 (Fable WS5 spawn-loop dispatch branch + recovery
  // seams + breaker auto-disable notification; the loop logic itself lives in
  // automation-loop-run.ts). Re-tighten after the next runner split.
  // Raised 753 -> 776 (2026-07-17 loop-fix + context-evidence follow-ups).
  // Raised 776 -> 837 (WS-C7 contained-execution-profile fire-time gate +
  // spawn wiring, incl. the thread/loop refusal guard so contained never
  // silently downgrades).
  // Re-tightened 837 -> 749: terminal-run bookkeeping extracted to
  // automation-runner-terminal.ts.
  'src/main/automations/automation-runner.ts': 878, // raised 871 -> 878 (2026-12-29): the email gate before a job's session is created; its logic is in automation-mail-gate.ts; raised 749 -> 823 (2026-11-06): Phase 1 token levers merged on top of main's own growth; 823 -> 835: admission waits for the test Mac when "Use this Mac" is off (mac-still-pinned part B); 835 -> 860: a job whose computer fills up after admission goes back to waiting; 860 -> 871 (2026-12-13): a turn that ends on a usage limit waits for the account move before its run ends
  // Main process — browser gateway
  // Raised 2284 -> 2400 for the execute_fill_plan + fill_credential service
  // methods (delegators to browser-form-fill-operations) + the credential
  // vault/authorization wiring for unattended overnight form-filling.
  // Raised 2400 -> 2410 for the email_code mailbox-reader pass-through.
  // Raised 2410 -> 2445 for resolveUploadApproval: the shared denied-upload
  // approval path (stored request + auto-approve) that both the managed and
  // existing-tab upload branches must go through.
  // Raised 2475 -> 2530 for the reliability hardening wiring (persistence
  // sentinel + write journal + assert_persisted/write_journal delegates; the
  // implementations live in browser-reliability-operations.ts).
  // Raised 2419 -> 2461 for thin closeTab/closeMatching wrappers.
  // Raised 2461 -> 2613 for the fill_http_auth service delegator + the
  // http_auth_navigate dispatch shim + readTargetUrl (HTTP Basic/Digest
  // answering, 2026-10-17; the operation itself lives in
  // browser-http-auth-fill-operation.ts).
  // Raised 2613 -> 2628 for the handleDialog delegate (browser.handle_dialog,
  // 2026-10-28; the operation lives in browser-dialog-operations.ts).
  // Raised 2628 -> 2635 for the one-time-code fill ledger wiring (2026-11-01;
  // the logic lives in browser-one-time-code-submit.ts).
  // Raised 2635 -> 2655 for readHttpAuthChallengeOrigin (LT-1197, 2026-11-21):
  // the waiting HTTP prompt's origin for a tab the extension cannot read.
  // Raised 2655 -> 2727 for resolveFieldFrameOriginForTarget (LT-1207, 2026-12-06):
  // the secret-free field-origin probe, next to readControlForTarget it replaces on a
  // current extension. The parsing lives in browser-credential-fill-targeting.ts.
  'src/main/browser-gateway/browser-gateway-service.ts': 2750,
  // Thin pressKey/viewport delegates; page-level impl in browser-input-control-driver.ts.
  'src/main/browser-gateway/puppeteer-browser-driver.ts': 717,
  // Self-allowlisted: the registry below grows one line per documented ceiling.
  'scripts/check-ts-max-loc.ts': 757, // raised 706 -> 757 (2026-11-13): ceiling entries from the concurrent work streams in this tree
  // Raised 700 -> 704 for close_tab / close_matching RPC dispatch cases.
  'src/main/browser-gateway/browser-gateway-rpc-server.ts': 704,
  // Crossed 700 on main with the LT-1318 shared-tab guard (cached read answers only after
  // the extension confirms no other session holds the tab); allowlisted at its landed size.
  'src/main/browser-gateway/browser-existing-tab-operations.ts': 707,
  // Crossed 700 on main alongside the same LT-1318 work; allowlisted at its landed size.
  'src/main/browser-gateway/browser-extension-command-store.ts': 704,
  // Health aggregator: one section per surface. Crossed 700 with the per-node
  // secret observation report; the mapping and warnings live in
  // browser-secret-observation-health.ts.
  // Raised 715 -> 776 for the handle_dialog controls entry (the file had
  // already crept to 764 within tolerance).
  'src/main/browser-gateway/browser-health-service.ts': 776,
  // Declarative MCP tool-name + JSON-schema catalog; crossed 700 with the
  // reliability tools (assert_persisted, write_journal). Catalog growth, not
  // logic growth. Raised 727 -> 762 for the fill_credential authorize-path hint.
  // Raised 762 -> 825 for browser.close_tab / close_matching schemas.
  // Raised 825 -> 878 for the browser.fill_http_auth schema + description.
  // Raised 878 -> 884 for the browser.handle_dialog name + description.
  // Raised 884 -> 898 for email_code + senderDomains on request_credential_access
  // and the one-time-code submit note on fill_credential (2026-11-01).
  'src/main/browser-gateway/browser-mcp-tools.ts': 898,
  // Declarative Zod request/response schema catalog for the browser domain;
  // crossed 700 with the snapshot/assert_persisted/write_journal schemas.
  // Raised 731 -> 796 for close + inspection-state request schemas.
  // Raised 796 -> 797 for the `opencode` BrowserProvider enum member.
  // Raised 797 -> 798 for find_or_open's `chromeProfile` field.
  'packages/contracts/src/schemas/browser.schemas.ts': 798,
  // Main process — desktop gateway
  // Crossed 700 during the in-flight desktop computer-use gateway work
  // (2026-07-12). Allowlisted at its then-current size so the gate stays
  // green; that work stream should refactor or re-tighten when it lands.
  'src/main/desktop-gateway/desktop-gateway-service.ts': 727,
  // Main process — channels
  // Raised 965 -> 976 for the approve/reject/answer button custom_id mappings
  // (Discord approval-prompt parity, backlog #1).
  'src/main/channels/adapters/discord-adapter.ts': 976,
  // Raised 2543 -> 2741 for the Discord approval/question-prompt bridge wiring
  // (backlog #1: safe default cwd resolver + prompt-bridge start/stop, watching-
  // chat lookup, /approve /reject /answer handlers, text-reply hook). The prompt
  // surfacing/resolution logic itself lives in channel-prompt-bridge.ts.
  // Raised 2741 -> 2902 for mobile-parity backlog #2–#5 in the output stream:
  // turn-completion reaction/DM ping, attachment relay wiring, tool heartbeat.
  // Attachment temp-file handling lives in channel-attachment-relay.ts.
  // Re-tightened 2902 -> 2662: project grouping + named-target resolution
  // extracted to channel-project-resolver.ts.
  'src/main/channels/channel-message-router.ts': 2662,
  // Main process — CLI adapters
  // Raised 2214 -> 2275 for Cursor/ACP loop liveness: prompt-turn heartbeat so
  // Loop Mode does not treat metadata-only session/update as silence.
  // Raised 2275 -> 2278 for concurrencyPriority overflow on ACP spawn acquire.
  // Re-tightened 2278 -> 2256: late agent_message_chunk coalescing extracted to
  // acp-assistant-stream.ts.
  // Raised 2326 -> 2379: ACP client-cancel now emits idle and clears the
  // stream-idle watchdog so Stop does not leave the stuck detector generating.
  // Raised 2379 -> 2437: remote-MCP mcpCapabilities gate (this work) plus concurrent ACP-exit-observability growth; re-tighten when both land. Raised 2437 -> 2530 (2026-10-10) for applyLiveSessionConfig (MiMo live account switch).
  'src/main/cli/adapters/acp-cli-adapter.ts': 2530,
  // Sat at 699 — one line under the cap — so the automation-provider-exclusion
  // guard in resolveCliType could not be added without crossing it. Entered at
  // 706 rather than dropping the guard; the file is a refactor candidate.
  // Raised 762 -> 772 for Cursor ACP unattended flags (--force/--trust).
  // Raised 772 -> 775 for loop overflow concurrencyPriority on ACP adapters.
  // Lowered 775 -> 748: createGrokAdapter moved to grok-adapter-factory.ts.
  'src/main/cli/adapters/adapter-factory.ts': 801, // raised 748 -> 801 (2026-12-02): provider-key wiring for Copilot and Cursor; the base was already at 798
  'src/main/cli/adapters/base-cli-adapter.ts': 1040, // raised 988 -> 1040 (2026-12-28): sandboxesOwnCommands signal-fence opt-out on main; the file had already crept to 1032 within slack
  // Raised 2218 -> 2286 for resident interrupt control_request handling.
  // Raised 2286 -> 2345 for per-text-block assistant emission + rate-limit dedup.
  // Raised 2346 -> 2430 for LT-047 (resident turns never fired the adapter
  // 'complete' event, silently starving cost tracking/telemetry/lifecycle
  // hooks) plus a concurrent same-cycle LT-062 tool_result raw-emit fix.
  // Re-tightened 2430 -> 2144: extracted argv construction (buildArgs,
  // mapReasoningEffort, buildSettingsOverlay — ~265 lines) to the new,
  // independently testable claude-cli-argv-builder.ts.
  // Re-tightened 2144 -> 2064: assistant stream-message handling extracted
  // to claude-assistant-message.ts.
  // Raised 2064 -> 2071 to wire ClaudeBackgroundTaskTracker (system task
  // messages); the parsing itself lives in claude-cli-async-work.ts.
  // Raised 2071 -> 2128 (2026-11-06): Phase 1 token levers merged on top of
  // main's own growth.
  'src/main/cli/adapters/claude-cli-adapter.ts': 2204, // raised 2128 -> 2204 (2026-11-13): stopped-helper stop reporter glue (usage-burn item 3.1)
  // Re-tightened after extracting the exec helpers to codex/exec-helpers.ts.
  'src/main/cli/adapters/codex-cli-adapter.ts': 160,
  // Was already at 699 (1 line under the old hard 700 cap) before LT-045's
  // `nativeCompactionKnownUnsupported()` passthrough — a coordinator-level
  // fix for manual Codex compaction re-paying its 30s confirmation timeout
  // on every call, not just the first, because restart-with-summary replaces
  // the adapter object that held the LT-017 per-attempt sticky flag.
  'src/main/cli/adapters/codex-app-server-adapter.ts': 704,
  // Re-tightened off the allowlist (699 -> 470): item/started and
  // item/completed handlers extracted to codex/codex-notification-item-events.ts.
  // Re-tightened 1271 -> 1155: JSONL event types + parsers extracted to
  // copilot/copilot-stream-events.ts.
  'src/main/cli/adapters/copilot-cli-adapter.ts': 1155,
  'src/main/cli/adapters/cursor-cli-adapter.ts': 1083,
  // Main process — chats
  'src/main/chats/chat-service.ts': 1100,
'src/renderer/app/features/dashboard/dashboard.component.ts': 730,
  // Main process — codemem
  'src/main/codemem/cas-store.ts': 765,
  'src/main/codemem/code-index-manager.ts': 792,
  // Main process — context
  'src/main/context/context-compactor.ts': 958,
  'src/main/context/jit-loader.ts': 773,
  // Main process — core
  'src/main/core/config/claude-md-loader.ts': 804,
  // Raised 776 -> 840 for the interSessionMessaging readOnly() MCP settings
  // policy entry (cross-session messaging, 2026-09-16).
  'src/main/core/config/settings-control-policy.ts': 926, // +1: preferOtherComputers (agent sessions on other computers); +3: codexBackupKeepThree (policy entry, operator-only key and its comment); +5: one entry per Oct-2 Phase D setting (checker catalog, four Codex round limits); +1: computers (remote-first plan); +4: Microsoft 365 "Always allow" setting; +1: planQueueQuestionsDestination; +4: Plan Queue folder list (anchor, comment, policy entry, import); +1: autoAnswerContinueQuestions; +4: keepSessionsGoing replaces it (two comment lines, policy entry, operator-only key and its comment); 863 -> 925: the file already sat at 913 (the ceiling plus slack), and the three Plan Queue Linear settings add 12 (three operator-only keys with their comment, three policy entries, a wider import)
  'src/main/core/error-recovery.ts': 990,
  // Crossed 700 (695 -> 729, 2026-12-22) letting a live-test copy hold a usage reading for one pooled account as well as the
  // provider, and tell views when that account goes; the pins share this service's private snapshot maps, so they cannot
  // live in another file.
  'src/main/core/system/provider-quota-service.ts': 729,
  'src/main/core/system/cost-tracker.ts': 714, // 683 -> 714: recorded spend tokens for helper-agent results (oct-followups 6a)
  // Main process — history
  // Raised from 1582 for the fix to the intermittent "written as 0 bytes" CI
  // failure: atomic saveConversation write, the conversationWrites per-entry
  // queue that stops the startup backfill overwriting a fresh archive, and the
  // stale-temp sweep.
  'src/main/history/history-manager.ts': 1737, // +2: the session watcher switch (watcherMuted) on an archived entry
  // Raised 708 -> 716 for the phone-app member restore policy (+11 lines of wiring: the decision itself lives in
  // history-restore-member.ts). The file was already at 755.
  // Set to the file's real size (735). Main's copy was 728 against a recorded 678, already at the edge of the tolerance;
  // the 7 lines here are the session watcher switch: a muted session stays muted when restored (policy type and one conditional).
  'src/main/history/history-restore-coordinator.ts': 735,
  // Main process — indexing
  'src/main/indexing/benchmarks/benchmark-utils.ts': 820,
  'src/main/indexing/tree-sitter-chunker.ts': 716,
  // Main process — instance
  // Raised 2343 -> 2394 for the non-destructive streaming-replace guard.
  // Raised 2622 -> 2696 for LT-023 (a suppressed unexpected-exit respawn was
  // a silent dead end — deferred and retried instead; bulk of the logic
  // lives in instance-communication-recent-respawn-retry.ts) plus other
  // concurrent same-cycle fixes already in this file.
  // Re-tightened 2696 -> 2653: completion cost + estimate telemetry extracted
  // to communication-completion-cost.ts.
  // Raised 2653 -> 2699: monotonic streaming merge (keep committed text on
  // Cursor ACP snapshot rewind) plus existing uncommitted work already in file.
  // Tightened 2676 -> 2666 after extracting overflow/last-sent maps to
  // instance-communication-overflow-tracker.ts (architecture-quality 2.2).
  // Tightened 2666 -> 2496 after extracting compact/retry policy to
  // instance-communication-overflow-policy.ts (architecture-quality remaining).
  // Raised 2496 -> 2557 (2026-11-01): held continuity and the retrieved-context
  // slot (unanswered history and its images ride with the next input). The file
  // was already at ceiling + full slack; the logic lives in
  // instance-continuity-input-queue.ts.
  'src/main/instance/instance-communication.ts': 2557,
  'src/main/instance/instance-context.ts': 1265,
  // Raised 3450 -> 3528 for the queue-aware YOLO toggle (park-while-busy +
  // auto-apply-on-idle); the bulk lives in lifecycle/yolo-mode-queue.ts.
  // Tightened 3528 -> 3405 after extracting changeModel's execution body into
  // lifecycle/runtime-reconciler.ts (provider/model swap is its first client;
  // desired-runtime queueing lives in lifecycle/desired-runtime-queue.ts).
  // Raised 3416 -> 3442 (2026-07-17 thread-resilience work).
  // Raised 3442 -> 3447 for the two LT-008 fixes in changeAgentMode: the
  // captured fork-resume source, and the listener strip before the
  // fresh-fallback terminate (each with a one-line rationale).
  // Raised 3447 -> 3522 for the hibernation-wake fixes: idempotent
  // wakeInstance (concurrent wakers coalesce) and the listener strip before
  // the hibernate terminate, which stopped a deliberate kill from throwing
  // hibernating -> error out of the adapter exit handler.
  // Raised 3522 -> 3537: wire interrupt-respawn stuck-detector idle callback.
  // Raised 3537 -> 3591: setAllowIncomingSessionMessages passthrough for
  // cross-session messaging consent (2026-09-16).
  // Raised 3591 -> 3642 (2026-10-27): the file already sat at 3640 before the Plan Queue
  // account preferences; that change adds 2 lines (routes at runtime-adapter creation).
  'src/main/instance/instance-lifecycle.ts': 3704, // raised 3642 -> 3704 (2026-11-13): stopped-helper carry-on routes (usage-burn item 3.2)
  // Raised 2632 -> 2655 for the sendInput post-wait liveness re-check (fail
  // fast instead of delivering input into a terminated instance).
  // Raised 2772 -> 2773 (one-line drift; re-tighten at the next manager split).
  // Raised 2773 -> 2848 for the wake-on-send branch: a hibernated session has
  // no adapter, so sendInput must wake it instead of falling through to the
  // communication layer's "no adapter" bug-state path.
  // Raised 2848 -> 2900 for WS-B3: the adjudicator wiring in the
  // deferred_permission ask path plus the terminateInstance breaker-state
  // cleanup (fresh-eyes fix for the adjudicator-breaker leak).
  // Re-tightened 2950 -> 2669: send-path input-context assembly + preflight
  // helpers extracted to instance-input-contexts.ts.
  // Raised 2669 -> 2720: interrupt-idle stuck-detector wiring plus existing
  // uncommitted work already in this file.
  // Tightened 2720 -> 2417 after extracting input-required permission flow to
  // instance-permission-request-flow.ts (architecture-quality 2.1).
  // Raised 2417 -> 2472: earlier creep up to the slack edge plus hasRuntimeInstance()
  // for minting MCP capabilities while crash recovery is unpublished (2026-10-18).
  // Raised 2480 -> 2482 (2026-12-05): removing a session's Linear run scope when it is removed (import and call).
  'src/main/instance/instance-manager.ts': 2482,
  // Raised 1068 -> 1105 (2026-07-17 loop-issue fixes).
  'src/main/instance/instance-orchestration.ts': 1105,
  // Raised 715 -> 935 for the session usage-overage stop (maybeParkOnUsageLimit,
  // the hold-vs-auto-resume park split, and the hold/release announcements;
  // 2026-09-26). Raised 935 -> 975 for endParkAfterRuntimeMove (2026-11-06).
  'src/main/instance/instance-provider-limit-handler.ts': 983, // 975 -> 983 (2026-12-13): a scheduled job waits for an account move to finish before a usage limit ends its run
  'src/main/instance/lifecycle/interrupt-respawn-handler.ts': 1421,
  // Was 697 of 700. LT-018 added occupancy resets to the two fresh-session
  // fallback branches (`applyRuntimeChange`'s resume failure and
  // `applyRecoveryRespawn`), each of which was carrying a dead runtime's
  // context percentage into a new session. Two extractions already came out of
  // this file in the same change (`resolveRuntimeChangeModel`,
  // `resolveSwapContextUsage`); a third purely to reclaim 5 lines would be churn.
  'src/main/instance/lifecycle/runtime-reconciler.ts': 856, // raised 705 -> 775 (2026-10-10): MiMo in-place account-switch branch (machinery in runtime-reconciler-account-handoff.ts); 775 -> 790 (2026-11-06): ending a provider-limit park after a move; 790 -> 843 (2026-11-06): Phase 1 token levers merged on top; 843 -> 846 (2026-11-17): a Linear run's session keeps its provider (the check itself is in linear-session-provider-guard.ts; the file already sat at 892, the ceiling plus slack); 846 -> 856 (2026-12-03): an automation's saved limits are checked (and a refusal logged) before a live switch or a stopped CLI, and a failed change keeps the old Auto-approve setting
  // Main process — IPC handlers
  'src/main/ipc/handlers/app-handlers.ts': 660,
  // Tightened 1251 -> 1230 after extracting instance-deferred-permission-response.ts.
  'src/main/ipc/handlers/instance-handlers.ts': 1230,
  // Added 2026-07-16 at 794 (Fable WS6 LOOP_LIST_RECIPES + WS7 LOOP_ASSESS_SCOPE
  // read-only endpoints and the LOOP_START scope guard). Re-tighten after the
  // loop-handler split.
  'src/main/ipc/handlers/loop-handlers.ts': 805,
  'src/main/ipc/handlers/mcp-handlers.ts': 925,
  // Re-tightened 1045 -> 843: archive IPC handlers extracted to
  // session-archive-handlers.ts.
  'src/main/ipc/handlers/session-handlers.ts': 843,
  'src/main/ipc/handlers/vcs-handlers.ts': 1043, // raised 992 -> 1043 (2026-12-28): watching-changed broadcast and watching flag on main; the file had already crept to 1036 within slack
  'src/main/ipc/orchestration-ipc-handler.ts': 1316,
  // Main process — learning
  'src/main/learning/ab-testing.ts': 832,
  'src/main/learning/habit-tracker.ts': 728,
  'src/main/learning/metrics-collector.ts': 737,
  'src/main/learning/outcome-tracker.ts': 722,
  'src/main/learning/preference-store.ts': 676,
  // Main process — MCP
  'src/main/mcp/mcp-manager.ts': 1025,
  'src/main/mcp/mcp-tool-search.ts': 735,
  // Added 2026-07-16 at 771 (Fable WS11.5 read_node_output afterSeq cursor:
  // buildReadNodeOutputResult pure serialization + schema/doc additions live
  // beside the tool types). Re-tighten after a tool-defs split.
  // Raised 771 -> 800: send_session_message / list_messageable_sessions MCP
  // tool definitions for cross-session messaging (2026-09-16).
  'src/main/mcp/orchestrator-tools.ts': 800,
  // Crossed 700 by two lines of sync_to_node/sync_from_node context wiring.
  // Raised 766 -> 821: createSessionMessagesTables() wiring for the
  // cross-session messaging audit table (2026-09-16).
  // Raised 821 -> 875: earlier creep up to the slack edge plus the mint-time
  // canMintInstanceCapability option for crash-recovery spawns (2026-10-18).
  // Raised 875 -> 877: routing for `aio-mcp about` and `cost-history` (2026-12-09).
  // Raised 877 -> 946 (2026-12-10): send_node_input option, dispatch case and context wiring, plus wiring for
  // probe_test_browser_unshared_tab (option, field, two pass-throughs and one same-name dispatch case; the logic is in
  // remote-node/test-browser-probe-service.ts). The file was already at the edge of its slack.
  'src/main/mcp/orchestrator-tools-rpc-server.ts': 946,
  // Crossed 700 registering send_session_message / list_messageable_sessions
  // in the stdio forwarder's settings-gated tool list (2026-09-16).
  'src/main/mcp/orchestrator-tools-mcp-forwarder.ts': 707,
  // Main process — remote node file transfer
  // Crossed 700 adding the sync_to_node/sync_from_node MCP handlers, which
  // must share this service's node/root/workspace validation helpers.
  'src/main/remote-node/rpc-schemas.ts': 761, // raised 710 -> 761 (2026-12-02): providerKey capability and the base's own growth (760). Earlier: +1: codexThreadCredits capability, +1: claudeToken capability (the file already sat at 708 + full slack)
  // Crossed 700 wiring the Claude one-year token delivery (private, like the Codex device delivery) into the router.
  'src/main/remote-node/rpc-event-router.ts': 706,
  // Crossed 700 handing the account's one-year token to the worker before a Claude session spawns there.
  'src/main/cli/adapters/remote-cli-adapter.ts': 702,
  // Crossed 700 (695 -> 713, 2026-12-29) finding a test-owned install's npm only outside its folder (live-test CLI updater);
  // the PATH rule sits beside the private environment it is part of.
  'src/main/cli/live-test-cli-updater.ts': 713,
  'src/main/cli/cli-update-service.ts': 711, // 700 -> 711: the 30 December change on main ("Dec updates 6") took it over the limit; split when next touched.
  'src/main/remote-node/remote-node-file-transfer-mcp-service.ts': 830,
  // Crossed 700 adding readFileChunk/writeFileChunk for streamed transfers,
  // which must share this handler's path/root/symlink write validations.
  'src/main/remote-node/node-filesystem-handler.ts': 760,
  // Main process — mobile gateway
  // Re-tightened 1585 -> 732 after extracting instance routes, prompt state,
  // event lifecycle/completion tracking, and snapshot broadcasting. Thinned
  // again 2026-09-26: endpoint routes delegate to the handler modules.
  'src/main/mobile-gateway/mobile-gateway-server.ts': 732,
  // Main process — memory
  'src/main/memory/codebase-miner.ts': 725,
  'src/main/memory/critique-agent.ts': 817,
  'src/main/memory/proactive-surfacer.ts': 701,
  'src/main/memory/procedural-store.ts': 802,
  'src/main/memory/project-memory-brief.ts': 997,
  'src/main/memory/r1-memory-manager.ts': 793,
  'src/main/memory/unified-controller.ts': 1312,
  // Main process — orchestration
  'src/main/orchestration/child-result-storage.ts': 836,
  'src/main/orchestration/cli-verification-extension.ts': 937, // +1: one-shot Claude calls skip session files (oct-followups 5f)
  // Re-tightened off the allowlist (859 -> 570): synthesis/agreement scoring
  // extracted to consensus-synthesis.ts.
  'src/main/orchestration/consensus.ts': 759,
  // Raised 844 -> 907 for the reviewer format-repair retry + shared operation deadline.
  // Raised 907 -> 961 for the cross-model checking policy: the in-session path now
  // carries CheckerCandidate[] end to end (a licence-pinned plan is several checkers
  // on ONE Copilot seat, so a provider-keyed list silently ran just the first), plus
  // entitlement learning on failure and explicit min-checker intent. The comments
  // here are load-bearing — eight gate rounds found defects this file's plumbing
  // caused — so they were not shaved to fit. Splitting the dispatch loop out is the
  // real fix and deserves its own change.
  'src/main/orchestration/cross-model-review-service.ts': 961,
  'src/main/orchestration/debate-coordinator.ts': 1179,
  // Re-tightened after extracting loop-branch-selector-helpers.ts, then again
  // after extracting invocation-model-resolver.ts (model resolution + cheap-model
  // eligibility classifier).
  // Raised 2026-07-16 (loop-convergence WS4+WS5 seams; observer/discipline glue
  // already extracted to loop-attempt-observation.ts / loop-context-discipline-runtime.ts —
  // re-tighten after the next invoker refactor).
  // Raised 1597 -> 1656: interrupt the live loop child when the iteration
  // timeout fires, so ACP session/prompt does not keep running after the loop
  // has already ended.
  'src/main/orchestration/default-invokers.ts': 1729, // raised 1673 -> 1729 (2026-11-09), recorded at the actual count: a cancelled loop's child is stopped when it spawns (machinery in tracked-adapter-terminator.ts); +14: loop sleep-context wiring and measured cache lifetime (Oct-2 Phase D Step 9); +3: Harness stops kept off the breaker
  'src/main/orchestration/embedding-service.ts': 845,
  // Raised 3170 -> 3277 for typed intervention queueing and audit-gate
  // integration points. Audit mechanics live in loop-audit-runtime.ts.
  // Raised 3369 -> 3480 for B5 post-compaction canary + Pi Task 18
  // follow-up/steering drain (pure helpers extracted to loop-coordinator-block-utils.ts).
  // Raised 3480 -> 3496 for D5 self-declared more-work-remaining completion veto.
  // Raised 3496 -> 3567 for fail-closed ratchet hook termination,
  // tool-rw-lock-conflict terminal failures, and explicit loop failure signaling.
  // Raised 2026-07-16 (loop-convergence WS3+WS5 decision seams; pure logic lives in
  // loop-ledger-progress.ts / loop-invocation-attempt.ts — re-tighten at WS10).
  // Raised 3719 -> 3780 (Fable WS6 Task 3 PLAN prior-context assembly + Task 4
  // review-lesson gate wiring). Capture wiring itself lives in
  // loop-review-lesson-capture-wiring.ts / loop-prior-context.ts — re-tighten
  // after the next coordinator extraction.
  // Raised 3780 -> 3856 (Fable WS7 Phase A: tryLoopFailover seam + failedOverFrom
  // tagging; decision/orchestration logic lives in loop-failover.ts).
  // Raised 3871 -> 3948 on 2026-09-02 for the provider-transport-outage seam
  // (backoff + pause backstop). Detection/decision logic is pure and lives in
  // loop-transport-failure-output.ts; the three BLOCKED-pause sites were folded
  // into pauseWithBlockedSignal, which paid back most of the growth. The file
  // had already crept to 3921 (ceiling + full slack) before this change —
  // re-tighten at the next coordinator extraction.
  // Raised 3948 -> 3954 for LT-350 (cancelLoop now force-kills an in-flight
  // preflight/quick-verify subprocess via completionDetector.abortVerify,
  // since it has no CLI adapter for the existing cleanup hook to reach).
  'src/main/orchestration/loop-coordinator.ts': 3977, // +3: a loop James started pauses when a step keeps timing out (LT-1087) and Resume clears that failure (LT-1381); earlier +12 on top of main (oct-followups 3g and 4a: merge hold for a stalled loop or blocked final audit, paused-loop notice, pause reason recorded once); earlier: raised 3954 -> 3962: a Harness token-limit stop ends the loop instead of retrying
  // Re-tightened after extracting loop-completed-plan-helpers.ts.
  'src/main/orchestration/loop-completion-detector.ts': 806,
  'src/main/orchestration/loop-store.ts': 790,
  'src/main/orchestration/loop-progress-detector.ts': 769,
  // Added 2026-07-16 at 714 (Fable WS6 Task 3: planStageContext threaded through
  // buildPrompt/buildReviewDrivenPrompt; recipe stage-work now resolves via
  // loop-recipes.ts). Re-tighten after the prompt-builder extraction.
  // Raised 714 -> 794 for the enhancements-backlog Wave 1 prompt work: the
  // execution-cwd split (plan/`*_completed.md` reads move to executionCwd, with
  // the incident documented inline), plus the T2 `reanchorGoal` and T15
  // `includeSessionReplay` gates on both prompt builders. The continuation
  // cards themselves already live in loop-continuation-prompt.ts — the growth
  // here is gating and documentation. Re-tighten at the next builder split.
  'src/main/orchestration/loop-stage-machine.ts': 794,
  // Sat at exactly 700 — the hard limit — so any correctness fix touching it
  // trips this gate. The +3 is the ledger-complete route into the ping-pong
  // builder-done gate, without which a loop whose task ledger was fully
  // resolved could never open a review round and therefore never terminate
  // (ping-pong owns the only terminal path when enabled). The resolution logic
  // and its activity emit were extracted to loop-pingpong-builder-done.ts to
  // keep the addition to 3 lines; the residue is one import and the call.
  'src/main/orchestration/loop-pingpong-completion.ts': 703,
  // 699 on main (LT-1244/LT-1361 model-scoped limits) plus saving a switch at once (LT-1378).
  'src/main/orchestration/loop-provider-limit-handler.ts': 705,
  'src/main/orchestration/multi-verify-coordinator.ts': 1177,
  // Raised 1458 -> 1500 (2026-07-17 small-fix batch on the handler).
  // Re-tightened 1500 -> 1311: child task-report + structured-result
  // handlers extracted to orchestration-handler-child-ops.ts.
  'src/main/orchestration/orchestration-handler.ts': 1311,
  'src/main/orchestration/supervisor.ts': 735,
  // Main process — plugins
  'src/main/plugins/plugin-manager.ts': 1303,
  // Main process — providers
  // Added 2026-07-16 at 785 (Fable WS7 Phase A: selectLoopFailoverTarget —
  // loop-scoped selection keeping cooldown/telemetry in the one manager).
  'src/main/providers/failover-manager.ts': 785,
  'src/main/providers/model-discovery.ts': 552,
  // Main process — remote
  'src/main/remote/observer-server.ts': 864,
  // Main process — review
  // Added at its origin/main size after it crossed the hard limit before the
  // startup-regression repair. Keep this as a ratchet pending a dedicated split.
  'src/main/review/local-review-tool-runner.ts': 715,
  // Main process — repo jobs
  'src/main/repo-jobs/repo-job-service.ts': 989,
  // Main process — RLM
  'src/main/rlm/episodic-rlm-store.ts': 766,
  'src/main/rlm/hyde-service.ts': 734,
  // Re-tightened off the allowlist (1024 -> 682): provider generate/stream
  // helpers extracted to llm-service-providers.ts.
  // Main process — security
  // Raised 1151 -> 1210 for WS-B3 Phase 1: the never-delegable-category guard
  // in checkPermission() plus its type fields. The decision-building logic
  // itself was extracted to the sibling approval-category.ts module first,
  // per this file's own extraction convention (see shadowed-rule-detector.ts).
  'src/main/security/permission-manager.ts': 1210,
  // Main process — session
  'src/main/session/checkpoint-manager.ts': 752,
  // Re-tightened after moving the public session state interfaces to
  // session-continuity.types.ts. This remains a decomposition candidate.
  // Re-tightened 1849 -> 1713: migration + conversation-history normalization
  // extracted to session-continuity-state.ts.
  // Raised 1713 -> 1777 for the provider-turn barrier fix: prepareForProviderTurn
  // retries fenced-out barrier writes. Re-tighten when this class is next decomposed.
  'src/main/session/session-continuity.ts': 1856, // raised 1777 -> 1856 (2026-11-13): stopped-helper persistence and one-shot take (usage-burn items 3.1/3.2)
  // Scratch cleanup keeps Git history, configured checkouts and object-store
  // dependencies safe; restored hardening from the parked queue branch.
  'src/main/storage/scratch-sweep.ts': 1284,
  // Main process — workspace
  'src/main/workspace/git/vcs-manager.ts': 1296,
  // Raised for the worktree-isolation P4-P7 wiring (opt-in + shared
  // auto-integration, clonefile deps, per-session port). Heavy logic lives in
  // sibling modules: worktree-deps.ts, worktree-port.ts, worktree-integration.ts,
  // git-write-queue.ts. Re-tighten if the merge subsystem is later extracted.
  // Re-tightened 1090 -> 1034: cross-worktree conflict helpers extracted to
  // worktree-conflict.ts.
  'src/main/workspace/git/worktree-manager.ts': 1034,
  'src/main/workspace/lsp-manager.ts': 899,
  // Preload
  'src/preload/domains/orchestration.preload.ts': 940,
  // Renderer — services
  'src/renderer/app/core/services/ipc/memory-ipc.service.ts': 724,
  // Crossed 700 adding sendCrossSessionMessage/listMessageableSessions/
  // toggleAllowIncomingSessionMessages wrappers (2026-09-16).
  'src/renderer/app/core/services/ipc/instance-ipc.service.ts': 744,
  'src/renderer/app/core/services/ipc/orchestration-ipc.service.ts': 745,
  'src/renderer/app/core/services/new-session-draft.service.ts': 882,
  // Renderer — stores
  'src/renderer/app/core/state/instance/instance-list.store.ts': 818,
  // Raised 774 -> 811 for permanent-send-failure draft restore + zombie-busy
  // reconciler wiring (status-reconciler service owns the polling logic).
  // Re-tightened 825 -> 818: retry disposition extracted to
  // messaging-retry-disposition.ts.
  'src/renderer/app/core/state/instance/instance-messaging.store.ts': 818,
  // Recorded at the actual size, 829: the file had already grown to 825
  // within slack before LT-651 added 4 lines (contextEvidence follow-up emit,
  // sibling of the reasoningEffort handling). Re-tighten after a store split.
  'src/renderer/app/core/state/instance/instance.store.ts': 834, // +4: native helper data and a flush before terminal clears (oct-followups 7c); +1: close-dialog helper choice passes a child policy
  // Added 2026-07-16 at 710 (Fable WS6 recipe picker options + WS6 maxTurns/
  // allowUnbounded loop-config plumbing). Re-tighten after a store split.
  'src/renderer/app/core/state/loop.store.ts': 751,
  'src/renderer/app/core/state/source-control.store.ts': 976,
  // Renderer — feature components
  'src/renderer/app/features/archive/archive-page.component.ts': 1059,
  'src/renderer/app/features/chats/session-artifacts-strip.component.ts': 729,
  'src/renderer/app/features/debate/debate-visualization.component.ts': 993,
  'src/renderer/app/features/editor/editor-page.component.ts': 951,
  'src/renderer/app/features/file-explorer/file-explorer.component.ts': 1096,
  'src/renderer/app/features/hooks/hooks-config.component.ts': 1035,
  'src/renderer/app/features/hooks/hooks-page.component.ts': 767,
  // Was 1787 of an allowed 1787 — exactly at tolerance, so a one-line import
  // could not land. Raised for LT-033: `scheduleTextareaResize` cleared its
  // re-entry guard only inside a `requestAnimationFrame`, which never fires
  // while the document is hidden, so a single backgrounded keystroke stopped
  // the composer auto-growing for the rest of the session. The fix is an import
  // plus one comment; splitting a 1787-line component is real work that should
  // not ride on a bug fix.
  // Raised 1857 -> 1910 (2026-09-23) for the Swap accounts account-profile chip
  // (accountProfileId / accountRoutingSource inputs plus a type import). Four
  // lines of plumbing on a 1.9k-line component; the input-panel split stays its
  // own piece of work.
  'src/renderer/app/features/instance-detail/input-panel.component.ts': 1967, // raised 1910 -> 1967 (2026-11-06): Phase 1 token levers merged on top of main's own growth
  'src/renderer/app/features/instance-detail/instance-detail.component.ts': 1582,
  // Raised 1266 -> 1297 (2026-07-17 thread-resilience stream updates).
  // Re-tightened 1297 -> 1290: compaction-recovery labels, failed-image
  // filter, and message context-menu items extracted.
  // Raised 1222 -> 1228: AsyncQuestionAnswersComponent import + registration and
  // the asyncAnswerTarget input chat hosts use (the logic lives in that component).
  // Raised 1228 -> 1233: the session watcher's one-click "Stop doing this in this session".
  // Raised 1233 -> 1239: opening Harness page links ("the Plan Queue page") from chat (2026-12-09).
  'src/renderer/app/features/instance-detail/output-stream.component.ts': 1239,
  // Allowlisted at 747 when the Outputs rows gained a right-click context menu
  // (Open with preferred program / Open in editor / Open in Finder / Copy path),
  // mirroring session-artifacts-strip. Inline template + styles push it past 700.
  'src/renderer/app/features/instance-detail/session-progress-panel.component.ts': 747,
  'src/renderer/app/features/instance-detail/user-action-request.component.ts': 991,
  // Raised 1334 -> 1435: "Message this session…" context-menu action and
  // compose modal for cross-session messaging (2026-09-16).
  'src/renderer/app/features/instance-list/instance-list.component.ts': 1448, // +1: import for the Plan Queue stage rows (logic lives in plan-queue-stage-rows.component.ts); +12: per-session "Keep this session going without me" menu item (item builder lives in session-watcher-menu.ts)
  'src/renderer/app/features/knowledge/knowledge-page.component.ts': 1322,
  'src/renderer/app/features/logs/logs-page.component.ts': 1020,
  // Raised 992 -> 1051 for the Task 18 renderer follow-up affordance (queue a
  // `follow-up` from the loop control bar) — completes end-to-end exposure.
  // Added 2026-07-16 at 736 (Fable WS5 trigger picker, webhook filter rows,
  // and loop-action controls on the automation editor; pure mapping lives in
  // automation-form-model.ts). Re-tighten after a form-component split.
  // Raised 736 -> 782 (2026-07-24): truthful Auto-mode model preview computed +
  // SettingsStore/ModelFavoritesService injection; pure mapping lives in
  // automation-model-preview.ts.
  // Re-tightened 782 -> 737: form/label mappers extracted to
  // automation-form-mappers.ts.
  'src/renderer/app/features/automations/automations-page.component.ts': 810, // raised 737 -> 800 (2026-11-06): Phase 1 token levers merged on top of main's own growth; 800 -> 810 (2026-12-10): scheduled jobs plan 07 end date (field, Ends line, status word)
  // Raised 1074 -> 1125 (2026-09-02): loop HUD diagnosis/issue-card wiring
  // already in the working tree; file sat 1 over 1074+50 slack and failed
  // check:ts-max-loc. Re-tighten after a HUD-strip extract.
  'src/renderer/app/features/loop/loop-control.component.ts': 1125,
  // Raised 1123 -> 1130 for the Grok/OpenCode multi-provider management tabs.
  'src/renderer/app/features/mcp/mcp-page.component.ts': 1130,
  'src/renderer/app/features/memory/memory-browser.component.ts': 957,
  // Raised 946 -> 957 for hybrid usage-based row ordering in Favorites/provider tabs.
  // Raised 957 -> 964: default favorites now mirror each provider tab's usage-ordered top row.
  // Raised 964 -> 1029: curated DEFAULT_FAVORITE_MODEL_KEYS default with per-provider fallback.
  // Raised 1029 -> 1038: outlined (unfilled) star for non-favourited rows, gold fill when favourited.
  'src/renderer/app/features/models/model-selection-panel.component.ts': 1094, // +1: field name for the model search box (oct-followups 7f); raised 1038 -> 1093 (2026-11-06): Phase 1 token levers merged on top of main's own growth
  'src/renderer/app/features/models/models-page.component.ts': 768,
  'src/renderer/app/features/observations/observations-page.component.ts': 808,
  'src/renderer/app/features/plan/plan-page.component.ts': 1036,
  'src/renderer/app/features/plugins/plugins-page.component.ts': 1208,
  'src/renderer/app/features/remote-config/remote-config-page.component.ts': 815,
  'src/renderer/app/features/replay/session-replay-page.component.ts': 910,
  'src/renderer/app/features/review/review-results.component.ts': 858,
  'src/renderer/app/features/review/reviews-page.component.ts': 724,
  'src/renderer/app/features/rlm/context-browser/context-query-panel.component.ts': 852,
  'src/renderer/app/features/semantic-search/semantic-search-page.component.ts': 865,
  'src/renderer/app/features/settings/ecosystem-settings-tab.component.ts': 733,
  // Crossed 700 with the WS-B3 `approvalAdjudication` auxiliary slot entry.
  'src/renderer/app/features/settings/auxiliary-models-settings-tab.component.ts': 702,
  // The sign-in switch is its own component; what remains here is its one binding and its save method.
  'src/renderer/app/features/settings/copilot-accounts-tab.component.ts': 725,
  'src/renderer/app/features/settings/permissions-settings-tab.component.ts': 413,
  'src/renderer/app/features/skills/skill-browser.component.ts': 766,
  'src/renderer/app/features/stats/stats-page.component.ts': 868,
  'src/renderer/app/features/tasks/tasks-page.component.ts': 994,
  'src/renderer/app/features/verification/config/api-key-manager.component.ts': 890,
  'src/renderer/app/features/verification/config/verification-preferences.component.ts': 857,
  'src/renderer/app/features/workflow/workflow-page.component.ts': 799,
  'src/renderer/app/features/workflow/workflow-progress.component.ts': 733,
  'src/renderer/app/features/worktree/worktree-page.component.ts': 717,
  'src/renderer/app/features/worktree/worktree-panel.component.ts': 714,
  // Main process — services (voice/STT)
  // Pre-existing large file committed in the "Loop engine overhaul" work,
  // unrelated to the loop-engine/pi-capabilities specs. Allowlisted at its
  // current size pending a dedicated STT-follow-up split (see OUTSTANDING.md).
  'src/main/services/voice/providers/local-whisper-transcription-provider.ts': 849,
  // Shared
  // Crossed 700 from the WS-C7 `containedExecution` field (Instance +
  // InstanceCreateConfig) — re-tighten with a dedicated split if it grows further.
  // Raised 780 -> 850 for CrossSessionMessageMetadata, OutputMessage.metadata
  // widening, and Instance.allowIncomingSessionMessages (2026-09-16).
  // Raised 850 -> 915 (2026-10-27): the file already sat at 900 before this change;
  // Plan Queue account preferences on Instance and InstanceCreateConfig add 15 lines.
  'src/shared/types/instance.types.ts': 915,
  'src/shared/types/loop.types.ts': 780,
  // Crossed 700 adding gpt-6.1-sol (2026-11-08) and gpt-6.2-sol (2026-11-19); re-tighten by moving the static model list out.
  'src/shared/types/provider.types.ts': 704,
  // Crossed 700 from the WS-B3 `approvalAdjudicationEnabled` field alongside a
  // concurrent, unrelated primitive-type extraction into settings-primitives.types.ts
  // already in progress in this working tree; re-tighten once that split lands.
  // Raised 767 -> 771 for the two provider-account-pool settings keys (2026-09-13).
  // Raised 771 -> 839 for the interSessionMessaging nested settings group
  // (cross-session messaging, 2026-09-16).
  // Raised 839 -> 891 (2026-10-27): the file already sat at 889 before this change;
  // the planQueueAccountRules setting adds 2 lines.
  'src/shared/types/settings.types.ts': 891,
  // Worker agent
  // Raised 989 -> 990 (one-line drift; re-tighten at the next worker split).
  // Raised 990 -> 1060 for the Worker Mode connection report and the
  // registration-answer watchdog (2026-10-21 worker start button plan); the
  // file was already 45 lines past 990. Re-tighten at the next worker split.
  'src/worker-agent/local-instance-manager.ts': 704, // raised 700 -> 704 (2026-12-13): wiring for a worker session with no Linear tools; the logic is in worker-linear-run.ts
  'src/worker-agent/worker-config.ts': 716, // added at 716 (2026-12-22): claudeAccountHomes (use the Claude sign-ins this computer's own Harness already holds); its type and its check belong with the rest of the config file's
  'src/worker-agent/worker-agent.ts': 1134, // raised 1082 -> 1134 (2026-12-02): wiring for WorkerProviderKey (hold Copilot and Cursor keys); the logic is in worker-provider-key.ts. Earlier: raised 1072 -> 1082 (2026-12-01): wiring for WorkerClaudeToken (mint and hold Claude one-year tokens); the logic is in worker-claude-token.ts. Earlier: raised 1066 -> 1072 (2026-12-01): wiring for the disposable worker's test-owned browser; the logic is in worker-test-browser.ts
  // Added 2026-10-27: Plan Queue never-use check and the Copilot preview for queue
  // seats (699 -> 739). Re-tighten with a split of the routing service.
  'src/main/providers/copilot/copilot-account-routing-service.ts': 739,
  // Added 2026-10-27: Plan Queue account-rule hooks (686 -> 727). This includes the
  // uncommitted Plan Queue handover lines in the same working tree (+15); re-tighten
  // once the handover and account-rule code are committed and split out.
  'packages/contracts/src/schemas/plan-queue.schemas.ts': 719, // 700 -> 719: the Oct-2 stack's round-activity and step-section schema fields; split when next touched.
  'src/main/plan-queue/plan-queue-coordinator.ts': 863, // 727 -> 781: folder-checklist wiring in startRun; 781 -> 846: Land anyway authority wiring (the file was already 821 on main); 846 -> 863: quiet parent notes and background-work wiring from the Oct-2 stack. Re-tighten with a split of the coordinator.
  // Added 2026-10-27: the Plan Queue hold re-checks the banned session under the item
  // lock (+6 lines). The file was exactly 700 at HEAD; most of the growth to 706 is
  // other uncommitted Plan Queue work in the same working tree (retirements, active-work
  // checks, landing chain). Re-tighten once that work is committed and the file is split.
  'src/main/plan-queue/plan-queue-item-flow.ts': 935, // 930 -> 935: remembers the jobs it has started, so restart recovery leaves them alone; 929 -> 930: a job whose set-up was cut short by a restart gets its packages before its worker starts; 928 -> 929: a worker on another computer names its project here, so the session list files it there; 927 -> 928: a job is not set aside for a refused review while another reviewer can check it; 924 -> 927: a checker whose wait for the internet ends in failure sets the job aside, not given another checker; 922 -> 924: a worker whose wait for the internet ends in failure is set aside, not given the generic retry as well; 918 -> 922: a turn cut off by a lost connection after its commands waits too, unless it already reported (LT-1385), and its wait is taken before the item lock; 916 -> 918: a failed outcome ends that session's wait for the internet at once; 898 -> 916: a worker or checker turn that only reports a lost connection waits for the internet and is sent again (the wait itself is in plan-queue-connection-wait.ts); 893 -> 898: a checker's review is stored before a job waiting for its capability repair is set aside (LT-1285); +3 on top of main: critical and high findings only go back to the worker (oct-followups 4c); 706 -> 768: landing-wait wiring (step 4.2); +8: park a Harness stop without retrying it (Oct-2 Phase D Step 1); 776 -> 890: jobs on other computers wire in at start, spawn, turn end, hold, park, landing and discard (Plan Queue jobs on other computers, stage 3)
};

function countLines(filePath: string): number {
  try {
    const content = readFileSync(filePath, 'utf8');
    const withoutFinalNewline = content.endsWith('\n') ? content.slice(0, -1) : content;
    return withoutFinalNewline === '' ? 0 : withoutFinalNewline.split('\n').length;
  } catch {
    return 0;
  }
}

function isTestSourceFile(relPath: string): boolean {
  const normalizedPath = relPath.replace(/\\/g, '/');
  return (
    normalizedPath.endsWith('.spec.ts') ||
    normalizedPath.endsWith('.test.ts') ||
    normalizedPath.includes('/__tests__/') ||
    normalizedPath.startsWith('__tests__/')
  );
}

function main(): void {
  const repoRoot = process.cwd();

  const trackedFiles = listTrackedTypeScriptAndWarn(repoRoot, isTestSourceFile, MAX_LINES);
  const checkedFiles = trackedFiles.filter((relPath) => !isTestSourceFile(relPath));
  const skippedTestFiles = trackedFiles.length - checkedFiles.length;

  const violations: string[] = [];
  const nearLimit: string[] = [];

  for (const relPath of checkedFiles) {
    const absPath = resolve(repoRoot, relPath);
    const lines = countLines(absPath);

    if (Object.prototype.hasOwnProperty.call(ALLOWLIST, relPath)) {
      const ceiling = ALLOWLIST[relPath];
      const slack = SLACK;
      const hardLimit = ceiling + slack;
      if (lines > hardLimit) {
        violations.push(
          `RATCHET EXCEEDED: ${relPath} has ${lines} lines (ceiling: ${ceiling}, tolerance: +${slack}). ` +
            `File grew well past its ceiling — refactor it down or raise the ceiling intentionally.`,
        );
      } else if (lines > ceiling) {
        nearLimit.push(
          `${relPath} is ${lines} lines — ${lines - ceiling} over its ${ceiling} ceiling but within the +${slack} tolerance.`,
        );
      }
    } else {
      if (lines > MAX_LINES) {
        violations.push(
          `TOO LARGE: ${relPath} has ${lines} lines (limit: ${MAX_LINES}). ` +
            `Either refactor the file or add it to the allowlist in scripts/check-ts-max-loc.ts.`,
        );
      }
    }
  }

  if (nearLimit.length > 0) {
    console.warn(
      `\nNote: ${nearLimit.length} allowlisted file(s) crept past their ceiling but stay within ` +
        `the +${SLACK}-line tolerance — please re-tighten the ceiling when convenient:`,
    );
    for (const n of nearLimit) {
      console.warn(`  - ${n}`);
    }
  }

  if (violations.length > 0) {
    const logViolation = WARN_ONLY ? console.warn : console.error;
    logViolation(`\nTypeScript file size ratchet ${WARN_ONLY ? 'WARNING' : 'FAILED'}:\n`);
    for (const v of violations) {
      logViolation(`  - ${v}`);
    }
    logViolation(`\n${violations.length} violation(s) found.`);
    if (WARN_ONLY) {
      console.warn(`\n(warn-only mode: not failing. Set CHECK_TS_MAX_LOC_SLACK to adjust tolerance.)`);
      process.exit(0);
    }
    console.error(
      `\nThis check is warn-only in local git hooks but enforced here/in CI. ` +
        `Refactor, raise the ceiling intentionally, or widen CHECK_TS_MAX_LOC_SLACK.`,
    );
    process.exit(1);
  }

  console.log(
    `TypeScript file size ratchet passed. ` +
      `Checked ${checkedFiles.length} production files (limit: ${MAX_LINES} lines, ` +
      `${Object.keys(ALLOWLIST).length} allowlisted legacy files (+${SLACK} tolerance), ` +
      `${skippedTestFiles} test files skipped).`,
  );
  process.exit(0);
}

main();
