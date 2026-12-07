# Portal sign-in: press old-style Login buttons, clear idle locked tabs before a fill

## Status

On main: yes (this landing commit)
Implemented 7 December 2026 in the queue worktree; awaiting the independent verifier. Fixes LT-1206 and LT-1207
(found in the 6 December live test of [2026-12-05-agent-portal-sign-in_livetest.md](2026-12-05-agent-portal-sign-in_livetest.md)).

- Done: Stage 1 (selector click on a `javascript:` link runs from the page's world; the real reason a refused debugger
  attach gives is now reported on a protected tab) and Stage 2 (new `probe_field_origin` command, used for the fill's
  field lookup on extensions 0.2.64 and newer). Extension version 0.2.64, build hash row added.
- Decisions: the `uid` click is left as is (cause is probably Chrome refusing the debugger attach with the password
  box focused, LT-1174; not a deliberate refusal). A field found in frames of different origins is now refused, not
  guessed. Older extensions keep `read_control`.
- Live checks (real portal, rebuilt app, 0.2.64) are in
  [2026-12-06-portal-sign-in-submit-and-lock-cleanup_livetest.md](2026-12-06-portal-sign-in-submit-and-lock-cleanup_livetest.md).
- Round evidence: `2026-12-06-portal-sign-in-submit-and-lock-cleanup_plan_history_19b2cea3290c350e9454c8f0c9e3eb7cf55aea1a680ceedb569539ef34292e83_completed.md`.

## Background

**Goal (James, 5 December 2026):** an agent signs in to a buyer portal with a saved login, unattended, with no
approval from James. Two faults stop that today:

1. **LT-1206.** No agent can submit the MultiQuote sign-in. Its Login button is an ASP.NET `LinkButton`:
   `<a id="ctl00_M_LoginControl_LogInPanelBar_i0__LoginButton" href="javascript:WebForm_DoPostBackWithOptions(...)">`.
   `browser.click` by selector runs `pageBridgeScript` through `runInTargetTab`
   (`resources/browser-extension/background.js`, `runInTargetTab` about line 5975, no `world`, so the isolated
   world) and `dispatchRealClick` sends synthetic events. Chrome does not follow a `javascript:` link activated
   from an extension's isolated world, so nothing happens and the click reports success. Proof (live, 6 Dec):
   on a blank form the selector click showed nothing, while `browser.click` by `uid` (CDP
   `Runtime.callFunctionOn`, page world) showed the page's own "Enter Email Address" validator. After a
   password fill, the `uid` click failed with the fixed code
   `secret_tainted_command_failed_or_may_have_applied_DO_NOT_retry_without_user_verification` (real cause hidden by
   `browserCommandErrorMessage`), `press_key` Enter is refused on a protected tab, and so no route from fill to
   submit exists.
2. **LT-1207.** The clean-up of idle locked tabs before a fill (`BrowserProtectedTabHygiene.closeIdleLockHolders`,
   called from `browser-form-fill-operations.ts` about line 457) never runs when needed. Earlier in the same fill,
   `resolveFillOrigin` probes the field with `resolveFieldFrameOrigin` → `readControlForTarget` → extension command
   `read_control` (`browser-gateway-service.ts` about line 1809). `read_control` is in
   `SECRET_OBSERVATION_COMMANDS` and not in `SECRET_MASKED_READ_COMMANDS`, so on a protected tab it is refused. A
   new tab on a site another tab still locks is protected at once, so the fill is denied
   (`resolve_field_origin:browser_secret_observation_blocked_for_tainted_origin`) before the clean-up. The same
   probe stops a second fill on the same tab after a failed submit. Unit tests stub `resolveFieldFrameOrigin` as
   succeeding, which hid it.

**Not in scope:** robot checks, text or app codes, the Sell2Wales sign-on host lock from before the 0.2.63 update
(cleared by James on 6 Dec), tabs from before a Harness restart (the agent tab record is in memory by design),
whether a closed tab should leave `list_targets` entirely (live-test check 2 wording, separate decision). Secret
protection stays on; nothing here returns a saved secret or page text from a protected tab to a model.

Read first: `AGENTS.md`, `docs/architecture.md` (browser gateway section), the plan
[2026-12-05-agent-portal-sign-in_plan_completed.md](2026-12-05-agent-portal-sign-in_plan_completed.md) sections 3
and 4, and LT-1206 and LT-1207 in `docs/plans/livetest-remediation-register.md`.

## Stage 1. Clicks reach `javascript:` links (LT-1206)

- In the extension's selector click, when the element to activate is (or sits inside) an `<a>` whose `href` starts
  with `javascript:` (case-insensitive, after trimming), activate it from the page's main world instead: a second
  `chrome.scripting.executeScript` with `world: 'MAIN'` into the frame that matched, running a fixed function that
  finds the same element by the same selector and calls `element.click()`. It returns only fixed values
  (`clicked: true`, or a fixed not-found code); never page text, attributes or values, because the tab may be
  protected. Keep the existing isolated-world path for every other element. Do not run arbitrary agent code in
  the main world; the function and its only argument (the selector) are fixed.
- This must work on a protected tab, because the click that submits a just-filled form is exactly this case.
  Confirm the existing post-fill click rule (selector click allowed on a protected tab, result replaced by
  `{ completed: true, observationBlocked: ... }`) still applies, and that the result never carries page content.
- Find why `clickByUid` fails on a protected tab (reproduce in a unit or harness test with a tainted tab; the
  real error is replaced by the fixed code). If the cause is a deliberate refusal, leave it and say so in the
  register entry; if it is an accident, fix it only if the fix is small and keeps results page-free. The selector
  path above is the required route either way.
- Update the refusal wording that tells agents "Clicking the submit button of the form Harness filled still
  works: call browser.click on it by selector" only if behaviour changes; keep the extension and the main-process
  copies (`browser-protected-tab-hygiene.ts` reads it) in step and the spec that pins them green.
- Acceptance: unit tests for the click path: an anchor with a `javascript:` href takes the main-world route and
  returns only fixed fields; an ordinary button and an `https:` link keep the isolated route; a protected tab
  returns the masked completion; an element inside the link (a `<span>` in the `<a>`) is handled. Bump the
  extension version (manifest and the bundle hash row, as the 0.2.63 change did) so live checks can tell builds
  apart.

## Stage 2. The fill clears idle locked tabs before it probes the page (LT-1207)

- Give the fill a secret-free field probe that runs on a protected tab: a new extension command (pattern:
  `probe_one_time_code`, which is deliberately outside `SECRET_OBSERVATION_COMMANDS`) that, for one selector,
  returns only the matched frame's origin, or a fixed code for not found or ambiguous. No value, text, attribute
  or element identity. Use it for `resolveFieldFrameOrigin` on shared extension tabs; leave `read_control` and
  its refusal unchanged.
- With the probe no longer refused, the fill reaches `closeIdleLockHolders` at its current place, after the
  authorization checks. Keep it there: an unauthorized fill must not close tabs. Check the write itself
  (`runOriginBoundType`) works on a tab that is protected only because of the site lock, and that the fill
  result names any remaining agent-opened lock holders (the `describeLockHolders` dep) when the site is still
  locked afterwards.
- Acceptance: unit tests with a `resolveFieldFrameOrigin` stand-in that behaves like the real extension (refuses
  `read_control` while the tab is protected, answers the new probe): an idle agent-opened protected tab is closed
  and the fill proceeds; a tab used by a live session in the last 15 minutes is kept; a tab James opened (not in
  the ledger) is kept and the denial names no tab; an unauthorized fill closes nothing. Extension test that the
  new command is not in `SECRET_OBSERVATION_COMMANDS` and returns only the origin or a fixed code.

## 3. Verification

- Targeted specs while working, then `npm run checks` and `npm run test:quiet`.
- Live checks need the rebuilt app on James's Mac and the new extension on `windows-pc`, so they cannot run in
  the queue. When closing, write `2026-12-06-portal-sign-in-submit-and-lock-cleanup_livetest.md` with: (1)
  MultiQuote on `windows-pc`: `fill_credential`, selector click on the Login button, then a masked read shows the
  next step (code box, error text or dashboard) with no approval; (2) the emailed-code half if MultiQuote sends
  one; (3) LT-1207 repeat: fill on one agent-opened tab without submitting, leave it 16 minutes, fill on a second
  tab: the first is closed and the second fill succeeds; (4) rerun the open checks 2(a) and 3 of the 5 December
  live test. Use only browser computers, never James's Mac; at most two real MultiQuote sign-in attempts a day.
- Update LT-1206 and LT-1207 index rows in the register when fixed (status text only; evidence stays in the
  live-test docs).
