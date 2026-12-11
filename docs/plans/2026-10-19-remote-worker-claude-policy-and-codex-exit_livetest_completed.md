# Remote worker Claude policy and Codex exit: windows-pc live check

Status: 3 of 3 checks passed on windows-pc (check 2 on 2026-11-11, check 1 on 2026-12-07, check 3 on 2026-12-11 once
the rebuilt Harness exposed `send_node_input`); see "Evidence run — 2026-12-11". Ready for an independent verifier.

Prerequisites:
- Already met (confirmed 2026-11-11): the change is committed and deployed. `list_remote_nodes` shows windows-pc on
  `workerAgent.buildCommit` `2924bfbab`, which contains the change, and the coordinator Harness running is the
  2026-11-10 install, which also contains it. Re-check `list_remote_nodes` before any re-run.
- Check 1 prerequisite (Claude sign-in on windows-pc) was met by 2026-12-07; the check passed that day.
- Remaining for check 3: the orchestrator tool `send_node_input {instanceId, message}` (added by the capability repair
  `capability-e6639333-...`, on main since `c18a471dc`) must exist in the coordinator app the agent session runs in. The
  running Harness (build `27496d55e`) predates it, so the packaged app has to be rebuilt and restarted first (not done by
  a worker: a restart would end live sessions).
- Run from an agent session in that Harness (so `run_on_node` sets the `node-run` machine session).

Plan: [remote worker Claude policy and Codex exit](2026-10-19-remote-worker-claude-policy-and-codex-exit_plan_completed.md).

Remediation flow:
- Before running a live campaign, read [the campaign runbook](livetest-campaign-runbook.md).
- Record a reproduced defect as a new LT-NNN index row and a full acceptance entry in [the remediation register](livetest-remediation-register.md), with a matching implementation-status section in [the remediation plan](2026-07-19-livetest-failure-remediation-followup_plan.md).
- Keep per-check evidence here.
- Rename this document `_livetest_completed.md` only after every check passes.

- [x] **Remote Claude runs from an agent session.** (passed on windows-pc, 2026-12-07; see "Evidence run — 2026-12-07")
  - Steps: `run_on_node { node: "windows-pc", provider: "claude", prompt: "Reply with just the word READY." }`, then
    `read_node_output` until idle, then `terminate_node_instance`.
  - Expected:
    - No "Remote Claude execution cannot enforce read-only review, machine-session policy or turn/context limits"
      error.
    - Exactly one READY reply; the instance settles idle.
- [x] **Remote Codex one-shot ends cleanly.** (passed on windows-pc, 2026-11-11; see evidence run below)
  - Steps: `run_on_node { node: "windows-pc", provider: "codex", prompt: "Reply with just the word READY." }`, then
    `read_node_output` until idle, wait a further minute, read again, then `terminate_node_instance`.
  - Expected:
    - Exactly one READY reply; the instance settles idle and stays idle.
    - No "Session restarted automatically (resume failed)" message, and no repeated READY.
    - The coordinator app.log has no `Adapter exit event code 0` with `previousStatus: busy` for that instance.
- [x] **A second Codex turn on the same remote instance still works.** (passed on windows-pc, 2026-12-11; see "Evidence run — 2026-12-11")
  - Steps: before terminating the Codex instance above, send it a second short prompt with `send_node_input
    { instanceId, message: "Reply with just the word SECOND." }` (returns `started: true`), then `read_node_output` with
    `waitMs` until idle.
  - Expected: one reply to the second prompt, then idle; no restart message.
  > Passed (2026-12-11)

## Evidence run — 2026-12-11

Status after this run: 3 of 3 passed on windows-pc (check 1 on 2026-12-07, check 2 on 2026-11-11, check 3 today).
Checks 1 and 2 were not re-run; nothing in their path changed.

Setup: queue worker session in the running packaged Harness, which now exposes `send_node_input` (it was missing on
2026-12-10; the app has since been rebuilt and restarted). `list_remote_nodes` at about 08:30 UTC: windows-pc and
ct-test-mac connected, both worker `buildCommit` `e2cf53870fb7536fcf8bd47cbeafb9f11136e191`; windows-pc
`supportedClis` includes `codex`. No dev app was started: the check is about the live `windows-pc` worker and the
packaged coordinator, which a throwaway copy cannot stand in for (same reason as 2026-12-10), so no test computer was
needed or used.

### Check 3, second Codex turn on the same remote instance: PASS on windows-pc
- `run_on_node { node: "windows-pc", provider: "codex", prompt: "Reply with just the word READY." }` → instance
  `xqkarxeos`, working directory `C:\Users\shutu\Documents\Work`. `read_node_output` with `waitMs`: messages `user`,
  one `system` notice ("A tool server didn't start for this Codex session: canva", a tool-server notice unrelated to this
  change, not an error in the turn), `assistant: READY`; status `idle`, `done: true`.
- `send_node_input { instanceId: "xqkarxeos", message: "Reply with just the word SECOND." }` returned
  `{ status: "busy", started: true }`. `read_node_output` with `waitMs`: five messages, the new two being `user: Reply
  with just the word SECOND.` and `assistant: SECOND`; status `idle`, `done: true`. Exactly one reply to the second
  prompt, no restart message, no repeated READY.
- Waited a further ~65 s and read again: still five messages, status `idle`.
- Coordinator `app.log` (`~/Library/Application Support/harness/logs/app.log`), lines mentioning `xqkarxeos`: the normal
  spawn sequence, "CLI spawned successfully", "Skipping warm-start replacement spawn … reason: remote instance",
  `sendInput called` / `sendInput state check` (status `idle`) at the time of the second prompt. A case-insensitive
  count of "Adapter exit event", "Session restarted" and "resume failed" on lines naming the instance is 0.
- Terminated with `terminate_node_instance` (`terminated: [xqkarxeos]`).
- No defect reproduced, so no register entry and no capability gap (the 2026-12-07 gap is now repaired and working).

## Evidence run — 2026-12-10

Status after this run: still 2 of 3 passed. Check 3 is open, waiting on a rebuilt and restarted coordinator app (a
technical dependency, not a defect). Checks 1 and 2 were not re-run; nothing in their path changed.

Setup: queue worker session in the running packaged Harness. No dev app was started: the check is about the live
`windows-pc` worker and the packaged coordinator, which a throwaway copy cannot stand in for, and a copy has no Codex
sign-in on a disposable worker (copying a login is not permitted).

### Check 3, second Codex turn on the same remote instance: STILL OPEN (control exists in source, not in the running app)
- The capability repair for the missing send control has landed: `send_node_input {instanceId, message}` (owner-only,
  idle-only, in-flight guard; `src/main/app/send-node-input.ts`, `src/main/mcp/orchestrator-node-input-tools.ts`,
  documented in `docs/AIO_MCP_CLI.md` "Sending a follow-up prompt to a `run_on_node` session"). Landing commit
  `c18a471dc` (2026-12-10 07:51 +0100).
- The running coordinator does not have it. `$AIO_MCP about`: build `2026-12-10T00:57:28Z`, commit `27496d55e`
  (2026-12-10 01:07 +0100); `git merge-base --is-ancestor c18a471dc 27496d55e` is false. The orchestrator-tools list
  reached over the stdio forwarder (`aio-mcp orchestrator-tools`, `tools/list`, 59 names) has `run_on_node`,
  `read_node_output` and `terminate_node_instance` but no `send_node_input`; the harness tool search for it finds
  nothing; `grep -c send_node_input /Applications/Harness.app/Contents/Resources/app.asar` returns 0.
- `list_remote_nodes` (this session): windows-pc connected, worker `buildCommit` `c355faf78`, `supportedClis` includes
  `codex`; ct-test-mac connected. So the target is ready; only the coordinator-side tool is missing.
- No second prompt was sent and no instance was started, so nothing needed terminating. No capability gap was filed:
  the gap is already repaired in source, and a repair cannot raise another; the dependency is a rebuild and restart of
  the packaged app, which this worker must not do (live sessions; no restart authority).
- To close: after the packaged Harness is rebuilt from a commit containing `c18a471dc` and restarted, from an agent
  session run `run_on_node { node: "windows-pc", provider: "codex", prompt: "Reply with just the word READY." }`,
  `read_node_output` with `waitMs` until done, `send_node_input { instanceId, message: "Reply with just the word
  SECOND." }`, `read_node_output` with `waitMs`, wait a further minute and read again, check the coordinator `app.log`
  for the instance, then `terminate_node_instance`. The repair's own probe doc
  (`capability-e6639333-0316-4308-a6a2-6a08d7e2477f_plan_livetest.md`) covers the same run plus the refusals.

## Evidence run — 2026-12-07

Status after this run: 2 of 3 passed on windows-pc. Check 1 now passes; check 3 is still open.

Setup: coordinator = the running packaged Harness (`app.log` last written 2026-12-07 07:32 UTC); run from this queue
worker's agent session. `list_remote_nodes` at 07:32 UTC: windows-pc and ct-test-mac both connected, both
`workerAgent.buildCommit` `83d50250c53d755a4e490763f644ff4703775a1f` (a later build than the `2924bfbab` of 2026-11-11).
No dev app or disposable worker was needed for these two checks, so none was started.

### Check 1, Remote Claude from an agent session: PASS on windows-pc
- `run_on_node { node: "windows-pc", provider: "claude", prompt: "Reply with just the word READY." }` was accepted
  (instance `cmmju9x92`, working directory `C:\Users\shutu\Documents\Work`). The 2026-11-11 refusal ("account
  `claudecomtech-7e12` … not signed in on this node") did not recur.
- `read_node_output` with wait: messages `user`, `assistant: READY`, then one `system` notice ("Your Claude account is
  close to its weekly allowance … resets on Saturday 12 December at 07:00"; a normal usage notice, not an error);
  status `idle`, `done: true`. A second read 20 s later returned the same three messages: exactly one READY, still idle.
- Coordinator `app.log` (`~/Library/Application Support/harness/logs/app.log`): `grep -c "cannot enforce read-only"`
  returns 0 for the whole file; lines for `cmmju9x92` are only the normal spawn sequence ("CLI spawned successfully",
  "Skipping warm-start replacement spawn … reason: remote instance"). No error for the instance.
- Terminated with `terminate_node_instance` (`terminated: [cmmju9x92]`).
- Not known: why the sign-in now works (someone presumably signed the account in on windows-pc since 2026-11-11); I did
  not inspect credentials and make no claim about the cause.

### Check 3, second Codex turn on the same remote instance: STILL OPEN on windows-pc (no way to send)
- Re-checked today: the agent tools that touch a `run_on_node` instance are still `run_on_node`, `read_node_output`
  and `terminate_node_instance`; `$AIO_MCP` (docs/AIO_MCP_CLI.md) has no per-instance send either. The packaged app has
  no debug port, and Harness's own window is a hard-denied Computer Use target, so the Harness UI cannot be driven from
  an agent.
- Not re-run on a disposable worker: the 2026-11-11 substitute (local worker, `sendInput` second prompt, exactly one
  reply, no restart) still stands and nothing in the code path changed in this job. A Windows-hosted disposable worker
  (`dev-app.js worker-start`) has a fresh home with no Codex sign-in, and copying a login is not permitted, so it cannot
  run the real Codex turn either.
- Reported as a capability gap (an agent-reachable way to send a prompt to an existing remote instance), so the written
  windows-pc steps can be run without a person.

## Evidence run — 2026-11-11

Status after this run: 1 of 3 passed on windows-pc as written. The other two are open on windows-pc, each for a stated
reason, and both were also exercised on a disposable local worker (substitute evidence, not the written check).

Setup: coordinator = the running Harness (installed 2026-11-10); `list_remote_nodes` showed windows-pc
`buildCommit` `2924bfbab`, which contains the change (`git merge-base --is-ancestor 542f1f690 2924bfbab` true).
Disposable worker: this worktree's build (`dist/worker-agent`), isolated `HOME`, dev app on
`AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-e90fce03`, debug port 9663, remote-node server on 127.0.0.1:4979. The worker
registered advertising `claudeSpawnPolicy: 2`. Its Codex and Claude sign-ins were symlinks to the real ones (nothing
copied). All of it, and the runtime, was deleted afterwards.

### Check 1, Remote Claude from an agent session: OPEN on windows-pc (node sign-in missing)
- `run_on_node { node: "windows-pc", provider: "claude", … }` was refused by the worker, not by the coordinator guard:
  `Claude account "claudecomtech-7e12" cannot run on this node: it is not signed in on this node.` The
  "cannot enforce read-only review, machine-session policy or turn/context limits" error did not appear.
  Source of the message: `src/worker-agent/worker-account-route.ts:133-143` (binding state `unauthenticated`).
- Same refusal on `ct-test-mac` (its build `a9de0f2cf` also contains the change).
- A read-only listing run on windows-pc showed a `claudecomtech-7e12` profile folder under
  `C:\Users\shutu\.orchestrator\claude-cli-profiles` and a `.claude` folder, so the folder exists but the sign-in on
  that node is not valid. No credential values were read. Signing in is a login step on that machine (not an agent
  step), and the coordinator has no way to choose another account from `run_on_node`.
- Substitute evidence (disposable local worker, legacy Claude account, `createInstance { provider: 'claude',
  forceNodeId }`): one `READY` reply, instance `idle`, `restartCount 0`, no "cannot enforce" error anywhere in the
  coordinator `app.log` or the worker log. Only extra line was a normal "Claude account is close to its weekly
  limit" system notice. This shows the coordinator policy carriage and the worker policy application run end to end
  for Claude; it does not replace the windows-pc run.

### Check 2, Remote Codex one-shot ends cleanly: PASS on windows-pc
- `run_on_node { node: "windows-pc", provider: "codex", prompt: "Reply with just the word READY." }` (instance
  `xnpzn6jtl`), `read_node_output` with wait: messages `user`, `assistant: READY`, status `idle`, `done: true`.
- Waited a further ~70 s and read again: still exactly two messages, status `idle`.
- Coordinator `app.log` for `xnpzn6jtl`: only "CLI spawned successfully" and "Skipping warm-start replacement spawn
  … reason: remote instance"; no `Adapter exit event`, no "Session restarted automatically". The only `Adapter exit
  event` lines in the log since that spawn belong to an unrelated instance (`xsylztng5`, earlier that morning).
- Terminated with `terminate_node_instance`.

### Check 3, second Codex turn on the same remote instance: OPEN on windows-pc (no way to send)
- The agent tool set has `run_on_node`, `read_node_output` and `terminate_node_instance` only. There is no tool that
  sends a second prompt to an existing `run_on_node` instance, and the packaged app has no debug port. So the
  windows-pc step cannot be driven from an agent session.
- Substitute evidence (disposable local worker, Codex, remote instance `xrunigqfz`): created with `READY`, reply
  `READY`, idle; then `sendInput` "Reply with just the word SECOND." → exactly one reply `SECOND`, idle, re-read after
  60 s still four messages, `restartCount 0`, no restart message, no `Adapter exit event` for the instance in
  `app.log`. This exercises the same coordinator `RemoteCliAdapter` and worker Codex exec path.

### Residual and what is needed
- Check 1: someone signs the Claude account `claudecomtech-7e12` in on windows-pc (login on that machine), then re-run
  the written steps. Needs a person because it is a login.
- Check 3: needs a way to send a second prompt to a remote instance (the app UI, or an agent tool). Run it from the
  Harness UI on the windows-pc Codex instance, or re-run once a send tool exists.
- No product defect reproduced, so no register entry. Observations outside this job: the worker logs six
  `SettingsMigrations … Cannot read properties of undefined (reading 'getPath')` warnings at startup (non-critical;
  seen on the local disposable worker, not confirmed on windows-pc), and `run_on_node` placement does not look at which
  Claude accounts a node is signed in to.

Why deferred:
- The guard, policy carriage, worker adapter construction, per-turn exit handling and interrupt idle are covered by
  automated specs, including a worker integration spec that runs a Codex exec turn through `LocalInstanceManager`.
- Observing it end to end needed the change deployed to windows-pc and the coordinator; that is now done (see
  Prerequisites). What still blocks checks 1 and 3 is the Claude sign-in on windows-pc and the missing way to send a
  second prompt, as set out in "Residual and what is needed" above.
