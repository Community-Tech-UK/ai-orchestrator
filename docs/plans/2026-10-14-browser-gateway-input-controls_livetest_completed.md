# Browser Gateway keyboard, viewport and zoom controls — Live Test

> **Found a defect while running these checks?** Record it in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed
> behaviour, root cause, required behaviour, and acceptance), and add a matching implementation
> status section to `docs/plans/2026-07-19-livetest-failure-remediation_plan_completed.md`. Per-check
> evidence stays in this file.
>
> Before continuing, read `docs/plans/livetest-campaign-runbook.md`.

Plan: [2026-10-14-browser-gateway-input-controls_plan_completed.md](2026-10-14-browser-gateway-input-controls_plan_completed.md)

Source spec: `/Users/suas/work/Dingley/dingley-kpi/dingley-kpi-be/docs/handover/2026-10-14-browser-gateway-controls-build-prompt.md`

**Prerequisites (why these checks were deferred on 14-15 October 2026):**

The three tools are implemented and fully verified in-loop (31,723 unit/integration tests,
including an extension-VM harness that drives the real `background.js` command handlers), but the
live Windows path cannot serve them yet:

1. The running coordinator is the packaged production app
   (`/Applications/Harness.app` — `app.asar` + compiled `aio-mcp` bridge). Its bridge and RPC
   server were built before this change: `browser.tool_search` / `browser.tool_describe` return
   the old 51-tool surface and `browser.press_key` reads "Unknown browser tool". A **rebuilt and
   restarted coordinator** running this checkout's code is required (deploy/restart authority —
   not yet given).
2. Windows Chrome loads the Harness extension **unpacked from the PC's repo checkout**
   (`C:\Users\shutu\Documents\Work\orchestrat0r\ai-orchestrator\resources\browser-extension`,
   currently bundle 0.2.40). The new handlers ship in bundle **0.2.41**. The PC must receive the
   updated `background.js` + `manifest.json` (via the worker auto-update pull after an authorised
   push, or a direct file copy) and the extension must reload onto 0.2.41.
3. Everything below runs through the existing Windows shared-tab connection (Browser Gateway,
   `computer: windows-pc`, node `bb62e3ee-ccd7-4ea4-93f1-4ac0a0cd04be`). No Mac browser.

**Restoration protocol (applies to every check):** before each check capture the current viewport
(`browser.set_viewport` read), window bounds (reported in the `window` field) and browser zoom
(`browser.set_zoom` read). Track which mechanisms this check actually changes. Restore each
changed mechanism with `reset: true` on success, failure, cancellation and timeout alike. After
a read-only check, independently reread the viewport/window/zoom and compare with the captured
values; do not issue a zoom or window reset when no mutation established a baseline. A reset
without a recorded baseline deliberately reports a lost baseline, and is not a way to confirm
that a read left the browser unchanged. Report any `restorationFailed` value verbatim; never
claim a restore that the tool did not confirm. This protocol clarification was made during the
27 October review repair; the earlier receipts below remain unchanged.

**Fixture:** use a benign local HTML fixture first (serve it from the PC, e.g. a folder with a
simple page containing several focusable controls, a link, a collapsible menu and a wide table;
open it with `browser.find_or_open`, `computer: "windows-pc"`). Only then the Dingley
development/testing pages **where authorised** — and never change KPI figures to prove these
controls. The deferred Dingley test scripts (keyboard/tablet/zoom sections of Script 03 and
friends) stay deferred until James explicitly authorises rerunning them.

## Check 1 — Tab, Shift+Tab and Enter on a shared tab

1. `browser.press_key` `key: "Tab"` on the fixture tab. The result's `focus` must identify the
   next control (tag/role/id) with no field values exposed.
2. `key: "Tab"` again — focus advances. Then `key: "Tab", modifiers: ["Shift"]` — focus returns to
   the previous control. Focus must stay visibly indicated in the page.
3. `key: "Enter"` with `actionHint: "activate the harmless link"`, `expectUrlChange: true`. The
   link activates (URL changes). Enter carries the activation gate (explicit approval /
   auto-approve) — record which authority satisfied it.
4. Same tab and (where present) logged-in session survive; tab id unchanged.

Expected: every result `applied: true` with a plausible `focus` read-back; no modifier left
stuck (type a character into a text field afterwards to confirm normal keyboard state).

> Passed (2026-12-07): windows-pc, extension 0.2.64, ten of ten Tabs `applied:true` (see the 7 December section).

## Check 2 — Tablet-sized viewport

1. Record the original viewport (read mode).
2. `browser.set_viewport` `width: 768, height: 1024` (or the fixture's tablet breakpoint). Result
   must report `mode: "tab_emulation"`, `requested` 768×1024 and `actual` window.innerWidth/
   innerHeight matching the emulation.
3. Verify the page layout responded at that content width: the fixture's menu collapses/operates
   and the wide table scrolls.
4. `reset: true` → `mode: "reset"` and the original dimensions return. Report any
   `restorationFailed`.
5. If window scope is exercised: `scope: "window"` must report `mode: "window_resize"` with the
   affected `windowId`, the OTHER tabs in that window, and retained original bounds; `reset`
   restores them. Never present emulation as a window resize or vice versa.

> Passed (2026-12-07): tab emulation, menu, table scroll, zoom-2 read and set, and reset pass on windows-pc 0.2.64. The optional real window resize (step 5) was not exercised because the window holds James's other tabs; the window-scope read passed.

## Check 3 — Real Chrome zoom 200%

1. `browser.set_zoom` read — record `zoomFactor` and `viewport`.
2. `zoomFactor: 2` → result `zoomFactor: 2`, `zoomPercent: 200` read back as real Chrome zoom
   (the tab's zoom indicator / page scale), `zoomScope` per-tab, viewport dims reported.
   Controls must remain readable at 200%.
3. `reset: true` → zoom returns to the recorded original (and original zoom settings). A lost
   baseline must report `restorationFailed` (e.g. `browser_zoom_baseline_lost`) rather than
   claim success.

> Passed (2026-12-07): windows-pc 0.2.64; reconfirmed 11 December on the test Mac's disposable browser (zoom 2 set, reset to 1/per-origin).

## Check 4 — Failure, retry and idempotency honesty

1. Press Enter twice with the SAME `idempotencyKey` on a link that would navigate: exactly one
   activation; the second result is `deduplicated: true` and, if the original had no confirmed
   success, `applied: false` with `outcome: "failed"` and `reason:
   press_key_prior_attempt_outcome_unknown` — it must never claim success and never press again.
2. A deliberate re-press uses a NEW `idempotencyKey` and works.
3. Simulate a failure (e.g. kill the tab mid-press, or use a stale target): the failed call must
   not claim success, and restoration information (viewport/zoom baselines) must not be lost.

> Passed (2026-12-11): every case now has evidence. The cases the gateway can produce passed on windows-pc 0.2.64 (7 December). The last open case, a failure while a press is in flight with zoom 2 and 768×1024 emulation active, passed on 11 December through the test-owned relay drop (see the 11 December section). That case cut the worker's relay, not the tab; closing the tab mid-press needs an extension change and is not claimed.

## Check 5 — Existing Gateway behaviour unchanged

On the same connection: `browser.navigate`, `browser.click`, `browser.type`/`browser.fill_form`
(benign fixture fields only), `browser.snapshot`, `browser.screenshot` all behave as before;
`browser.health` advertises the new `controls` block; secure login paths (`browser.fill_credential`
gating) untouched.

> Passed (2026-12-07): windows-pc 0.2.64. A successful saved-login fill was not tried and is not claimed.

## Check 6 — Dingley pages where authorised (explicitly NOT run on 14-15 Oct 2026)

The deferred Dingley keyboard / tablet-width / 200% zoom checks (Script 03 scope) run only on
James's explicit instruction, on the Dingley development/UAT pages, without changing any KPI
figures. Record results in the Dingley handover docs, not here.

> Passed (2026-12-11): James's recorded answer ("run them on the Dingley dev/UAT pages only, without touching KPI data") supplied the authority the earlier "Needs you" line asked for. Keyboard, tablet-width and 200% zoom pass on the signed-in Dingley development dashboard (windows-pc, extension 0.2.64) and on the UAT sign-in page. Not covered: a signed-in UAT session and a wide-table scroll (see the 11 December Check 6 section for the exact scope).

## Evidence run — 2026-10-27 (Plan Queue Windows fixture campaign)

**Disposition: all six checks have dated evidence/disposition; acceptance is NOT complete.**
Checks 3 and 5 pass within the fixture/guard scope stated below; checks 1, 2 and 4 fail or
partly fail; check 6 remains deferred at the explicit Dingley authority boundary. No production
fix is claimed, and this document retains its original unsuffixed name for the coordinator.

| Check | Actual result | Remaining requirement |
| --- | --- | --- |
| 1 — keyboard/focus/Enter | **FAIL — LT-997.** Native Tab/Shift+Tab do not move focus; Enter does not activate the link. Focus outline, secret-free read-back, modifier release and same-tab continuity observed. | Repair native dispatch and rerun the actual focus/activation sequence. |
| 2 — tablet viewport | **FAIL — LT-998.** The requested emulation does not remain active. **LT-999** additionally prevents usable window-bounds capture. | Preserve emulation across commands and prove menu/table behaviour at tablet width. Optional real-window resize was not exercised. |
| 3 — real zoom | **PASS.** Real Chrome factor 2/per-tab persists across calls and is reset to factor 1/per-origin. | No remaining fixture zoom action; actual saved-login pages were outside this campaign. |
| 4 — failures/retries | **PARTIAL/FAIL — LT-997.** Failed same-key retry is suppressed honestly; stale target is denied without running. New-key Enter is dispatched but still fails to activate. | Prove one successful activation for a repeated key and a successful deliberate new-key activation after the keyboard repair. |
| 5 — existing operations | **PASS, benign fixture smoke and negative credential gate.** Click/navigation/type/fill/read/screenshot work on the same connection; health advertises controls. | A successful real saved-login fill was not rerun, and is not claimed; targeted credential-dispatch regressions pass. |
| 6 — Dingley | **DEFERRED: needs explicit rerun authority.** No Dingley page, script, KPI figure or handover record was changed. | James must explicitly instruct a rerun of the deferred Dingley development/UAT scripts. No decision is inferred from the harmless-fixture readiness choice. |

### Runtime, routing and authority

- Window under test: `windows-pc`, node `bb62e3ee-ccd7-4ea4-93f1-4ac0a0cd04be`, extension
  0.2.43. Gateway health reports the remote extension fresh, commands deliverable, empty queue,
  and all three controls. The original 0.2.40/unknown-tool prerequisites are historical; no
  coordinator installation, Windows update or extension reload was needed or performed.
- Harmless HTML fixture served from this worktree on LAN port 18752 and opened **only in the
  Windows shared browser**, at `http://192.168.0.96:18752/`. It contains two ordinary text fields,
  a harmless server-counted navigation link, a responsive menu and a wide table. The server
  only serves the fixture/metrics and counts fixture-link activations. No real login or secret
  was used. The preflight's different-port same-host candidate was not reused; find/open made
  the exact fixture tab instead.
- Target/profile suffix `771588757` stayed unchanged throughout all checks. Cookie continuity
  was confirmed by the fixture server on normal navigation. This is a harmless fixture-session
  marker, not proof of any real authenticated account.
- Activation authority was **automatic per-action approval under the existing YOLO mode**.
  A read-only query of the three exact fixture grant IDs in the production database confirms
  `reason: auto_approved_by_yolo_mode`, `mode: per_action`, decision allow. The Enter audit
  entries are actionClass unknown and refer to those consumed grants. No manual approval or
  credential authorization was manufactured. Receipt: `activation-authority.json`.
- Built and launched the scoped checkout's own dev app with
  `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-07419a7c`, renderer port 4752 and debug port 9752.
  First launch exited with `sandbox_extension_issue_file_to_process failed ... (Operation not
  permitted)` and no CDP port. Retrying with `--no-sandbox --disable-gpu
  --js-flags=--max-old-space-size=8192` starts the app; disabling Angular prebundling
  (`--prebundle=false`) makes its isolated setup UI render. No production app restart occurred.
- Dev-app CDP sent `Emulation.setFocusEmulationEnabled {enabled:true}` **before** evaluating
  any DOM assertion. `Emulation.setPageVisibilityOverride` is unavailable in this Chromium
  (`-32601`), recorded honestly. Final read reports hidden false, visibility visible, Angular
  22.2.1 root rendered and health IPC success/ready with all controls (`dev-app-cdp3.json`).
  The isolated profile has no paired workers. Windows acceptance uses the packaged
  coordinator's existing worker connection, not a claimed new dev-app pairing.

### Check 1 — native keys and continuity

Repeated `browser.press_key` Tab and Shift+Tab return `applied:true` but retain focus on
`#harmless-link`. Focusing `#first` using the working type path and pressing Tab retains focus
on `#first` too. Read-back exposes tag/id/label/type without text-field values. The link's
visible focus outline is orange, solid 4px; document visibility is visible, not hidden.

Enter with hint `activate the harmless link`, a fresh idempotency key and expected URL change
fails `browser_click_no_effect` (audit `6e4671e4-a321-4875-870c-a0871d76f783`). A second new key
fails the same way (`4d3d1ff7-0d3d-45cb-b362-39f694f5c355`). The server sees **zero** activations
from these Enter attempts. Later ordinary click on that same link navigates and increments
the server counter exactly once, establishing that the link/server work.

Trusted key events show keyCode 9 for Tab, 16 for Shift, but empty event key and code. Shift is
released, and the following plain Tab carries shift/control/alt/meta false. Typing the ordinary
character `x` into the harmless field succeeds and query_elements reads `x`. See receipts
002/003/006/007. Filed as **LT-997**; no fix attempted in this evidence campaign.

### Check 2 — tablet emulation and original window bounds

Baseline content reads 2558×1270 (2558×1214 while Chrome's debugging banner is present), with
no active emulation; zoom is factor 1/per-origin. First 768×1024 set reports matching requested
and actual dimensions, `mode:tab_emulation`, but emulation width/height zero. The very next
page read is desktop-sized: 2558×1214, tablet media query false, menu display none, navigation
display block, table clientWidth and scrollWidth both 2506. A selector click toggles the hidden
menu's expanded state; this is **not** accepted as an operable tablet menu. Table scrollLeft
remains zero. This does not satisfy the responsive-layout requirements.

A second set (audit `75a45a42-4f76-4d10-985d-b146576a7dd6`) itself returns actual 2558×1270
against requested 768×1024 while still declaring tab_emulation/succeeded. An ordinary snapshot
then independently reports `Content 2558 x 1270`. Filed as **LT-998**. Source investigation
points to the short-lived debugger/metrics override lifecycle; no repaired-session comparison
was performed. Receipt 004 and receipt 009 preserve both reproductions.

Every window-scope **read** identifies window 771587906 and its other tabs but returns bounds
left/top/width/height all zero. These are unusable as original bounds, filed as **LT-999**.
The extension reads nested `.bounds` fields while Chrome exposes the Window dimensions directly;
see the register's primary-source link. The optional shared-window resize was not exercised:
the existing window contains other user tabs, and the tab-emulation branch already fails.
Window restoration is therefore not claimed tested or failed.

### Check 3 — real Chrome zoom and restoration

Read baseline: zoomFactor 1, zoomPercent 100, zoomScope per-origin, viewport 2558×1270.
Setting factor 2 returns 200%, per-tab, previous factor 1/per-origin, viewport 1279×635.
The next independent zoom read still reports factor 2/per-tab; page DOM is visible, content
width 1279, devicePixelRatio 2, CSS zoom 1 and transform none. Ordinary controls retain 18px
CSS text with visible positive-size bounds. The screenshot shows readable enlarged fixture
content and focus indication (`zoom-200.jpg`); it was sampled once, not repeatedly attached.

Reset audit `876e985a-4211-4ff1-aeaa-2415c033fd1e` returns factor 1/per-origin and viewport
2558×1270, with **no restorationFailed**. The following read independently confirms factor
1/per-origin. Receipts 005/006 and screenshot receipt preserve this passing sequence.

### Check 4 — failed/retried and stale calls

The SAME failed Enter key returns `deduplicated:true`, `applied:false`, outcome failed and
reason `press_key_prior_attempt_outcome_unknown` (audit `01a5e6e5-b183-4f38-aa43-7b070c9ba2f5`).
It does not press again or falsely claim success. A deliberate NEW key executes again, but
the native-key defect prevents its required navigation. Therefore successful-first-attempt
dedupe/exactly-one activation and a successful deliberate re-press remain unverified.

A deliberately stale fixture target is denied/not_run with `profile_target_or_url_not_found`
(`4729a0c3-a8d1-4dee-b753-2076803ef70a`). The original target remains readable afterwards,
viewport 2558×1270 and zoom factor 1/per-origin. No real tab was killed mid-press; the test
uses the explicitly allowed stale-target failure alternative. Receipts 003/007.

This stale-target probe ran at the original zoom with no active viewport override. It proves
the original tab/state survives a rejected call; it does **not** prove preservation of active
zoom/viewport restoration baselines across a mid-dispatch failure. That additional failure
case remains open alongside the successful activation/idempotency cases.

### Check 5 — regression smoke and credential boundary

On the original fixture tab: ordinary click with expected URL change navigates once
(`24cfe093-e9e6-4def-8ed0-5852c6db90fe`); navigate then reaches `/phase-five`. Type and fill_form
work on the two benign fields, with query_elements reading both exact benign values. Snapshot
shows the correct page, activation count 1 and fixture dimensions; the earlier screenshot
returned an actual readable JPEG. Gateway health advertises press_key/set_viewport/set_zoom.

A secure-fill request using an obvious nonexistent fixture placeholder, with no real vault
lookup/name or secret, is denied/not_run `credential_not_authorized:origin_not_authorized`.
This proves the live negative boundary only; it is not a successful saved-login test. Existing
focused input-control/classifier/credential-dispatch-boundary tests pass unchanged. Receipt 008.

### Check 6 — Dingley boundary

**Not run.** The current task explicitly preserves the Dingley boundary. The remaining human
action is an explicit instruction to rerun those deferred development/UAT scripts; it is not
a technical setup choice or a request to supply credentials. No Dingley content was opened,
no KPI changed, and no result was written into Dingley handover docs.

### Restoration honesty, implementation status and retained evidence

Viewport reset calls return mode reset with no restorationFailed, and unmodified desktop
dimensions return; the 56px height difference during debugger attachment is retained in the
receipts rather than represented as an exact always-identical height. The real zoom mutation
in check 3 restores its recorded baseline successfully. Resets after checks that only READ
zoom correctly report **`restorationFailed: browser_zoom_baseline_lost`**: receipts 003, 004,
007 and 009 record this verbatim. Reads afterwards show factor 1/per-origin. These no-baseline
resets are not described as confirmed baseline restores. No window resize was performed.

Build/verification receipts: `npm run build:main` exit 0; `npx tsc --noEmit` exit 0;
`npm run typecheck:spec` exit 0; focused three-file selection exit 0 (68 passing tests).
No production source or tests changed. Full suite, lint and production renderer build were not
rerun for this documentation-only campaign; the dev renderer compiled successfully and its
live interface/health IPC were read. No independent completion-gate PASS is claimed.

New root-owned active status plan:
`/Users/suas/work/orchestrat0r/ai-orchestrator/docs/plans/2026-10-27-browser-input-controls-remediation_plan.md`
(`git status --short` confirms `??`). LT-997/LT-998/LT-999 have worktree register index/detail
entries. Source/receipt seal, command receipts and the report are retained under this queue
checkout's `docs/plans/2026-10-27-browser-input-controls_evidence/`; the root copy intentionally
does not contain a duplicated live-test document or runtime. Integration must preserve those
files and rebase root-owner evidence links before AIO removes its worktree.

Process/document decisions: the runbook's old bare spec typecheck was replaced with the
required heap-safe script. Its instruction to append to the historical July completed plan
is superseded by the prohibition on modifying completed plans; the new active plan carries
matching status. The backlog explicitly says it is frozen and forbids current updates, so
current status stays here and in the new register entries instead. No completed document was
edited or renamed, and no commit/stash/branch/worktree operation was performed.

Cleanup: the created Windows fixture tab is closed (audit
`11b26c53-76ce-4b68-a2de-66d853a16dce`). Final process/runtime cleanup evidence is recorded in
the retained report, cleanup receipt and seal; do not infer cleanup from a planned action.

Source/runtime comparison: read-only worker file transfer retrieved the configured Windows
extension files. Its disk manifest is 0.2.43, matching relay health; this worktree is 0.2.44.
The full background scripts differ, but named-key dispatch, debugger attach/detach and the
entire viewport read/set/window block are byte-identical. `windows-source-comparison.json`
records full and block hashes. Chrome's in-memory script bytes were not attested. Downloaded
source copies are disposable runtime files and are removed after sealing the evidence.

Historical report and receipts: `docs/plans/2026-10-27-browser-input-controls_evidence/REPORT.md`
in the queue checkout. The coordinator must harvest the evidence directory and the register
alongside this root-owned document. The round-two integration manifest below records both
sources explicitly; no temporary worktree link is presented as a landed root artifact.


## Evidence run — 2026-10-27 (review repairs, round two)

**Status: implementation repaired locally; Windows acceptance still OPEN.** The queue
coordinator owns the next independent review and document closure. No Dingley action is authorised
by this run. The original failure evidence above is historical and is not replaced by a claim
that this repaired extension has run on Windows.

### As-built changes and review findings

1. **Named keys (LT-997): implemented, local runtime proof.** The extension sends the named key
   and physical code alongside the virtual key code for every down/char/up event and modifier.
   The isolated dev app's actual Chromium runtime traversed harmless controls with Tab,
   Tab, Shift+Tab, then activated a harmless hash link with Enter. Focus emulation preceded
   DOM assertions. The executing functions were extracted from the shipped source and used a
   CDP transport adapter: this is real Chromium default-behaviour evidence, **not** a Windows
   extension/coordinator pass.
2. **Retained tablet emulation (LT-998): implemented, local runtime proof.** Explicit emulation
   retains the extension-owned debugger session across commands; reset releases it. The
   unsupported metrics getter is removed. Reads report the extension's applied override plus
   independent actual dimensions; mismatched set dimensions fail rather than report success.
   The live dev runtime retained 768×1024 through another command and a deliberately thrown
   command failure, then restored 1400×900. Tests additionally cover watchdog detach/recovery,
   shutdown release, mismatch/reset and retained zoom baselines.
3. **Window bounds (LT-999): implemented, automated proof.** Reads and resize baselines use the
   real top-level Window fields. Missing/zero dimensions fail explicitly. Restore applies
   normal bounds before separately restoring a maximized state, as Chrome requires. Tests use
   Chrome's actual object shape. No shared user window was resized.
4. **Successful activation/dedupe and failure preservation: Windows checks remain OPEN.**
   Automated tests cover successful-first-press dedupe and failed-attempt suppression. The new
   regression keeps viewport and zoom restoration state through a failed press and debugger
   recovery. This does not establish exactly one Windows fixture activation, a deliberate
   new-key Windows activation, or the full Windows mid-press case. Those observations require
   the repaired extension on the worker. The final real dev-runtime comparison
   (`dev-runtime-final.json`) separately proves extension-handler successful dedupe
   (activation count 1), a deliberate new-key press (count 2), and an injected transport
   failure after native keyUp (count 3, unchanged on failed same-key retry). The active
   viewport remains 768×1024 through that press and resets to 1400×900. The base handler
   fails traversal in that same runtime. This is CDP-adapter evidence, not the Windows
   coordinator/extension acceptance path.
5. **No-baseline zoom reset: triaged as a protocol error.** The prior instructions required a
   reset even after read-only checks. Zoom intentionally records a baseline only before a
   mutation, so those resets accurately reported `browser_zoom_baseline_lost`. The protocol
   above now restores only changed mechanisms and verifies read-only checks with fresh reads.
> Earlier journal sections moved to `2026-10-14-browser-gateway-input-controls_livetest_history_3c2546387285aa4d0620f8859ad56f2a1dc1700032fcfa2e2f7997184e17043c_completed.md`.
### Windows attempt and remaining checks

The worker and extension channel passed preflight and health. The running extension is still
0.2.43; this worktree now ships 0.2.45 with a new append-only source-hash entry. The fixture
server answered loopback requests, but requests via the Mac's LAN address returned an empty
reply and the real Windows tab showed `ERR_CONNECTION_RESET`. Its DOM URL was
`chrome-error://chromewebdata/`. `windows-before-update.json` preserves those results; they
are **setup-failure receipts, not valid fixture keyboard or responsive-layout acceptance**.
The existing first-run Windows observations remain the last valid fixture evidence.

A direct transfer of the locally built repair to the configured worker extension folder was
attempted through the documented file-transfer tool. It exited 1 with:
`remote_write_refused: Remote write refused for documents/Work/orchestrat0r/ai-orchestrator/resources/browser-extension/background.js`.
The worker advertises Documents as read-only. No write grant was widened, no alternate shell
was used to bypass the refusal, and no extension was reloaded or production app replaced.
This is a technical deployment prerequisite; it is not a request for James to make a routine
implementation choice. The remaining action is to install the repaired extension by an
approved deployment route and reload it, then rerun fixture checks 1, 2 and 4. If that route
needs new deployment authority or a manual extension reload, the coordinator must obtain that
specific authority/step rather than infer it from the harmless-fixture answer.

| Check | Round-two disposition |
| --- | --- |
| 1 | OPEN on Windows; repaired native focus/activation verified in isolated dev Chromium. |
| 2 | OPEN on Windows; persistent tablet dimensions/reset verified in isolated dev Chromium and regressions. |
| 3 | Prior Windows fixture PASS retained; zoom implementation unchanged. No new Windows 200% pass claimed. |
| 4 | OPEN on Windows; successful/failed dedupe and active baseline retention covered by automated checks only. |
| 5 | Prior fixture/negative-credential-guard PASS retained; current local credential-boundary regressions rerun. No successful saved-login fill claimed. |
| 6 | DEFERRED at the explicit Dingley rerun-authority boundary. No Dingley page, KPI or handover record touched. |

### Verification and cleanup

Current commands, exit codes, report, source seal and cleanup evidence are retained under
`docs/plans/2026-10-27-browser-input-controls_evidence/round2/` in the queue checkout.
The final report records the actual gate outcomes; this owner does not infer green gates from
an unfinished process. The isolated app used the required profile and debugging port, and its
renderer and main process were stopped. The created Windows fixture tab was closed through
Browser Gateway. No branch, worktree, stash, commit, deployment or `_completed` rename was made.


Round-two final verification: both typechecks, lint, source-length/UI-hint checks and both
production builds pass against the branch-specific dependency install. The six focused
controls/credential/recovery files pass (222 tests). The full suite was run and exited 1:
42 failures among 35,384 tests, preserved in `full-suite-failures.json` and compressed full
output. Thirty-eight were a second source-extraction harness missing the new debugger event;
its stub was supplied and all original protection assertions now pass. The linked-install
mismatch was repaired with a branch-lock install and that dependency gate passes. The git
batch timeout did not recur in isolation. Native-finality command-line timeout fixtures still
fail in isolation with varying cases; `additional-test-results.json` names every case. Their
child-process window is 150ms; this run has not proved the cause and has not changed those
tests or their production path. No whole-suite green result is claimed. A final full rerun
after the harness/install repairs was not launched when shared host load reached 325.41.
Whole-suite acceptance remains open alongside Windows checks and independent review.

The final runtime comparison passed after fixing the disposable fixture's relative link to
respect the app base URL. Earlier startup-not-ready and fixture-base-URL failures are retained
as harness setup failures, not product defects. The final receipt binds executing background
source SHA-256 to 0.2.45. No credential or Dingley interaction occurred.

Temporary branch-specific dependencies, npm cache, build output, scripts and isolated app data
are removed after sealing. The original linked dependency directory is restored. Actual deletion,
port/PID checks and restored dependency layout are recorded in `cleanup-receipt.json`.

## Evidence run — 2026-10-27 (review repairs, round three)

**Status: OPEN. This is a partial evidence run, not Windows acceptance or a completion verdict.**
The queue instructions still reserve document closure and harvest to the coordinator. No
production source or test expectation was changed in this round; the existing 0.2.45 repair
remains the implementation under review.

### Current disposition of every check

| Check | Round-three result | Exact remaining prerequisite |
| --- | --- | --- |
| 1 — keyboard/Enter | **OPEN, blocked before control dispatch.** Windows remains on extension 0.2.43; 0.2.45 traversal/activation has not been observed there. | Install/reload the repaired bundle through an authorised route, make the harmless fixture reachable, then run Tab/Shift+Tab/Enter and continuity assertions. |
| 2 — viewport/window bounds | **OPEN, blocked before control dispatch.** No repaired Windows viewport, menu/table or bounds-read acceptance is claimed. | Same prerequisites; observe retained 768×1024, operate the responsive menu/table, reset, and read meaningful actual window bounds. Optional shared-window resizing was not attempted. |
| 3 — real Chrome zoom | **OPEN for the repaired-bundle regression.** The first-run 0.2.43 PASS remains historical evidence only. | Rerun zoom/read/reset on Windows 0.2.45, including normal operations while its viewport debugger session is retained. |
| 4 — failure/retry/idempotency | **OPEN, blocked before control dispatch.** No new Windows activation/dedupe or active-baseline failure result is claimed. | Repaired Windows bundle plus reachable fixture; observe successful same-key/new-key counts and failed retry with active zoom/viewport baselines preserved. |
| 5 — existing operations/credential boundary | **OPEN for the repaired-bundle regression.** Current focused local protection/recovery tests pass; the first-run Windows smoke was on 0.2.43. | Rerun navigation/click/type/fill/snapshot/screenshot and negative secure-fill boundary on Windows 0.2.45, including the retained-debugger path. A successful real saved-login fill is not claimed. |
| 6 — Dingley scripts | **NOT RUN, explicit authority boundary retained.** The instruction to repair verifier findings is not an instruction to rerun the specifically restricted Dingley scripts. | James must explicitly authorise the deferred development/UAT script rerun. Then record results in the Dingley handover, without changing KPI figures. No technical choice or credential lookup is assigned to him. |

### Windows preflight, fixture and deployment evidence

The current Gateway health and remote roster both succeed: `windows-pc` is connected, the
extension channel is fresh/deliverable, and the running version is **0.2.43**, not 0.2.45.
The current roster still advertises Documents (including the configured unpacked extension
directory) as **read-only**. Round two's `remote_write_refused` was traced to the executing
write-root guard, `remote-node-file-transfer-mcp-service.ts:472-475`. This round did not retry
that refused write, widen a grant, use a remote shell to bypass it, replace the packaged app,
or install/reload an extension. The missing install/reload route is an external access
prerequisite, not an unexplained worker outage or a routine product question for James.

A new harmless fixture server was launched from this worktree on port 18752. Direct requests
to 127.0.0.1 returned HTTP 200 and the expected fixture text. Requests to this Mac's LAN and
Tailscale addresses failed; direct curl to 192.168.0.156 connected but returned **empty reply**.
Windows was the independent vantage point: the new shared fixture tab at
`http://100.68.10.5:18752/` rendered **ERR_EMPTY_RESPONSE**, and a Gateway page read reported
`chrome-error://chromewebdata/`. No cause for this source-dependent failure is asserted.
It is a fixture setup failure, not a controls acceptance result. The Gateway itself continued
answering normally, so extension recovery was neither required nor attempted.

Preflight offered an unrelated same-host tab on another port. It was not reused or navigated;
find/open created a new exact fixture tab. Only that newly created tab was closed, with a
confirmed `closed:true` receipt. No viewport/zoom/window mutation was made, so no baseline-free
reset was issued. No Dingley page, credential, KPI or handover document was touched.

### Current local verification

A fresh branch-lock install was created inside this worktree with install hooks disabled.
The inherited dependency links were preserved for restoration. Matching existing Electron
42.11.18 and better-sqlite3 12.11.1 binary artifacts were reused read-only; native ABI
verification passes. No shared native module was rebuilt.

The actual seven-file focused run passes **230 tests**, including all native-finality cases
that failed in round two, plus extension controls, credential boundary and secret recovery.
An earlier selection included two nonexistent selector names and therefore ran only four
files (192 tests); it is not represented as seven-file coverage. The corrected command names
all seven existing files, with exact receipts. No timeout, assertion, skip or production path
was changed to obtain these results. These passing isolated runs do not establish the cause
of the historical timeout failures.

Both typechecks, lint, source-length/UI-hint checks, main/renderer production builds, and native
ABI verification all exit 0. The renderer build retains its nonfatal initial-bundle budget
warning. The scoped dev app was launched with the required isolated profile and debug port
9752, serving this checkout's freshly built renderer on 4752. Focus emulation was enabled
before DOM assertions; hidden=false, the app root rendered, and real health IPC succeeded.
The unsupported visibility-override CDP command is recorded as unsupported. Its isolated
profile has no paired Windows worker; that app result is not a Windows extension pass.

The dev app and both owned servers were stopped before the whole-suite stage. Full-suite,
final review, integration seal and deletion results are recorded in the closing subsection
below when their commands have actually finished.

### Evidence ownership and verification handoff

Current receipts live in the queue worktree at repository-relative
`docs/plans/2026-10-27-browser-input-controls_evidence/round3/`. The owning livetest and active
follow-up remain at their original absolute paths in the root checkout. This separation is
required by the task; the worker must not copy the owner into this worktree or write the
root's tracked register. The closing manifest inventories and hashes both ownership groups,
including LT-997/998/999 entries, so the coordinator can harvest them together. Actual harvest
and landing-link verification remain coordinator work and are not represented as completed.
The worktree's stale owner copy must never replace this root-owned evidence.

### Resumed round-three run — 2026-10-27, 15:34 UTC onward

The prior round-three full-suite attempt has no completed command receipt or JSON report;
its output stopped at 14:30 UTC. It is **interrupted / outcome unknown**, not a pass or a
counted product-test failure. A new full-suite command was started with two workers after
checking current host load. Its receipt is named `resumed-full-suite.log.txt` in the same
round-three evidence directory; the final result is recorded below after it finishes.

Fresh Windows health and roster checks again report a connected, deliverable channel and
extension **0.2.43**. The installed extension folder remains inside the advertised read-only
Documents root. No write refusal was retried or bypassed. Preflight again selected an unrelated
same-host tab on a different port; it was neither opened, navigated nor mutated. The scoped
resume receipt is `round3/resume-windows-preflight.json`. Checks 1–5 therefore retain the OPEN
repaired-bundle results in the table above; current health is not a repaired-controls pass.
Check 6 remains NOT RUN under the explicit Dingley restriction. No credentials, browser
baselines, real window bounds or KPI figures were changed in this resumed run.

Source SHA-256 checks match the existing round-two seal for all four implementation/test
files. No new production or test change was made. The existing dev-runtime evidence remains
local-only. Ports 9752, 4752 and 18752 were independently checked closed before the rerun.
The backlog's current header explicitly forbids adding status there, so this owning document
retains current status rather than modifying the historical backlog or July completed plan.

The normal update mechanism was also investigated rather than assigning routine technical
choices to James. The repository's executing startup path calls `startWorkerSelfUpdate`
(`src/worker-agent/index.ts:203`), which starts the updater and publishes its heartbeat state.
Its update plan fetches refs and resolves the checkout's upstream; application waits until
idle, fast-forwards and rebuilds a candidate. The relay then supplies an expected extension
version and the extension can reload onto it. This is a normal deployment route, but feeding
this queue-only repair through integration/publish is coordinator/deployment work outside this
worker's no-commit/no-push authority. The live roster reports waiting-for-idle, not a broken
updater. No update/restart was triggered. `round3/update-route-investigation.json` records the
source trace, hashes and the distinction between inspected source and the running worker.

### Final resumed full-suite result — 2026-10-27T16:13:06.977488+00:00

The unfiltered default full suite finished with exit 1: **FAIL**,
35374 passed, 1 failed, 9 pending of
35384 reported tests. The command used two workers and disabled the optional
model summary. It did not alter test selection, timeouts, assertions, skips or source.
`round3/resumed-full-suite-result.json` binds the final result to its command receipt and
redacted compressed JSON/full output. The prior interrupted attempt remains outcome unknown.

The earlier round-three static/build/focused receipts remain evidence for these exact source
hashes; they are not represented as newly executed during the resume. Windows checks 1–5
remain OPEN because the installed extension is still 0.2.43 and the configured destination
is read-only; check 6 remains NOT RUN under the Dingley restriction. No repaired Windows
acceptance or independent PASS is claimed. No new product defect was reproduced on a live
app during this resume.

`round3/integration-manifest.json` records current root-owned and queue-owned hashes, defect
anchors and coordinated harvest requirements. It does not claim integration. The source seal
is an integrity record, not a completion verdict. `round3/cleanup-receipt.json` records actual
deletion and process/port checks after the report and seal are written. The document remains
active, at its original absolute root-checkout path, with no completion rename.

Whole-suite acceptance remains **OPEN**. The raw failure messages are retained in the
redacted JSON and full log; no failure was suppressed. All six previously failing files
have passing summaries within this run (`prior-failure-full-run-progress.json`). A new
unchanged capability-reporter test hit its existing five-second timeout. Source tracing
finds real local-model probes and an unmocked OpenCode account-name lookup on its path;
that is not proof of which operation caused this timeout. The separate isolation command's
actual result is in `resumed-capability-isolation.log.txt` and its command receipt. A passing
isolated result does not explain the cause or turn this failed full run into a pass.

## Evidence run — 2026-11-07 (Plan Queue resume, Windows fixture on worker build 0.2.50)

**Status (corrected 2026-11-14): on the worker's current build, extension 0.2.50, checks 3 and 5 pass; checks 1, 2 and 4 are PARTIAL (see the table).
Acceptance is still OPEN for three reasons: the build is not the 0.2.45 repair this worktree
contains, check 6 is still not run, and the whole-suite result has not been rerun clean.** Nothing
here closes the document.

### What changed since round three

- The worker's extension is now **0.2.50**, reloaded about eight hours before this run. The
  0.2.43 build that round three saw is gone. This worktree's repair is 0.2.45, and main is at 0.2.51.
  I did not compare the worker's files byte for byte with either, so I cannot say the repair is
  what runs on the worker. The coordinator must settle which build carries the fix before any
  LT-997/998/999 status changes.
- Earlier fixture failures came from addresses that no longer belonged to the Mac (for example
  192.168.0.156). This run served the fixture on 192.168.0.95 and it loaded in Windows.

### Current disposition of every check

| Check | Result on Windows 0.2.50 | Still needed |
| --- | --- | --- |
| 1 — keyboard/Enter | **PARTIAL (corrected 2026-11-14; first recorded as PASS).** Tab, Tab, Shift+Tab moved focus as expected; Tab reached the link; Enter activated it once with URL change. But several Tab presses were refused with a `chrome-extension://` error and only succeeded on retry, and Check 1 requires every press to return `applied:true`. That defect is now filed as LT-1091. | Every press `applied:true` (LT-1091 repaired, then rerun). |
| 2 — tablet viewport | **PARTIAL (corrected 2026-11-14; first recorded as PASS).** What passed: emulation persistence, responsive menu and reset. 768×1024 held across reads and an unrelated command; the Menu button showed and opened the nav; reset returned width 2034. What did not: the required wide-table scroll was not performed (overflow was only seen), and viewport reads fail while zoom is 200% (**LT-1000**). | Perform the table scroll. Rerun at zoom 2 once LT-1000 is repaired. Height returned 920 against 976 (debugger-attached difference, as in round one). |
| 3 — real zoom | **PASS.** 200% per-tab read back; reset to 100% per-origin with no restoration failure. | — |
| 4 — failure/retry/idempotency | **PARTIAL (relabelled 2026-11-14).** Passed: successful dedupe and a deliberate new-key press. Same-key retry returned deduplicated:true with count still 1; new key activated again (count 2). Stale-target press denied and not run; zoom and emulation survived it. | A real mid-dispatch failure of an Enter with zoom and emulation active was not produced. |
| 5 — existing operations | **PASS.** Ordinary click with URL change navigated once; fill_form wrote and verified both benign fields; the negative secure-fill gate was denied (`credential_not_authorized:origin_not_authorized`), not run. | A successful saved-login fill was not attempted and is not claimed. |
| 6 — Dingley | **NOT RUN.** No Dingley tab was touched. Dingley tabs were open on the worker and were left alone. | Explicit instruction from James to rerun the deferred Dingley development/UAT scripts. |

Window bounds (LT-999 read path): on 0.2.50 the window read returns width 2048, height 1104 with
left and top at 0. The window holds fifteen of James's other tabs, and none were resized.

### Defect filed

**LT-1000** (P2, OPEN) is in the remediation register: with 200% zoom and 768×1024 emulation
active, viewport reads return `browser_tab_viewport_dimensions_mismatch` although the emulation is
correct. The cause is established in source: the viewport command asserts the CSS-pixel
`innerWidth` against the requested size after reads too, and zoom 200% halves that width. The
register entry cites the lines; a live run against the merged build is still needed.

### Whole-suite result

Not rerun in this run. Host load average was 55 at 17:38 (the runbook waits for below 30). The
round-three result (1 failure of 35,384 tests) stands as the last recorded run and is still open.

### Runtime and cleanup

- Windows fixture tab created and closed (`browser.close_tab`, closed:true, 15 other tabs remain).
- Temporary fixture server stopped, its port confirmed closed, and its temp directory removed. Its
  log and source are kept in `docs/plans/2026-10-27-browser-input-controls_evidence/round4/`.
- No dev app was launched in this run. Nothing was committed, staged, branched or renamed.
- Receipts and audit IDs: `docs/plans/2026-10-27-browser-input-controls_evidence/round4/windows-receipts.json`
  in the queue worktree.
## Evidence run — 2026-11-11 (Plan Queue resume, fixture on ct-test-mac, extension 0.2.51)

**Status: checks 3 and 5 pass; checks 1, 2 and 4 are PARTIAL (each has a live defect still open:
LT-1091 for 1, LT-1000 for 2, and the one failure shape not yet produced for 4); acceptance is
still OPEN.** Check 6 is not run (Dingley boundary). Defect LT-1000 is reproduced live; a new
defect LT-1091 is filed. Nothing here closes the document, and it keeps its name.

### Runtime and routing

- Left `computer` out; the gateway opened the fixture on **ct-test-mac** (node `5d248cbd-0d69-4a43-8ac2-8ee4fa1c4e7c`).
  Both browser computers now report extension **0.2.51** (windows-pc `0.2.51`, reloaded 11 November; the 0.2.50 of the
  last run is gone). This worktree's manifest is 0.2.51 and its `background.js` is byte-identical to the root
  checkout's (SHA-256 `bf8a3312…3735`). The remote machine's own file was not read, so the version number is the link.
- Harmless fixture from the earlier rounds (two text fields, counted link, responsive menu, 1600 px table) served on
  `http://192.168.0.96:18752/`; only that new tab was used and it was closed (`closed:true`). No real login, secret,
  Dingley page or KPI was touched. No Windows tab was touched this run.
- Baseline before any change: viewport 1512×691, zoom factor 1 per-origin, no emulation. The tab id stayed the same
  throughout. Receipts: `docs/plans/2026-10-27-browser-input-controls_evidence/round5/receipts.json` (queue worktree).
- **No dev app was launched.** Every check here goes through the coordinator's existing worker connections and the
  extension, as in the 7 November run, so a dev app would add nothing; nothing was left running for the same reason.
  The task's isolated port 9725 was confirmed unused.
- Activation authority for Enter was the same automatic per-action approval as before (the calls returned
  `allowed` with no manual approval prompt); I did not re-query the grant rows this run.

### Results

| Check | Result on ct-test-mac 0.2.51 | Still needed |
| --- | --- | --- |
| 1 — keyboard/Enter | **PARTIAL — LT-1091 open.** The sequence works, but its expected result (every press `applied:true`) was not met: two second presses were refused by Chrome and only a new key succeeded. What worked: Tab → `#first`, Tab → `#second`, Shift+Tab → `#first`, Tab → `#second`, Tab → `#harmless-link` (read-back shows tag, id, href only; no field values). Enter with hint `activate the harmless link` navigated to `/activated` (server count 1). Typing `hello`/`world` afterwards worked, so no modifier is stuck. Same tab throughout. | Two second-presses were refused by Chrome (LT-1091). |
| 2 — tablet viewport | **PARTIAL — LT-1000 open.** Tablet width alone passes; the combination with 200% zoom fails (see Defects). What worked: Set 768×1024 → `tab_emulation`, requested = actual 768×1024. At that width the media query matched, the Menu button showed, a real click opened the nav (`aria-expanded` true, nav display block), and the 1600 px table (client 752) scrolled to `scrollLeft` 300. Reset → `mode: reset`, back to 1512×691, no `restorationFailed`. Window-scope **read**: real bounds left 0, top 33, 1512×868, with the twelve other tab ids (LT-999 read path fixed). | Real window resize and its restore not exercised: the window holds twelve of James's other tabs. |
| 3 — real zoom | **PASS.** Factor 2 → 200%, per-tab, viewport 384×512 under emulation. Reset → factor 1/per-origin. An independent read afterwards: factor 1/per-origin, 1512×747. | — |
| 4 — failure/retry/idempotency | **PARTIAL.** Dedupe, new-key press and baseline retention passed; the mid-dispatch tab-kill/transport-drop failure was not produced. What worked: Enter with key A: one activation (count 1); same key again: `deduplicated:true`, count still 1. New key B on a fresh Tab-to-link: activated again (count 2). **Failure with baselines active:** with zoom 200% and 768×1024 emulation both on, a Tab expecting a URL change dispatched and failed `browser_click_no_effect` (`bb018a57-6a3a-4a8e-bf9f-5a5cd03dd0b0`); the same key again was suppressed (`press_key_prior_attempt_outcome_unknown`, `applied:false`); a zoom read then still showed factor 2/per-tab with viewport 384×512, and zoom reset then viewport reset restored 1/per-origin and 1512×691 with no restorationFailed. | The failure was a no-effect failure after dispatch, not a killed tab or transport drop mid-press. |
| 5 — existing operations | **PASS.** `navigate`, `type`, `fill_form` (verify value), `snapshot` and `screenshot` (readable, shows both values) worked; `health` advertises the `controls` block (press_key, set_viewport, set_zoom, handle_dialog). An ordinary click with `expectUrlChange` first timed out on its snapshot step (`browser_extension_command_timeout`, count unchanged, page unchanged); one retry navigated once (count 3). The secure-fill gate with a nonexistent placeholder was denied/not_run `credential_not_authorized:origin_not_authorized`. | A successful saved-login fill was not tried and is not claimed. The one-off click timeout was not reproduced. |
| 6 — Dingley | **NOT RUN.** | Explicit instruction from James to rerun the deferred Dingley development/UAT scripts. |

### Defects

- **LT-1000 (zoom + emulation mismatch): reproduced live.** At zoom 2 with 768×1024 emulation, both a viewport read and
  a viewport set fail with `browser_tab_viewport_dimensions_mismatch` (`81d3895a-1d45-49e2-a307-7fe49dfbd699`,
  `a59295b8-3b24-4b18-b7e7-c56fbd2f2d17`) while the page reports innerWidth 384, devicePixelRatio 2. Register entry updated.
  No `restorationFailed` occurred, but the zoom-plus-emulation case is a genuine failure, so check 2 stays
  PARTIAL until LT-1000 is fixed and rerun. Check 1 likewise stays PARTIAL until LT-1091's acceptance (ten consecutive
  applied Tabs) is met.
- **LT-1091 (new): `press_key` refused by Chrome on a quick second press.** `Cannot access a chrome-extension:// URL of
  different extension`, 2 of 2 times on a fresh page after the first Tab landed in `#first`; a new key succeeded; a
  6-second pause before the second Tab succeeded in the one trial. Cause not established. The screenshot shows a
  password-manager icon inside the first field, which makes a foreign extension a candidate, not a finding.

### Not done, and why

- Whole suite, lint and builds were **not rerun**: no source or test file changed in this run (register and evidence
  files only), host load average was 46–74, and the runbook says not to run the suite above 30. The last full-suite
  record (round three, 1 failure in 35,384) stands and is still open.
- No fix for LT-1000 or LT-1091 was made; this task is a live-check pass and the fix needs its own plan and rerun.
- The real window resize/restore on a shared window, and a killed-tab mid-press failure, were not exercised.

### Cleanup

Fixture tab closed; fixture server stopped and port 18752 confirmed closed; its request log kept in `round5/`. No
dev app, database, browser binary or copied source tree was created. Nothing was committed, staged, branched, stashed or renamed.

## Evidence run — 2026-11-14 (Plan Queue resume, fixture on windows-pc, extension 0.2.51)

**Status: checks 3 and 5 pass; checks 1, 2 and 4 are PARTIAL, each held back by a live defect (LT-1091 for 1 and 4, LT-1000 for 2);
check 6 is not run (Dingley boundary). Acceptance is still OPEN and this document keeps its name.** This run found that LT-1091 is
wider than "second key press": see Defects.

*Renumbered 2026-11-14: the `press_key` defect was filed as LT-1018, but main had meanwhile used LT-1018 for an unrelated cost-event defect, so it is now LT-1091 here and in the register. Every reference in this document was updated to match.*

### Runtime and routing

- Left `computer` out; the gateway chose **windows-pc** (node `bb62e3ee-ccd7-4ea4-93f1-4ac0a0cd04be`), extension **0.2.51**, the same bundle
  as this worktree's manifest and as the 11 November ct-test-mac run. No source in this worktree has changed since that run
  (`git log` for `resources/browser-extension` ends at 7 November), so these are results for the same code, on the other computer.
- Fixture rebuilt (the earlier fixture files were not in this worktree): a small page with two text fields, a harmless link to a
  server-counted `/activated` page, a responsive menu (collapses under 800 px) and a 1600 px table, plus two variants: `/noicon` (same
  fields carrying password-manager ignore hints) and `/nofields` (the counted link and twelve plain links, no text fields). Served from
  this Mac on `http://192.168.0.96:18752/` and opened only in the Windows shared browser through `browser.find_or_open`. Source and
  request log: `docs/plans/2026-10-27-browser-input-controls_evidence/round6/` (root checkout and queue worktree).
- Baseline before any change: viewport 2032×919, zoom factor 1/per-origin, no emulation. Window read: left 1, top 1, 2048×1104 with
  eighteen of James's other tabs; **the window was never resized**. No Dingley page, credential, KPI or other user tab was touched.
- Activation authority for Enter: the calls returned `allowed` with no manual approval prompt (the same automatic per-action approval
  as earlier rounds); I did not re-query the grant rows this run.
- **No dev app was launched.** Checks run through the coordinator's existing worker connection and the extension; the isolated dev app
  has no paired worker and would add nothing here (the runbook now says to start one on the test Mac only when a check needs it).
  Ports 9725 and 18752 were confirmed unused at the end. Host load average was 8 at the start.

### Results

| Check | Result on windows-pc 0.2.51 | Still needed |
| --- | --- | --- |
| 1 — keyboard/Enter | **PARTIAL — LT-1091.** On `/nofields` (no text fields): Tab → harmless link, Tab → Link 1, Shift+Tab → harmless link, all `applied:true` with correct focus read-back (tag, id, text, href only). Enter with hint `activate the harmless link` and `expectUrlChange` navigated to `/activated`; the server counted exactly 1. Ten Tab presses in a row with no pause on twelve links: 10 of 10 `applied:true`. Typing `x` afterwards worked (no stuck modifier). The orange focus outline is visible in the screenshots. On the page with text fields, the second Tab (once focus is in `#first`) fails, 3 of 3 pages. | LT-1091 repaired, then ten consecutive Tabs through a page that has text fields. |
| 2 — tablet viewport | **PARTIAL — LT-1000.** Set 768×1024 → `tab_emulation`, requested = actual. Read at that width: media query matched, Menu button `inline-block`, nav hidden, table client 734 vs scroll 1600. A real click on Menu opened the nav (`aria-expanded` true, nav block); the table scrolled to `scrollLeft` 300 (set from the page, as in earlier rounds). Reset → `mode: reset`, back to **2032×919**, exactly the baseline. Window-scope **read**: real bounds, other tab ids listed (LT-999 read path fine). | LT-1000 repaired and rerun at zoom 2. Real window resize and restore not exercised: the window holds eighteen of James's tabs. |
| 3 — real zoom | **PASS.** Factor 2 → 200%, `per-tab`, previous 1/per-origin, viewport 384×512 under emulation. Screenshot at 200% shows readable enlarged controls and the focus outline. Reset → factor 1/per-origin; later independent read: factor 1/per-origin, 2032×919. | — |
| 4 — failure/retry/idempotency | **PARTIAL.** Enter key A: one activation (count 1); same key again `deduplicated:true`, `applied:true`, count still 1. Deliberate new key B on a fresh Tab-to-link: activated again (count 2). With zoom 2 and emulation both on, a Tab expecting a URL change failed `browser_click_no_effect`; the same key was suppressed (`press_key_prior_attempt_outcome_unknown`, `applied:false`); a zoom read still showed factor 2/per-tab, 384×512; zoom reset then viewport reset restored 1/per-origin and 2032×919. A **different failure** (attach refused, below) with the same baselines active left the emulation dropped and the viewport reset refused until the page was reloaded. | LT-1091 repaired so a refused attach does not strand the emulation. A killed tab or dropped transport mid-press was not produced. |
| 5 — existing operations | **PASS.** Ordinary click with `expectUrlChange` navigated once (count 3), `navigate`, `snapshot`, `screenshot` (readable), `fill_form` with read-back verify, `type` with read-back verify all worked; `query_elements` read the field values; `health` advertises the `controls` block (press_key, set_viewport, set_zoom). Secure fill with a nonexistent placeholder was denied/not_run `credential_not_authorized:origin_not_authorized`. | A successful saved-login fill was not tried and is not claimed. |
| 6 — Dingley | **NOT RUN.** | Explicit instruction from James to rerun the deferred Dingley development/UAT scripts. |

One note on a misleading failure that was my own setup: a click on the Menu button with `expectChange: {selector: "#nav"}` returned
`browser_click_no_effect` because the hidden nav's text does not change when it opens. The page text did gain "Nav item" and a page
read showed `aria-expanded` true. That is a poorly chosen expectation, not a product fault.

### Defects

- **LT-1091 (updated, wider than first filed).** While a text field holds focus, Chrome refuses every debugger attach on the tab with
  `Cannot access a chrome-extension:// URL of different extension`: `press_key`, `evaluate` and `screenshot` all fail the same way
  (non-debugger operations such as `query_elements` and `type` still work). It does not clear after a new key or an 8-second pause; a
  page reload clears it. Password-manager ignore hints on the fields did not help. With emulation active, the same state leaves the
  emulation dropped (viewport shows the full window at zoom 2) and the reset refused with `browser_tab_debugger_busy` until reload.
  A page with no text fields passed ten consecutive Tabs. Cause still unproven; register entry has the audit IDs and the test that
  would separate the candidates (repeat in a profile with other extensions off).
- **LT-1000 (reproduced a third time, now also on Windows 0.2.51).** Zoom 2 under 768×1024 emulation: viewport read fails
  `browser_tab_viewport_dimensions_mismatch` (`f506fbfc-00c0-43bb-8185-718b99dbb937`); after the zoom reset the read works.

### Not done, and why

- No source or test file changed in this run, so no suite, lint or build was run (the last full-suite record stands, still open).
- Real window resize/restore on a shared window, and a killed-tab mid-press failure, were not exercised.
- LT-1000 and LT-1091 are not fixed: this task is a live-check pass and each fix needs its own plan and a rerun on a repaired build.

### Cleanup

Fixture tab closed (`closed:true`); fixture server stopped and port 18752 confirmed closed; its temp directory under
`/tmp/aio-lt-queue-c5d7cc1e/` removed after the receipts were copied. No dev app, database, browser binary or copied source tree was created. Nothing was committed, staged, branched, stashed or renamed.

## Evidence run — 2026-11-14 (verification round 2 repair: code fixes, live recheck deferred)

**Status: the two live defects behind checks 1, 2 and 4 now have repairs in the queue worktree (extension 0.2.52), proven by
unit tests only. No live check was rerun, because 0.2.52 exists nowhere but this worktree; checks 1, 2 and 4 therefore stay
PARTIAL, checks 3 and 5 stay PASS, check 6 stays NOT RUN (Dingley boundary). Acceptance is still OPEN.**

The verifier's three findings were that checks 1, 2 and 4 cannot pass on the live build. All three trace to LT-1091 and LT-1000 in
`background.js`; this round fixes what the source and tests can prove and says plainly what remains.

### What changed (all in `resources/browser-extension/`, bundle 0.2.51 → 0.2.52)

| Finding | Change | Proof | What is NOT claimed |
| --- | --- | --- | --- |
| 2 — viewport read/set fails at 200% zoom plus 768×1024 emulation (LT-1000) | `assertTabViewportDimensions` now reads `chrome.tabs.getZoom` and compares `innerWidth`/`innerHeight` with the emulated size divided by the zoom factor, with one pixel of slack for Chrome's rounding (it runs after a viewport set/read and when a lost session is re-established). | New tests: read and set at zoom 2 and 1.25 succeed with `actual` 384×512 / 614×819; a negative case at zoom 2 with Chrome ignoring the emulation still fails `browser_tab_viewport_dimensions_mismatch`. With the fix neutralised the two zoom tests fail (checked), so they test the change. | Not run live: the live computers run 0.2.51. |
| 1 — second Tab fails once a text field has focus (LT-1091) | **Not fixed; cause still unproven.** A refused attach now fails as `browser_tab_debugger_attach_refused`, says the attach failed before anything was sent, and appends `Tab state: page <origin>, pending <origin>; debugger targets [type@origin, …]` (origins only, no path or query). Nothing sends the key until the attach succeeds, so the failure is honest about "key not sent". | New test: refused attach → that error, no `Input.dispatchKeyEvent`, evidence present, a query string and another tab's target not leaked. | The acceptance (ten consecutive Tabs through a page that has text fields, all `applied:true`) is **not** met and cannot be shown without a live rerun. The Tab-state evidence is there to separate the candidate causes on the next live run (a foreign extension frame in the tab's target list, or a pending foreign-extension URL). |
| 3 — refused attach leaves emulation dropped and viewport reset refused until reload | `set_viewport` with `reset: true` now succeeds (`mode: reset`, `previous` still shows the recorded emulation, `actual` read from the page) when no debugger session of ours can be had, because Chrome ends the emulation with the session that set it and the recorded intent is already cleared. A plain read or set in that state still fails `browser_tab_debugger_busy`. | New test: set 768×1024, lose the session, attach refused, Tab fails, reset returns ok with `actual` 1280×800. | A killed tab or dropped transport mid-press was still not produced live; this is the only live-only case left in check 4 (see deferred checks). |

The bundle hash and version are registered in `browser-extension-assets.spec.ts` (`'0.2.52'`), as that spec requires. The manifest
is 0.2.52. SHA-256 of `background.js` starts `5d5fae8e754e6e56`.

### Commands (queue worktree, all run from the worktree)

- `npm run test:quiet -- src/main/browser-gateway/browser-extension-assets.spec.ts src/main/browser-gateway`: 153 files, 2,384 tests passed.
- `npm run checks` (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer): all passed, twice (before and after the last extension edit).
- `npm run test:quiet` (full suite, run after the last extension edit): 3,716 files, 47,157 tests passed (exit 0). An earlier attempt was cut off by the tool's 10-minute foreground limit, not by a failure; the rerun ran detached and was polled to its end.

### Why no live recheck this round

The browser computers run the extension unpacked from their own repo checkouts, which update from the pulled branch; this worktree's
0.2.52 has not been merged or pushed (no push authority in this job), and an unattended worker may not load an extension by hand or
use this Mac's browser. The last live version seen on both computers was 0.2.51 (14 November runs above). No dev app was launched:
the three checks use the shared-browser extension, which a dev app does not have. Ports 9725 and the fixture port were not used.

### Deferred live checks (need extension 0.2.60 loaded on a browser computer)

Run on windows-pc or ct-test-mac with `computer` left out, using the fixture from `round6/` (two text fields, counted link, responsive menu, 1600 px table, plus `/nofields`):

1. **Check 1 rerun on 0.2.60 — Tab, Shift+Tab and Enter through a page with text fields.** Steps: open the fixture; ten `press_key` Tab presses with fresh idempotency keys and no pause, then Shift+Tab, then Tab to the link and Enter with `actionHint`. Expected: every press `applied:true`. If a press is refused, the error must be `browser_tab_debugger_attach_refused` with a `Tab state:` line; record that line verbatim in LT-1091 and use it to pick the cause (foreign extension frame in the target list versus a pending foreign URL). If it still fails the repair of LT-1091 itself is still to do; this document stays open.
2. **Check 2 rerun on 0.2.60 — tablet viewport under 200% zoom.** Steps: set 768×1024, `browser.set_zoom` factor 2, read and set the viewport again, then reset zoom and viewport. Expected: both return `tab_emulation` with `actual` 384×512, no mismatch; resets restore the recorded baseline with no `restorationFailed`.
3. **Check 4 rerun on 0.2.60 — a mid-press failure with baselines active.** Steps: with zoom 2 and 768×1024 emulation set, trigger a real mid-dispatch failure (close the tab from another call while an Enter is in flight, or drop the worker connection) and, separately, reproduce a refused attach. Expected: the failed call never reports `applied:true`; zoom and viewport resets still succeed (reset must now succeed even when the attach is refused); a same-key retry is suppressed (`press_key_prior_attempt_outcome_unknown`).

Cleanup this round: no tabs, servers, dev apps, databases or browser binaries were created. Nothing was committed, staged, branched, stashed or renamed.

## Evidence run — 2026-11-16 (Plan Queue resume after verification round 3)

**Status: the duplicate defect number is fixed. Checks 1, 2 and 4 stay PARTIAL/OPEN because the repaired extension still cannot be run on a browser computer. Checks 3 and 5 stay PASS (last live evidence 14 November, extension 0.2.51). Check 6 stays NOT RUN (Dingley boundary). Acceptance is OPEN and this document keeps its name.**

### Verifier finding 1 — LT-1091 was assigned twice: fixed

- Main's register already used LT-1091 twice for unrelated defects (worker auto-update stall; "of which helper agents" token undercount). The input-controls `press_key` defect had been renumbered to LT-1091 on 14 November without checking that.
- It is now **LT-1174** (reserved with `scripts/next-lt-id.mjs --reserve`). Updated in the queue worktree: the register index row and detail heading (with a renumbering note), the comments in `resources/browser-extension/background.js` and `browser-extension-assets.spec.ts`. The other two LT-1091 rows were left alone. **Wherever the dated sections above say LT-1091 for `press_key`, `Tab` or a refused debugger attach, read LT-1174.** I did not rewrite those sections.
- Editing comments in `background.js` changed its SHA-256 (prefix now `d5337e2659dd`, was `5d5fae8e754e`), so the 0.2.52 entry in `browser-extension-assets.spec.ts` was updated. 0.2.52 of this branch has never been loaded anywhere, so no published hash changed. `npm run test:quiet -- src/main/browser-gateway/browser-extension-assets.spec.ts` passes (1 file, 233 tests, exit 0).

### Verifier findings 2 and 3 — live checks still blocked

- Fresh `browser.health` (16 November): both browser computers (windows-pc, ct-test-mac) report the remote extension channel fresh, commands deliverable, empty queue. Their version was not printed in the remote entries; the 14 November runs saw 0.2.51 on both.
- **New finding: this branch's extension version collides with main.** Main's checkout is now at extension **0.2.54** (spec history lists 0.2.52 as `40e576ed8ccc`, 0.2.53, 0.2.54), and its `assertTabViewportDimensions` still has no zoom allowance, so the LT-1000 repair is not on main. This branch's repair is labelled 0.2.52 and was cut from an older main. When it lands the coordinator must merge main again and bump the bundle to a version above 0.2.54 (manifest plus a new append-only hash entry), otherwise the spec's duplicate-version and hash checks fail. I did not do this: it would be guesswork against a main that keeps moving, and merging is the coordinator's job.
- Nothing available to this worker can put a build on a browser computer: the extension is loaded unpacked from each computer's own checkout, which updates only from a pushed branch; no push authority; the worker's write grant on that folder is read-only (refused 27 October); loading an extension by hand into a shared browser or this Mac's browser is outside this job's authority. A dev app has no shared-tab extension, so it cannot stand in. No live control was run this round, so no viewport, zoom or window state was changed and no resets were issued.
- Check 1's real acceptance (ten consecutive Tabs through a page with text fields, all `applied:true`) therefore remains unmet. LT-1174's cause is still unproven.

| Check | Disposition 2026-11-16 |
| --- | --- |
| 1 | PARTIAL/OPEN. Needs the repaired build live, then ten consecutive Tabs on the fixture with text fields. |
| 2 | PARTIAL/OPEN. Needs the repaired build live: tablet emulation under 200% zoom, read and set, then resets. |
| 3 | PASS retained (14 November, 0.2.51). The repair does not touch zoom setting; rerun alongside check 2. |
| 4 | PARTIAL/OPEN. Needs a real mid-press failure and a refused attach with zoom and emulation active, on the repaired build. |
| 5 | PASS retained (14 November, 0.2.51); rerun on the repaired build for the retained-debugger path. |
| 6 | NOT RUN. Needs James's explicit instruction to rerun the deferred Dingley scripts. |

The three deferred reruns written under the 14 November repair round remain the exact steps; they need the repaired extension (bumped above 0.2.54) loaded on windows-pc or ct-test-mac.

### Cleanup

No dev app, fixture server, tab, database, browser binary or copied tree was created this round. Nothing was committed, staged, branched, stashed or renamed.

## Evidence run — 2026-11-18 (Plan Queue resume after the repair was set aside; windows-pc, extension 0.2.55)

**Status: OPEN, unchanged in substance. Checks 1, 2 and 4 stay PARTIAL because the two defects still reproduce on the build the browser computers run (0.2.55, from main). Checks 3 and 5 pass again. Check 6 is NOT RUN (Dingley boundary).** The capability repair (`capability-b15674a2-920c-4a5a-9ead-ec6b5324c22b_plan.md`, a test-only extension install route) was set aside; the original check stays open and no repaired build was loaded.

### Runtime and routing

- `list_remote_nodes`: windows-pc and ct-test-mac both connected, extension **0.2.55** (worker build commit `90c7dda64`, main's). This worktree's extension is **0.2.52** (cut from older main; main is now 0.2.55), so the branch repair is on neither computer. `install_test_browser_extension` is not in this session's tool list (running coordinator predates it), so the repair route was not available either. Nothing wrote to either computer's extension folder.
- Named `computer: "windows-pc"` (a browser computer; not this Mac). Fixture from `round6/` served from this Mac on `http://192.168.0.96:18752/`, one new tab opened and closed (`closed:true`). Baselines before any change: viewport 1584×723, zoom 1/per-origin, no emulation. No dev app launched (a dev app has no shared-tab extension). Host load average ~39 at the start; the work was a handful of gateway calls.
- Activation authority: calls returned `allowed` with no manual approval prompt (same automatic per-action approval as earlier rounds; grant rows not re-queried).

### Results

| Check | Result on windows-pc 0.2.55 | Still needed |
| --- | --- | --- |
| 1 | **PARTIAL — LT-1174 reproduces.** Tab → `A` "Nav item" `applied:true`; Tab → `INPUT#first` `applied:true` (read-back tag/id/type only). The third Tab, with focus in the text field, failed `Cannot access a chrome-extension:// URL of different extension` (audit `5eda16d3-6613-4469-b6e6-79c9959e13af`); a fresh key retry failed the same way (`b6fa6abf-fbbf-4697-8078-7bd7caa089e3`). 2 of 4 presses applied. | Repaired build live; ten consecutive Tabs through the page with text fields. |
| 2 | **PARTIAL — LT-1000 reproduces.** Set 768×1024: `tab_emulation`, requested = actual. Zoom 2: 200%, per-tab, viewport 384×512. Viewport read at zoom 2 failed `browser_tab_viewport_dimensions_mismatch` (`6cc506ad-56a7-4146-a71a-27a78cb9f37a`). Resets: zoom reset → 1/per-origin, viewport 768×1024; viewport reset → `mode: reset`, **1584×723**, exactly the baseline, no `restorationFailed`. Independent zoom read: factor 1/per-origin, 1584×723. | Repaired build (zoom allowance in `assertTabViewportDimensions`) live. Real window resize not exercised (window holds other tabs). |
| 3 | **PASS.** Factor 2 → 200%/per-tab; reset → 1/per-origin; later read confirms. | — |
| 4 | **PARTIAL.** Not rerun: the dedupe and baseline-retention cases passed on 0.2.51 (14 November) and no new code is live. The refused-attach case reproduced above; the mid-press killed-tab/dropped-transport case still has not been produced. | Repaired build live, then a refused attach and a real mid-press failure with zoom and emulation active. |
| 5 | **PASS (smoke).** `reload`, `click` with `expectUrlChange` (navigated once, snapshot shows `activations: 1`), `snapshot`, `set_viewport`/`set_zoom` read all behaved normally. `health` answered; its controls block was not re-read in full this run. Secure-fill gate not rerun. | Saved-login fill is not claimed. |
| 6 | **NOT RUN.** | Explicit instruction from James to rerun the deferred Dingley scripts. |

### Prerequisite for the three PARTIAL checks

A build carrying the LT-1000 and LT-1174 evidence changes must be loaded on a browser computer. The extension loads unpacked from each computer's own checkout and updates only from a pushed branch; the file-transfer roots there are read-only; no push authority. When this branch lands, the coordinator must bump the bundle above 0.2.55 (manifest plus a new append-only hash entry in `browser-extension-assets.spec.ts`), merging main first. Then run the three deferred reruns written under the 14 November repair round.

### Cleanup

Fixture tab closed; fixture server stopped; ports 18752 and 9725 confirmed closed; temp directory removed. No dev app, database, browser binary or copied tree created. Nothing committed, staged, branched, stashed or renamed.

## Evidence run — 2026-11-19 (Plan Queue resume; windows-pc, extension 0.2.56)

**Status: OPEN, unchanged in substance. Checks 1, 2 and 4 stay PARTIAL: LT-1174 and LT-1000 both reproduce live on the build the browser computers run (0.2.56, main). Checks 3 and 5 pass again (smoke). Check 6 is NOT RUN (Dingley boundary).** The capability repair (`capability-b15674a2-920c-4a5a-9ead-ec6b5324c22b_plan.md`) is still not usable, so no repaired build was loaded and the original checks stay open.

### Runtime and routing

- `list_remote_nodes` (19 November): windows-pc and ct-test-mac connected, both extension **0.2.56**, worker build `4b4a440ce` (main). This branch's extension is 0.2.52 (older than main), so the branch repair is on neither computer. Main's `background.js` (0.2.56) still has the strict `assertTabViewportDimensions` (no zoom allowance, `resources/browser-extension/background.js:4450`) and no `browser_tab_debugger_attach_refused`, so neither repair is on main either.
- The test-install tools (`install_test_browser_extension`, `restore_test_browser_extension`) are not in this session's tool list (ToolSearch returned nothing), and their source (`src/worker-agent/worker-extension-test-install.ts`) is not on main. The parent plan's status says it waits on capability repair 7d41221e, which has not landed either. Nothing wrote to a browser computer's extension folder.
- Named `computer: "windows-pc"`. Fixture from `round6/` served from this Mac on `http://192.168.0.96:18752/` (loaded in Windows), one tab used and closed (`closed:true`, 12 other tabs remain). No dev app launched (a dev app has no shared-tab extension). Host load average ~10.
- Baseline before any change: viewport 1664×816, zoom 1/per-origin, no emulation. Activation authority: all calls returned `allowed`, no manual approval prompt. No Dingley page, credential, KPI or other user tab was touched.

### Results

| Check | Result on windows-pc 0.2.56 | Still needed |
| --- | --- | --- |
| 1 | **PARTIAL — LT-1174 reproduces.** Tab → `A` "Nav item" `applied:true`; Tab → `INPUT#first` `applied:true` (read-back tag/id/type only, no value). Third Tab, with focus in the text field, failed `Cannot access a chrome-extension:// URL of different extension` (audit `fa3180fb-d320-4e07-8a05-7663b50775ea`). 2 of 3 presses applied. | Repaired build live; ten consecutive Tabs through the page with text fields. |
| 2 | **PARTIAL — LT-1000 reproduces.** With focus left in the text field, a viewport set failed `browser_tab_debugger_busy: viewport session is unavailable.` (`27f4df9c-8b44-4325-9b1a-d35dbd2a48a3`), the wider LT-1174 shape. After a page reload: set 768×1024 → `tab_emulation`, requested = actual. Zoom 2 → 200%, per-tab, viewport 384×512. Viewport read at zoom 2 failed `browser_tab_viewport_dimensions_mismatch` (`6e5d6df2-4181-44c2-b4b0-5212c323b91a`). Zoom reset → 1/per-origin (viewport 768×1024); viewport reset → `mode: reset`, **1664×816**, exactly the baseline, no `restorationFailed`. Independent zoom read: factor 1/per-origin, 1664×816. | Repaired build (zoom allowance in `assertTabViewportDimensions`) live. Real window resize not exercised (window holds other tabs). |
| 3 | **PASS.** Factor 2 → 200%/per-tab; reset → 1/per-origin; independent read confirms. | — |
| 4 | **PARTIAL.** Not rerun in full: dedupe, new-key press and baseline retention passed on 0.2.51 (14 November). The refused-attach case reproduced (above, and it blocked the viewport set until reload). A real mid-press failure (killed tab or dropped transport) with zoom and emulation active was still not produced, and no repaired build is live. | Repaired build live; refused attach plus a real mid-press failure with zoom and emulation active. |
| 5 | **PASS (smoke).** `find_or_open`, `reload`, `snapshot`-class reads, `set_viewport`/`set_zoom` read behaved normally. Click/type/fill/credential gate not rerun this round. | A saved-login fill is not claimed. |
| 6 | **NOT RUN.** | Explicit instruction from James to rerun the deferred Dingley scripts. |

### Why the three PARTIAL checks cannot pass yet

Same prerequisite as 14, 16 and 18 November: a build carrying the LT-1000 and LT-1174 evidence changes must be loaded on a browser computer. The extension loads unpacked from each computer's own checkout, updated only from a pushed branch; the file-transfer roots there are read-only; the sanctioned test-install route has not landed; this job has no push authority. When the branch lands, the coordinator must merge main and bump the bundle above 0.2.56 (manifest plus a new append-only hash entry in `browser-extension-assets.spec.ts`). Then run the three deferred reruns written under the 14 November repair round.

### Not done, and why

- No source or test file changed in this run, so no suite, lint or build was run.
- The LT-1000 and LT-1174 fixes are unchanged from the 0.2.52 branch repair (unit-test proof only).

### Cleanup

Fixture tab closed; fixture server stopped and port 18752 confirmed closed; `/tmp/aio-lt-queue-c5d7cc1e` deleted. No dev app, database, browser binary or copied tree created. Nothing committed, staged, branched, stashed or renamed.

## Evidence run — 2026-11-22 (Plan Queue resume; windows-pc, extension 0.2.59)

**Status: OPEN, unchanged in substance. Checks 1, 2 and 4 stay PARTIAL: LT-1174 and LT-1000 both reproduce live on the build the browser computers run (0.2.59, main). Checks 3 and 5 pass (smoke). Check 6 is NOT RUN (Dingley boundary).** The capability repair (`capability-b15674a2-920c-4a5a-9ead-ec6b5324c22b_plan.md`) was resumed from "set aside" but is still not usable from this session, so no repaired build was loaded and the original checks stay open.

### Runtime and routing

- `list_remote_nodes` (22 November): windows-pc and ct-test-mac connected, both extension **0.2.59**, worker build `f1c97e0c…` (main). This branch's extension is 0.2.52, so the branch repair is on neither computer. Root main's `background.js` (0.2.59) still has no `browser_tab_debugger_attach_refused` and no zoom allowance in the viewport assertion, so neither repair is on main.
- The repair's source (`src/worker-agent/worker-extension-test-install.ts`, `extension-test-install-service.ts`, tool registration in `orchestrator-node-connection-tools.ts`) now exists in the root checkout, but `install_test_browser_extension` / `restore_test_browser_extension` are **not in this session's tool list** (ToolSearch found nothing), so the running coordinator predates it. The workers' build `f1c97e0c` was not shown to contain it either. Even if they were available, the worker refuses a test version not strictly above the folder's current 0.2.59, and this branch is 0.2.52. Nothing wrote to either computer's extension folder.
- Named `computer: "windows-pc"` (a browser computer; not this Mac). Fixture from `round6/` served from this Mac on `http://192.168.0.96:18752/` (loaded in Windows). `find_or_open` matched an existing tab already on that URL (a leftover fixture tab, profile 0b779001) rather than creating one; it was used and then closed (`closed:true`, 8 tabs remain). No dev app launched (a dev app has no shared-tab extension). Host load average 13 at the start.
- Baseline before any change: viewport 1664×816, zoom 1/per-origin, no emulation. Activation authority: all calls returned `allowed`, no manual approval prompt. No Dingley page, credential, KPI or other user tab was touched.

### Results

| Check | Result on windows-pc 0.2.59 | Still needed |
| --- | --- | --- |
| 1 | **PARTIAL — LT-1174 reproduces.** Tab → `A` "Nav item" `applied:true` (audit `ddf19a0e-f123-4f78-96b1-d25b9d31e805`); Tab → `INPUT#first` `applied:true` (`0c10361e-c8ff-4490-b4a1-0f7fb9f91380`, read-back tag/id/type only, no value). Third Tab, with focus in the text field, failed `Cannot access a chrome-extension:// URL of different extension` (`3a95af72-b6a9-45e8-9424-d39a8d248e63`). 2 of 3 presses applied. Shift+Tab, Enter and the ten-Tab run were not attempted: the fixture's no-text-field page passed them on 0.2.51 (14 November) and nothing in the extension changed. | Repaired build live; ten consecutive Tabs through the page with text fields. |
| 2 | **PARTIAL — LT-1000 reproduces.** After a page reload (clears the LT-1174 state): set 768×1024 → `tab_emulation`, requested = actual (`b3ed615b-2ec7-4b4d-8709-0bca9790b62b`). Zoom 2 → 200%, per-tab, viewport 384×512 (`db0504da-2069-4f39-a15e-f159aec27bc8`). Viewport read at zoom 2 failed `browser_tab_viewport_dimensions_mismatch` (`fb03d1a5-7750-450b-94a6-9ef0d13389e8`). Zoom reset → 1/per-origin (viewport 768×1024); viewport reset → `mode: reset`, **1664×816**, exactly the baseline, no `restorationFailed`. | Repaired build (zoom allowance in `assertTabViewportDimensions`) live. Real window resize not exercised (the window holds other tabs). |
| 3 | **PASS.** Factor 2 → 200%/per-tab, previous 1/per-origin; reset → factor 1/per-origin. Independent read afterwards: factor 1/per-origin, width 1664 (height read 872 against 816 — the debugger-banner difference recorded in earlier rounds, with no emulation active). | — |
| 4 | **PARTIAL.** With zoom 2 and emulation both on, a Tab with `expectUrlChange` failed `browser_click_no_effect` (`ba670623-3ad0-4a5d-88d5-c6792af48f2a`); the same key again was suppressed (`applied:false`, `deduplicated:true`, `press_key_prior_attempt_outcome_unknown`, `dc01c139-d4db-47b3-9736-061b3fc0bfd9`); a zoom read still showed factor 2/per-tab, 384×512; zoom reset then viewport reset restored the baseline. Refused-attach case: reproduced in check 1 above. A real mid-press failure (killed tab or dropped transport) and a successful-first-press dedupe were not produced this run (dedupe passed 0.2.51, 14 November). | Repaired build live; refused attach plus a real mid-press failure with zoom and emulation active. |
| 5 | **PASS (smoke).** `find_or_open`, `reload`, `set_viewport`/`set_zoom` read, `close_tab` behaved normally; `browser.health` still advertises the `controls` block (press_key, set_viewport; the zoom entry was past the read cut-off of the saved output). Click/type/fill/credential gate not rerun. | A saved-login fill is not claimed. |
| 6 | **NOT RUN.** | Explicit instruction from James to rerun the deferred Dingley scripts. |

### Why the three PARTIAL checks cannot pass yet

Same prerequisite as 14, 16, 18 and 19 November: a build carrying the LT-1000 and LT-1174 evidence changes must run on a browser computer. The extension loads unpacked from each computer's own checkout and updates only from a pushed branch; the file-transfer roots there are read-only; this job has no push authority. The sanctioned test-install route's code is now in the root checkout but is not live in the running coordinator (tools absent). When this branch lands, the coordinator must merge main and bump the bundle above 0.2.59 (manifest plus a new append-only hash entry in `browser-extension-assets.spec.ts`), then run the three deferred reruns written under the 14 November repair round.

### Not done, and why

- No source or test file changed in this run, so no suite, lint or build was run.
- The LT-1000 and LT-1174 fixes are unchanged from the 0.2.52 branch repair (unit-test proof only).

### Cleanup

Fixture tab closed; fixture server not listening (port 18752 confirmed closed); `/tmp/aio-lt-queue-c5d7cc1e` deleted. No dev app, database, browser binary or copied tree created. Nothing committed, staged, branched, stashed or renamed.

## Merge note — 2026-11-22 (main merged into the branch; extension renumbered to 0.2.60)

Main had already used extension versions 0.2.52 to 0.2.59, so the branch repair (LT-1000 zoom-aware viewport check, LT-1174 attach-refused message and viewport reset) is now registered as **0.2.60** (`manifest.json` and `BACKGROUND_BUNDLE_HISTORY['0.2.60']`, hash `c57ab669e6d1` over `background.js`, `codex-device-handoff.js` and `browser-session-claims.js`). The three deferred checks above are retitled "on 0.2.60"; their steps and expected results are unchanged. Register rows LT-1000 and LT-1174 now say 0.2.60. Still unit-test proof only; no live check was rerun in this merge step.

## Evidence run — 2026-11-22 (verification round 1 response; no live rerun possible)

**Status: OPEN, unchanged. Checks 1, 2 and 4 stay PARTIAL; checks 3 and 5 stay PASS (smoke, 22 November, 0.2.59); check 6 stays NOT RUN (Dingley boundary).**

The verifier's two findings are the same blocker seen twice, not a code fault:

1. **Check 1 acceptance (ten consecutive Tabs through text fields, all `applied:true`) is unmet.** True. LT-1174 is OPEN in the register. The 0.2.60 source change only makes a refused attach explicit (`browser_tab_debugger_attach_refused` with a `Tab state:` line) and lets a viewport reset succeed; it does not claim to make the attach succeed. The cause is still unproven (foreign extension frame versus pending foreign URL). I did not change `background.js` again: any further "fix" would be a guess with no live run to separate the candidates, which the register's own required test (repeat Tab/Tab/Tab with every other extension disabled) can only answer on a browser computer.
2. **Neither browser computer runs 0.2.60.** Confirmed with `list_remote_nodes` on 22 November: windows-pc and ct-test-mac both report extension **0.2.59**, worker build `f1c97e0c…`, extension folders are each computer's own repo checkout (`C:\Users\shutu\Documents\Work\orchestrat0r\ai-orchestrator\resources\browser-extension`; `/Users/suas/work/orchestrat0r/ai-orchestrator/resources/browser-extension`). Root main's manifest is also 0.2.59. This branch's 0.2.60 reaches them only after it is merged and pushed (no push authority in this job) and each extension is reloaded. `install_test_browser_extension` is still absent from this session's tools (ToolSearch found nothing), and the file-transfer roots on both computers are read-only for the extension folders. Nothing was written to either computer, no tab was opened, no viewport or zoom state was changed, so no resets were issued.

### Commands (queue worktree)

- `npm run test:quiet -- src/main/browser-gateway/browser-extension-assets.spec.ts`: 1 file, 245 tests passed (exit 0).
- No source file changed this round, so the full suite and `npm run checks` were not rerun (last full pass was on 0.2.52 before the main merge; the merge note above records the 0.2.60 renumbering).

### What is missing (the only way forward)

Merge and push this branch so both computers pull 0.2.60 and reload the extension (or land the test-install route and make its tools available), then run the three deferred reruns written under the 14 November repair round. If Tab still fails there, record the `Tab state:` line verbatim in LT-1174 and pick the cause from it.

Cleanup: nothing created (no tab, fixture server, dev app, database, browser binary or copied tree). Nothing committed, staged, branched, stashed or renamed.


## Evidence run — 2026-12-07 (Plan Queue resume; windows-pc, extension 0.2.64, the build that carries the repairs)

**Status: checks 1, 2, 3 and 5 PASS on the live Windows build; check 4 PASSES except one case that cannot be produced from the gateway (a tab killed while a key press is in flight); check 6 is NOT RUN (Dingley boundary). Acceptance is still OPEN only for check 6 and that one check 4 case.** This is the first live run on a build that contains the LT-1000 and LT-1174 changes: both computers report extension **0.2.64** (worker build `83d50250c…`, main), and this branch is level with main (no commits of its own, `background.js` identical to main).

### Runtime and routing

- `list_remote_nodes` (7 December): windows-pc and ct-test-mac connected, both extension **0.2.64**. Main's `background.js` has the zoom-aware `assertTabViewportDimensions` (`resources/browser-extension/background.js:4987`) and `browser_tab_debugger_attach_refused`. Nothing was installed or written to either computer; `install_test_browser_extension` was not needed.
- Named `computer: "windows-pc"`. The round-six fixture (two text fields, counted link, responsive menu, 1600 px table) was served from this Mac on `http://192.168.0.96:18752/`; it loaded in Windows. Baseline before any change: viewport 2032×919, zoom 1/per-origin, no emulation, window left 1 / top 1 / 2048×1104 holding 28 of James's other tabs (never resized).
- Activation authority for Enter: every call returned `allowed` with no manual approval prompt (the same automatic per-action approval as earlier rounds); grant rows not re-queried. No Dingley page, credential, KPI or user tab was touched. No dev app was launched (a dev app has no shared-tab extension). Host load average 5.9 at the start.
- Receipts and audit IDs: `docs/plans/2026-10-27-browser-input-controls_evidence/round7/receipts.json` (queue worktree), plus the fixture request log.

### Results

| Check | Result on windows-pc 0.2.64 | Still needed |
| --- | --- | --- |
| 1 — keyboard/Enter | **PASS.** Ten consecutive Tab presses (fresh key each, no pause) through the page with text fields, **10 of 10 `applied:true`**, three of them starting from a focused text field (the failure that hit 3 of 3 on 0.2.51, 0.2.56 and 0.2.59). Focus read-back shows tag/id/text/href only, no field values. Shift+Tab returned focus to `#harmless-link`. Enter with hint `activate the harmless link` + `expectUrlChange` navigated to `/activated`; server count 1. Tab ids and tab unchanged; `browser.type` 'hello' with value read-back then worked, so no modifier is stuck. Orange 4 px focus outline visible in the screenshot. | — |
| 2 — tablet viewport | **PASS.** Set 768×1024 with a text field focused: `tab_emulation`, requested = actual 768×1024. At that width the media query matched, Menu button `inline-block`, nav `none`; a real click on Menu opened it (the next Tab landed on "Nav item", which is only focusable when shown; `aria-expanded` true, nav `block`); the 1600 px table (client 734) scrolled to `scrollLeft` 40 with real ArrowRight presses on the focused container. **LT-1000 case:** with zoom 2 on top, viewport **read** succeeded (actual 384×512, emulation 768×1024) and viewport **set** succeeded (actual 384×512). Zoom reset → 1/per-origin, 768×1024; viewport reset → `mode: reset`, **2032×919 = baseline**, no `restorationFailed`. Window-scope **read**: real bounds 1/1, 2048×1104, 28 other tab ids. | The optional real window resize/restore was not exercised: the window holds 28 of James's tabs. |
| 3 — real zoom | **PASS.** Factor 2 → 200%, `per-tab`, previous 1/per-origin, viewport 1016×459 (no emulation); screenshot at 200% under emulation shows readable enlarged controls. Reset → factor 1/per-origin, viewport 2032×919. | — |
| 4 — failure/retry/idempotency | **PASS for everything the gateway can produce.** Enter key A: one activation (count 1); same key again `deduplicated:true`, count still 1. Deliberate new key B on a fresh Tab-to-link: activated again (count 2). With zoom 2 and 768×1024 emulation both on, a Tab with `expectUrlChange` failed `browser_click_no_effect`; the same key was suppressed (`applied:false`, `deduplicated:true`, `press_key_prior_attempt_outcome_unknown`, never pressed again); zoom and viewport reads afterwards still showed factor 2/per-tab and emulation 768×1024, and zoom reset then viewport reset restored the baseline. Closed-target case: with both baselines set, the tab was closed and an Enter sent at the closed target, denied/not_run `profile_target_or_url_not_found`, count unchanged at 2; a reopened tab read zoom 1/per-origin, 2032×919. | **Not produced:** a tab killed while a key press is in flight, and a refused debugger attach (no longer occurs: see LT-1174). The gateway offers no way to trigger either deliberately. |
| 5 — existing operations | **PASS.** `fill_form` wrote and verified both benign fields; `snapshot` and `screenshot` returned the correct, readable page; an ordinary `click` with `expectUrlChange` navigated once (count 3); `navigate` reached `/phase-five`; `browser.health` lists the `controls` block (press_key, set_viewport with windowScope, set_zoom). `browser.fill_credential` with an obvious nonexistent placeholder was denied/not_run `credential_not_authorized:origin_not_authorized`. | A successful saved-login fill was not tried and is not claimed. |
| 6 — Dingley | **NOT RUN.** | Explicit instruction from James to rerun the deferred Dingley development/UAT scripts. |

### Defects

- **LT-1000: fixed, confirmed live on 0.2.64.** The zoom-2-under-emulation read and set both succeed. Register row and detail updated.
- **LT-1174: not reproduced on 0.2.64.** Fourteen Tab presses over two page loads, six starting from a focused text field, plus a viewport set, a zoom change and five more Tabs with `#first` focused, all succeeded; no `browser_tab_debugger_attach_refused` appeared, so the new `Tab state:` evidence was never produced. I did not find what changed between 0.2.59 and 0.2.64 and did not run the other-extensions-disabled test, so the cause is still unproven. The register row says so; ct-test-mac and a field with a password-manager icon were not tried.
- No new defect found; no new register ID was reserved.

### Not done, and why

- No source or test file changed in this run, so no suite, lint or build was run.
- The real window resize/restore and the in-flight tab kill were not exercised (see the table).
- This branch has no commits of its own: the earlier repair was merged to main.

### Cleanup

Both fixture tabs closed (`closed:true`); fixture server stopped (process gone, port 18752 refuses connections); `/tmp/aio-lt-queue-b7d343fb` deleted. No dev app, database, browser binary or copied tree created. No browser extension was installed, so no restore was needed. Nothing committed, staged, branched, stashed or renamed.

### Deferred live checks

#### Check 6 — Dingley pages where authorised

Closed on 11 December 2026: James's recorded answer gave the explicit instruction, and the checks ran on the Dingley development dashboard (signed in) and the UAT sign-in page (see the 11 December Check 6 section). Nothing remains deferred here.

#### Check 4 — a tab killed while a key press is in flight

Closed on 11 December 2026 by the connection-drop route (see the 11 December section): with zoom 2 and 768×1024 emulation active, the worker's relay was cut after the extension acknowledged the press; the call failed without `applied:true`, the same-key retry was suppressed, and both resets succeeded. Nothing remains deferred here. A literal tab close mid-press would need an extension change and is not claimed.

## Evidence run — 2026-12-11 (Plan Queue resume; Check 4 in-flight failure on the test Mac's disposable browser, extension 0.2.65)

**Status: Check 4's last open case now passes. Checks 1, 2, 3, 4 and 5 carry "Passed" marks; Check 6 is NOT RUN and needs James's explicit instruction (Dingley boundary).** The test-owned press-interruption control (capability repair 70483d69, now on main and in this branch) worked as designed. It cuts the owned test worker's relay once the extension acknowledges a press, so the press result is lost. It does not close the tab: the extension runs commands one at a time, so a close sent mid-press would only queue behind it.

### Runtime and routing

- Copy of this checkout (tree `eb40a4d9…`) started with `dev-app.js start --port 9802 --mac --remote-only` on **ct-test-mac**; no computer was busy. Disposable worker `lt-disposable-tls-worker` with a Chrome for Testing browser (verified TLS, test browser `running`, extension **0.2.65**), started with `disposable-worker.js prepare/start --test-browser`. No real browser, no windows-pc, no Mac browser, no Dingley page or credential was used.
- Fixture: a small `node:http` server on the test Mac's `127.0.0.1:18902` (one link, two text fields, a beacon counting keydowns at `/key`, `/metrics`). The press was made through a session created inside the copy (`createInstance`, claude, yolo, `browserToolsMode: 'eager'`), so it used the copy's own `browser.*` tools; its spawn had the Browser Gateway MCP (health reported 61 of 61 tools, schema match).
- Baseline before any change: viewport 756×413 (356 once the debugger was attached; the same debugger-banner difference as earlier rounds), zoom 1/per-origin, no emulation.

### Results

| Step | Result |
| --- | --- |
| Set 768×1024 | `tab_emulation`, requested = actual 768×1024 (`ab7caf9c-b1e8-40f8-a586-873fff3073b3`). |
| Zoom 2 on top | 200%, per-tab, viewport 384×512 (`548cfab1-3886-4b89-bbc6-43de22f1ee10`); both reads afterwards agree. |
| Arm | `success:true`, `state:'armed'`, one-shot, delayMs 0. |
| Refusals | A made-up target: `PRESS_INTERRUPTION_REFUSED target_not_found`. A second arm while armed: `already_armed`. `delayMs: 2001`: validation failure (`<= 2000`). Status unchanged (`armed`) after them. |
| Interrupted press | `press_key` Tab, key `lt-inflight-1`: `outcome:"failed"`, `data:null`, reason `press_key result lost: live-test relay drop` (`48ff1045-d20b-42d8-8a6c-073370c54962`). No `applied:true`. |
| Status | `finished`, `relayDropped:true`, `pressOutcome:'failed'`; `receivedAt` 1797027795039 ≤ `droppedAt` 1797027795039 < `pressSettledAt` 1797027795040. |
| Page evidence | The fixture counted **1** keydown: the key reached the page though the result was lost, which is exactly why the call must not claim success. |
| Reconnect | Node `connected` again, extension 0.2.65, test browser running, within about 19 seconds; the same tab was still listed. |
| Same-key retry | `applied:false`, `deduplicated:true`, `outcome:failed`, reason `press_key_prior_attempt_outcome_unknown` (`def02aee-37b7-4559-bc6b-d710a44fd78c`); keydown count still **1**, so nothing was pressed again. |
| Resets | `set_zoom` reset → factor 1/per-origin (`bc093e96-e636-43c5-8154-edae8589a4f6`); `set_viewport` reset → `mode:reset`, emulation cleared (`88aeab59-4aed-4655-8660-1b6f881d40a7`). No `restorationFailed` on either; independent reads confirm factor 1/per-origin and no emulation, 756×356 (the 57 px height difference to the first read is the debugger banner). |
| Press on another tab while armed | A second tab (`localhost:18902/other`) pressed Tab normally (`applied:true`, `4e940fdd-c731-46da-8fa7-731925ffb61d`); the plan stayed `armed`; `disarm` returned `disarmed`. |

Not run: the `relay_not_test_owned` refusal, because a disposable copy has no second, non-test browser node to aim it at. The refusal is covered by the module's unit tests.

Scope of the claim: the failure was produced on a test-owned browser through this checkout's gateway, as a relay drop. It is not a Windows-PC run, and it is not a tab kill mid-press (which needs an extension-side change, recorded in the capability plan as a follow-up). The original Check 4 wording allowed either closing the tab or dropping the worker connection, and the connection drop is what was exercised.

Receipts and audit IDs: `docs/plans/2026-10-27-browser-input-controls_evidence/round8/receipts.json` (queue worktree).

### Defects, commands and cleanup

- No new defect; no register id reserved. No source or test file changed this run, so no suite, lint or build was run.
- Cleanup, confirmed: session terminated; fixture process gone and its folder removed; `disposable-worker.js stop` reported process, browser, node revoke, worker home and TLS folder all gone; copy stopped (port 9802 closed); data folder `/tmp/aio-lt-queue-b7d343fb` removed on the test Mac. Nothing committed, staged, branched, stashed or renamed.

## Evidence run — 2026-12-11 (Plan Queue resume; Check 6 on the Dingley dev/UAT pages, windows-pc, extension 0.2.64)

**Status: every check now carries a "Passed" mark. Check 6 passes within the scope below.** Authority: James's recorded answer to "run the Dingley development/UAT page checks (keyboard, tablet width, 200% zoom) on the Windows PC?" was "Yes, run them on the Dingley dev/UAT pages only, without touching KPI data". That is the explicit instruction the earlier "Needs you" lines were waiting for.

### Runtime and routing

- `computer: "windows-pc"` named on every call (node `bb62e3ee-ccd7-4ea4-93f1-4ac0a0cd04be`, extension 0.2.64). One health call without a computer answered for this Mac's own extension channel and was not used for any page work. No Mac browser, no other user tab, no KPI data was touched.
- **No dev app was launched.** Browser Gateway reaches the Windows PC through the coordinator's existing worker connection and the shared-tab extension, which a dev app does not have (same reason as the 7 and 11 December runs). Port 9892 and data folder `/tmp/aio-lt-queue-a5017f3b` were never used, so nothing needed stopping.
- Sign-in: the Microsoft page needed the secure route. `browser.request_credential_access` for `Dingley test account - test_app_admin` (scoped to `login.microsoftonline.com`) returned `approved` straight away under the standing remembered permission (`existing_permission`). I picked only the `test_app_admin@dingley.org.uk` tile in the account picker (the other tiles on that page are James's own accounts and were not touched), filled the password with `browser.fill_credential` (no secret seen), and pressed the submit button. No secret was typed or printed.
- One stall on the way: before sign-in the tab became read-blocked by secret protection on `login.microsoftonline.com` ("affectedTabCount 5") although this run had entered no secret; the cause predates this run. `browser.recover_secret_observation` was approved within about two minutes and reported `recovered`.

### Results (read-only; no form, return, target or KPI value changed)

| Step | Result |
| --- | --- |
| Baseline (signed-in dev dashboard) | viewport 1600×731, zoom 1/per-origin, no emulation |
| Tab ×10, fresh idempotency key each, no pause | **10 of 10 `applied:true`.** Focus read-back: KPI home link, then Dashboard, Submissions, KPI setup, Reports, Catalogue, Scopes, Submission periods, Targets, Capacity hours (tag/text/href only) |
| Shift+Tab | `applied:true`, focus returned from Capacity hours to Targets |
| Tablet 768×1024 | `tab_emulation`, requested = actual 768×1024. Screenshot: the page re-laid out; the side navigation stayed beside the content with a "Toggle navigation" button, and a real click on that button collapsed it (content widened to full width) |
| 200% zoom on top of 768×1024 emulation (the LT-1000 case) | zoom set → 200%, per-tab, viewport **384×512**; a viewport read at that state succeeded with actual 384×512 and emulation 768×1024. A Tab at that state was `applied:true` (focus on the KPI home link) |
| Resets | zoom reset → factor 1/per-origin (viewport 768×1024); viewport reset → `mode: reset`, **1600×731 = baseline**; a read afterwards shows zoom 1/per-origin. No `restorationFailed` |
| Enter on the real sign-in button | See below |
| UAT sign-in page (not signed in) | Tab → "Sign in with Microsoft" button, Tab → "Forgot password?" link, both `applied:true`; 768×1024 → `tab_emulation` actual 768×1024; zoom 2 → 200%, viewport 384×512; zoom reset → 1/per-origin; viewport reset → 1600×675 = baseline |
| Dev sign-in page (before sign-in) | Tab, Tab, Shift+Tab all `applied:true` with focus on the button/link; the screenshot shows a visible purple focus ring; tablet 768×1024 and 200% zoom reset to 1600×675 exactly. A screenshot at 200% zoom returns only the top-left part of the page (the capture, not the page: DOM reads at the same time show the page and controls present), so readability at 200% on these pages rests on the zoom and viewport read-back and the focus read-back, not on the screenshots |

**Enter.** Enter on `Sign in with Microsoft` (hint "activate the Sign in with Microsoft button to reach the Microsoft sign-in page") first returned `outcome: failed`, `browser_extension_press_key_result_invalid` (audit `c7ee9a75-3e94-405d-b39a-7044f812f4dc`). The second attempt, with a new key and after the secret protection was released, returned `applied:true` with the URL on `login.microsoftonline.com` (audit `80234477-db7e-49e7-87ed-e3be5d7d0280`). The first failure could not be separated from the secret-protection state the tab was in at the time, was not reproduced, and no defect is filed for it (listed as a follow-up in the report).

### Not covered, and why

- **A signed-in UAT session was not opened.** UAT was checked on its sign-in page only. The same extension build and the same controls were exercised signed in on dev, so I judged a second sign-in of the same account unnecessary; say if you want UAT repeated signed in.
- **A wide-table scroll was not performed.** The signed-in dashboard has no wide table, and I did not open the Submissions or Reports tables. The fixture table scroll passed on 7 December.
- **Help/tour on a signed-in page by keyboard** was not repeated (the 14 October round already passed Help and tours; only keyboard, tablet and zoom were deferred).
- Per the Check 6 wording, results for the Dingley scripts belong in the Dingley handover docs; a one-line note was added to `dingley-kpi-be/docs/handover/remaining-work_livetest.md` (item 7).

### Cleanup

Test account signed out of the dev site (the dev page returned to its sign-in screen). Both tabs this run opened were closed (`closed:true`). Viewport and zoom were restored on both sites and confirmed by reads. No dev app, database, browser binary, fixture server or copied tree was created, so there was nothing to delete. Nothing was committed, staged, branched, stashed or renamed.

> Plan Queue parked work: `queue/2026-10-14-browser-gateway-inp-d7cc1e` — 11 commit(s), reason: needs-james.

## Evidence run — 2026-12-11 (verification round 1 response: unrelated register archive removed)

**Status: unchanged. All six checks carry their "Passed" marks from the runs above; no check was re-run.** The verifier found that checkpoint `b49a5a111` archived two unrelated register entries (LT-1293 and LT-1294, from the 2026-10-20 Phase A live check), so this branch changed files this document has nothing to do with.

- **Cause:** the end-of-run `npm run register:archive -- --apply` moves every closed register entry, not only this document's, and the 11 December run left it applied.
- **Fix:** `docs/plans/livetest-remediation-register.md` and `docs/plans/livetest-remediation-register-archive-2026.md` in the worktree are restored to their `1f495e215` content (the base side of the last merge), so the branch carries no register change at all.
- **Why the archive step was not re-run:** this document filed no defect and closed none (the only register entries it names, LT-1000 and LT-1174, are not closed), so the archive step has nothing of its own to move; running it again would repeat the unrelated change.
- **Verification:** `git diff 1f495e215 --stat` in the worktree is empty after the restore; no source, test or extension file was touched by this item.
