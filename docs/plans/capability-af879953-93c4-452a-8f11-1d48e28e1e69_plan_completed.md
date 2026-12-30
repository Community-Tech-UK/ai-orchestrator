# Capability repair af879953-93c4-452a-8f11-1d48e28e1e69

## Status

On main: yes (this landing commit). Closed on 30 December 2026.
Active, built, awaiting independent verification and runtime probe. `dev-app.js start --codex-pin <x.y.z>` installs that one Codex into the copy's own folder, builds with it, and every Codex launch runs it (`codexCommand()`), Sign in included. Each copy has a random job id; `stop` never stops a copy by port alone, and (round 30) neither does the far script: `devapp-stop` refuses a port without a job id or queue owner (exit 4). A port's record goes only under its lock while it names the copy chosen first. Each Windows worker start has its own id; every worker mark is written, removed and (round 28) read only under the worker's lock, so the tidy and a copy's stop judge the marker as it is when they hold the lock and a missing mark stops nothing. Round 28 also took the pre-started Codex thread change back out: it changed unpinned and production chats, which this repair must not; the defect it fixed is a follow-up, and the probe uses the copy's first Codex chat ("Where to run that probe"). Linked stand-in paths are refused. A pinned Codex wins over a test-owned install. Round 29 merged `main` (new `worker-linux-space` action kept beside `--codex-pin`). Round 31: with main's updater split merged, every `npm run checks` gate passes. Open: the independent checker probe (`--mac --remote-only --codex-pin 0.177.4`; a busy test Mac is a wait). A repaired control never marks its originating check passed. Evidence: `capability-af879953-..._history.md` Rounds 10–31.

## Main fixed (30 December 2026, added while set aside)

The only check that failed after round 3 was `check:ts-max-loc`, and the cause was on main, not in this branch: main's
`src/main/cli/cli-update-service.ts` was 711 lines. Main now runs update commands from `src/main/cli/cli-update-exec.ts` and the
check passes there. Merge main (in `cli-update-service.ts` keep main's moved helper and imports, plus this branch's pinned-Codex lines); change nothing else for this failure. All other checks passed on the
Windows PC, and round 3's fixes still need the independent review.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "codex-pinned-runtime-protocol-match",
  "check": "Step 1a: new and resumed Codex chats (Fresh chat and Native resume)",
  "requiredAction": "Launch the checked-in Codex app-server protocol stamp and the same CLI version in an owned Harness copy, then exercise fresh and hibernate/wake replies.",
  "platform": "macos",
  "provider": "codex",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Identify exact CLI package and verify protocol against this checkout",
      "observedAt": 1797651420000,
      "result": "Official @openai/codex@0.177.4 exists; isolated npm execution read back codex-cli 0.177.4 and npm run verify:codex-protocol exited 0. The temporary npm cache was removed."
    },
    {
      "operation": "Review the owned runner and its live evidence",
      "observedAt": 1797651992000,
      "result": "The dev-app launch selects a provider installation, not its version. The 19 Dec exact-tree receipt records source stamp 0.177.4, copy stamp 0.178.0, running CLI 0.179.0. The adapter launches a fixed codex command and there is no copy-scoped CLI pin in this route."
    }
  ],
  "alternative": "The newer CLI's live receipt proves that combination only. The standalone exact protocol verifier proves the checked-in schema but does not exercise Harness startup or resume.",
  "expectedResult": "Both the copy's protocol stamp and the CLI read back as 0.177.4; the fresh turn replies, and wake resumes the same provider thread and replies with no unexpected fresh fallback.",
  "implementation": "Provide a copy-scoped version pin for the Codex executable and ensure protocol generation uses that same executable, with a read-back of both versions. Use an owned isolated fixture or the existing disposable local model route, without modifying a shared worker install."
}
</capability_evidence>

## Refined design (round 1)

**Reproduced from source.** The copy's build runs `prebuild:main` (`scripts/refresh-codex-protocol.js`), which regenerates the snapshot from whichever `codex` is on the build computer's PATH (that is how a copy got stamp 0.178.0 from a 0.177.4 tree). At run time every `codex` spawn (adapter, broker, `app-server --help` probe, version check, detection) goes through `buildCliPath` in `src/main/cli/cli-environment.ts`, which puts the user's install folders (nvm, `~/.npm-global/bin`, Homebrew) BEFORE the inherited PATH, so a PATH prefix alone cannot pin it. Only the disposable worker has a first-in-line folder (`AIO_ISOLATED_WORKER_CLI_DIR`).

**Control.** `dev-app.js start ... --codex-pin <major.minor.patch>` (development copy only, not `--packaged`/`--windows`; a copy started with another pin is replaced, never joined):
1. `scripts/remote-checks/codex-pin.js install` (run by the copy's job in `remote-run.sh`, before the builds): creates `<copy folder>/codex-pin` itself (refusing one that already exists; the runner empties it before each start) in the job folder that holds the script's own checkout, installs only `@openai/codex@<version>` with `--ignore-scripts` into it using a private npm cache, reads `--version` back, refuses anything but exactly `codex-cli <version>`, writes a plain launcher `bin/codex`.
2. The job puts `codex-pin/bin` first on PATH for `build:main`, so the protocol snapshot is regenerated (or confirmed) by that same executable, then runs `generate-codex-app-server-protocol.ts --check` with it and fails the start unless the copy's compiled-in stamp and the CLI both read back as the pin.
3. The pin is recorded in the job's `livetest-owner.json`. `codex-pin.js place` copies the launcher to `<data>/live-test-overrides/codex-pin/codex` only when that receipt names this data folder and pin, and every folder on the way is real (the runner empties that folder each start, so a pin never outlives its run).
4. `src/main/app/live-test-context.ts` `resolveLiveTestCodexPin()` (same safety checks as the other stand-ins: plain file, one name, owner, not writable by others, inside the overrides folder, and the SHA-256 of the issued launcher from the ownership receipt; throws otherwise) and `codexCommand()`, which every Codex launch asks: adapter, broker, app-server and its `--help` probe, sign-in status, the Sign in terminal (`provider-login-launcher.ts`), quota probe, provider doctor, detection and install scan (`src/main/cli/codex-pin-detection.ts`, one rule for both). The shared command folders are untouched, so no other command's lookup changes and a broken pin stops Codex only. Null unless the verified ownership receipt names a pin, so production and workers are unchanged. The updater refuses a pinned Codex, and `remote-run.sh` will not report a joined copy ready unless `codex-pin.js held` (the app's own built rules) accepts it (otherwise it stops it). A pinned start waits for a remote computer and never exits 75.
5. The start prints and records `codexPin: {requested, cli, protocolStamp}`; dev-app.js stops the copy if they differ.

**Rejected out of scope:** any version string that is not `\d+.\d+.\d+`; a folder not named `codex-pin` inside the job folder that holds the installer's own checkout, or one not started with that pin; installing into or deleting a `codex-pin` the installer did not create in that run; a data folder without the live-test marker; Windows desktop and signed-package copies; touching the worker's or Mac's own Codex install, auth or home.

**Acceptance checks.** Unit: version/path validation, install refusal on wrong read-back, launcher text, place refusal without marker, live-test resolution (absent, safe, symlink, hard link, group-writable, outside folder, no context), every Codex launch runs the pin while the command folders stay unchanged, dev-app parse/receipt/join/replace, remote-run argument checks. Runtime probe on the test Mac: start with `--codex-pin 0.177.4`, receipt shows `cli` and `protocolStamp` both 0.177.4, a fresh chat replies, hibernate/wake resumes the same thread, `ps` shows the app-server running from `codex-pin`.

**Where to run that probe (checked 29 December 2026).** The test Mac's Codex is signed in to James's personal account, which test copies may use; the Windows PC's Linux copy has no Codex sign-in. So start it with `--mac --remote-only --codex-pin 0.177.4`: that waits for the test Mac however busy it is and never moves to the PC. A busy test Mac is not a missing setup. Do not copy a login or sign one in. Do the fresh reply and the hibernate/wake on the copy's first Codex chat: a later chat can take over a pre-started Codex process, whose thread Codex does not save in any build (production included), so it starts a new thread on wake. That is a separate defect, not part of this repair.

## What this repair covers (30 December 2026, for the worker and the reviewer)

This repair pins the Codex version of a test copy. What must hold: a copy started with `--codex-pin` installs, builds with and runs
exactly that Codex, says so in its receipt, leaves every other Codex install, sign-in and home alone, and changes nothing for
production or for a copy started without a pin; `stop` stops only the copy it chose and removes only that copy's record.

**Two copies sharing one port number (fixed in round 27).** A test copy here and one on another computer can each start a worker on the PC on
the same port number. Each worker start's id is recorded with every mark of that worker, all marks change only under the worker's lock,
and a copy's stop or the tidy stops only the start its own mark names. What remains is a known limit: a copy's stop that finds a worker
start holding the lock says it could not stop the worker and to run `worker-stop`.

**Next:** hand over. The reviewer runs the probe first ("Where to run that probe"): the launch waits for the test Mac, so let it wait rather than cancel it.

The section below was carried out in rounds 21 to 23 and is kept for reference only.

## Next round (29 December 2026, added while set aside)

The last ten or so reviews each found one more place where an older start or stop acts on a newer copy's record. Fix the class once, not the reported line. Line numbers are for `scripts/remote-checks/dev-app.js` at the branch's last checkpoint.

**1. One way to remove a port's record.** Replace every direct removal of `stateFile(env, port)` and of tunnel logs with one helper that, inside `underRecordLock`, removes the record only if it still names a copy the caller selected before its remote call (by job id, or by owner for a queue copy), and removes only that copy's own tunnel log, never the whole port's. The complete list of places to move over:
- 959-962 and 1027 (queue copy, by owner)
- 1092-1093 (`forget`, by job)
- 1387 (`stop` when no computer has a copy: only the record read at the start of this stop)
- 1391-1398 (`stop`: the reported finding)
- 739 (`removeTunnelLogs`, which clears every holder's log on the port)

**2. `stop` acts on one selected copy.** Read the record and the live copy's job id (`look.copy.job`, already returned by `devapp-load`) before anything is stopped. Pass that id to `devapp-stop <port> <job>`; the far script already refuses another job's copy. If the far script says it left a newer copy alone, keep the newer record, say so, and return non-zero. A stale record naming neither copy may go only if it is unchanged since the stop began. Nothing is stopped by port alone (verifier round 1, 29 Dec): `devapp-load` gives the job id of whatever folder is on the port, live or not, giving a copy made before ids existed one as it looks, and a stop with no steady id stops nothing and fails. The linked Windows worker (`stopLinkedWorker`) is not stopped for a replacement copy, nor while whether its copy still runs is unknown (a computer that could not be asked).

**3. Linked pin folder.** In `resolveStandIn` (`src/main/app/live-test-context.ts`) the real path must equal the expected path inside the real overrides folder, so a linked folder is refused wherever it points, as `codex-pin.js` already does when it places the launcher.

**Tests.** For `stop`: a replacement saves its record during the remote call and both its record and its tunnel log survive; the far script refuses a changed job; the "no copy" path keeps a record written meanwhile; a copy made before job ids still stops, by the id its look gives it. For the link: a sibling folder inside the overrides folder is refused. Add one test that fails if `dev-app.js` removes a state file anywhere except in the shared helper, so this class cannot come back one line at a time.

**Not part of this repair:** `extend`, `reopen`, `shell`, the coordinator and worker commands act on whatever copy is live on the port and delete no copy's record; leave them alone.

**Probe.** The last checker's launch waited for the test Mac and never started, because that Mac was full. That is a wait, not a missing setup: use `--mac --remote-only --codex-pin 0.177.4` and let it wait.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Step 1a: new and resumed Codex chats (Fresh chat and Native resume)",
  "expectedResult": "Both the copy's protocol stamp and the CLI read back as 0.177.4; the fresh turn replies, and wake resumes the same provider thread and replies with no unexpected fresh fallback."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-af879953-93c4-452a-8f11-1d48e28e1e69_plan_history_81807732f79a77f3bf7000a4038cfa7f4d1286da0f4de669dde2acca802a9d44_completed.md`.
