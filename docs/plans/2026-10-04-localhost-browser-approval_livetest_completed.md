# Localhost browser approval live check

Status: every check passed (2026-12-13), ready to close. Steps 4 and 6, earlier recorded as not testable, were run on a rebuilt copy of the app and passed, so the 2026-12-09 waiver is no longer relied on. One defect found on the way, outside this behaviour, is filed as LT-1323 (the permission banner hides Deny at the smallest window size). No question for James remains. Earlier status is in the dated sections; defect numbers are corrected in the 2026-11-10 section (dev-server blank page is LT-720, database-lock start is LT-1027).

Plan: [localhost browser approval](2026-10-04-localhost-browser-approval_plan_completed.md).

Remediation flow: read [live-test campaign runbook](livetest-campaign-runbook.md) before executing. A reproduced defect belongs in [live-test remediation register](livetest-remediation-register.md) and the matching implementation-status section of [live-test failure remediation plan](2026-07-19-livetest-failure-remediation-followup_plan.md). Keep evidence here; rename this file `_livetest_completed.md` only after every listed check passes.

## Deferred check: rebuilt app startup and visible approval banner

Where it stands: all six steps have passed. Two browser routes were used: a tab on the paired Windows computer through the installed app (steps 2, 3 and 5), and the rebuilt app's own managed browser on the test Mac (steps 1 and 3 to 6). Both routes use the same automatic-approval function.

1. Build/run the changed checkout through the normal local application workflow. No automation/autonomous-mode opt-in is needed for local pages.

> Passed (2026-12-13): rebuilt from `58044b9ff` on the test Mac; a session with automation off (`yoloMode: false`) had its local grant approved.

2. Use `browser.health`, then `browser.preflight_target` with `computer: "windows-pc"` and an HTTP(S) localhost development URL. If no Windows localhost fixture exists, serve a throwaway page on that worker; do not treat a coordinator-local server as Windows localhost.

> Passed (2026-12-11): Windows loopback fixture preflight and open, three runs.

3. Use `browser.find_or_open` with the same explicit computer. Request a session grant for the exact local scheme, host, and port, with classes `input`, `submit`, and `destructive`, `allowExternalNavigation: false`, and `autonomous: true`.

> Passed (2026-12-13): installed app on `windows-pc`, `auto_approved_localhost`, three runs (2026-10-27 and 2026-11-10); rebuilt app, same proposal on its managed browser, `allowed/succeeded`, stored reason `auto_approved_localhost`.

4. Expected: tool result `decision: allowed`, `outcome: succeeded`; no approval request or hostname confirmation appears in the app's approval banner. `browser.list_approval_requests` with `status: pending` must exclude this request.

> Passed (2026-12-13): rebuilt app. The result was `allowed/succeeded`, the pending list stayed empty, and the banner never appeared while it was being watched. An external request in the same run did raise it. The pending list was read through the app's own call, because sessions are not offered `browser.list_approval_requests`. The banner was not watched on the `windows-pc` route, which rests on the installed app's records.

5. Perform a harmless save on the throwaway page. Expected: the page records the save and no approval banner appears. Repeat the grant request; expected: it succeeds without adding another grant request.

> Passed (2026-12-13): rebuilt app. The fixture received the save, no banner appeared, and the repeat returned `existing_grant_covers_request` with one approval record. The installed app on `windows-pc` also passed the save and repeat three times.

6. Compare an external fixture page with automation mode off. Expected: ordinary grant requests still return `requires_user`. Do not submit external forms or enter credentials for this check.

> Passed (2026-12-13): the same automation-off session asked for the same grant on `https://example.com/` and got `requires_user`; the banner showed it, and it was then denied. No form was touched.

Evidence: see the dated sections below; the 2026-12-13 section is the latest.

## Evidence run — 2026-10-04 (orchestrating session)

**Not runnable yet.** The change is still uncommitted in the working tree
(`src/main/browser-gateway/browser-auto-approve.ts`, last modified 21:32 BST) and the installed app
was built at 19:06. A search of `/Applications/Harness.app/Contents/Resources/app.asar` finds no
`auto_approved_localhost`, `withLocalBrowserAutoApproval` or `isLocalBrowserApproval`. The running
app therefore cannot exhibit the behaviour; this check waits for a rebuild that includes the change
and a restart by James.

## Evidence run — 2026-10-27 (resumed Plan Queue worker)

**Result: 2 of 6 steps passed; 4 partial/open. No completed rename.** This is evidence collection,
not an implementation-completion claim. The October 4 installed-binary observation above is historical:
the current packaged gateway demonstrably emits `auto_approved_localhost`. No packaged app was restarted.

### Checkout and runtime

- Started from clean queue checkout `7e5222cfe` on the supplied branch. `git log main..HEAD`
  and `git diff --stat main...HEAD` were empty against the current local base. The existing
  completed plan was read; its original localhost implementation is already in this checkout.
- Built main successfully, then served this worktree's renderer on port 4567 and launched its
  Electron with `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-f7a36a87` and
  `--remote-debugging-port=9661`. Explicit `--js-flags=--max-old-space-size=8192` avoided the
  bootstrap's detached relaunch. The session's nested sandbox refused Chromium sandbox startup,
  so the disposable app required `--no-sandbox --disable-gpu`; no source or installed app changed.
- Default `npm run start:renderer -- --port 4567` built but left `<app-root></app-root>` empty.
  CDP recorded the partially compiled `_PlatformLocation` JIT/compiler error. Restarting only
  this server with `--prebundle=false` rendered Angular successfully, without source changes.
  This development-startup defect is recorded as LT-710; it is not a localhost-policy failure.
- Focus emulation was enabled before every DOM read. This Chromium does not implement
  `Emulation.setPageVisibilityOverride` (`-32601`); independently checked
  `document.hidden === false`, `visibilityState === 'visible'`, a fired animation frame,
  and rendered Angular root. Empty-DOM results were therefore not inferred from hidden-window state.

### Per-step results

1. **PASS, with recorded environment workarounds.** The worktree main build exited 0 and the
   isolated dev app reached its live renderer and Browser Gateway IPC. No automation opt-in
   was applied to it. This establishes startup, not an automation-off localhost grant.
2. **PASS for the real Windows fixture and connected packaged gateway.** `browser.health`
   reported `windows-pc` ready/fresh, commands deliverable, extension registration OK.
   `browser.preflight_target` was explicitly scoped to that computer. A remote fixture-only
   helper served `http://127.0.0.1:18761/` on Windows loopback, not the coordinator.
   `browser.find_or_open` returned an extension-driven target on `windows-pc` titled
   `AIO localhost approval fixture f7a36a87`. The rebuilt isolated app is a distinct coordinator:
   its health reports zero remote extensions and its node list is empty.
3. **PARTIAL.** Through the packaged gateway, requested exactly `http`, `127.0.0.1`, port
   `18761`, no subdomains, `mode: session`, classes `input`, `submit`, `destructive`,
   `allowExternalNavigation: false`, `autonomous: true`. Result: `allowed/succeeded`;
   stored grant reason was `auto_approved_localhost`, scoped to the Windows node.
   Sending the same real target and proposal through rebuilt-app IPC returned
   `denied/not_run`, reason `profile_target_or_url_not_found`. This is the missing worker
   connection, not a reproduced localhost-approval refusal. That same-app part remains open.
4. **PARTIAL.** A read-only query of packaged `rlm.db`, restricted to this session and the two
   fixture origins, found exactly one localhost grant request, status `approved`, and zero
   pending requests. The public browser tool catalog does not expose
   `browser.list_approval_requests` (describe and execute both returned `Unknown browser tool`).
   The isolated app's own pending-list IPC returned an empty list and its banner host had
   empty text, but it did not handle the real browser request. That observation cannot prove
   the required absence of a visible banner/hostname confirmation on the handling coordinator.
5. **PARTIAL.** Entered `Live check 27 October 2026` into the Windows fixture's Note textbox,
   clicked the observed `Save note` button, and read back
   `Saved: Live check 27 October 2026`. Type and click returned `allowed/succeeded`.
   Repeating the exact grant returned `allowed/succeeded` with
   `existing_grant_covers_request`. The read-only database receipt still has exactly one
   localhost request. Save/reuse passed on the packaged gateway; rebuilt-app banner absence
   during that save remains unverified for the reason in step 4.
6. **OPEN, invalid negative-control environment identified.** Opened only `https://example.com/`
   on Windows and requested the analogous session grant; performed no external form input,
   submit, login, credential entry or other external mutation. It returned `allowed/succeeded`,
   and the grant reason was `auto_approved_by_yolo_mode`. The current task's automation setting
   is on, so this is the existing fallback, not evidence for the required automation-off refusal
   and not a localhost-policy defect. Runtime wiring explicitly reads the originating instance's
   `yoloMode` in `src/main/app/late-runtime-initialization-steps.ts:573`. An automation-off
   same-coordinator control remains required; no current task/session permission was changed.

### Remaining work and ownership

Connect an isolated Windows Browser Gateway worker/channel to the rebuilt coordinator, then run
steps 3–6 in that same app with a disposable session whose automation is off. Observe its actual
approval banner and pending list around the localhost grant, save and repeat; require an external
request to return `requires_user` and deny/cancel that control request afterwards. Do not copy
the packaged app's tab inventory into the dev app or substitute a mocked relay.

This is a **technical environment prerequisite**, not a request for James to supply a fact,
credential or approval. The existing worker belongs to the packaged coordinator; this run did
not repoint/restart it or alter its native-messaging registration. The visible-banner and
automation-off requirements stay open. No credential lookup or login was needed.

### Verification and durable evidence

- Main build, `npx tsc --noEmit`, `npm run typecheck:spec`, and the focused localhost/auto-approval
  suites passed in this worktree (33 tests). These are support evidence, not substitutes for
  the missing live assertions. No production code or test changed; full-suite/lint/renderer
  production-build gates were not rerun for documentation-only evidence collection.
- [Browser command receipts](evidence/localhost-approval-2026-10-27/browser-receipts.json),
  [runtime and database receipts](evidence/localhost-approval-2026-10-27/runtime-receipts.json),
  [shell command receipts](evidence/localhost-approval-2026-10-27/commands.json),
  [evidence seal](evidence/localhost-approval-2026-10-27/seal.json).
  Before coordinator landing, those files are in the queue worktree under
  `/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-10-04-localhost-browser-a-a36a87/docs/plans/evidence/localhost-approval-2026-10-27/`;
  the relative links resolve in the root checkout after landing.
- Cleanup is recorded in those receipts. Both fixture grants were explicitly revoked; both
  test tabs were closed. The remote helper reported shutdown of its owned HTTP server, PID
  disappearance, no listener on 18761, and deletion of its fixture folder. Its two agent
  instances were terminated. The local app exited after SIGTERM with all shutdown phases
  complete; its PID and both local ports were checked absent. Generated main output, Angular
  cache, disposable profile and scratch scripts/results were removed after sealing the evidence;
  pre-existing dependencies were retained. The cleanup-grant receipt records both session
  grants revoked and the tab-close grants consumed, with no active unconsumed task grant.
  No automation, branch, worktree or commit was created.
- The runbook's backlog-update direction conflicts with `livetest-backlog.md`'s current header,
  which explicitly makes it historical and forbids current updates. Current status is recorded
  here; that historical aggregate was preserved. Likewise the closed July remediation plan
  was preserved; LT-710 status belongs in the active remediation follow-up.


## Evidence run — 2026-10-27 verification retry

**Result: still 2 of 6 strict same-coordinator steps complete. Every open check was revisited; no completed rename.** The installed coordinator was used for the real Windows grant/save/repeat, rather than assuming that a second paired worker was the only route. Its grant again records `auto_approved_localhost`. Neither the installed app nor its Windows worker was restarted or repointed.

1. **PASS with startup limitation.** Main build, focused localhost/auto-approval suites and both typechecks all exited 0 again. Ran this worktree's renderer with `--prebundle=false` and the isolated Electron with the required profile `/tmp/aio-lt-queue-f7a36a87` and debugging port 9661. The cold Electron launch rejected Work controls at the RLM WAL pragma with `database is locked`, leaving zero CDP page targets. A clean same-profile restart rendered the setup route. Focus emulation preceded DOM assertions: visible, hidden=false, fired animation frame and populated app root. The cold-start failure is recorded separately as LT-711; its underlying contention cause is unproven.
2. **PASS.** Health showed `windows-pc` fresh/ready and commands deliverable. A disposable Windows-only HTTP server bound `127.0.0.1:18762`; explicit-computer preflight and find/open reached the fixture with its exact round-two title. A first readiness probe to 127.0.0.1:4567 refused while localhost:4567 returned HTTP 200; correcting the readiness hostname succeeded. This was a probe mismatch, not an Angular outage.
3. **PARTIAL under the strict rebuilt-app requirement; installed-app part PASS.** The exact localhost session proposal (http, 127.0.0.1, port 18762, no subdomains, input/submit/destructive, no external navigation, autonomous=true) returned `allowed/succeeded` on the installed coordinator. Read-only task-scoped database query confirmed `auto_approved_localhost`, one approved request and no pending request. The real rebuilt IPC was also retried with the same target: `denied/not_run profile_target_or_url_not_found`, with zero remote extensions. Its absence of a channel remains an actual technical prerequisite; no fabricated target inventory or relay was used.
4. **PARTIAL.** Real installed-coordinator database checks before save and after repeat both showed one approved localhost request and zero pending. `browser.list_approval_requests` remains absent from the public tool catalog; describing it returned `Unknown browser tool`. The installed profile's old `DevToolsActivePort` file did not correspond to a listening endpoint; no packaged restart or debug injection was attempted. The isolated coordinator's pending-list IPC is empty but did not handle the browser request, so neither that nor source inspection proves the installed banner was absent.
5. **PARTIAL.** Entered `Round two 27 October 2026`, clicked the observed Save note button and read back `Saved: Round two 27 October 2026` on Windows. Repeat exact grant returned `allowed/succeeded existing_grant_covers_request`. Database request count remained one, pending zero. Banner absence during save is still unobserved on the actual handling coordinator. The test tab was closed and its session grant revoked afterward.
6. **OPEN, real automation-off attempts made.** Created two one-shot test automations disabled, set `yoloMode:false` before their only fire, and left this queue session's settings unchanged. Claude stopped at browser tool discovery with `Automation requires unattended user input`; standard Codex independently stopped at browser tool discovery with `Automation requires unattended permission approval`. Neither reached the external `browser.request_grant`, and neither created a Browser Gateway approval request or external grant. These are real tool-permission stops, not the required external `requires_user` result. No permission was approved or bypassed. Both test schedules were deleted; the run snapshots, task-only outputs and dated log slice are preserved.

### Verification-feedback disposition

- **Finding 1 remains unresolved:** steps 3–6 retain the precise missing assertions above. Do not close this document or infer a PASS from the database/source/support tests.
- **Finding 2 addressed:** the installed app was retried directly, including two actual automation-off control sessions. The October 4 installed-binary limitation is historical, not a current restart requirement.
- **Finding 3 corrected without violating queue ownership:** register/follow-up links now target a branch-resident evidence report. This owning document remains solely at the required root-checkout path. `prepareClosedDocuments` in `src/main/plan-queue/plan-queue-doc-close.ts` reads the root document for coordinator landing; copying it to the worker branch would violate the explicit worker instruction. The seal records the root digest separately from branch evidence. Relative evidence links below resolve after landing; before that, use the exact worktree evidence directory.
- **Finding 4 fixed:** the LT-710 index row follows the last existing index entry, LT-707, in this branch; LT-708/LT-709 are independent root-checkout entries and were not copied. New LT-711 follows LT-710. Numeric order was checked.

### Exact remaining action

For the strict same-app steps 3–6: connect a distinct Windows test channel to the rebuilt isolated coordinator without disrupting the existing paired worker, then run the real local grant/save/repeat and external control while observing that coordinator's actual banner and pending list. This is still technical setup, not a request for James to choose an implementation approach.

For an installed-app continuation, authorize browser tool discovery/use for an automation-off disposable test session, keeping automation OFF; then the helper can request the external control grant and must observe `requires_user`, never approve it. Two providers reached this exact permission boundary. An authorized route must also observe the actual installed approval banner around local grant/save/repeat. No local Mac browser or desktop permission has been inferred; the Harness desktop target is hard-denied to computer-use tools. These observations cannot be replaced by an empty pending list from another coordinator.

The failed local test sessions are `c4vc1ps93` (Claude) and `xwbo2o25r` (Codex). Their schedules are deleted, with no in-flight runs detached. The packaged app offers no agent-reachable termination route for these local automation sessions; their CLI permission prompts may still need dismissal/closure in the app. This is an actual app-control boundary, not a credential lookup or a routine technical choice. No secret, login or physical-device step was required.

### As-built evidence and cleanup

Branch-resident report: [retry report](evidence/localhost-approval-2026-10-27-round2/report.md). Evidence directory before landing: `/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-10-04-localhost-browser-a-a36a87/docs/plans/evidence/localhost-approval-2026-10-27-round2/`.

- [Browser receipts](evidence/localhost-approval-2026-10-27-round2/browser-receipts.json), [database before save](evidence/localhost-approval-2026-10-27-round2/database-before-save.json), [database after repeat](evidence/localhost-approval-2026-10-27-round2/database-after-repeat.json).
- [Real rebuilt-app observation](evidence/localhost-approval-2026-10-27-round2/dev-observation.json), [rebuilt grant attempt](evidence/localhost-approval-2026-10-27-round2/dev-grant.json), [automation-off attempts](evidence/localhost-approval-2026-10-27-round2/automation-off-attempts.json).
- [Command receipts](evidence/localhost-approval-2026-10-27-round2/commands.json), [browser cleanup](evidence/localhost-approval-2026-10-27-round2/browser-cleanup.json), [database cleanup](evidence/localhost-approval-2026-10-27-round2/database-cleanup.json), [runtime cleanup](evidence/localhost-approval-2026-10-27-round2/cleanup.json), [evidence seal](evidence/localhost-approval-2026-10-27-round2/seal.json).

No production code or tests changed. Full suite, lint and production renderer build were not rerun for these documentation/evidence changes; the focused suites, main build and both typechecks passed freshly. The coordinator owns independent verification. Existing dependencies were retained; the runtime, compiled output, Angular caches and owned scratch fixture were removed after writing the report/receipts and sealing the evidence. The Windows fixture helper reported HTTP 200 shutdown, its PID and listener absent, and only its exact fixture folder deleted. Remote helper was terminated; the earlier fixture-start helper had already been automatically archived/terminated. No commit, branch, worktree or completed rename was created. Historical backlog and completed July remediation documents were preserved.

> Plan Queue parked work: `queue/2026-10-04-localhost-browser-a-a36a87` — 3 commit(s), reason: verifier-unreliable.

## Evidence run — 2026-11-10 (Plan Queue worker, third attempt)

**Result: still 2 of 6 strict same-coordinator steps complete; steps 3 to 5 pass on the installed gateway but not yet on the rebuilt app; step 6 is open. No completed rename.** Receipts: [receipts](evidence/localhost-approval-2026-11-10/receipts.json), [seal](evidence/localhost-approval-2026-11-10/seal.txt). The folder `docs/plans/evidence/` is gitignored (`.gitignore:105`), so these files are not committed; they are kept in the root checkout at `/Users/suas/work/orchestrat0r/ai-orchestrator/docs/plans/evidence/localhost-approval-2026-11-10/` (the worktree copy goes when the item ends). That is also why the two October evidence folders linked above no longer exist anywhere: their links are dead and the findings above are the only record of them. No production code or test changed. The seal is a SHA-256 of the receipts file only.

1. **PASS.** `npm run build:main` exit 0. This worktree's renderer served on 4567 and the isolated Electron launched with `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-8f94bb2a`, `--remote-debugging-port=9686`, `--no-sandbox --disable-gpu`. The first pass used `ng serve --prebundle=false`; a second pass (verifier round 1) used the plain default `ng serve --port 4567` with a fresh profile and also rendered the setup route first go (app root populated, 12,646 characters, hidden=false after focus emulation). So the blank-page prebundle defect and the cold-start `database is locked` error from 2026-10-27 did not reproduce in this tree. Focus emulation set before any DOM read: `document.hidden=false`, visible, app root populated.
2. **PASS.** `browser.health` showed `windows-pc` and `ct-test-mac` both fresh with commands deliverable. A fixture page was served on the Windows PC's loopback only (`http://127.0.0.1:18763/`, title "AIO localhost approval fixture 94bb2a"). Preflight with `computer: "windows-pc"` found no existing tab (expected), and `find_or_open` opened it on that computer. A `ct-test-mac` fixture was not possible: no agent provider is signed in on that Mac (Claude account and Copilot both refused), and `exec_on_node` cannot start a server.
3. **PARTIAL: PASS on the installed coordinator, open on the rebuilt app.** Exact proposal (http, 127.0.0.1, port 18763, no subdomains, `session`, input/submit/destructive, no external navigation, autonomous) returned `allowed/succeeded`. Installed gateway audit log entry `b5b24387…`: "Auto-approved Browser Gateway grant request for existing Chrome tab". Database grant reason `auto_approved_localhost`. The same target and proposal sent to the rebuilt app returned `denied/not_run profile_target_or_url_not_found`; its target list is empty. It has no browser channel.
4. **PARTIAL.** On the installed coordinator (the one that handled the request): audit log holds no approval-request entry for the grant, only the auto-approved one; the database holds exactly one request for this origin, created and decided in the same second (07:37:24 UTC), status `approved`; pending requests in total: 0. The rebuilt app's pending list is empty before and after, and its banner element exists with empty text, but it did not handle the request. `browser.list_approval_requests` is still not in the public tool catalogue. The installed app's own window cannot be inspected (no debug port; the Harness window is a hard-denied desktop target). So the banner's absence is shown by records, not by seeing the window.
5. **PARTIAL.** Typed into `#note`, clicked Save note (both `allowed/succeeded` under the grant), read back "Saved: Round three 10 November 2026". Repeat of the identical grant: `allowed/succeeded`, `existing_grant_covers_request`; still one request row. Banner absence during the save is again shown by records only.
6. **OPEN.** Not repeated: this session runs with automation on, so an external grant would again fall back to `auto_approved_by_yolo_mode` (see the 2026-10-27 entry) and prove nothing. No external page was opened and no external form was touched. The earlier automation-off attempts stopped at CLI tool-discovery permission before reaching the gateway; nothing new has changed that route.

### Correction to the 2026-10-27 defect numbers (verifier rounds 1 and 2)

The two October sections above give the wrong register numbers; the dated text is left as written. Corrected twice (verifier rounds 1 and 2); this is the current, checked version.

- **Blank page under the default dev server** (`_PlatformLocation` / JIT-compiler error, worked around with `--prebundle=false`): **LT-720**, not LT-710. The register in this tree had no LT-720 row, although three live-test documents and the [campaign defects runtime follow-up plan](2026-10-27-campaign-defects-runtime-followup_plan.md) use that number. It is now filed there: index row and `## LT-720` detail in `docs/plans/livetest-remediation-register.md` (worktree edit, so it travels with this branch's commit). It keeps the number the other documents already use rather than taking a fresh one. Current state, read 2026-11-10: `package.json` still has a Vite override, now `~8.3.3` (it was an incompatible Vite 7 pin), and `node_modules/vite` is 8.3.5. My first correction wrongly said there is no Vite override. The rendered first-paint check under the default dev command is section 6 of the follow-up live test and was not run by this item, so the register row stays open.
- **Cold-start `database is locked` at the RLM journal-mode pragma**: **LT-1027** in the current register, not LT-1014 and not LT-711. LT-1014 is the unrelated inline-compaction idle defect, and LT-711 is an unrelated Cursor report. The branch's own copy of the register still carries this defect under the older number LT-1014, which collides with the compaction row. The root checkout's uncommitted register already renumbers it to LT-1027 ("Renumbered again to LT-1027 on 2026-11-09"), so LT-1027 is the number to use. I did not touch that file.
- LT-710 itself is the fresh-profile migration race. The database-lock failure did not reproduce on 2026-11-10; no new defect row is needed for it.

### Why the rebuilt app still has no channel (checked this run, not assumed)

The two paired computers belong to the installed coordinator. A second worker on either computer would have to share the one Chrome extension, whose native-messaging host is registered once per user (`worker-extension-relay` uses a single socket/pipe and `extension-relay-native-registration.ts` repairs the registration back to the owning worker). Pointing it at the isolated app would cut the installed app's own browser channel, which this run's own tools depend on. A separate Chrome profile with its own copy of the extension could avoid that in principle, but current branded Chrome no longer loads an extension from a command-line flag, so it needs hand installation in a visible Chrome window. I did not attempt it.

### Exact remaining action

1. For steps 3 to 5 on the rebuilt app: a second, separate browser channel for the isolated app (its own Chrome profile with the extension installed by hand, its own worker, a non-default coordinator port reachable from that machine), then repeat the grant, save and repeat while reading that app's banner and pending list. This is a setup job needing physical or remote-desktop access to a browser computer's screen, not a choice for James.
2. For step 6: an automation-off session that is allowed to call the browser tools without a person answering the CLI's tool permission prompt, requesting an external grant and observing `requires_user` (then denying it). Neither the Claude nor the Codex automation route has been able to get that far.

### Cleanup

Tab closed, grant `27f82c2b…` revoked. Windows fixture server (PID 44996, `pythonw`) stopped, no listener on 18763, only its folder deleted (helper report). Three helper agents terminated. Isolated app and renderer server stopped (PIDs checked absent, ports 9686 and 4567 not listening). Focused suites (7 and 26 tests), `npm run typecheck` and `npm run typecheck:spec` passed. Full suite, lint and renderer production build were not run: nothing in the code changed. No automation, branch, worktree or commit was created.

## Evidence run — 2026-12-09 (Plan Queue worker, decision close-out)

**Result: no new live run. James's recorded decision closes the two checks that could not be run. Steps 1 to 3 and 5 stand on the installed-app evidence; the banner view (step 4) and the automation-off external control (step 6) are recorded as not testable. No completed rename by this worker.**

### The decision (data supplied with this job)

The question put to James: three runs show the approval working on the installed app (2 of 6 steps), but the banner and the automation-off check have never been seen, and they need a second browser setup on a browser computer's screen; build the second setup, or accept the installed-app evidence and record the rest as not testable? His answer: **accept the installed-app evidence and record the banner and automation-off steps as not testable.**

### Per-check disposition

1. **Rebuilt app startup: PASS** (2026-10-27 and 2026-11-10 runs; the plain dev server and isolated profile started and rendered on 2026-11-10).
2. **Windows localhost fixture and preflight: PASS** (three runs; fixture served on the Windows PC's loopback only).
3. **Localhost session grant: PASS on the installed gateway** (three runs). Result `allowed/succeeded`; stored reason `auto_approved_localhost`; the gateway audit log records "Auto-approved Browser Gateway grant request for existing Chrome tab". The rebuilt isolated app never had a browser channel, so the same-app form of this step was never run; it is not pursued, by decision.
4. **No approval request or banner for the localhost grant: ACCEPTED ON RECORDS, VISIBLE BANNER NOT TESTABLE.** On the installed coordinator the database held exactly one request for the origin, created and decided in the same second, status `approved`, with zero pending requests and no approval-request entry in the audit log (2026-11-10). The banner itself was never seen because the installed app's window has no debug port and is a hard-denied desktop target, and the rebuilt app has no browser channel. `browser.list_approval_requests` is not in the public browser tool catalogue.
5. **Harmless save and repeated grant: PASS on the installed gateway** (three runs). The page recorded the save; the repeat returned `allowed/succeeded` with `existing_grant_covers_request` and added no second request row.
6. **External page with automation off still returns `requires_user`: NOT TESTABLE, by decision.** Every session this worker can use runs with automation on, where an external grant falls back to `auto_approved_by_yolo_mode` and proves nothing; the two automation-off automation attempts (Claude, Codex) stopped at the CLI's own tool-permission prompt before reaching the gateway. The `requires_user` path is covered only by the unit suites below, not by a live observation.

### Fresh support evidence this run

The browser-auto-approve source changed after the last live run (`234b7e405`, 15 November: a two-line addition that also leaves device-login requests for a person). Re-ran on this worktree at 2026-12-09:

- `npm run test:quiet -- src/main/browser-gateway/browser-localhost-approval.spec.ts src/main/browser-gateway/browser-auto-approve.spec.ts`: 2 files, 34 tests passed.
- `npm run typecheck`: exit 0. `npm run typecheck:spec`: exit 0.

These are support evidence, not live assertions. No dev app, browser, Windows fixture, grant, automation or approval was created this run, so there was nothing to clean up. No production code or test changed. Full suite, lint and renderer production build were not run: nothing in the code changed.

### What this does not prove

The visible approval banner was never observed absent, and the live automation-off refusal of an external grant was never observed. If either is wanted later, it needs a second, separate browser channel for a coordinator (its own Chrome profile with the extension installed by hand, on a browser computer's screen) and an automation-off session allowed to call browser tools unattended. James declined to build that on 2026-12-09.

## Evidence run — 2026-12-11 (Plan Queue worker, confirmation of the close-out)

**Result: no new live run was needed or made. Steps 1 to 3 and 5 are marked passed on the earlier installed-app evidence; steps 4 and 6 are marked not testable, as James decided on 2026-12-09. No completed rename by this worker.**

- Read the whole document, the campaign runbook and the register. No check carries a `Needs you` line or an open `Failed` line. The only unfinished parts are the two James declined to build a second browser setup for (the visible banner, and the automation-off external control). Re-opening them would repeat a decision already made, so the dev app was not started and no browser, grant, fixture or automation was created. Nothing needed cleaning up.
- Defect numbers were re-read in the register: LT-720 (dev-server blank page, row still open pending a first-paint recheck in the campaign-defects follow-up plan) and LT-1027 (first-profile `database is locked`, OPEN). Neither is a localhost-approval failure and neither was reproduced by this document's checks; no new defect was filed.
- Support evidence (not a live assertion): `npm run test:quiet -- src/main/browser-gateway/browser-localhost-approval.spec.ts src/main/browser-gateway/browser-auto-approve.spec.ts` ran on the Windows PC: 2 files, 34 tests passed, at 2026-12-11. The runner's summary line was the exit signal; the exit code itself was lost to a pipe in the shell. No production code or test changed.
- Still not proven live: the approval banner's absence, and the automation-off refusal of an external grant (`requires_user`).

## Evidence run — 2026-12-12 (Plan Queue worker, close-out)

**Result: no live run was needed or made. The records behind steps 1, 2, 3 and 5 were re-read and agree with them. Steps 4 and 6 are waived, not passed. The two "Needs you (2026-12-11)" lines the queue had added were removed because they asked again for what James declined on 2026-12-09.** No dev app, browser, fixture, grant or automation was created, so there was nothing to clean up. No completed rename by this worker.

- Decision: the answer on Plan Queue job `7bdb893b` was read back from the queue database (read only) and matches the quote above. This job was started with the instruction to close on that decision.
- Saved receipts: the SHA-256 of `evidence/localhost-approval-2026-11-10/receipts.json` still matches its `seal.txt` (`127508cc573a3dff…`).
- Installed app database (`harness/rlm/rlm.db`, read only, fixture origins `127.0.0.1:18761` to `18763`): no pending approval request. One approved request each for ports 18762 (2026-10-27) and 18763 (2026-11-10). The audit log holds three auto-approved grant entries and three "already satisfied by an existing grant" entries. No unrevoked, unexpired grant remains.
- One difference from the 2026-10-27 text, which counted one request for port 18761: the database has two. The second (07:59:59 UTC, after that run's count) was also approved by `auto_approved_localhost` as a single-action grant, which expired at 08:29:59 UTC the same day. It does not change any result.
- Support evidence (not a live assertion), at commit `58044b9ff`: `npm run test:quiet -- src/main/browser-gateway/browser-localhost-approval.spec.ts src/main/browser-gateway/browser-auto-approve.spec.ts` ran on the Windows PC, exit 0, 2 files and 34 tests passed.
- Still not proven live: that the approval banner stays absent, and that an external grant with automation off returns `requires_user`.

## Evidence run — 2026-12-13 (Plan Queue worker, after verification round 1)

**Result: all six steps pass. The verifier was right that a document with two waived steps does not meet "every check passed", and those two steps turned out to be testable without the second browser setup James was asked about.** The earlier rounds only tried the Chrome-extension route. The app's own managed browser takes the same automatic-approval call (`browser-grant-request-operations.ts`, both the managed-profile and the shared-tab paths), needs nothing installed by hand, and runs in an ordinary disposable copy.

- Copy: `dev-app.js start --port 9850 --data /tmp/aio-lt-queue-e3f5e69a --remote-only --mac`, built from this worktree on `ct-test-mac` (tree `9df823469d76`, commit `58044b9ff`). A first start without `--mac` went to the Windows PC, whose Linux space has no Chrome and no AI tool, so it was stopped unused.
- Driver: a script on the copy's computer made one Claude session with `yoloMode: false` and spoke the Browser Gateway socket as that session (health, create and open two managed profiles, request grant, type, click, snapshot). Focus emulation was set before any DOM read (`document.hidden` false). A watcher recorded every appearance of the approval banner.
- Local page (`http://127.0.0.1:18764/`, fixture served on the test Mac's loopback): grant `allowed/succeeded`; after 12 seconds the pending list was empty and the banner had never appeared. Typed and clicked Save note; the fixture received `Live check 12 December 2026` and the page showed it. Repeat grant: `allowed/succeeded`, `existing_grant_covers_request`. One approval record (`approved`) and one grant (`auto_approved_localhost`, session, autonomous, input/submit/destructive).
- External page (`https://example.com/`), same session: `requires_user/not_run`; pending list held that one request; the banner appeared ("Browser permission requested … example.com") with its type-the-hostname box. Denied, after which the pending list and banner were empty.
- Defect filed: **LT-1323**. In the 800 x 600 window (the app's smallest) the banner's Deny, More options and close buttons are off the right edge. Measured again on its own at 800, 1024 and 1280 wide: hidden only at 800. It does not affect localhost approval.
- Cleanup: grant revoked, both managed profiles closed and deleted, session terminated, copy stopped. No process from either copy and no listener on the fixture port remained; both `/tmp/aio-lt-queue-e3f5e69a` data folders were removed.
- Checks: `npm run test:quiet` on the localhost, auto-approve and approval-banner specs (3 files, 69 tests, exit 0, on the Windows PC); `npm run typecheck` and `npm run typecheck:spec` exit 0. No production code or test changed; the only tracked change is the LT-1323 entry in the register. Full suite, lint and production builds were not run.
- Receipts (kept in the root checkout, gitignored): [run log](evidence/localhost-approval-2026-12-13/run.log), [driver](evidence/localhost-approval-2026-12-13/driver.mjs), [no banner after the local grant](evidence/localhost-approval-2026-12-13/after-local-grant.png), [banner for the external request](evidence/localhost-approval-2026-12-13/external-pending.png), [banner measurements](evidence/localhost-approval-2026-12-13/banner-measure.log), [banner at 800 wide](evidence/localhost-approval-2026-12-13/banner-800.png), [seal](evidence/localhost-approval-2026-12-13/seal.txt).
