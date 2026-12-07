# Browser input remediation: repaired-bundle Windows acceptance

Status: **OPEN.** Required Windows acceptance remains unverified. This document is root-owned,
untracked, and must not be renamed by the queue worker.

Plan: [active remediation](2026-10-27-browser-input-controls-remediation_plan.md).
Original acceptance: [owning controls live test](2026-10-14-browser-gateway-input-controls_livetest.md).

> Before running, read [the campaign runbook](livetest-campaign-runbook.md).
> Record a reproduced live defect in [the standing register](livetest-remediation-register.md),
> with observed behaviour, root cause, required behaviour and acceptance. Put implementation
> status in an active follow-up plan; do not add new work to a completed historical plan.
> Keep per-check evidence here and in the owning live test. No local Mac browser fallback.

## Prerequisites and current boundary (31 October 2026)

- The current Gateway health and worker roster confirm `windows-pc` is connected and its
  extension relay is healthy, running **0.2.45**. This is not evidence for the repaired bundle.
- Install this worktree's repaired **0.2.46** `background.js` and `manifest.json`, then reload
  the unpacked extension using an authorised deployment/reload route. Recheck the worker roster
  and bundle evidence before accepting any result. No installation, push or worker restart was
  performed by this worker. The original build prompt expressly excludes unauthorised deployment.
- The worker advertises its Documents tree, which holds the unpacked extension checkout, as
  read-only for file transfers. Its writable scratch roots do not grant permission to replace
  the installed extension. Do not bypass that restriction via a shell or another transfer root.
- Use the running coordinator's Browser Gateway and `computer: "windows-pc"` explicitly for
  preflight, target discovery and every browser operation. Do not use a managed profile for
  the user's existing session. No credentials are needed for the benign fixture.
- Serve a benign fixture on the PC (for example `python -m http.server 8765 --bind 127.0.0.1
  --directory <fixture-directory>`) with visible focusable controls, a harmless link and activation
  counter, a menu below an 800px breakpoint, a scrollable wide table, and benign fields.
  Stop that server after the campaign. Preflight `http://127.0.0.1:8765` on `windows-pc`, then
  `browser.find_or_open` for that URL and retain the returned `profileId`/`targetId` handles.

Before each check, read tab viewport, window viewport (`scope: "window"`), and zoom. Restore
only mechanisms that the check actually changed. Independently reread all baselines afterwards.
Keep a failed restore open; never equate a response's `mode: "reset"` with confirmed restoration.
If a deliberately stale target is used, restore through the original valid handles afterwards.

## Pending checks

- [x] **1. Native keyboard (LT-997).** On the fixture focus its first control, call
  `browser.press_key` with `key: "Tab"`, again with `key: "Tab"`, then with
  `key: "Tab", modifiers: ["Shift"]`. Confirm actual focus moves forward/backward and remains
  visibly outlined. Focus the harmless link, then press Enter with an informative `actionHint`,
  `expectUrlChange: true` and a new `idempotencyKey`. Record the activation approval authority;
  expect exactly one activation, the URL change, unchanged tab identity and no field values in
  focus results. Confirm ordinary benign input after modifier release.
- [x] **2. Retained tablet layout (LT-998).** `browser.set_viewport` with `width: 768,
  height: 1024` must report `tab_emulation` and matching actual dimensions. Independently read
  again after the command ends, operate the collapsed menu, scroll the wide table, issue a
  native key/snapshot, and read again: all remain at 768x1024. Reset tab scope, independently
  confirm the original content dimensions and desktop layout, and record any restoration error.
- [x] **3. Real browser zoom regression.** Read `browser.set_zoom`, set `zoomFactor: 2`,
  independently read back 2/200%, check readable controls, then reset and independently confirm
  the original factor and settings. A missing baseline or restoration failure must produce a
  failed Gateway outcome with the current zoom and `restorationFailed`, never a success claim.
- [x] **4. Retry/failure honesty.** Repeat one successful Enter with the same idempotency key;
  expect `deduplicated: true` and no second activation. A new key must activate once. Exercise
  a controlled failed/stale-target attempt and retry it: never dispatch an unconfirmed activation
  twice or claim success. Check viewport/zoom baselines survive the failure and can be restored.
- [x] **5. Gateway regression and actual bounds (LT-999).** On the same Windows channel,
  navigate/click/type/fill benign fixture controls, snapshot, screenshot and inspect Gateway
  controls capabilities. Window read mode must return meaningful, nonzero actual bounds and
  identify other tabs without resizing anything. Secure-credential approvals remain covered by
  focused automated tests; do not enter real credentials merely to prove this change.

Optional window mutation is allowed only in a safely isolated fixture window with explicit
authority for the resize. Capture all original bounds and state, resize using `scope: "window"`,
verify affected tabs and actual bounds, then reset. Verify the original normal geometry and any
maximised/minimised/fullscreen state are restored even following a controlled failed action;
record a restore error and retry using the retained baseline if restoration failed. Do not resize
the user's shared working window for this optional check.

The owning live test's **check 6 (Dingley)** remains **NOT RUN**, pending James's explicit script
rerun instruction. This remediation does not grant that authority. Never change KPI figures.

## Evidence limits

The worker's extension-VM tests exercise the production handlers with Chrome-shaped APIs.
The additional local automated headless smoke could not start a usable Chrome renderer:
stderr reported `sandbox initialization failed: Operation not permitted`, then Chrome exited.
That run proves neither the original browser defect nor the repaired native behaviour. It must
not be reported as a passing runtime check. No existing local/Windows tab or setting was changed.
An isolated Windows automated test was also attempted, but `run_on_node` rejected its dispatch
with its shared-browser routing error; the same tool rejected cleanup-only dispatch. No remote
agent or test process started. The uploaded fixture/source contents were removed through the
approved scratch file-transfer interface, leaving three one-byte newline placeholders, not an
installed bundle or runnable runtime. Receipts are retained in the queue checkout's round-four
evidence directory. This refusal does not mean the Windows worker is offline.
The full suite and independent completion gate belong to the queue verifier and were not run
by the implementation worker, as explicitly instructed.

## Evidence run — 7 December 2026 (queue worker, windows-pc)

**Build under test.** Gateway health at 00:33 UTC showed `windows-pc` connected, relay `fresh`, extension
**0.2.64** (reloaded 00:29 UTC), worker build commit `83d50250c`. This is later than the 0.2.46 named in the
31 October prerequisites, and `resources/browser-extension/background.js` in the worktree is the same 0.2.64 bundle
(it holds `tab_emulation`, `restorationFailed` and `deduplicated` handling). James's readiness answer (install 0.2.46 in place
of 0.2.45) is therefore **stale**: the running extension already contains the repair and an install of an older
version would be refused (the install tool needs a version above the running one). Nothing was installed or
restored; no extension was touched.

**Fixture.** The PC cannot run a server for this worker (`run_on_node` and `exec_on_node` refuse), so a benign
Node fixture was served from this Mac, bound to its Tailscale address only (`http://100.68.10.5:8765/`), with
`#first` button, `#harmless-link` (a counter at `/activated`), a menu toggle under 800px, a 1800px-wide table in a
scroll box, two text fields and an orange 4px focus outline. `browser.preflight_target` and `browser.find_or_open`
on `computer: "windows-pc"` opened a new tab (page 771608801, window 771607395, in James's real Chrome; his 24
other tabs untouched). The server was stopped afterwards (port 8765 no longer listens), its folder deleted, and the
fixture tab closed. No dev app was started: these checks need only the Gateway.

**Baselines before any change** (all three mechanisms read separately): tab viewport 2032x919 with no emulation;
window bounds left 1, top 1, 2048x1104 (`scope: "window"`, 24 other tabs listed); zoom 1 / 100%, scope per-origin.

1. **Native keyboard: PASS.** Clicked `#first` to focus it. Tab moved focus to `#harmless-link`; a second Tab
   moved to the nav link `Home`; Shift+Tab returned to `#harmless-link` (modifier read back as `["Shift"]`). A page read
   showed `document.activeElement` = `harmless-link`, outline `solid 4px rgb(255, 165, 0)`, `document.hidden` false.
   Focus results carried tag/id/text/href only, no field values. Enter on the link (hint "activate the harmless link ...",
   `expectUrlChange: true`, key `lt-efbc5a14-enter-1`) returned `outcome: succeeded`, URL changed to `/activated`, same
   targetId, and the server counter read exactly **1**. After the Shift press, typing `hello fixture` into `#name` read back
   exactly (lower case), so no modifier stayed held. Activation authority: the audit rows say the presses ran "under approved
   grant" (Enter grant `f0978464...`), `autonomous: false`; that grant is not in `browser.list_grants`, so I cannot say from
   this run whether it was the session's auto-approval (the earlier run read `auto_approved_by_yolo_mode`) or a person's approval.
2. **Retained tablet layout: PASS.** `set_viewport` 768x1024 returned `mode: tab_emulation`, requested and actual 768x1024.
   The first attempt returned `outcome: failed`, `browser_tab_debugger_busy: viewport session is unavailable` (an honest
   failure, not a success claim); the immediate retry succeeded. A separate read after the command ended: 768x1024, emulation
   active. Page read: `innerWidth` 768, media query true, menu toggle `inline-block`, nav hidden, table box client 734 /
   scroll 1800. Clicking Menu set `aria-expanded=true` and showed the nav; the table scrolled to scrollLeft 500; a native
   Tab and a snapshot both ran, and the snapshot page text showed `768x1024`. Reads afterwards, and again after an
   Enter that navigated to another page and after a failed attempt (check 4), all stayed 768x1024. Reset (tab scope)
   returned `mode: reset`, emulation 0x0, and an independent read gave 2032 wide with emulation inactive. **Height**:
   the baseline was 919 and the post-reset read 975. Cause established: height reads 919 straight after any command that
   attaches the debugger (a native key press then a page read gave 2032x919) and 975 when none has run lately (my inference: Chrome's
   debugger notice bar takes 56px; I did not see the bar itself; the 31 Oct run saw the same 56px gap, 1270 vs 1214). It is not leftover emulation and window bounds
   were unchanged (1,1, 2048x1104).
3. **Real zoom: PASS.** Read: 1 / 100% / per-origin. Set 2 returned 2 / 200%, scope per-tab; an independent read gave 2 / 200%;
   the screenshot shows large, readable text and the outlined control (viewport 1016 wide). Reset returned factor 1 / 100%,
   scope back to **per-origin**; an independent read gave 1 / 100% / per-origin, matching the baseline. A second reset with
   no baseline kept returned `outcome: failed`, `reason: browser_zoom_baseline_lost`, `restorationFailed` and the current
   zoom (1), changing nothing.
4. **Retry/failure honesty: PASS.** Repeating the same Enter key `lt-efbc5a14-enter-1` returned `deduplicated: true` and the
   counter stayed 1 (audit: "duplicate suppressed by idempotencyKey (original press reused)"). A controlled no-effect
   attempt (Enter on the do-nothing `#first` button, `expectUrlChange: true`, key `lt-efbc5a14-noeffect-1`) returned `outcome:
   failed`, `browser_click_no_effect`; its same-key retry returned `applied: false`, `deduplicated: true`, `outcome: failed`,
   `press_key_prior_attempt_outcome_unknown`, and was not dispatched again. A deliberately stale target (page id 771699999,
   same key twice) was refused both times with `profile_target_or_url_not_found`, `outcome: not_run`; the counter did not
   move. This refusal happens in the Gateway before the extension, so it does not exercise the extension's own
   unknown-outcome path; the no-effect attempt does. A new key `lt-efbc5a14-enter-2` (after Tab to the link) activated once:
   counter **2**, URL `/activated`. The tablet emulation stayed active through the failure and was then reset as in check 2.
   Final counter: 2 activations for 2 distinct successful keys; none for duplicates, no-effect or stale attempts.
5. **Gateway regression and bounds: PASS.** Navigate (twice), click (including an anchor link), type with read-back,
   `fill_form` with read-back on both fields, snapshot, screenshot (all fields visible) and the `controls` section of
   `browser.health` (press_key, set_viewport, set_zoom, handle_dialog capabilities, tool parity 61/61) all worked on the same
   channel. Window read mode (`scope: "window"`) returned bounds left 1, top 1, **2048x1104** (nonzero) and the 24 other tab
   ids, with nothing resized. A window-scope reset with no baseline returned `outcome: failed`,
   `browser_window_bounds_baseline_lost`, bounds unchanged, instead of claiming a restore. Window bounds were the same
   at the end as at the start. No credentials were entered.

**Not run.** The optional window-resize mutation (no isolated fixture window and no resize authority; the shared
window holds James's 24 tabs). The owning live test's check 6 (Dingley) remains NOT RUN, as stated above. Nobody looked at the Windows
screen; all results are from the Gateway's read-backs, one screenshot at 200% zoom and the fixture server's counter.

**Cleanup.** Fixture tab closed; fixture server stopped and its temp folder removed; zoom, tab viewport and window bounds
independently re-read at baseline (apart from the debugger-bar height difference explained above). Register rows LT-997,
LT-998 and LT-999 updated to live-verified (LT-999 for read mode only).
