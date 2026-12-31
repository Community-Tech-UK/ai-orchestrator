# Capability repair d3d87b17-142e-4e2c-a17d-d908853badb7

## Status

On main: yes (this landing commit). Closed on 31 December 2026.
Built and checked; round 15 fixed verification round 1's two findings. Open for the independent checker's runtime
probe (last item).

- Done: `dev-app.js start --claude-sign-in <folder>` with tests and a runbook row, in the queue worktree.
- Round 14: main's job ids replace stop-by-data-folder; sign-in folders are `devapp-start`'s 8th argument.
- Round 15: the folder is now also checked right before a compaction request is written to a running session, and
  right before a one-shot turn is written after its attachments are prepared (the process starts earlier). Each has a
  test that fails without the check.
- The folder is checked when a process starts, before each new turn (message, raw line, compaction request, one-shot
  turn), and before each read of its files or stored login; a running turn is left to finish.
- Rounds 16-17: main merged in twice; one test stand-in fixed, one clash in the far script's command list resolved
  keeping both sides. Tests and all seven gates pass.
- A sign-in start never stops or replaces a copy of the same data folder on the test Mac (refused, port named).
- Seen on the test Mac, 25 December: both folders signed in; a real limit notice and switch without resending.
- For the probe: run the worktree's script (main has no option until landing).
- Open, separate and older: LT-1517. This does not mark the originating check passed.
- Evidence: `capability-d3d87b17-142e-4e2c-a17d-d908853badb7_plan_history_abe59210d7c4cc2eca28ac12a4213be5433364b6ef5b664b89ff0e24870f423c_completed.md`, Rounds 15-17.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "livetest-copy-existing-claude-signins",
  "check": "1. A naturally reported usage limit: in a disposable signed-in Claude session which naturally reaches a limit, inspect the notice in the rebuilt app; account switching must not replay the original request.",
  "requiredAction": "Start a disposable test copy that can use two of the Claude sign-ins already held on the test Mac, including one that has reached its limit, without copying any login.",
  "platform": "macos",
  "provider": "claude",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Read the dev-app runner options and the account home resolver for a way to give a copy the existing sign-ins",
      "observedAt": 1798089302876,
      "result": "claudeAccountHomes applies to workers only and dev-app.js has no option for it. A copy with no account pool would follow CLAUDE_CONFIG_DIR, which gives one account and no switch; not tried."
    },
    {
      "operation": "dev-app.js start --mac --remote-only --needs claude, left waiting",
      "observedAt": 1798094806850,
      "result": "The test Mac stayed busy from about 02:15 to 03:46 local; no copy was built before the account's limit window ran out."
    }
  ],
  "alternative": "Setting CLAUDE_CONFIG_DIR in the copy's main process through the Node inspector could show the notice but not the account switch. The Claude limit stand-in does not count, because the check asks what a real provider reports.",
  "expectedResult": "A test copy lists both accounts as signed in, shows the real limit notice on the exhausted one, switches to the other without replaying the request, and leaves the sign-in folders in place when removed.",
  "implementation": "Add an option to scripts/remote-checks/dev-app.js start, for Mac copies in a verified live test only, that registers named account profiles pointing at the test Mac's existing Harness sign-in folders, reusing setSharedClaudeAccountHomes. Never copy or link a login. Test that the copy resolves those homes, that switching works, and that stopping the copy changes nothing in the folders."
}
</capability_evidence>

## Design (refined before editing code)

Interface: `dev-app.js start ... --claude-sign-in <folder>` (at most twice). `<folder>` is the name of one sign-in folder
under the test Mac's own `~/Library/Application Support/harness/claude-cli-profiles`. No path, email or token is ever
passed. It implies `--mac`, is for a development copy only, never runs on this Mac and is refused with `--pc`,
`--windows`, `--packaged` and the queue options.

Files:
- `scripts/remote-checks/dev-app.js`: option, receipt and record, join-or-refuse comparison, pass the names on.
- `scripts/remote-checks/remote-run.sh`: check name form and count, folder present, this user's and not reached through a link (else
  name the folders there are, answer `refused` and change nothing), record them, refuse (not replace) a copy of the same
  data folder already there, as a replacement stops it before the new one builds (round 12), pass
  `AIO_LIVETEST_CLAUDE_SIGN_INS` to the launch. `devapp-sign-ins` answers the same question alone, and `dev-app.js` asks it
  before it stops any copy. A sign-in start never stops its copy ahead of `devapp-start`, which checks everything that
  could turn it away before it stops anything. Mac only is enforced by the runner (`--mac`) and by the app.
- `src/main/app/live-test-context.ts`: accept that variable only in a verified development live test on macOS and derive
  each folder itself. A folder that is linked, reached through a link below appData, foreign or missing is never used:
  the account home resolver checks every time it resolves a borrowed folder, the quota probe before each read, and the
  Claude adapter before each stored-login read, the refresh request, any process (restart, one-shot turn, version
  check), each new turn written to a running process and each read of the session's own helper files or cost record; the
  credentials reader checks again right before each store it reads. A turn already running is left to finish. The launch itself does not refuse such a
  folder, so one gone during the build leaves the account listed but refused.
- New `src/main/providers/account-pool/live-test-shared-sign-ins.ts`: register an account `ltshared--<folder>` per
  folder through `setSharedClaudeAccountHomes` and the real account store (never copies or links anything).
- One rule file `live-test-shared-sign-in-ids.ts`, applied where the copy could change a sign-in or use it elsewhere: the
  resolver (an account this launch was not given has no folder), no seeding, never on a worker computer, no Sign in
  command, no token mint, no automatic repair.
- `provider-account-store.ts`: allow the one fixed id suffix. `ipc-main-handler.ts`: register before the usage probes.
- Runbook rows.

Acceptance checks: unit and shell tests for each refusal, the join/refuse-instead-of-replace/restart cases and unchanged sign-in folders
across start and stop; a real copy on the test Mac listing both accounts signed in, then stopped with the folders intact.

## Next round (29 December 2026, added while set aside; start after the pinned-Codex repair, af879953, lands)

Most reviews here found one more place where a start, stop or clean-up acts on whatever copy holds the port. The pinned-Codex repair gives every copy a random job id and makes each start, stop, clean-up, tunnel and local record act only on that id. This branch and that one conflict in `dev-app.js`, `dev-app.spec.ts`, `remote-run.sh`, `live-test-context.ts` and its spec.

1. **Merge main and take its job ids.** Resolve the conflicts in favour of main's identity rules. Then remove this branch's own checks by data folder, checkout or port, instead of keeping both.
2. **Finding 1 (another test's app reported ready).** Main's `cmd_devapp_start` then waits for and answers about its own job only. The sign-in launch must stop an earlier copy elsewhere, and print its receipt, only from a result carrying its own job id. Keep a test: join a building copy, replace it on that port with another data folder's ready copy, and the first launch must fail and stop nothing.
3. **Finding 2 (a running session takes another turn).** In `claude-cli-adapter.ts`, `sendInputImpl` calls the existing `recheckLiveTestSharedSignIn` before it writes a turn. Test: replace the folder after turn one; turn two is refused and nothing is written.
4. **Close the folder rule.** The folder is checked when a process starts, before each new turn is written, and before each read of its files or stored login. A turn already running is left to finish. That is the whole promise: correct the wording in this plan and the runbook if it says more, and list each place with its test in the history file.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "1. A naturally reported usage limit: in a disposable signed-in Claude session which naturally reaches a limit, inspect the notice in the rebuilt app; account switching must not replay the original request.",
  "expectedResult": "A test copy lists both accounts as signed in, shows the real limit notice on the exhausted one, switches to the other without replaying the request, and leaves the sign-in folders in place when removed."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
