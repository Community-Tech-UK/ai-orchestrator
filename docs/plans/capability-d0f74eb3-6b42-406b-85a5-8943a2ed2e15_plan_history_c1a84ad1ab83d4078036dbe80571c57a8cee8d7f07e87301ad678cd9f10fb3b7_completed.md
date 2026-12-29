## Snapshot of capability-d0f74eb3-6b42-406b-85a5-8943a2ed2e15_history.md

# History: capability repair d0f74eb3-6b42-406b-85a5-8943a2ed2e15

## Worker round 1, 25 December 2026

Reproduction (read only except one disposable test session):

- `list_remote_nodes`: installed `windows-pc` connected, build `593ff449f`; the result carried no queue-job ability, sign-ins, switch or checks.
- Installed `plan-queue/queue-job-computers.json`: `windows-pc` (node `bb62e3ee`) `takesJobs: true`, 6 at once; `ai-orchestrator-1b6165d3`
  `ok: true`, "Checks took 234 s; a job folder's dependencies took 0.8 s.", revision `4b94253f0`.
- `plan_queue_livetest_child_start` (`node: windows-pc`, Claude, haiku), child `c0h859o9d`: `instance.spawn` refused, -32003, Claude account
  `claudecomtech-7e12` "is not signed in on this node". The child was removed. Only that account was tried.
- Queue database (read only): no `job-placement` note names the PC; "This job runs on ct-test-mac." 28 times in the last day.

Built: `src/main/app/remote-node-tool-list.ts` (list mapping moved out of `orchestrator-tools-step.ts`, plus `planQueueJobs` and
`planQueueJobsError`), types, one sentence in the tool description, the full tool list's byte ceiling raised 105,472 to 106,496 (there were
6 bytes of room), a runbook row, `remote-node-tool-list.spec.ts` and one wiring test.

Checks:

- Before editing: 4 related spec files, 1591 tests passed.
- First run after editing: 1 failure (full tool list 105,593 bytes, ceiling 105,472); ceiling raised with its reason.
- First `npm run checks`: `typecheck:spec` failed on a missing `sessions` field in the new spec's fake pause choice; fixed.
- Final: 9 related spec files, 1670 tests passed; `npm run checks` passed all seven (Windows PC).
- `npm run generate:architecture`: no change.

Not run: the full suite (the verifier's), and a runtime call in a running copy (the checker's capability probe).

Seen outside this job: one queue job (`ee3cbfb5`) has had "Waiting for the previous copy before resolving a merge." written to its history
3,231 times in about 17 hours.

## Worker round 2, 25 December 2026: post-merge check failure

`npm run test:quiet` failed 6 of 59,884 after the base merge: 5 real-PowerShell tests in `remote-run-winworker.spec.ts`, 1 in `dev-app.spec.ts`.
No code change: the cause was the PC, and this branch touches nothing under `scripts/`.

- 16:44 UTC: the PC's Linux side had no `WSLInterop` entry; running `powershell.exe` there gave `Exec format error`.
- Run with `AIO_QUEUE_CHECK_NODE=ct-test-mac` (those six are skipped on a Mac): 1 other failure, `opencode-fixture.spec.ts` "touches nothing,
  and keeps the folder, when the installed executable is no longer a file it can be compared with" (`stop` resolved 0 instead of rejecting).
  The file alone then passed 109 of 109 three times on the test Mac. Cause not established; it did not recur in the PC run.
- 17:20 UTC: the entry was back (`WSLInterop-late`). Plain `npm run test:quiet` on the Windows PC: 4,376 files, 59,869 tests passed, exit 0.
- `npm run checks` at the same tree: all seven passed (Windows PC). Worktree clean.

## Worker round 3, 25 December 2026: second post-merge check failure

`npm run test:quiet` failed 1 of 59,904 after the base merge: `fake-ollama.spec.ts` "never touches anything outside the copy's data
folder", `/tmp/fake-ollama-Other2: expected false to be true`. The PC's own run passed; the failure was in the Mac-only re-run on the test Mac.

- Cause (a test defect already on main): the test made one fixed folder in the shared `/tmp` and listed it for removal before creating it,
  so a second run on the same machine got `EEXIST` and its cleanup removed the first run's folder.
- Reproduced by running the spec and a temporary copy of it together: one failed with that assertion, the other with `EEXIST`.
- Fix (`scripts/remote-checks/fake-ollama.spec.ts` only): that folder is now made with `mkdtemp` (unique, still named like a launch's) and
  listed once made. The assertions are unchanged. The same two-copy run then passed; the temporary copy is deleted.
- Final: `npm run test:quiet` 4,376 files, 59,889 tests passed, exit 0 (Windows PC; test Mac re-run 345 passed, 4 skipped).
  `npm run checks` all seven passed (Windows PC).

Seen outside this job: the Mac re-run's results replace the PC's for every listed spec, including specs that also run on Linux. A PC-only
failure still fails the run through its exit code, but drops out of the summary (the two-copy run listed 1 of its 2 failures).

## Worker round 4, 26 December 2026: two review findings fixed

1. Malformed sign-in list broke the whole list. `node.register` validates a parsed copy (where `WorkerSignInsSchema` drops a bad list) but
   registers the original capabilities, so `signIns: "not-a-list"` reached `listRemoteNodesForTool` and threw `reported.signIns.map is not a
   function`. Fix (`src/main/app/remote-node-tool-list.ts`): the projection reads `signIns` through `WorkerSignInsSchema` and gives
   `nodeSignInState` that parsed list. Test: three malformed lists (a string, a bad profile id, a bad state) each drop `signIns` for that
   computer only; the other computer keeps its two sign-ins.
2. Invalid settings JSON echoed the file. `QueueJobComputers.read` let `JSON.parse`'s message through, which quotes the text. Fix
   (`src/main/computers/queue-job-computers.ts`): every unreadable-file error is `The Plan Queue computers file <full path> can't be read:
   <reason>.`; the reason is "it is not valid JSON", "it has a field this version of Harness does not know" (Zod's unrecognized-key
   message would quote a key from the file), or Zod's message, which in Zod 4.6.7 names only expected types or values (checked).
   Tests: both spec files assert the exact message and that synthetic file text never appears; the file is left unchanged.

Checks: the four new or changed tests failed against the round-3 code and pass now. `npm run test:quiet` on the two changed specs plus
orchestrator-tools-step, computers-handlers, node-eligibility, tool-schema-budgets and computers-list: 7 files, 1,644 tests passed, exit 0
(Windows PC). `npm run checks`: all seven passed, exit 0 (Windows PC).

Seen outside this job: placement reads the same unparsed `signIns` through `nodeSignInState`/`nodeHasAccountReady`, so a worker sending a
non-list there would make placement throw. Root cause is `rpc-event-router.ts` `handleNodeRegister` registering `request.params` instead of
the parsed params.


## Round 5 (27 December 2026): merge of `main`

The coordinator's merge of `main` clashed only in `src/main/mcp/tool-schema-budgets.spec.ts`: this branch raised the full
orchestrator list ceiling to 106,496 for the planQueueJobs sentence, and main (direct change e7811b383, Set aside follow-up)
raised it to 108,544. Kept main's ceiling and both reason comments, and added one line with the measured total for both:
107,836 bytes (measured through `McpServer` tools/list, as the test does). Generators (`generate:ipc`, `generate:aliases`,
`generate:architecture`) changed nothing.

Checks: `npm run test:quiet -- tool-schema-budgets, orchestrator-tools-step, remote-node-tool-list, queue-job-computers,
orchestrator-tools-mcp-forwarder, fake-ollama` exit 0, 6 files, 1,681 tests (test Mac). `npm run checks` exit 0, all seven
(Windows PC).


## Round 6 (28 December 2026): verifier round 1 finding

Finding: `QueueJobComputers.list` also reads the test machine settings file through `readTestMachines`, whose `readRaw` let
`JSON.parse`'s message through (it quotes the bad text) and never named the file, so `planQueueJobsError` could carry the file's
text. Fix (`src/main/computers/test-machine-file.ts`): one `unreadable(dir, reason)` helper; every error about the file's content is
`The test machine settings file <full path to config.json> can't be read: <reason>.` with reason "it is not valid JSON", "it is not a
JSON object", "it has a machine that is not a JSON object" or "it has a machine with no host". `entries` and `describe` take the
folder so their messages name it; callers pass it (arrow functions, so `map`/`forEach` indexes are not passed as the folder).
The Computers page shows the same message, now with the path, as it already does for the Plan Queue computers file.

Tests: `test-machine-file.spec.ts` asserts the exact message for invalid JSON (the old assertion only checked that it threw);
`remote-node-tool-list.spec.ts` runs the real reader, the queue store and the tool mapper on an invalid `config.json` holding a
synthetic marker and asserts the computer is still listed, the error names the file, the marker never appears and the file is unchanged.

Checks: `npm run test:quiet -- test-machine-file, remote-node-tool-list, queue-job-computers` exit 0, 3 files, 45 tests (Windows PC).
`npm run test:quiet -- automation-computer-preference, live-test-test-mac, computers-handlers, live-test-test-mac-handlers,
plan-queue-test-machine, tool-schema-budgets, orchestrator-tools-step` exit 0, 7 files, 1,621 tests (Windows PC). `npm run checks` exit 0,
all seven (test Mac). No IPC or alias change, so the generators were not needed.

## Round 7 (28 December 2026): merge of `main`

Why resumed: the verifier's runtime probe was blocked when SSH to the test Mac copy and the Windows PC jump timed out; no code finding.
The coordinator merged `main`; one conflict in `src/main/mcp/tool-schema-budgets.spec.ts`. Main's direct change ee8e54e67 raised the
full orchestrator list ceiling to 109,568 for `plan_queue_set_aside_take_over` and `plan_queue_set_aside_answer` (109,475 measured on main).
Kept main's side unchanged. With this branch's list_remote_nodes sentence the full list measured 109,621 (53 over), so the sentence in
`src/main/mcp/orchestrator-tool-copy.ts` was shortened from "planQueueJobs has what decides whether a Plan Queue job can go there: switch,
limit, account sign-ins and project checks." to "planQueueJobs: Plan Queue switch, limit, sign-ins, project checks." (about 56 bytes
shorter), and a merge note was added below main's comment. Main's ceiling and comment were not changed.

Checks: `npm run test:quiet -- tool-schema-budgets` exit 1 before the shortening (109,621 > 109,568), exit 0 after (9 tests, Windows PC).
`npm run test:quiet -- remote-node-tool-list, orchestrator-tools-step, queue-job-computers, test-machine-file, tool-schema-budgets` exit 0,
5 files, 1,604 tests (Windows PC). `npm run test:quiet -- orchestrator-tools-mcp-forwarder, orchestrator-tools-mcp-forwarder-runtime` exit 0,
2 files, 69 tests. `npm run generate:ipc`, `generate:aliases`, `generate:architecture` exit 0, no file changed. `npm run checks` exit 0,
all seven (test Mac). No unstaged changes after the build.

## Round 8 (28 December 2026): file-size check after the merge

Why resumed: after the coordinator merged `main`, `npm run check:ts-max-loc` failed on `src/main/cli/adapters/base-cli-adapter.ts`
(1040 lines, ceiling 988) and `src/main/ipc/handlers/vcs-handlers.ts` (1043, ceiling 992). This branch touches neither file. Main's
direct commit c9af66fc1 ("Dec updates 5") added `sandboxesOwnCommands` to the first (1032 -> 1040) and the `watching-changed` broadcast
to the second (1036 -> 1043). Current main (234470a4e) still has vcs-handlers at 1043, so main fails the same check.
Fix: raised the two ceilings in `scripts/check-ts-max-loc.ts` to 1040 and 1043 with dated comments, following the file's
existing "raised X -> Y" convention. Did not refactor the files, since main changes them directly and a split would conflict.

Checks: `npm run check:ts-max-loc` exit 0 locally ("TypeScript file size ratchet passed"). `npm run checks -- "npm run check:ts-max-loc"
"npm run lint"` exit 0 on the test Mac. `npx eslint scripts/check-ts-max-loc.ts` reports one old `no-console` error at line 776
(commit ab591dd52, not this change); `npm run lint` (`ng lint`) does not cover `scripts/`.

## Round 9 (29 December 2026): recheck after merges of `main`

Why resumed: the verifier did not start (Codex produced no output for 60 s; "failed to refresh available models: Connection failed").
No code finding. Since round 8 the coordinator merged `main` twice (60029d27c, 428ab92d3; main at 370bb2e3d), so the checks were rerun.
No code change this round. Branch diff against main unchanged in scope (15 files; the round-8 ceilings in `scripts/check-ts-max-loc.ts`
are still needed, main still has 988 and 992).

Note: the first `npm run test:quiet` attempt hung for 10 minutes and was killed by the shell timeout; `runs.jsonl` shows both test
computers unreachable through the evening of 28 December. `AIO_REMOTE_CHECKS=off` exits 69 because this Mac is switched off for tests.
At 03:36 UTC an SSH probe reached the Windows PC (`harness-checks`); `ct-test-mac` did not resolve from this shell, but `npm run checks`
then ran on the test Mac.

Checks: `npm run test:quiet -- remote-node-tool-list, orchestrator-tools-step, queue-job-computers, test-machine-file, tool-schema-budgets,
fake-ollama` exit 0, 6 files, 1,661 tests (Windows PC). `npm run checks` exit 0, all seven (test Mac). `npm run generate:ipc`,
`generate:aliases`, `generate:architecture` exit 0, no file changed; `git status --short` clean.

## Round 10 (29 December 2026): verifier round 1 findings

Why resumed: the independent verifier failed round 1 with two findings, both reproduced by it on a running copy.

1. A revoked computer kept its Plan Queue block during the disconnect grace. The revoke handler removes the pairing session
   before disconnecting, and `buildRemoteNodeRoster` keeps a registry entry with no session until the grace ends. Both the tool
   and `QueueJobComputers` read that roster. Fix at the source: new `isPairedRosterEntry` in `remote-node-roster-service.ts`
   (an entry has `registeredAt`, the session's `issuedAt`, only while the pairing exists), and `QueueJobComputers.nodes()`
   filters by it. So the computer drops out of `list()` (no tool block, no job placed, the Computers page's queue list), and
   `setTakesJobs` refuses it as not paired. The tool needed no change: it only adds a block for computers in `list()`.
   Spec roster fixtures in three files now carry `registeredAt: 1` as real paired entries do.
2. A settings file that can't be opened (EISDIR, EACCES) passed Node's own error through, and EISDIR's message has no path.
   Both `QueueJobComputers.read()` and `test-machine-file.ts` `readRaw` now wrap any non-ENOENT read error in their existing
   "file <path> can't be read" message with the code, e.g. "it could not be opened (EISDIR)".

New tests: tool spec (revoked worker on the shared roster gets no block; directory at the file path names the file),
queue-job-computers spec (revoked computer left out and refused; EISDIR named), test-machine-file spec (EISDIR named).

Checks: `npm run test:quiet -- remote-node-tool-list, queue-job-computers, test-machine-file, computers-handlers,
remote-node-roster-service` exit 0, 5 files, 68 tests (Windows PC). `npm run test:quiet -- orchestrator-tools-step` exit 0,
1,550 tests (Windows PC). `npm run checks` exit 0, all seven (Windows PC). `generate:ipc`, `generate:aliases`,
`generate:architecture` ran; no generated file changed.
