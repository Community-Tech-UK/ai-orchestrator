# Codex background commands: rebuilt-session live checks

> **If a defect is reproduced:** read [the campaign runbook](livetest-campaign-runbook.md), add a new LT-NNN item (index and full acceptance record) to [the remediation register](livetest-remediation-register.md), and add matching implementation status to [the active remediation follow-up](2026-07-19-livetest-failure-remediation-followup_plan.md). If that plan is closed, reopen it or create an active follow-up before adding content. Keep per-check evidence here.

Plan: [Codex background work survives idle](2026-10-23-codex-background-work-survives-idle_plan_completed.md)

Status: all five checks passed live on 2026-11-11 (see the evidence section at the end). No defect reproduced, so nothing was added to the remediation register. Earlier status: all six implementation parts, canonical automated checks, the full suite and fresh independent completion review passed.

## Prerequisites and reason for deferral

Start a normal authorised development or installed build containing the changes, without interrupting existing work. This implementation task does not restart James's running Harness, alter his idle setting, or resume his drive copy. The five checks below require a live Codex provider session and observation of its on-screen transcript; Harness is a prohibited desktop-control target. They must run in an authorised live-test campaign or with James observing. No local Mac browser may be opened; any browser step must preflight and explicitly target `windows-pc` through Browser Gateway.

Use a disposable working directory and benign timer commands only. Record the existing “Close idle agents after” value; temporarily set it to one minute for checks 1–2 and restore it afterwards. Use a non-hardened local Codex session in app-server mode, with no active loop or thread goal. The exec fallback does not have persistent background terminals.

## Check 1: work survives the idle threshold and appears on screen

1. Ask Codex to start its own background command equivalent to `rtk proxy node -e 'setTimeout(() => console.log("Background check complete"), 300000)'`, yield until it has a background-terminal identifier, then end its turn. Do not use Claude MCP Bash, Monitor, scheduling tools or a native goal.
2. Observe the session after the turn ends and again after more than one minute.
3. Inspect the session list indicator and confirm the command remains alive.

Expected: the session stays awake past the idle threshold and shows one background task. With the current shared indicator the wording is “Waiting on 1 background task”; count and provider-neutral rendering have automated coverage. No hibernation/kill is logged for this live command.

Evidence: PASS, see the 2026-11-11 evidence run below.

## Check 2: completion wakes the agent without another user message

1. Leave the same session alone until the five-minute command exits.
2. Record the command completion time, automatic continuation time, command output read and assistant reply.
3. The real CLI smoke already observed `item/completed` outside a turn and no automatic provider turn. In this campaign, confirm the integrated Harness continuation still produces one reply; the one-minute terminal poll remains the fallback.

Expected: within about sixty seconds of exit, Harness asks Codex to inspect the command output and continue. The agent reads “Background check complete” and replies without user input. One exit produces one continuation, with the command detail in the internal wake prompt.

Component evidence: `_scratch/codex-background-live-provider-probe.log` verifies real GPT6.1-Sol native command tracking and completion outside a turn in an isolated CLI thread. Integrated Harness/UI evidence: PASS, see the 2026-11-11 evidence run below.

## Check 3: one check-in for long-running silent work

1. Start a native background timer command that lasts at least twelve minutes and end the turn. Keep the session otherwise silent; no thread goal or live loop.
2. Observe the session through the ten-minute silent point, then another two minutes. Stop the benign timer afterwards.

Expected: exactly one automatic check-in asks the agent to check output/progress; the one-minute list polls do not postpone it and do not cause repeating check-ins for the unchanged work set.

Evidence: PASS, see the 2026-11-11 evidence run below.

## Check 4: deliberate close records stopped work

1. In a fresh session start another benign five-minute native background command, end its turn and wait for the background indicator.
2. Close that session by hand. Inspect its retained/archive transcript.

Expected: one plain transcript line says closing the session also stopped one background command and identifies that command. The application log records the stopped-command count. No completion continuation is dispatched during shutdown.

Evidence: PASS, see the 2026-11-11 evidence run below.

## Check 5: Claude callback tools are absent in an actual Harness Codex session

1. Start a fresh Harness Codex session whose generated configuration includes a Claude CLI `mcp serve` server from the user's config.
2. Inspect that session's discovered tools (do not invoke callback tools).

Expected: Monitor, ScheduleWakeup, CronCreate, CronDelete, CronList, RemoteTrigger, Workflow, PushNotification, SendMessage, ListAgents and TaskStop are absent on that server; other allowed tools remain. The user's own Codex configuration file is unchanged. A no-inference isolated Codex 0.164.0 probe already confirmed strict-config acceptance and actual filtering; this check confirms the live Harness session sees its generated home.

Evidence: PASS, see the 2026-11-11 evidence run below.

## Remaining limitation

Claude MCP Bash with `run_in_background` can still hide commands in a separate Claude process. The Codex prompt directs native commands; this change deliberately preserves the user's other MCP tools and servers.

## Evidence run — 2026-11-11

Environment: dev app built from this worktree (`npm run build:main`, `ng serve` on :4567), launched with the Electron binary directly (`--no-sandbox --disable-gpu`, because `npx electron .` dies inside the Harness signal fence), `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-1720acbd`, `--remote-debugging-port=9548`, driven over CDP with focus emulation on (`document.hidden` was `false`). Codex CLI 0.167.1, model `gpt-5.6-sol`, app-server mode, non-hardened, `yoloMode: true`, disposable working directory `/tmp/aio-lt-queue-1720acbd-work`, no loop, no thread goal. Setup in the throwaway profile only: "Close idle agents after" was 30 (default), set to 1 for the run and put back to 30 afterwards; `pauseOnVpnEnabled` set false during the run and put back to true. The user's `~/.codex/config.toml` hash was `cef4c1de…` before and after (unchanged). Dev-app log lines were read from the app's own stdout log (the same lines also land in the production `app.log`).

Four sessions were created over CDP (`createInstance`, provider `codex`): A (5-minute timer, checks 1 and 2), B (15-minute timer, check 3), C (5-minute timer, check 4), D (no background work, tool listing for check 5 and an idle-hibernation control). Each prompt told Codex to start one `node -e 'setTimeout(…)'` with its own shell tool, yield for a background-terminal id, and end its turn. Codex ran it as `rtk node -e …` through `/bin/zsh -lc`, as expected.

### Check 1: PASS
- Sessions A, B and C ended their turns at about 21:53:26, 21:54:27 and 21:54:2x and showed status `idle` with `backgroundWork {count: 1}` (A since 21:53:27).
- The one-minute idle threshold passed for all three. At 21:57:32Z (A idle for about 4 minutes) all three were still `idle` with `count: 1`. Control session D (no background work) logged `IdleHibernationSweep: Auto-hibernating idle root session … idleMs: 61792, idleMinutes: 1` at 21:56:29 and became `hibernated`. No such line exists for A, B or C while their work was running.
- The session-list indicator was read from the real DOM: `aria-label="Codex · Waiting on 1 background task (since 21:53)"` (and `since 21:54` twice). Screenshot saved while the run was live.
- At 21:57 `pgrep -fl setTimeout` showed all three timer processes (`rtk node -e …` and the `node -e …` child) alive.
- A was hibernated only at about 21:59–22:00, after its command had finished and it had gone idle with no work.

### Check 2: PASS
- Command started about 21:53:23; it exited at about 21:58:23 (five minutes).
- Log: `21:58:23.044 [InstanceCommunication] sendInput called { instanceId: 'x27juibfk', autoContinuation: true }`. That is the only `autoContinuation` line for session A in the whole run (one exit, one continuation).
- Transcript (instance output): `21:58:23 system[internal]: A background command you started has finished: \`rtk node -e 'setTimeout(() => console.log("Background check complete"), 300000)'\`. Check its output, then continue the work you were waiting to complete.` Then `21:58:27 assistant: The background check has finished; I'm confirming its final output.` and `21:58:30 assistant: Background check completed successfully.`
- Codex rollout file (`~/.ai-orchestrator/codex/sessions/2026/11/11/rollout-2026-11-11T21-53-14-…jsonl`): the wake arrives as a developer message with `<harness_internal_message source="async-work-continuation">` at 21:58:23.062, and the tool output read at 21:58:28.468 contains `"output":"Background check complete\n"` with `exit_code: 0`. No user message was sent after the initial prompt.
- The wake came within about a second of exit, well inside the sixty-second expectation.

### Check 3: PASS
- Session B: timer 900 s, turn ended 21:54:27 (last activity 21:54:28.7, background task since 21:54:29.6).
- Log: `22:05:09.377 [InstanceAsyncWorkContinuation] Checking in on stalled background work { instanceId: 'x897cleeh', backgroundTasks: 1 }` followed by `22:05:09.381 sendInput called … autoContinuation: true`. That is 10 minutes 40 seconds after the work began; the first one-minute poll after the ten-minute point fired it.
- Transcript: `22:05:09 system: Automatic check-in: background work you started is still running, and this session has been silent for 11 minutes. Check its output now…`, then `22:05:11 assistant: I'm checking the background command's output now.` and `22:05:19 assistant: The background command is still running as expected.`
- Observed to 22:08:24 (the twelve-minute mark plus two more minutes): the count of `Checking in on stalled background work` lines stayed at 1 and the session stayed `idle` with `count: 1`. The 22:05:20 reply moved last-activity forward, and the unchanged work set did not trigger another check-in. Repeated `listInstances` polls from this run did not postpone or repeat it.
- The timer was stopped by closing the session at 22:08:31 (before its natural exit at about 22:09:29); `pgrep` then showed no timer left.

### Check 4: PASS
- Session C was closed by hand (`terminateInstance`) at 21:57:54 while its five-minute command was running.
- App log: `21:57:54.629 [WARN] [CodexCliAdapter] Stopping session also stops background commands { count: 1 }`.
- The archived transcript (history entry `89c8b0c4-…`, read with `loadHistoryEntry`) ends with: `system: Closing this session also stopped 1 background command (rtk node -e 'setTimeout(() => console.log("Close check should never print"), 300000)').`
- No continuation was dispatched for C (its only log lines after 21:57:54 are the archive and teardown lines); the timer process was gone afterwards. Closing B at the end of check 3 logged the same `count: 1` line at 22:08:30.665.

### Check 5: PASS
- The generated per-session Codex home (`codex-aio-*/config.toml`, three live sessions inspected) carries, for the user's `claude-code` server (`/Users/suas/.local/bin/claude mcp serve`): `disabled_tools = ["Bash", "Monitor", "ScheduleWakeup", "CronCreate", "CronDelete", "CronList", "RemoteTrigger", "Workflow", "PushNotification", "SendMessage", "ListAgents", "TaskStop", "Agent"]`. Bash and Agent are the pre-existing entries from earlier policy; the eleven callback tools are the ones this change adds.
- Asking the live session itself to list the server's tools (session D) was not useful: it replied "Cannot enumerate them from the tools provided" (its tools are not enumerable to the model). So the tool list was taken from the Codex app-server itself instead: a throwaway `codex app-server` started with a copy of that generated `config.toml` as `CODEX_HOME` (no inference), then `mcpServerStatus/list`. `claude-code` exposed 12 tools: DesignSync, Edit, EnterWorktree, ExitWorktree, NotebookEdit, Read, ReportFindings, Skill, ToolSearch, WebFetch, WebSearch, Write. None of Monitor, ScheduleWakeup, CronCreate, CronDelete, CronList, RemoteTrigger, Workflow, PushNotification, SendMessage, ListAgents or TaskStop is present.
- Control: the same listing against a copy of the user's own `~/.codex/config.toml` shows 24 tools, including all eleven callback tools plus Agent. So the filter is what removes them.
- The user's `~/.codex/config.toml` hash is unchanged (`cef4c1de…`). No callback tool was invoked.
- Limit of this evidence: the tool list comes from a Codex app-server started on the same generated config, not from inside the running session's own app-server process. The configuration the session actually used is the file inspected above.

### Cleanup
All four sessions terminated, all timer processes confirmed gone, dev app and `ng serve` stopped, throwaway `/tmp/aio-lt-queue-1720acbd*` directories removed. The four Codex rollout files for these test sessions remain under `~/.ai-orchestrator/codex/sessions/2026/11/11/` (Harness's normal resume store).

### Notes
- Observations outside this job's scope: (1) in a dev app launched from a Harness session, `LeftoverProcessSweeper` logs `Leftover process check failed { error: 'spawn EPERM' }` every ten seconds (the signal fence refuses `ps`); (2) the sidebar showed each Codex session row several times in the renderer snapshot (eight rows for four sessions), most likely stale duplicate list entries after hibernate/terminate in this isolated profile. I did not investigate either.
