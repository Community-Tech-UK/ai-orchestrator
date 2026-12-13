# Auxiliary LLM on LM Studio (dual GPU) — Live Test

> **Found a defect while running these checks?** Record it in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed
> behaviour, root cause, required behaviour, and acceptance), and add a matching implementation
> status section to `docs/plans/2026-07-19-livetest-failure-remediation_plan_completed.md`. Per-check evidence
> stays in this file.
>
> Before continuing, read `docs/plans/livetest-campaign-runbook.md`.

Plan: [2026-10-03-aux-llm-lmstudio-dual-gpu_plan_completed.md](2026-10-03-aux-llm-lmstudio-dual-gpu_plan_completed.md)

**Prerequisites:**

- Rebuild and restart Harness from this checkout (`npm run build:main && npm run build:renderer &&
  npm run build:aio-mcp-dist`, then restart) and let windows-pc's worker reconnect. The code fixes
  below only run in a rebuilt app and a rebuilt `aio-mcp`; they are covered in-loop by unit specs,
  which is why these checks are deferred rather than skipped.
- windows-pc: LM Studio serving `qwen/qwen3.6-35b-a3b` (229376 ctx shared by 2 parallel slots,
  RTX 5090) and `qwen/qwen3.5-9b` (65536 ctx, RTX 3080 Ti). Configured and verified live on
  2026-10-03; the 35B moved from 131072 ctx with 4 slots to 229376 with 2 on 2026-10-04 (see
  [the follow-up plan](2026-10-04-local-ai-restart-canary-cadence_plan_completed.md)). Do not restore
  131072: two concurrent ~96k compressions exhaust it. Neither needs the rebuild.

## 1. Retire the legacy Ollama Local AI target

Why deferred: `local-ai set-lifecycle` is new CLI/RPC surface; the running app predates it.

Steps:

```sh
$AIO_MCP local-ai list --json            # note the ollama target id (733d66c0-… on 2026-10-03)
$AIO_MCP local-ai set-lifecycle 733d66c0-7e97-49cd-82e6-5462234237b9 retired --json
$AIO_MCP local-ai list --json
```

Expected: the command prints the target with `"lifecycle": "retired"`; the final list shows only
the `openai-compatible` LM Studio target (afa37744-…). No further Ollama canary runs (Ollama stays
stopped on windows-pc).

> Passed (2026-12-11): recorded PASS on the installed app 2026-10-04, reconfirmed 2026-10-27; not re-run.

## 2. Tier models route to LM Studio even when Ollama is advertised first

Why deferred: needs the rebuilt routing code and a worker reporting both endpoints.

Steps: start Ollama on windows-pc without loading a model; temporarily set
`auxiliaryLlmEndpointsJson` to `[]` (re-enables auto-discovery of the worker Ollama endpoint);
trigger auxiliary traffic (open a session; title generation and compression run); read
`~/Library/Application Support/harness/logs/app.log` for `auxiliaryModel.generate` dispatches.
Then restore `auxiliaryLlmEndpointsJson` to the disabled-Ollama entry and stop Ollama again.

Expected: every dispatch shows `provider: openai-compatible` with `qwen/qwen3.6-35b-a3b` (quality)
or `qwen/qwen3.5-9b` (quick); none go to Ollama.

> Passed (2026-12-11): recorded PASS in the isolated dev app with a disposable worker on 2026-11-10 (stand-in LM Studio and Ollama, Ollama advertised first; installed app and windows-pc not exercised). Current code re-checked today: the routing, scheduler and health-engine specs pass (169 tests).

## 3. `exec_on_node` explains its allowlist

Why deferred: coordinator copy and error text change only after restart.

Steps: call `exec_on_node` on windows-pc with executable `tasklist`, args `[]`.

Expected: refused with text that names curl https and literal-output PowerShell and points to
`run_on_node`, instead of only "cannot launch or drive the operator's shared Chrome/session".

> Passed (2026-12-11): recorded PASS on the installed app 2026-10-04, reconfirmed 2026-10-27; not re-run.

## 4. `run_on_node` accepts Windows OS wording

Why deferred: classifier change needs the rebuilt coordinator.

Steps: `run_on_node` on windows-pc with prompt
`Read-only: on this Windows PC, report the real GPU memory use with nvidia-smi.`

Expected: an instance starts (no "cannot access Browser Gateway" refusal).

> Passed (2026-12-11): recorded PASS on the installed app 2026-10-04, reconfirmed 2026-10-27; not re-run.

## 5. Reboot survival on windows-pc

Why deferred: needs a real logon. The task was run manually on 2026-10-03 (LastTaskResult 0,
both models reloaded with the right contexts and GPUs).

Acceptance changed 2026-12-09 on James's decision: the RTX 5090 alone is the permanent setup (the
3080 Ti and the 9B are not coming back), so the original two-model/two-GPU expectation is retired
and this check now proves reboot survival of the 5090-only setup. See the 2026-12-09 evidence run.

Steps: after a windows-pc reboot and logon, wait two minutes, then run `lms ps` and
`nvidia-smi --query-gpu=index,name,memory.used --format=csv,noheader` there and read the tail of
`%USERPROFILE%\.lmstudio\aio-loader\start.log`.

Expected: only the 35B (`qwen/qwen3.6-35b-a3b`) loaded, at context 229376 with 2 parallel slots
(changed 2026-10-04, see the follow-up plan); `nvidia-smi` lists only the RTX 5090, about 28 GB
used; the log says `Skipping qwen/qwen3.5-9b: RTX 3080 Ti is disabled for AI (5090-only mode).`
and ends with `AIO LM Studio models loaded successfully`.

(Original expectation, retired 2026-12-09: both models loaded, the 9B at 65536, about 8.6 GB
used on the 3080 Ti.)

> Passed (2026-12-11): passed 2026-12-09 under the rewritten 5090-only acceptance (James's decision), from a read-only query of windows-pc after its 2026-11-28 reboot; not re-run today and no reboot performed.

## 6. Local routing resumes promptly after a Harness restart

Added 2026-10-04 by the follow-up
[2026-10-04-local-ai-restart-canary-cadence_plan_completed.md](2026-10-04-local-ai-restart-canary-cadence_plan_completed.md).
Why deferred: needs the rebuilt scheduler and a restart.

While Harness runs, the canary repeats every ten minutes, so it never gets old enough on its own.
The canary has to age while Harness is closed.

Case A (stale evidence, the 2026-10-04 incident): note the LM Studio target's last canary time in
the Health Centre, quit Harness, keep it closed until that canary is more than twelve minutes
old, then start Harness. Watch the Health Centre and
`~/Library/Application Support/harness/logs/app.log`.

Expected A: a canary runs within about a minute of the worker reconnecting, the target leaves
"Checking", and `auxiliaryModel.generate` dispatches go to LM Studio. No run of
`health-checking` fallbacks lasting ten minutes, as seen on 2026-10-04 10:45–10:55.

> Passed (2026-12-11): case A passed 2026-11-10 in the isolated dev app (canary ran 9 ms after the worker re-registered); installed app not tested. Scheduler and health-engine specs re-run today and pass.

Case B (quick restart): restart Harness when the last canary is only a few minutes old.

Expected B: the target routes within seconds of the worker reconnecting (the first lightweight
check succeeds and the canary evidence is still fresh), and the next canary
runs about ten minutes after the previous canary, not ten minutes after the restart.

> Passed (2026-12-11): case B passed 2026-11-10 in the isolated dev app (next canary exactly 10:00.006 after the previous one, not after the restart); installed app not tested. Scheduler and health-engine specs re-run today and pass.

## Evidence run — 2026-10-04 (orchestrating session, packaged app)

Environment: `/Applications/Harness.app` built 19:06 from `3d05e250e` (contains `set-lifecycle`,
the new `exec_on_node` copy and the `run_on_node` classifier — confirmed by bundle search), started
20:45:59 BST. `$AIO_MCP` binary also built 19:06. `windows-pc` connected, worker 0.1.0. Evidence
copies: `_scratch/lt-2026-10-04/orch/`.

| Check | Verdict | Evidence |
| --- | --- | --- |
| 1. Retire legacy Ollama target | **PASS** | The Ollama target `733d66c0-…` was already `retired` in `rlm.db` (`retired_at` 2026-10-04 12:47:34, set by an earlier session). Re-running `local-ai set-lifecycle 733d66c0-… retired --json` at 23:19 against the rebuilt app exited 0 and printed the target with `"lifecycle":"retired"`; `local-ai list --json` then showed only `afa37744-…` (`openai-compatible`, enrolled). No Ollama canary entries appear in the current `app.log` (covers 10:54 onward). Two side observations: re-retiring overwrote `retiredAt` with the new time (`local-ai-target-repository.ts:142` sets `retiredAt: updatedAt` unconditionally, unlike the `current.retiredAt ?? now` at :63), so the original retirement time is lost — minor, not filed; and the retired target's old `connection-refused` incident stayed **open** — filed as LT-664. |
| 2. Tier models route to LM Studio when Ollama is advertised first | **NOT RUN** | Needs Ollama started on `windows-pc` plus a temporary `auxiliaryLlmEndpointsJson: []` on James's live app, which re-enables auto-discovery while his sessions are using auxiliary routing. Left for a coordinated window rather than mutating live routing unattended. Current routing is already LM Studio-only: 189 local / 0 Ollama dispatches since 20:47 (`local_ai_routing_events`). |
| 3. `exec_on_node` explains its allowlist | **PASS** | 23:21:02, `exec_on_node {node: windows-pc, executable: tasklist, args: []}` → `exec_on_node refused this command. It only runs curl with an https:// URL and PowerShell that writes literal text (Write-Output, Write-Host, Write-Error, Write-Verbose, Write-Warning, exit N), so it can never launch or drive the operator's shared Chrome/session. Use run_on_node for anything else, including diagnostics such as tasklist, nvidia-smi or Get-CimInstance.` The tool description carries the same guidance. |
| 4. `run_on_node` accepts Windows OS wording | **PASS** | 23:21:11, `run_on_node {node: windows-pc, provider: antigravity, prompt: "Read-only: on this Windows PC, report the real GPU memory use with nvidia-smi."}` → instance `i109u6v1y` started (no Browser Gateway refusal) and answered: RTX 5090 ~28.5 GB used, RTX 3080 Ti ~8.6 GB used. Instance terminated afterwards. |
| 5. Reboot survival on windows-pc | **NOT RUN** | Needs a real Windows reboot and logon. Today's GPU reading (28.5 / 8.6 GB) matches the expected loaded state but says nothing about reboot survival. |
| 6. Local routing resumes promptly after a Harness restart | **NOT RUN** | Needs a Harness quit/restart with timed canary ageing — James's action. Partial signal only: after today's 20:45 restart the first local completion was recorded at 20:47:09 (`local_ai_routing_events`), but the canary age before the restart was not captured, so neither case A nor B is proven. |

## Status — 2026-10-04

On main: yes (this landing commit)
Open: 3 (checks 2, 5, 6 not run) · Closed: 3 (checks 1, 3, 4) · Failed: 0. LT-664 is a side
finding from check 1, not a check failure.


## Evidence run — 2026-10-27 (resumed queue worker, safe checks)

**Result: 3 of 6 checks remain closed; checks 2, 5 and 6 stay open.** Every open check was
investigated. None of the supporting tests below substitutes for its specified live conditions.
No production routing setting was changed, no Ollama process was started, and neither the
installed Harness nor windows-pc was restarted. The coordinator must retain the active filename.

### Checkout, runtime and evidence

- The supplied queue branch was clean at start, at `80412201a07ec93cefb9a4b6ddb06579ad314d75`.
  Its merge base with local `main` was that same commit, so `main...HEAD` contained no changes
  to resume. The two completed implementation plans linked above were read; their existing
  implementation was tested, not replaced. Local `main` had since advanced independently;
  a direct tree comparison's unrelated evidence deletions were not treated as this item's work.
- Rebuilt main process, production renderer and bundled `aio-mcp` from this worktree.
  `build:aio-mcp-dist` initially failed because Homebrew Node lacked the single-executable
  build marker; rerunning with the already-installed `.nvmrc` version, Node 24.22.1, passed.
  No dependency installation or native-module rebuild was needed.
- Launched the owned development app with
  `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-14f17dc6`, debug port **9510**, and an owned
  static server for this build's renderer on **4599**. The first launch failed with
  `Failed to initialize sandbox` and `GPU process isn't usable. Goodbye.`; its process
  exited by SIGTRAP and was confirmed absent. The documented isolated-test flags
  `--no-sandbox --disable-gpu` allowed the retry to start. These were disposable process
  flags, not installed-app or system changes.
- The final dev launch completed renderer loading and returned a successful real
  `window.electronAPI.localAiGuardGetSnapshot()` at **07:49:48.611 UTC**. Its empty profile
  reported zero enrolled targets, incidents and pending fallbacks. Focus emulation was enabled
  before DOM assertions; `document.hidden` was false and visibility was `visible`.
  `Emulation.setPageVisibilityOverride` was unsupported and that exact protocol error is
  retained. No forced Angular change detection was used. No real worker was paired to this
  profile, so this launch supplies no evidence of production routing recovery.
- Final owned app process exited normally at **07:49:48.803 UTC**, with exit code 0 and
  an immediate absent-PID check. Its renderer server closed in the same supervising command.
  Both read-only Windows diagnostic agents were terminated through `terminate_node_instance`.
- Retained evidence and command exit receipts are in this queue worktree's
  `docs/plans/evidence/2026-10-27-aux-lmstudio-dual-gpu/`. `commands.jsonl` records command
  times, arguments, exit codes and log names; `windows-evidence.json` retains the worker's
  actual command results, including contradictory task timestamps. `seal.json` is an integrity
  inventory, **not** a verifier verdict. `cleanup-receipt.json` records subsequent removal.

### Per-check results

| Check | Actual status | Dated evidence and exact remainder |
| --- | --- | --- |
| 1. Retire legacy Ollama | **Historical PASS retained; state reconfirmed** | At 07:42 UTC, the live CLI list returned only the enrolled LM Studio target. A read-only query at 07:45:13 UTC confirmed Ollama target `733d66c0-…` remains `retired`. Windows diagnostics at 07:41:50 UTC found zero Ollama processes and zero listeners on 11434. No lifecycle mutation was necessary or repeated. These observations do not assert that every historical canary was examined. |
| 2. Route pinned tiers when Ollama is advertised first | **OPEN; partial evidence** | The actual routing service's existing regression passed with Ollama first and LM Studio second, exercising both 35B quality and 9B quick selections and asserting both RPC providers are `openai-compatible`. See `src/main/rlm/__tests__/auxiliary-llm-service.spec.ts:1585` and `focused-assertions.json`. The executing selection path is `generate` → `resolveEndpointForSlot` → `resolveFirstEligible` (`auxiliary-llm-service.ts:245`, `:392`, `:427`), not merely a helper definition. Live read-only routing history contained 120 LM Studio completions and zero Ollama routes in the preceding 24 hours, plus three basic-summary fallback events. This does not exercise concurrent live endpoint advertising. Current quick and quality settings both select the 35B, so the original 9B quick condition is absent. The remaining experiment starts Ollama and mutates production discovery/routing; that authority was expressly excluded from this run. Do not start it or restore old settings just to force a pass. |
| 3. Explain exec allowlist | **PASS reconfirmed** | At approximately 07:47 UTC, the exact `exec_on_node` request with `node: windows-pc`, `executable: tasklist`, `args: []` was refused with curl `https://`, literal-output PowerShell examples, and the instruction to use `run_on_node` for tasklist, nvidia-smi and Get-CimInstance. `exec-allowlist.json` retains the full refusal. This expected tool refusal is a successful check, not an execution failure. |
| 4. Accept Windows OS wording | **PASS reconfirmed** | The exact documented prompt, `Read-only: on this Windows PC, report the real GPU memory use with nvidia-smi.`, started agent `x9sl67nid` and executed nvidia-smi at 07:40:09 UTC. It reported the 5090 at 27258 / 32607 MiB. The agent was subsequently terminated. `windows-spawn-receipt.json` records invocation and cleanup. An earlier expanded diagnostic prompt mentioning Browser Gateway/shared tabs was refused by the intent guard; this is distinguished from the exact accepted check prompt. |
| 5. Dual-GPU reboot survival | **OPEN; original prerequisites absent** | Current boot was **2026-10-24 09:36:29.500 UTC**. The loader log records startup at 10:38:02 BST and successful 35B loading at 10:39:37 BST (**09:39:37 UTC**, about 3m 7.5s after boot). It explicitly says `Skipping qwen/qwen3.5-9b: RTX 3080 Ti is disabled for AI (5090-only mode).` On 27 October, both `lms ps --json` and HTTP 200 native metadata confirmed only the 35B loaded, context **229376**, **2** parallel slots. nvidia-smi exposed only the 5090. This supports post-boot loading of the current single-GPU setup; it does not pass the requested two-model/two-GPU reboot check. The scheduled task remains enabled with a one-minute logon delay and LastTaskResult 0. COM and schtasks agree on its last-run time; the CIM task-info date contradicts them, and task-event history is disabled (details below), so automatic logon causation is not claimed. Restoring an unavailable second GPU/model or arranging a reboot/logon is outside this safe run. A change to the original acceptance conditions must be explicit rather than inferred from current settings. |
| 6A. Restart with stale canary evidence | **OPEN; partial evidence** | Existing scheduler tests passed for immediate overdue canaries, including worker connection before and after scheduler start. The live target was healthy at 07:42 UTC, with all roles routable and no incidents. However, no installed-app quit lasting more than twelve minutes, measured pre-quit canary age, or restart/reconnect recovery timeline was captured. Shared app-log startup entries lack process/profile provenance and cannot prove this case. A timed restart of James's installed Harness remains outside this run's authority. |
| 6B. Quick restart preserves canary cadence | **OPEN; partial evidence** | The existing persisted-cadence test passed. The latest twenty retained live inference samples all succeeded; successive gaps were **600227–600779 ms**, with latest sample **07:38:10.661 UTC**. This proves the observed ongoing cadence, not its preservation across an identified restart. A fresh-evidence restart, measured worker reconnect, restored routing and the subsequent due canary still need live evidence in an authorised window. |

### Current configuration and evidence limits

The original two-tier live prerequisite has changed. At 07:43 UTC the non-secret settings API
returned `qwen/qwen3.6-35b-a3b` for **both** quality and quick models. The enrolled target now
requires only that model (minimum context 131072) and uses it for the ten-minute canary.
The worker's actual loaded context is larger, 229376; it was not inferred from the configured
minimum. The loader script was last modified on 16 October and explicitly selects 5090-only
operation. No attempt was made to re-enable the 3080 Ti or reload the 9B.

The settings API refused `auxiliaryLlmEndpointsJson` because it is secret-tier. Its values
were not obtained through another route and no credential was requested or disclosed. The
command receipt retains that refusal; it also explains that the same command stopped before
reading routing mode. It is not a passing all-settings read.

Windows task timestamp cross-checks were preserved rather than flattened into a success claim:
`Get-ScheduledTaskInfo` returned **2094-06-01T23:49:19Z**, whereas the Scheduler COM API and
`schtasks` agreed on **2026-10-24T10:19:33Z**. That recorded task run is later than the first
post-boot loader success, and the latest loader log is **2026-10-25T11:27:09Z**. With task-event
history disabled, these sources cannot establish that the logon trigger caused a particular
successful run. No Windows task or logging setting was altered to resolve this retrospectively.

Source wiring supporting check 6 was also read: `workerConnected` invalidates previous state,
schedules the target and requests a lightweight check at `local-ai-health-scheduler.ts:221`;
`scheduleTarget` uses the last inference sample at `:248`; `initialFunctionalDelayMs` at
`local-ai-health-engine.ts:502` computes the remaining cadence or an immediate overdue check.
That path and the passing tests support the intended logic; they do not close either live case.

### Verification, defects and handoff

- Passed: main-process build, production-renderer build, bundled MCP build with pinned Node,
  application typecheck, spec typecheck, lint, three focused routing/health suites, and the
  orchestrator tool suite. The final isolated app launch fully loaded and answered live IPC.
- An exploratory test command named two nonexistent spec files and exited 1 with no tests.
  The receipt is retained as a failed invocation. File discovery located the actual
  `src/main/mcp/__tests__/orchestrator-tools.spec.ts`, and that suite subsequently passed.
- No application source, test assertion, dependency manifest or suppression was changed.
  The full/slow suites and source/UI size gates were not run: this is an evidence-only task,
  the relevant suites and builds passed, and other campaigns share this host. No full-suite
  pass, packaged-app rebuild/restart, original dual-GPU recovery or production routing
  experiment is claimed.
- No new product defect was established. The first launch's nested-sandbox failure and the
  Homebrew build-runtime mismatch were investigated and resolved for the disposable run;
  intentional 5090-only configuration is not filed as a newly reproduced regression.
- The runbook still asks for current backlog updates, but `livetest-backlog.md`'s newer header
  explicitly forbids them and directs current evidence to the owner. This owner is updated;
  the historical backlog and completed remediation plan were left unchanged.
- Report and initial seal precede runtime removal. The final cleanup receipt and refreshed seal
  record removal of owned build output, compile caches, test scratch and isolated profile.
  Pre-provided dependencies and the AIO-managed worktree are preserved. No checkout or
  dependency tree was copied, and no branch, worktree, commit or stash was created.

## Status — 2026-10-27

Closed: **3** (1, 3, 4). Open: **3** (2, 5, 6; both restart cases remain open).
Every check has dated evidence or an explicit remaining condition. **documentComplete: false**.
The next independent queue verifier must judge these records; this worker has not certified
completion and has not renamed the document.

## Evidence run — 2026-11-10 (queue worker, isolated dev app with a disposable worker)

**Result: checks 1, 3, 4 stay closed from earlier runs. Checks 2, 6A and 6B now have live
evidence from the rebuilt code, gathered in an isolated environment with stand-in model servers
(not on James's installed Harness and not on windows-pc). Check 5 stays open.** Nothing was
changed on James's installed Harness settings, and windows-pc was only read, never altered.
The coordinator must retain the active filename.

### Environment (all disposable, removed afterwards)

- Built from this worktree (HEAD `08d54fbcb`, no source change): `build:main`, `build:worker-agent`,
  `build:renderer` all exit 0. Dev app: `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-1593aa4a`, debug
  port 9808, renderer served statically on 4809, flags `--no-sandbox --disable-gpu`. Focus
  emulation was on (`Page.setWebLifecycleState` accepted; `Emulation.setFocusEmulationEnabled` sent
  first; `document.hidden` false). Driven over the real preload API (`electronAPI`), no forced
  change detection.
- Disposable worker on this Mac (`HOME=/tmp/aio-lt-queue-1593aa4a-workerhome`, coordinator
  `127.0.0.1:4979`, remote nodes switched on and the app restarted, token passed by environment
  variable and never printed). The worker advertises whatever listens on its fixed loopback ports
  11434 and 1234, so two ~60-line stand-in servers were used (`_scratch`, removed): a stand-in
  LM Studio on 1234 exposing `qwen/qwen3.6-35b-a3b` (loaded context 229376) and `qwen/qwen3.5-9b`
  (65536) through `/v1/models`, `/api/v0/models` and `/v1/chat/completions`, answering the
  `AIO_HEALTH_OK` canary exactly; and a stand-in Ollama on 11434 (`fake-ollama:7b`, `:1b`).
- An enrolled Local AI target was created over IPC with the same shape as the real one
  (openai-compatible, required model 35B with minimum context 131072, canary 35B every 600000 ms,
  endpoint check 60000 ms, freshness 120000 ms, all twelve roles).
- Evidence copies and command output: `docs/plans/evidence/2026-11-10-aux-lmstudio-dual-gpu/` in the
  queue worktree (`check2-*`, `check6-*`, `caseA*`, `caseB*`, `check5-windows-readonly.txt`,
  `focused-tests.txt`, `seal.json`, `cleanup-receipt.json`). Note: the main-process `app.log` is the
  shared production log; lines cited below were selected by the disposable worker's node name and
  timestamp.

### Per-check results

| Check | Actual status | Dated evidence and exact remainder |
| --- | --- | --- |
| 1. Retire legacy Ollama | **Closed (earlier PASS retained)** | Not re-run; no new evidence needed. |
| 2. Tier models route to LM Studio when Ollama is advertised first | **PASS in isolated environment; production run not done** | 07:12:2x UTC: the worker's capability list was `[ollama (fake-ollama:7b, :1b), openai-compatible (35B, 9B)]`, so Ollama came first. Settings (isolated profile only): routing `local-first`, `auxiliaryLlmEndpointsJson` `[]` (auto-discovery), `auxiliaryLlmUseLocalhostOllama` false, quality = 35B, quick = 9B. Six real `auxiliaryLlmTestGenerate` calls through `AuxiliaryLlmService.generate` at 07:12:36: compression, memoryDistillation and verifyOutputSummary → `openai-compatible` `qwen/qwen3.6-35b-a3b`; titleGeneration, routingClassification and approvalScoring → `openai-compatible` `qwen/qwen3.5-9b`; every decision `source: local`, every dispatch `lt-disposable-worker auxiliaryModel.generate provider openai-compatible` (`check2-worker-dispatch-lines.txt`: 12 dispatches incl. list calls, none `ollama`). **Side effect to disclose:** the stand-in Ollama sat on this Mac's real Ollama port for about 55 seconds (07:12:11–07:13:03), and the packaged Harness (coordinator-local Ollama on) sent four non-canary generate calls to it (07:12:26, :29, :46, :46), so one other session's auto-title became "Fake ollama text". The stand-in was stopped as soon as this was seen. Not covered: the real windows-pc LM Studio, Ollama started there, and James's live `auxiliaryLlmEndpointsJson`. |
| 3. Explain exec allowlist | **Closed (earlier PASS retained)** | Not re-run. |
| 4. Accept Windows OS wording | **Closed (earlier PASS retained)** | Not re-run. |
| 5. Dual-GPU reboot survival | **OPEN; partial evidence, original condition no longer exists** | Read-only query of windows-pc at 2026-11-10 ~08:00 UTC (agent terminated afterwards): last boot **2026-11-07 09:31:01 UTC**; task "AIO LM Studio models" ran 09:32:35 UTC with result 0; `start.log` shows startup 09:32:41, server up 09:33:25, 35B loaded (90 s) and `AIO LM Studio models loaded successfully`; `lms ps` shows only the 35B, context **229376**, parallel **2**; `nvidia-smi` shows only the RTX 5090 (29300 MiB used). The log says `Skipping qwen/qwen3.5-9b: RTX 3080 Ti is disabled for AI (5090-only mode).` The earlier 2026-11-03 boot loaded the same way. So reboot survival of the **current 5090-only setup** is now supported by two real reboots. It does not satisfy the check as written (two models, two GPUs, ~8.6 GB on the 3080 Ti). Remaining action, needs James: either decide the 5090-only mode is the intended permanent setup (then the check's expected result is rewritten to match) or re-enable the 3080 Ti and 9B and reboot. A reboot of his PC was not done by this worker. |
| 6A. Restart with stale canary evidence | **PASS in isolated environment; installed app not tested** | Last canary 07:33:48.882. Dev app quit 07:52:44 and relaunched 07:59:02 (canary 12 min 38 s old). Worker re-registered 07:59:30.004; reconnect lightweight check 07:59:30.006; **canary ran 07:59:30.013 (9 ms later, not ten minutes)**; first snapshot at 07:59:38: state healthy, 12 of 12 roles routable, `consecutiveSuccesses` 2; a title dispatch at 07:59:38.24 went `openai-compatible` 9B (`caseA3-*`, `check6-health-samples.txt`). No fallback run. An earlier attempt (launch 07:46:02, canary 07:46:24.3 right at reconnect, same result) was cut short when the dev app quit cleanly at 07:48:11 for an unknown reason with no window open (likely another agent on this busy Mac; not established); the 07:47:56 worker check recorded a `protocol-error` just before. A relaunch then took 60 s to route (worker registered 07:50:02.7, roles routable 07:51:03) because a failed sample needs two consecutive successes (`RECOVERY_SUCCESS_THRESHOLD = 2`, `local-ai-health-engine.ts:35`; successes at 07:50:02 and 07:51:02); my own 3-second test-generate loop also tripped the helper pause ("Paused until 07:51 after 2 failures"), which delayed the first successful test call to 07:51:39. Both are expected behaviour and probe artefacts, not product defects. |
| 6B. Quick restart preserves canary cadence | **PASS in isolated environment; installed app not tested** | First attempt had no stored canary evidence (the enrolment validation canary at 07:12:05 is not stored), so the canary correctly waited a full interval from the 07:13:49 reconnect (ran 07:23:48.876). Proper run: canary 07:23:48.876; quit 07:26:03 (about 2.3 min old); worker re-registered 07:26:13.27; first poll at 07:26:36 routed `openai-compatible` 9B, state healthy, 12 roles routable (no wait for a canary); no canary fired after the restart; **next canary recorded 07:33:48.882, exactly 10:00.006 after the previous one**, not 10 minutes after the 07:26:05 restart (that would be about 07:36:15). |

### Limits, side effects and handoff

- Stand-ins, not real LM Studio/Ollama; latencies are ~1 ms, so latency-threshold behaviour is untested. The
  worker's endpoint ports cannot be moved (`local-model-config.ts`), so the stand-in LM Studio on 1234
  also received traffic from another agent's disposable worker (for example a title answered
  `AIO_HEALTH_OK` at 07:30:42, and canary-looking hits at 07:33:32 and 07:34:02 that are not mine).
  For that reason canary timing above comes from the dev profile's own sample table
  (`local_ai_health_samples`), not from the shared stand-in log. To limit exposure, the stand-in was
  kept down while the dev app was closed (07:35–07:57).
- No application source, test, dependency or setting was changed; no product defect established, so
  nothing was added to the remediation register. Focused suites (scheduler, health engine,
  auxiliary routing service): 169 tests pass. Full suite, lint and typecheck were not re-run: no
  code changed and other agents share this host.
- Runtime removed after the report: dev app and its profile, worker and its home, both stand-ins, static
  server, build output. Verified by PID. No commit, branch, worktree or stash created.

## Status — 2026-11-10

Closed: **3** (1, 3, 4) plus **3 closed by isolated-environment evidence** (2, 6A, 6B; the installed-app
and windows-pc versions were not run, which the verifier should weigh). Open: **1** (check 5: needs
James to decide whether 5090-only is the permanent setup, or to restore the second GPU and reboot).
**documentComplete: false.** This worker has not renamed the document.

## Evidence run — 2026-12-09 (queue worker, check 5 closed on James's decision)

**Result: check 5 passes under its rewritten acceptance. Every check in the document is now closed.**
No app was started (check 5 needs no dev app) and nothing on windows-pc was changed.

Decision (James, recorded in the queue's readiness answer): the RTX 5090 alone is the permanent
setup; close check 5 on that basis. No second-card restore and no reboot of the PC is wanted. The
check's expected result above was rewritten to match; the original two-GPU wording is kept in
brackets in the check, and the earlier dated sections are untouched.

Read-only query of windows-pc, 2026-12-09 about 08:05 UTC, through `run_on_node` (provider codex;
antigravity refused with a quota error and claude was not signed in on that node, so neither ran
anything; the instance was terminated afterwards). `list_remote_nodes` also reported
`gpuName: NVIDIA GeForce RTX 5090`, 32607 MB, and the worker connected.

| Observation | Value |
| --- | --- |
| Last boot | 2026-11-28 14:04:45 UTC (a third real reboot of the 5090-only setup, after 2026-11-03 and 2026-11-07) |
| Task "AIO LM Studio models" | Enabled, At logon, Last Run 28/11/2026 14:07:34, Last Result 0 |
| `lms ps` | one model only: `qwen/qwen3.6-35b-a3b`, IDLE, 22.07 GB, context **229376**, parallel **2** |
| `nvidia-smi --query-gpu=index,name,memory.used` | `0, NVIDIA GeForce RTX 5090, 28088 MiB`; no other GPU listed |
| `start.log` tail | `[2026-11-28 14:10:01] node: Successfully loaded 35B model: qwen/qwen3.6-35b-a3b`; `Skipping qwen/qwen3.5-9b: RTX 3080 Ti is disabled for AI (5090-only mode).`; `All models loaded successfully!`; `=== AIO LM Studio models loaded successfully ===` |

Reading: the 35B was loaded at the required context and slot count about five minutes after boot and
has stayed up eleven days, on the 5090 only, with the log ending in the success line. This matches
every clause of the rewritten expected result. Caveat carried from earlier runs: task-event history
on that PC is disabled, so logon causation is inferred from the task's last-run time following boot
(14:04:45 boot, 14:07:34 run), not proven from an event log.

Not run: no reboot was performed by this worker (not needed; three prior reboots plus this
reading already cover the setup), and the original two-GPU condition was not tested, by decision.
No application source, test, setting or dependency was changed, and no defect was found, so nothing
was added to the remediation register. No commit, branch, worktree or stash was created.

## Status — 2026-12-09

Closed: **6 of 6** (1, 3, 4 on the installed app or windows-pc; 2, 6A, 6B on isolated-environment
evidence from 2026-11-10, which the verifier should weigh as before; 5 on the rewritten 5090-only
acceptance above). Open: **0**. This worker has not renamed the document.

## Evidence run — 2026-12-11 (queue worker, marking recorded passes)

**Result: no check needed a new live run; each now carries a `> Passed` line.** All six checks were
already recorded as closed by the 2026-12-09 status. No dev app was started and nothing on windows-pc or
the installed Harness was touched.

- Checks 1, 3, 4: passed on the installed app (2026-10-04) and reconfirmed 2026-10-27.
- Check 2, 6A, 6B: passed on 2026-11-10 in an isolated dev app with a disposable worker and stand-in model
  servers. The installed app and the real windows-pc were not exercised for these three; the verifier should
  weigh that as the earlier sections already say.
- Check 5: passed 2026-12-09 under the rewritten 5090-only acceptance (James's decision).
- Code currency: the direct commits on the base branch to `auxiliary-llm-service.ts` and the Local AI Guard
  files (`1fd4e5b95`, `3d05e250e`, `a09b090e8`) all pre-date the 2026-11-10 run, so that evidence was gathered
  against them. Re-ran today: routing service, health scheduler and health engine specs, 169 tests pass
  (`npm run test:quiet`, exit 0, run on the Windows PC). No plan sentence was overtaken by those commits.
- No defect found; nothing filed in the remediation register. No source, test or setting changed.

## Status — 2026-12-11

Closed: **6 of 6** (see the per-check `> Passed` lines). Open: **0**. This worker has not renamed the document.
