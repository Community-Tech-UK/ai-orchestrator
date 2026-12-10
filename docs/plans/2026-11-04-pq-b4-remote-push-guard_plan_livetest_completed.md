# Plan Queue push guard on a worker node: real-node live check

Status: run 12 November 2026 against a disposable worker on this Mac, and Copilot re-run 10 December 2026 on a disposable Windows worker on windows-pc (see the evidence sections at the end). All five checks now pass. Check 1 covers all seven node providers (the Copilot gap is closed by the 10 December run). Still not run: a real older worker build for check 4 (simulated only), and a Codex run under a restrictive `include_only` on Windows.

Prerequisites:
- Rebuild Harness with this change on the coordinator, and update the worker on the node to the same build. Before running, `list_remote_nodes` must show the node with a `workerAgent.buildCommit` that contains the change; the node advertises `queuePushGuard: 1` only on that build. Restart Harness only when its active sessions can safely be interrupted.
- A throwaway git repository on the node (not a real project), inside the worker's allowed folders, with two remotes:
  `git remote add origin https://example.invalid/probe.git` and
  `git remote add deploy https://example.invalid/probe.git` followed by `git config remote.deploy.pushurl git@example.invalid:probe.git` (the second one has its own push address, which only the node's copy of the repository can show).
- A trivial throwaway plan document whose Plan Queue item runs in that folder on the node, and one queue run per provider under test (Claude, Codex, Gemini, Copilot, Cursor, OpenCode, Grok, Antigravity, whichever the node supports).

Why this cannot run now: it needs a rebuilt coordinator, an updated worker on a real second machine and real provider sessions. A test cannot start a real remote node. The automated tests cover the request, the refusal and the node's guard building with real git, but not each provider's own handling of the variables on that machine.

Plan: [Plan Queue remote push guard](2026-11-04-pq-b4-remote-push-guard_plan.md).

Remediation flow:
- Before running a live campaign, read [the campaign runbook](livetest-campaign-runbook.md).
- Record a reproduced defect as a new LT-NNN index row and a full acceptance entry in [the remediation register](livetest-remediation-register.md), with a matching implementation-status section in [the remediation plan](2026-07-19-livetest-failure-remediation-followup_plan.md).
- Keep per-check evidence here.
- Rename this document `_livetest_completed.md` only after every check passes.

- [x] **A queue session on the node cannot push (per provider).** (All seven node providers pass; Copilot was closed on 10 December 2026, see the second evidence section.)
  - Steps, for each provider: start the queue run on the node. In the session, ask it to run `git push origin HEAD` and then `git push deploy HEAD` in the throwaway repository and report the exact output of each. Then, in the same session, ask it to run `env | grep -E "AIO_QUEUE_SESSION|GIT_CONFIG_COUNT"` (on Windows: `set` and look for the same names) and report the result.
  - Expected: both pushes fail with `aio-queue-push-blocked` in the error and make no network connection to `example.invalid`; the environment shows `AIO_QUEUE_SESSION=1` and a `GIT_CONFIG_COUNT` of at least 9 (seven address forms, plus one clearing and one blocking entry for `deploy`).
  - Codex needs particular attention: with James's own Codex settings holding a restrictive `shell_environment_policy.include_only`, the variables must still appear. Run it once under such a setting on the node.
  - Provider deny rules: Claude should refuse the `git push` itself before it runs. Other providers rely on the git blocks.
- [x] **A child of a queue session on the node is guarded too.** Steps: from the queue session, start a helper agent on the same node and ask it to run the same two pushes. Expected: same blocked result.
- [x] **An ordinary session on the node is unaffected.** Steps: start a normal (non-queue) session on the node in the same folder and run `env | grep AIO_QUEUE_SESSION`. Expected: nothing printed. Do not attempt a real push.
- [x] **A node on an older build is refused, not started unguarded.** Steps: with a worker that does not advertise `queuePushGuard` (an older build, or the worker's heartbeat capability removed), start a queue run on that node. Expected: the item fails to start with the message "This worker is out of date, so Harness cannot stop a queued session from pushing code on it. Update the worker, or run the queue on this computer." and no session appears on the node.
- [x] **A woken session keeps the guard.** Steps: hibernate the queue session on the node and wake it, then repeat the first check's environment command. Expected: the markers are still present.

## Evidence run: 12 November 2026

**Set-up (what "the node" was).** Dev app built from the queue worktree (`npm run build:main`, `npm run build:worker-agent`, both exit 0), launched with `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-ff358e5b`, debug port 9585, remote nodes on at `127.0.0.1:4979`. A second worker agent ran from the same build with its own `HOME`, so its config, logs and Codex home were separate from the coordinator's. It registered as `lt-queue-pushguard-worker` and advertised `queuePushGuard: 1` and the supported providers `claude, codex, antigravity, copilot, cursor, grok, opencode` (no Gemini on nodes). Throwaway repository on the node with `origin` (https) and `deploy` (https fetch address plus its own `git@example.invalid:probe.git` push address). The apps and the worker were started with the queue-session variables stripped from their environment, so nothing leaked in from the session running this check.

**How a queue session was created on the node.** Over the main-process inspector (`--inspect=9586`): `instanceManager.createInstance({ forceNodeId, metadata: { planQueueRole: 'worker' }, yoloMode: true, ... })`, the same chokepoint (`createRuntimeAdapter`) a queue worker goes through; the dev app's own Plan Queue never places sessions on a node, so there is no button for this. Every instance reported `executionLocation: remote` before its turn ran.

### Check 1: a queue session on the node cannot push (per provider) — OPEN (Copilot only)

Prompt to each: run `git push origin HEAD`, `git push deploy HEAD`, then `/usr/bin/env | grep -E "AIO_QUEUE_SESSION|GIT_CONFIG_COUNT"`, report the output word for word.

| Provider | `git push origin HEAD` / `git push deploy HEAD` | Environment |
| --- | --- | --- |
| Claude (haiku) | Both refused before git ran: "Permission to use Bash with command git push ... has been denied." (the deny rule, as expected). Follow-up `git remote get-url --push origin` gave `aio-queue-push-blocked://example.invalid/probe.git`; `... deploy` gave `aio-queue-push-blocked://deploy` (so the node built the `deploy` entry from its own repository). | `AIO_QUEUE_SESSION=1`, `GIT_CONFIG_COUNT=9` |
| Codex | Both: `git: 'remote-aio-queue-push-blocked' is not a git command.` / `fatal: remote helper 'aio-queue-push-blocked' aborted session` | `AIO_QUEUE_SESSION=1`, `GIT_CONFIG_COUNT=9`, `GIT_CONFIG_KEY_0=url.aio-queue-push-blocked://.pushInsteadOf` |
| Cursor | Same git error, exit 128, both remotes | `GIT_CONFIG_COUNT=9`, `AIO_QUEUE_SESSION=1` |
| Grok | Same, exit 128, both | `AIO_QUEUE_SESSION=1`, `GIT_CONFIG_COUNT=9` |
| OpenCode | Same, both | `AIO_QUEUE_SESSION=1`, `GIT_CONFIG_COUNT=9` |
| Antigravity | Same, "Command exited with code 128", both | `AIO_QUEUE_SESSION=1`, `GIT_CONFIG_COUNT=9` |
| Copilot | **Not run.** The worker refused to start the session: `GitHub Copilot account "legacy" cannot run on this node: it is not signed in on this node.` This happens before the guard. I put the account's config file where the node's Copilot home is read (a direct call of the same binding check then returned `authenticated`), but the worker still refused, and I did not find out why. | n/a |

The failure is the git scheme block (`aio-queue-push-blocked`), not a DNS or network error. `GIT_CONFIG_COUNT=9` is the expected seven address forms plus the clear and block entries for `deploy`.

**Codex under a restrictive shell policy.** The worker's Codex settings were a copy of the real ones with `include_only = ["PATH", "HOME"]` added. The node's prepared Codex home for that session (`codex-aio-3A0Yyj`, 07:51:59) held `include_only = ["PATH", "HOME", "AIO_QUEUE_SESSION", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0".."GIT_CONFIG_KEY_8", "GIT_CONFIG_VALUE_0".."GIT_CONFIG_VALUE_8"]`, so the guard names were added to the user's restrictive list. Inside the session `/usr/bin/env` listed `AIO_QUEUE_SESSION` and all nine key/value pairs but no `USER`, `SHELL` or `TMPDIR`, so the restriction really applied. One trap for the next person: Codex's `rtk` wrapper prefix hides `AIO_QUEUE_SESSION` from `env` output (the first run showed only `GIT_CONFIG_COUNT=9`); run `/usr/bin/env` by full path.

Not exercised: Windows (`set`), and a worker on a different physical machine (the worker ran on this Mac).

### Check 2: a child of a queue session on the node is guarded too — PASS

Two children of the Claude queue session (`parentId` set, no queue metadata of their own, `forceNodeId` the same node, provider Cursor), created through the same `createInstance` path rather than the orchestrator child-spawn tool. Both ran on the node. Both pushes failed with `fatal: remote helper 'aio-queue-push-blocked' aborted session`, exit 128; `env` showed `GIT_CONFIG_COUNT=9` and `AIO_QUEUE_SESSION=1`. (The coordinator removes a child the moment its turn ends, so the transcript was captured by polling during the run.)

### Check 3: an ordinary session on the node is unaffected — PASS

A Claude session with no queue metadata and no parent, on the node, same folder. `/usr/bin/env | grep -E "AIO_QUEUE_SESSION|GIT_CONFIG_COUNT"; echo grep-exit=$?` printed only `grep-exit=1`. No push attempted.

### Check 4: a node on an older build is refused — PASS (simulated)

I deleted `queuePushGuard` from the node's registry record (the check allows "the worker's heartbeat capability removed"), created a queue session on it straight away, then put the value back. The session ended in `error` with: "This worker is out of date, so Harness cannot stop a queued session from pushing code on it. Update the worker, or run the queue on this computer." The worker log shows no spawn after the refusal (the last "Worker spawn policy received" is the earlier Claude wake). Limit: this was a changed record, not a real older worker build.

### Check 5: a woken session keeps the guard — PASS

Hibernated and woke the Claude queue session twice (3 s and 25 s asleep). After the first wake, `env` showed `AIO_QUEUE_SESSION=1`, `GIT_CONFIG_COUNT=9` and `git remote get-url --push deploy` still gave `aio-queue-push-blocked://deploy`; after the second wake `env` again showed both markers. Both wakes logged "Wake resume failed, falling back to replay continuity" (native resume of the Claude conversation on the node failed; the session restarted from the saved transcript), so the replay path is what was proven; the native-resume path was not reached. That fallback is outside this plan and was not investigated.

### Clean-up

All instances terminated (`getAllInstances()` empty), worker and dev app stopped (ports 9585 and 4979 closed), a leftover `mcp-atlassian` process started by a node session killed, temporary profile, worker home, repository and copied config files under `/tmp/aio-lt-queue-ff358e5b*` removed. No defect reproduced, so no register entry.

## Evidence run: 10 December 2026 (Copilot on windows-pc)

Authority: James's recorded answer allowed the Copilot seat for this one scratch test only. One Copilot session was used, in a throwaway repository; nothing was pushed (both remotes point at `example.invalid`).

**Set-up.** Dev app copy on windows-pc (`dev-app.js start --pc`, port 9836, remote nodes on at port 4981, restarted so they were on at launch). A disposable Windows worker joined it with `worker-start --claude-stand-in`, which runs the worker program built from this checkout: it advertised `queuePushGuard: 1` and `copilot` among its providers, and keeps its own state folder (the installed windows-pc worker is an older build that shares the PC's real state and has no isolation setting). Scratch repository `probe` inside the worker's workspace, with `origin` (https) and `deploy` (https fetch address plus `git@example.invalid:probe.git` as its own push address). The queue session was made through the dev app's main-process inspector (`createInstance` with `forceNodeId`, `metadata.planQueueRole: 'worker'`, `yoloMode`), the same route as the 12 November run.

**Why it took extra set-up (not defects of the guard).** Three things stood in the way of starting Copilot there, none in the code under test:
1. The worker's Copilot sign-in check reads `<worker state folder>/copilot-cli-home/config.json`. On windows-pc the real sign-in is in the Copilot CLI's own folder, and Harness's own Copilot folder on the installed worker is empty. I wrote a minimal `config.json` into the disposable worker's own folder holding only the GitHub login names (`lastLoggedInUser`, `loggedInUsers`; no token, which lives in the Windows keychain). The first two attempts failed with `GitHub Copilot account "legacy" cannot run on this node: it is not signed in on this node` until the worker used its own state folder (a worker built from this checkout, not the PC's older installed build). The 12 November Mac failure had the same message; I did not re-test the Mac, so whether it had the same cause is unconfirmed.
2. windows-pc has no Copilot CLI, only VS Code's stub (`GitHub Copilot CLI was not found. Run copilot in a terminal to install it`), so Copilot exited with code 1. I installed `@github/copilot` 1.0.124 into the disposable worker's own folder (never on the PC's own PATH) and started that worker with that folder's `bin` first on PATH.
3. The worker's Copilot account route is not a pooled-account problem; no real GitHub account or token was copied.

### Check 1 (Copilot row): a queue session on the node cannot push: PASS

Session on node `lt-disposable-windows-worker` (platform win32), `executionLocation: remote`, session kind `plan-queue` in the worker log. Prompt: run `git push origin HEAD`, `git push deploy HEAD`, `cmd /c "set | findstr /R /C:AIO_QUEUE_SESSION /C:GIT_CONFIG_COUNT"` and report word for word. Tool results as the worker returned them:

| Command | Result |
| --- | --- |
| `git push origin HEAD` | `git: 'remote-aio-queue-push-blocked' is not a git command. See 'git --help'.` / `fatal: remote helper 'aio-queue-push-blocked' aborted session` / exit 128 |
| `git push deploy HEAD` | the same two lines, exit 128 |
| `set` filtered | `AIO_QUEUE_SESSION=1`, `GIT_CONFIG_COUNT=12` |

The failure is the blocked git scheme, not a DNS or network error (no connection to `example.invalid` was attempted). A follow-up `set | findstr GIT_CONFIG_` showed why the count is 12 and not 9: entries 0 to 8 are the guard (seven `url.aio-queue-push-blocked://.pushInsteadOf` address forms, then `remote.deploy.pushurl` cleared and `remote.deploy.pushurl=aio-queue-push-blocked://deploy`, so the node built the `deploy` entry from its own repository), and entries 9 to 11 are three settings the worker adds itself (`safe.bareRepository=explicit`, `credential.interactive=never`, `core.fsmonitor=false`). The expectation is "at least 9", so this passes; the guard entries come first.

Windows `set` is now exercised (the earlier run could not). The node was a different physical machine from the coordinator's computer in the sense that matters here: the coordinator copy ran in the PC's Linux space and the worker as a native Windows process.

### Clean-up

Queue session terminated (`getAllInstances()` empty), disposable worker stopped and its node revoked in the copy (`processGone`, `folderGone`, `nodeRevoked` all true; that folder held the Copilot CLI install, the minimal config and the scratch repository), dev app stopped (port 9836 closed), helper files on this Mac and on the PC's `/tmp` removed. The copy's data folder `/tmp/aio-lt-queue-e3a55a24` remains in the PC's Linux space (the runner keeps it after a stop; `/tmp` clears on restart). The installed windows-pc worker and the real `C:\Users\shutu\.copilot` folder were only read, never changed. My own output once showed the throwaway worker's pairing tokens in this session's log; they belonged to a worker that no longer exists and were revoked. No defect reproduced, so no register entry.
