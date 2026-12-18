# Shared-origin buyer login recipes: Windows live checks

## James's decisions, 18 December 2026

- Campaign check 3 (browser protection switched off on the Windows PC): accepted on the passes of 13 November (Windows PC) and 12 December (disposable browser). Don't change the protection setting.

These no longer stop this document from closing. Don't ask James for them again, and don't start a repair for them.

Status (18 December 2026): all five checks are closed. Checks 1 to 4 PASS live. Check 5 (campaign rerun) is closed on James's decision of
18 December: campaign check 3 (browser protection off on `windows-pc`) passed there on 13 November and again in a disposable test browser
on 12 December, and he accepted those instead of a new run. `windows-pc` was last read on 16 December with protection on and the extension
agreeing with the setting. Nothing is deferred.
- Checks 1 to 4 and the campaign's restart and correspondence checks: live on `windows-pc`,
  [Evidence run 2026-12-10](#evidence-run--2026-12-10-plan-queue-livetest-worker).
- Campaign check 3 (protection state), which held back the 10 December run: observed as written on `windows-pc` on 13 November,
  and again on 12 December in a disposable copy with its own test browser; `windows-pc` today agrees with James's setting (on).
  [Evidence run 2026-12-12](#evidence-run--2026-12-12-plan-queue-livetest-worker). James's setting was not changed.
- LT-1159 (found by these checks) is closed and archived in the register.
- The shared-origin overwrite these checks exist for is **LT-1372** in the register (closed, fixed and live-verified; first written up as "LT-708" in a queue worktree, a number the shared register had already used for something else). 15 December: it now has its own record.
- Code: all fixes are on the base branch. A fill that must stay in one portal needs extension 0.2.58 or newer, else it is
  refused before the vault is read. Older version numbers in the dated sections below are history.

> **Found a reproduced defect?** Add a new LT-NNN entry (index and full acceptance record) to
> `docs/plans/livetest-remediation-register.md` and a matching implementation-status section in
> the active `docs/plans/2026-07-19-livetest-failure-remediation-followup_plan.md`, or a new active follow-up
> if that document is completed. Never append requirements to a completed document.
> Keep per-check evidence here. Before running a campaign, read
> `docs/plans/livetest-campaign-runbook.md`.

Plan: [multi-portal remediation](2026-10-27-browser-login-multi-portal-remediation_plan.md).
Owning campaign: [recipe persistence](2026-09-23-browser-login-recipe-persistence_livetest.md).

## Prerequisites and reason for deferral

1. Put the verified coordinator build containing migration 081 into service through the normal
   build/restart route. This worker only built its assigned checkout; it did not replace or
   restart the production coordinator hosting active sessions. Obtain approval for that
   interruption, or use a separately approved isolated coordinator and Windows connection.
2. Discover the Gateway health/preflight tools, check the worker and its extension channel, and
   explicitly target `windows-pc`. Do not use the Mac browser. A failure requires the documented
   Windows recovery/handoff, never an automatic local fallback.
3. Read the credential-session reference at `~/.claude/docs/bitwarden-in-harness.md` before any
   lookup. Retrieve approved saved account references through the documented CLI/secure-fill
   route. Do not put secret values in requests, logs or this document. A recipe selection is
   not permission to fill; existing credential authorization and vault-origin binding apply.
4. Keep unrelated Windows tabs and sessions intact. Use existing logged-out pages or an approved
   isolated test session for actual re-login. Do not send messages, acknowledge notices,
   declarations, tender actions or returns merely to get past a blocked screen.

These checks need the changed coordinator, the real Windows extension and real approved accounts.
An unchanged running coordinator cannot demonstrate this patch. Local checks are already covered
by focused regressions and a separate-process native SQLite probe, not deferred here.

## Checks

- [x] **Legacy rows fail safely.** (passed 2026-11-13, see evidence) Before re-recording, list recipes for
  `https://supplier.in-tend.co.uk`. Migrated rows retain their data with `portalPath: null`.
  On an otherwise readable portal with no new matching recipe, `check_session` returns
  `unknown / login_recipe_legacy_scope_unknown`, zero attempts and no credential fill.
  Do not remove or overwrite unrelated legacy records.
- [x] **Both portals persist independently.** (passed 2026-12-10, see the 10 December evidence; earlier partial 2026-11-13: separate rows, refresh independence and landing paths shown live; the shared-route portal-mismatch diagnostic was NOT shown live, see evidence) With readable signed-in pages and observed
  session-wide markers, use `remember_login_fingerprint` for Publica
  (`loginUrl: https://supplier.in-tend.co.uk/publicagroup/home`, `portalPath: /publicagroup`)
  and Connected Places Catapult (`.../cpcatapult/home`, `portalPath: /cpcatapult`). Supply each
  portal's own approved `relogin.vaultItemRef` and selectors read from that portal's login form.
  Record the actual login, optional second-factor and post-login landing paths: a shared route
  outside the buyer prefix must return a diagnostic, never borrow another buyer's recipe.
  If a code selector is configured, confirm its page is readable after the password submit;
  a secret-observation block must stop without another password/code fill.
  List recipes again: separate ids, paths and account references, same Windows node scope.
  Refresh one recipe and confirm the other's URL, account, markers and timestamps are unchanged.
- [x] **A genuinely new tab selects its portal.** (passed 2026-12-10, see the 10 December evidence; earlier partial 2026-11-13: both already-live tabs and the Publica logged-out re-login pass; the Catapult logged-out re-login fails, LT-1159) Establish a different tab id for each buyer;
  do not assume `find_or_open` created one because it can reuse same-origin tabs. Query its live
  URL (including its actual path casing), then run `check_session`. For an already-live session expect `logged_in`, zero attempts,
  and matching markers; for an approved logged-out test expect exactly that buyer's login URL
  and approved reference in the guarded fill audit, followed by verified real page text.
  Do not infer a successful re-login from the already-signed-in path.
- [x] **Restart persistence on the same coordinator.** (passed 2026-12-10, see the 10 December evidence; earlier partial 2026-11-16: a restart by someone else kept all three rows, ids and accounts; the signed-in different-tab part after it is not done, see evidence) Record ids and non-secret recipe metadata,
  perform the approved restart of that coordinator, list the recipes again and repeat the
  different-tab checks. Both rows and account associations must survive, with no process cache.
- [x] **Accepted by James on the evidence below (18 December 2026).** **Owning campaign rerun.** (campaign checks 1 and 2 passed 2026-12-10, see that evidence; campaign check 3 passed on `windows-pc` 2026-11-13 and awaits James, see below) Re-run the originating live checks against the updated build,
  preserving their individual results. The existing correspondence notice acknowledgement and
  production-restart boundaries require their actual current approval; this patch grants none.
  Record the real result of each original check, not an inferred blanket pass.
> Passed (2026-12-18): accepted by James on the 13 November and 12 December evidence; campaign check 3 was not run again.
> Settled by James on 18 December 2026 (was asked 2026-12-16): accept the 13 November `windows-pc` pass (repeated 12 December in a disposable browser) for campaign check 3, or approve switching off "Lock shared tabs after a credential fill" for a short retest on `windows-pc`.

Account ambiguity, same-origin redirects, blocked second-factor observation and credential
refusals are covered by the focused automated suites. This live follow-up does not require
inventing a second real account, revoking production grants or bypassing observation protection.

## Evidence

See the dated evidence run below. Keep unchecked requirements open and leave this filename unchanged until
all live checks pass.

## Evidence run — 2026-11-13 (Plan Queue livetest worker)

Run on `windows-pc` (node `bb62e3ee-ccd7-4ea4-93f1-4ac0a0cd04be`) through the Browser Gateway; the Mac browser was not
used. James's recorded answer allowed a Harness restart and the portal re-logins. Passwords and codes never appeared in any
request or note: logins used `browser.fill_credential` with the saved items (Publica `56d5a42a-…`, Catapult
`5fc75990-…`, both ids only). Credential access for the Catapult item came back `approved` straight away
(`existing_permission`, request `7baf61d0-…`).

**Build in service.** The running Harness already contains the multi-portal code: its `browser.list_login_recipes` answers
with `portalPath` and `accountRef` (verified by the live call), and the installed `app.asar` (built 13 Nov 17:25) holds the strings
`login_recipe_legacy_scope_unknown` and `portalPath` are present in the installed `app.asar`. No restart was needed to
get it into service. Windows extension channel `fresh`, `commandsDeliverable: true`, registration `ok`.

**Tabs.** Catapult tab `…:771597613:771597741`, Publica tab `…:771597613:771597742` (opened through a different-origin
URL, then navigated, because `find_or_open` reuses a same-origin tab: it returned 741 when asked for Publica). Both are
distinct tab ids inside window `771597613`.

### Check 1, Legacy rows fail safely: PASS

- `list_login_recipes` for `https://supplier.in-tend.co.uk` before any new Catapult recording: legacy row
  `legacy-0777e861…` with `portalPath: null`, `accountRef: ""`, its Publica login URL, `["Logout"]`, vault reference and
  selectors all retained (created 4 Oct, last outcome `unknown / markers_not_matched_on_signed_in_page` from 28 Oct). A
  Publica recipe `16a7b479-…` (`/publicagroup`) already existed from a 9 Nov recording; Catapult had none.
- Readable, logged-out Catapult home (snapshot showed the login form): `check_session` returned
  `{state: "unknown", reason: "login_recipe_legacy_scope_unknown", reloggedIn: false, attempts: 0}`. No `fill_credential`
  or click was issued for that call. The legacy row was neither removed nor changed (`updatedAt` 1793092082562 before and
  after).

### Check 2, Both portals persist independently: PARTIAL (shared-route diagnostic not shown live)

- Catapult: after a real login with the saved item (landed on `/cpcatapult/tenders/current`, markers `Logout` visible),
  `remember_login_fingerprint` with `loginUrl …/cpcatapult/home`, `portalPath /cpcatapult`, the form's own selectors
  (`#labelledby-account-email-login`, `#labelledby-account-password-login`, the form Login button) returned
  `remembered: true`, recipe `5c7cd728-1f99-432f-99f1-706de1b4158e`, `accountRef 5fc75990-…`.
- Publica: a new tab began logged out (login form in the snapshot). See check 3 for the guarded re-login. After it,
  `remember_login_fingerprint` (`/publicagroup`, ref `56d5a42a-…`) refreshed recipe `16a7b479-…`.
- `list_login_recipes`: separate ids, paths and account references, same node scope. Refreshing Publica moved its
  `updatedAt` from 1794325323746 to 1794596747380; Catapult's stayed 1794596700265, URL, ref and markers unchanged.
- Landing paths recorded: Catapult login lands on `/cpcatapult/tenders/current`; Publica login lands on
  `/publicagroup/Home` (capital H; matching handled it). No second factor and no code selector are configured on either
  portal, so the code-selector and secret-observation sub-points did not apply.
- **Not shown live:** the shared route outside both buyers' prefixes. `https://supplier.in-tend.co.uk/` and
  `…/lt-no-such-portal/home` both returned `page_text_read_failed` (unreadable error pages), so `check_session` gave
  `unknown`, 0 attempts, no fill, but that is the page-read refusal, not the portal-mismatch diagnostic. That
  diagnostic stays covered by `browser-login-multi-portal.spec.ts` only.

### Check 3, A genuinely new tab selects its portal: PARTIAL, one defect (LT-1159)

- Catapult tab 741, live session: `logged_in / fingerprint_matched`, 0 attempts. Publica tab 742, live session after
  re-login: `logged_in / fingerprint_matched`, 0 attempts. Each result used its own recipe's markers.
- Publica logged-out, approved test: `check_session` on tab 742 (login form showing) returned
  `{state: "logged_in", reason: "fingerprint_matched", reloggedIn: true, attempts: 1}`. The audit shows `navigate` to
  `…/publicagroup/home`, `fill_credential` (2 fields), `click` under the grant, then a fresh snapshot. Real page text
  afterwards: `Good Evening, James … Company: Community Tech Ltd … Logout`, title `e-procurement portal - Publica Group`,
  url `…/publicagroup/Home`. The audit redacts the vault reference, so the account is shown by the recipe it selected
  (recipe `16a7b479-…`, ref `56d5a42a-…`), not by an audit field.
- Catapult logged-out (I clicked Logout in my own test session), three runs of `check_session`: each returned
  `{state: "unknown", reason: "markers_not_matched_on_signed_in_page", reloggedIn: false, attempts: 1}` and the page stayed
  on the logged-out form. Audit: `navigate` to `…/cpcatapult/home`, snapshot, then `query_elements` returning **0
  candidates** about 30 ms later, then nothing (no fill, no click). A by-hand `query_elements` right afterwards listed
  `#labelledby-account-password-login`. One run began from a different Catapult page, so it is not a same-URL artefact.
  Recipe selection was right; the form was read before it rendered. Filed as **LT-1159**.
- Fix made in the worktree: `attemptRelogin` now waits for the recipe's password input (bounded by the existing 9 s settle
  window) before reading the form; if it never appears the old behaviour stands. Regression
  `browser-session-relogin.spec.ts` "waits for the login form to render after navigation before filling it" failed before
  the fix (`unknown` instead of `logged_in`) and passes after; a second case keeps the no-form path (unknown, no fill).
  This fix is not in the installed app, so the live Catapult logged-out run still fails there and is not re-proved.
- After the failure I signed the Catapult tab back in by hand with the same saved item and the form's Login button;
  `check_session` then returned `logged_in / fingerprint_matched`, 0 attempts.

### Check 4, Restart persistence on the same coordinator: OPEN

- Permission exists, but this worker cannot perform the restart: its shell cannot see or control the Harness process
  (`pgrep -x Harness` returns nothing; System Events returns `A privilege violation occurred (-10004)`), and a restart
  would end this session before it could list the recipes afterwards. I did not try another route.
- Partial, honest evidence only: rows from before this run (legacy row from 4 Oct, Publica from 9 Nov) are still listed
  with their ids, after the installed build was put in service on 13 Nov (migration 081 applied: the legacy row kept its
  data with `portalPath: null`). Summarisation-worker start lines in `app.log` at 17:28 and 18:11 UTC suggest the app started twice since, but I could not read the process start time, so that is inference. This does not
  cover the new Catapult row or a restart that happens after it, so the check is not closed.

### Check 5, Owning campaign rerun: PARTIAL

- Its check 3 (extension protection state): `list_targets {computer: windows-pc, refresh: true}` then `browser.health`:
  `remoteExtensions.nodes[windows-pc].secretObservation = {reported: true, protectionEnabled: false, taintedOriginCount: 0,
  taintedTabCount: 0, observedAt: 1794596751855}`, `secretObservationProtection.settingEnabled: false`. PASS. The setting was
  not touched.
- Its check 1 (restart persistence and new tab) is the same restart as check 4 here, so it stays open. The
  already-live and Publica logged-out new-tab results above are recorded under check 3 of this document.
- Its check 2 (read the WODC0653P correspondence) is not attempted: the correspondence notice still needs an
  acknowledgement, and James's answer covered the restart and re-logins only, not acknowledging a notice. Nothing was
  acknowledged, sent or changed on any portal.

### Verification, scope and cleanup

- Tests: `npm run test:quiet -- src/main/browser-gateway` passed (153 files, 2,381 tests); the four closest specs passed
  after the fix (78 tests). `npm run typecheck` and `npm run typecheck:spec` exit 0; `npm run build:main` exit 0 (its
  regenerated Codex protocol file was reverted because it was an unrelated side effect). Oxlint on the two changed files was
  clean. The full suite, `lint:ng` and `build:renderer` were not run (small main-process change; the verifier owns the full
  suite).
- Register: LT-1159 (the next number in the root register's index was LT-1030, but that and later numbers were already in
  use further down the file, so the highest used number plus one was taken).
- Renumbered 2026-11-16: this defect was filed as LT-1081, but main later used LT-1081 for a different defect (Desk watchdog email). On the merge it became LT-1159 (reserved with `next-lt-id.mjs --reserve`) in the register, the code comment and this document.
- No dev app or extra worker was needed, so none was started. Windows tabs 741 and 742 (both mine) are left open and
  signed in; closing a tab needs a destructive grant. The Bitwarden scratch folder was deleted and the vault locked.
  Nothing was committed or renamed.

## Evidence run — 2026-11-16 (resumed queue worker)

Same Windows node (`windows-pc`), Browser Gateway only; the Mac browser was not used. Extension channel `fresh`,
`commandsDeliverable: true`, registration `ok`. No secret value appeared in any request or note.

**Installed build.** `/Applications/Harness.app/Contents/Resources/app.asar` was rebuilt 16 Nov 11:29. It contains
`login_recipe_legacy_scope_unknown` but none of the LT-1159 fix's comment text (the compiler keeps comments), so it does
not contain the fix (this worktree's commit `479267759` does). A rebuilt-app proof of the fix therefore still cannot run.
I could not build or install an app from this worktree (packaging from a worktree is broken, and replacing the app would end
the session that records the result), and I did not try another route. A separate test copy cannot take over the Windows
extension connection, which belongs to the real coordinator, so none was started.

**Restart happened without me.** `app.log.1` ends 11:28:03 UTC with `Last-stop snapshot written` and `MCP server stopped`;
the current `app.log` starts 11:34:17 UTC with `Initializing Harness`. That is a real stop and start of the coordinator,
after the recipes were recorded on 13 November.

### Check 4, Restart persistence: PARTIAL (rows survive, different-tab part not finished)

- `list_login_recipes` for `https://supplier.in-tend.co.uk` after the restart: the same three rows, ids unchanged
  (legacy `legacy-0777e861…` with `portalPath: null`; Catapult `5c7cd728-…`, `/cpcatapult`, account `5fc75990-…`;
  Publica `16a7b479-…`, `/publicagroup`, account `56d5a42a-…`), same `updatedAt` values as recorded on 13 November
  (Catapult 1794596700265, legacy 1793092082562) and same node scope. Publica `updatedAt` is 1794596747380, the value
  recorded after my 13 November refresh. This is a new process, so nothing came from a process cache.
- Not done: the signed-in different-tab check after restart. My two old tabs (741, 742) no longer exist (the Windows
  Chrome window id changed from 771597613 to 771598320). I opened new tabs, Catapult `…:771598938` and Publica
  `…:771598941`, both distinct, but both pages were logged out. `check_session` reached each buyer's own recipe (it
  navigated to that buyer's login URL and read the form) and then hit LT-1159 (below). I then filled the Publica form with
  `fill_credential` (saved item `56d5a42a-…`, 2 fields) and clicked the form's Login button; the next `check_session`
  returned `unknown / browser_secret_observation_blocked_for_tainted_origin`, attempts 0.
- Why it stopped: `browser.health` now reports `secretObservationProtection.settingEnabled: true` and
  `windows-pc … protectionEnabled: true` (on 13 November it was `false`; I did not change the setting). After a credential
  fill that protection blocks reads on the buyer origin, and the message says an operator must review and reset it in the
  extension popup. I did not try to get round it. The Catapult tab was left logged out and not signed in by hand for the
  same reason.

### Check 3, new tab selects its portal: STILL PARTIAL, LT-1159 reproduced on Publica too

- Catapult fresh tab, logged out: `{state: unknown, reason: markers_not_matched_on_signed_in_page, attempts: 1,
  reloggedIn: false}`; audit shows navigate, then a form read of **0** elements, no fill.
- Publica fresh tab, logged out, two runs: the same answer. Audit for the second run: form read of 61 elements, navigate,
  snapshot, form read of **0** elements, no fill. On 13 November the Publica logged-out re-login worked, so the race is
  intermittent and not specific to one portal. Added to the LT-1159 register section.
- Opening a tab through `example.com` and navigating to the buyer needed an approved cross-origin grant, and the first
  `check_session` refused (`existing_tab_origin_not_allowed:host_not_allowed`) until `find_or_open` for the buyer URL had
  re-selected the tab. That is access policy, not a finding.

### Check 5, Owning campaign rerun: unchanged, PARTIAL

- Its check 3 (extension protection state): the 13 November observation (`protectionEnabled: false`) is no longer the
  current state; it now reads `protectionEnabled: true`, `settingEnabled: true`, `taintedOriginCount: 0` at 14:04 UTC
  before my fill. The earlier PASS stands as a dated observation; I did not re-judge it.
- Its check 1 is the same restart as check 4 here, so it is partial for the same reason.
- Its check 2 (read the WODC0653P correspondence) was not attempted: nobody has authorised acknowledging that notice.

### Cleanup and scope

- Tabs `…771598938` (Catapult, logged out) and `…771598941` (Publica, signed in by my fill) are mine and left open: closing
  one needs a destructive grant. `…771598928`, the 12steps page and all other tabs were not touched.
- No dev app or extra worker was started. Source changes: none this run (the register section got a note). No tests were
  re-run, since no code changed since the 13 November run.

## Round 1 fix — 2026-11-16 (portal check moved before the fill)

Verifier finding: the relogin path checked the live portal right after `navigate`, then waited up to 9 s for the password
input and read the form before filling. The fill gate binds to the origin, not the portal path, so a same-origin redirect
from `/cpcatapult` to `/publicagroup` during that wait would still have been allowed to receive the selected buyer's credential.

Fix (`src/main/browser-gateway/browser-session-relogin.ts`, `attemptRelogin`): the single `assertLiveRecipe` call now runs
after the password wait and the form read, immediately before `fillCredential`. The second-factor path already re-checked
after its own wait. New regression `stops before filling when the portal changes while waiting for the login form`
(`browser-login-multi-portal.spec.ts`) redirects during the password wait and asserts no fill. Two older tests used the first
`waitFor` call as their trigger; they now act only on the `#code` wait, which is the wait they were written about.

Verification run on the Windows PC: `npm run test:quiet` on the two browser-gateway specs, 65 tests passed (exit 0);
`npm run checks` for typecheck, typecheck:spec and lint, all passed. Not re-run: the full suite and the build gates
(only one source file and one spec changed, in the same area as the earlier full run).

Findings 2 and 3 from the same round are unchanged and are not code: checks 3 and 4 still need a rebuilt coordinator with
the LT-1159 fix plus an operator reset of the Windows extension's secret-observation lock, and check 5 needs James's
explicit approval to acknowledge the WODC0653P notice. Both stay open below.

## Round 2 fix — 2026-11-16 (portal check inside the fill)

Verifier finding: `assertLiveRecipe` snapshots the tab and then `fillCredential` ran, but the fill request carried no portal
path and the fill service re-checked only the page origin right before typing. Both buyer portals share one origin, so a
same-origin redirect landing after the snapshot would still have received the selected buyer's credential.

Fix:
- `BrowserGatewayFillCredentialRequest.requiredPortalPath` (internal callers only): the portal prefix the live page must
  still sit under (`browser-gateway-service-types.ts`).
- New `browser-credential-fill-live-page.ts` reads the tab's live URL once and returns the origin and whether the path is
  inside the portal, so the two checks come from the same read. Without a required path it is the old origin refresh.
- `fillCredentialOperation` (`browser-form-fill-operations.ts`) uses it twice: before the vault is read (denies
  `portal_changed_before_fill`, vault untouched) and again immediately before each field is typed (denies
  `portal_changed_before_fill` or `origin_changed_during_fill`). If the live URL cannot be read it fails closed
  (`target_unavailable`).
- `attemptRelogin` passes `requiredPortalPath` from the recipe on both the password fill and the second-factor fill
  (`browser-session-relogin.ts`, `portalGuard`).
- Moving the live read into its own file also keeps `browser-form-fill-operations.ts` under the 700-line limit.

Tests added: `browser-form-fill-operations.spec.ts` "required portal path" (types inside the portal; refuses when already
in the other portal with the vault untouched; refuses a redirect that lands after the first read, just before typing; fails
closed when the URL cannot be read; origin-only behaviour unchanged without a path) and `browser-login-multi-portal.spec.ts`
(the relogin asks the fill service to enforce `/cpcatapult`; a redirect during the form wait stops before the fill).

Verification (run on the Windows PC): `npm run checks` all seven gates passed (typecheck, typecheck:spec, lint,
check:ts-max-loc, check:ui-hints, build:main, build:renderer); `npm run test:quiet -- src/main/browser-gateway` 176 files /
2705 tests passed. Full suite (`npm run test:quiet`, exit 0): 3868 files / 49914 tests passed.

Findings 2 to 4 from the same round are not code and are left open, not worked around: (2) a rebuilt coordinator containing
the LT-1159 fix, connected to the existing windows-pc tab; (3) approval from James or the authorised operator to reset the
extension's secret-observation protection for the buyer site; (4) James's explicit approval to acknowledge and read the
WODC0653P correspondence notice. They remain in the deferred list below.

## Round 3 fix — 2026-11-18 (portal path checked inside the extension)

Verifier finding: the coordinator read the live path before `driverType`, but the extension's own just-before-write checks
compared only `URL.origin`. Catapult and Publica share an origin, so a redirect from `/cpcatapult` to `/publicagroup`
queued after the coordinator's read, but before injection, was still accepted. The earlier unit test modelled a redirect on
the coordinator's second read, not one the extension sees afterwards.

Fix:
- `resources/browser-extension/background.js` (`runOriginBoundType`): new optional payload `credentialPortalPath`. The
  extension's top-level read (used both before the frame probe and again right before injection) now also requires the tab's
  live path to be the portal path or under it (same rule as `portalPathMatches`: exact or `<path>/…`, case-sensitive; `/`
  allows all). A mismatch refuses with the existing `credential_origin_changed_before_write` and no secret is sent. A
  malformed path (not starting `/`, or starting `//`) refuses with the new fixed code `invalid_credential_portal_path`, also
  added to the safe-code lists on both sides. Extension version 0.2.54 to **0.2.55** (`manifest.json`, bundle hash recorded in
  `browser-extension-assets.spec.ts`).
- `browser-extension-credential-compatibility.ts`: `supportsSecureBrowserExtensionCredentialFill(..., requiresPortalBinding)`
  additionally needs 0.2.55 (`BROWSER_EXTENSION_PORTAL_BOUND_FILL_MIN_VERSION`). A 0.2.54 extension is still fine for
  origin-only fills but cannot be trusted with a portal-bound one.
- `fillCredentialOperation` asks that question (flag = `requiredPortalPath` set) at all five existing support checks, so an
  older extension is refused with `shared_tab_secure_credential_fill_unavailable` before the vault is read, and passes
  `requiredPortalPath` as a new trailing `driverType` argument; `driverTypeForTarget` sends it as `credentialPortalPath`.
- `browser-form-fill-operations.ts` would have gone over the 700-line ceiling, so `createAgentCredentialOperation` and its URL
  helper moved unchanged to `browser-agent-credential-operation.ts` (its one caller, `browser-gateway-service.ts`, updated).

Tests added: extension writer (inside portal writes; tab already in the other portal refuses before any injection; a
same-origin redirect after the probe sends no secret and sets no taint; `/cpcatapult-other` is not inside `/cpcatapult`;
malformed path refused without reading the tab), compatibility (0.2.54 refused, 0.2.55 accepted for portal-bound, origin-only
unchanged), fill operation (path handed to `driverType`; refused before the vault when the extension cannot enforce it) and
service level (`credentialPortalPath` reaches the extension command; a 0.2.54 extension is refused with the vault untouched).

Verification (run on the Windows PC): the seven affected spec files passed (491 tests, exit 0). `npm run checks` all seven
gates passed (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer). Full suite
`npm run test:quiet`: exit 0, 3875 files / 50125 tests passed in about 9.5 minutes (the previous independent attempt on the
Mac produced no result; this one completed).

Not code, not worked around: this fix is in the worktree only. The installed Harness and the Windows Chrome extension (0.2.54)
do not contain it; with 0.2.54 loaded, a portal-bound re-login is now refused by design until the extension is updated.
Checks 3 to 5 stay open for the reasons below. James's recorded answer allows a Harness restart and portal re-logins, but
nothing in this worktree can be installed into the running app (packaging from a worktree is broken, and the fix is not on the
base branch yet), and it grants no approval to reset the secret-observation lock or acknowledge the WODC0653P notice.

## Round 4 fix — 2026-11-18 (portal path checked inside the injected write)

Verifier finding: `runOriginBoundType` read the top-level path, then could await taint setup before injecting the secret, and
`pageBridgeScript` compared only `location.origin`. A same-origin redirect from `/cpcatapult` to `/publicagroup` landing
after the last read but before the injected function ran would therefore still have written the secret.

Fix (`resources/browser-extension/background.js`):
- `pageBridgeScript` takes a fifth argument, the portal path. Before touching the DOM it reads `window.top.location.pathname`
  and returns the existing `__credentialOriginMismatch` result (so the caller ends with `credential_origin_changed_before_write`,
  or `..._may_have_applied` if another frame already wrote) unless the path is the portal path or under it (same exact-or-`/…`
  rule). If the top page is unreadable (cross-origin) it fails closed. `/` allows all.
- `runOriginBoundType` passes the portal path as that fifth argument only when one was given, so origin-only fills keep their
  exact earlier arguments. The extension stays version 0.2.55 (nothing shipped under it yet); the bundle hash in
  `browser-extension-assets.spec.ts` was updated.

Tests added (`browser-extension-origin-bound-secret.spec.ts`, "portal path checked inside the injected function"): a page
that already sits in the other portal when the injected function runs is refused and nothing is typed; a longer sibling path
is refused and a path inside is written; an unreadable top page fails closed; no portal path keeps origin-only behaviour; the
write injection receives the portal path as its fifth argument.

Verification (run on the Windows PC): five browser-gateway specs 424 tests passed; `npm run test:quiet -- src/main/browser-gateway`
180 files / 2825 tests passed; `npm run checks` all seven gates passed. Full suite not re-run (one extension file and two specs
changed, all inside the browser-gateway folder).

Finding 2 from the same round (check 2 marked passed without the shared-route diagnostic) was a document problem and is fixed
by reopening check 2 above. It cannot be closed by this worker: it needs a readable page on `supplier.in-tend.co.uk` outside both
buyer prefixes (on 13 November `/` and `/lt-no-such-portal/home` both returned unreadable error pages) or an approved controlled
equivalent. I did not invent one.

## Evidence run — 2026-11-19 (resumed queue worker, no check closed)

Windows node only (`windows-pc`); the Mac browser was not used. James's recorded answer allows a Harness restart and the
portal re-logins. Nothing was filled, clicked, acknowledged or sent on any portal this run.

**Build in service (checked, not assumed).** `/Applications/Harness.app/Contents/Resources/app.asar` was built 18 Nov 23:17.
Its `dist/main/browser-gateway/browser-session-relogin.js` has the portal-changed answer (`login_recipe_portal_changed`) but
none of `requiredPortalPath` and no wait-for-the-login-form step, so it does not contain the LT-1159 fix or rounds 1 to 4.
This branch is not an ancestor of `main`, so a normal build and restart would not install it either. The worktree
`manifest.json` says extension 0.2.55; `browser.health` shows the Mac-local extension at 0.2.56. It does not report a
version for the `windows-pc` extension (only channel state), so I cannot confirm what version is loaded there. Packaging
from a worktree is broken (memory note, runbook section 4), and replacing the running app would end this session, so I did
not try to install this branch.

**Windows extension.** Channel `fresh`, `commandsDeliverable: true`, registration `ok`; secret protection enabled with
`taintedOriginCount: 5`, `taintedTabCount: 50` (observed 1,190 s earlier). Recipes listed again for
`https://supplier.in-tend.co.uk`: the same three rows as 16 November (legacy `legacy-0777e861…` with `portalPath: null`,
Catapult `5c7cd728-…`, Publica `16a7b479-…`), `updatedAt` values unchanged.

**Check 2 attempt (shared route).** No supplier.in-tend.co.uk tab existed. `find_or_open` of `https://supplier.in-tend.co.uk/`
opened tab `…:771599812:771600516`, which came back at once as `inspectionState: secret_tainted` (title "Secret-filled tab",
`browser_secret_observation_blocked_for_tainted_origin`): the buyer origin is still locked from the earlier fill.
`check_session` (autoRelogin off) returned `unknown`, 0 attempts, with that same lock reason, not the portal-mismatch
diagnostic. `browser.recover_secret_observation` for that tab returned `manual_security_review_required /
tab_isolation_unavailable` ("do not retry"). I did not retry or look for a way round it. Check 2 stays open.

**Checks 3 and 4.** Cannot start: every read on the buyer origin is blocked until the lock is reset by an operator in the
extension popup, and the installed build lacks the fix the re-login runs must prove. Not attempted, so nothing
claimed. **Check 5.** Unchanged; acknowledging the WODC0653P notice still has no current approval.

**Cleanup.** Tab `…:771600516` (supplier.in-tend.co.uk root, mine) is left open; closing a tab needs a destructive grant. No
dev app, no code change, no tests re-run (no source changed this run).

## Verification round 2 follow-up — 2026-11-19 (stray file removed, blockers re-checked)

- Verifier finding 1: `browser-session-relogin.js` (a compiled copy of `src/main/browser-gateway/browser-session-relogin.ts`)
  sat at the repository root, referenced by nothing. Deleted. Nothing in `src/`, `scripts/` or the build config names it.
  `browser-login-multi-portal.spec.ts`, `browser-session-relogin.spec.ts` and `browser-extension-assets.spec.ts`: 297 tests pass.
- Findings 2 to 4 are not code. Re-checked: the installed app's `app.asar` (18 Nov 23:17) contains no `portal_changed_before_fill`
  or `requiredPortalPath`, so it lacks the fix; extension 0.2.57 is in this worktree's manifest but not confirmed loaded on
  `windows-pc`. Check 4 still needs an operator reset of the secret-observation lock on the buyer site, and check 5 still needs
  James's explicit approval to acknowledge the WODC0653P notice. No browser step was run this round.

## Evidence run — 2026-12-10 (Plan Queue livetest worker)

Run on `windows-pc` (node `bb62e3ee-…`) through the Browser Gateway; the Mac browser was not used. Channel `fresh`,
`commandsDeliverable: true`, registration `ok`. No secret value appeared in any request or note: both logins used the
gateway's `fill_credential` with the saved items (Publica `56d5a42a-…`, Catapult `5fc75990-…`, ids only). James's recorded
answer for this run approved the restart, the secret-protection reset and acknowledging the WODC0653P notice.

**Build in service (checked, not assumed).** `/Applications/Harness.app/Contents/Resources/app.asar` (built 10 Dec 01:59 UTC)
now contains `portal_changed_before_fill`, `requiredPortalPath` and `credentialPortalPath`. The running coordinator behaves like
that build: the audit for each re-login below shows a `wait_for` on the form before the first form read (the LT-1159 fix), and the
guarded fill succeeded under `requiredPortalPath`, which an extension older than 0.2.58 refuses. `list_remote_nodes` reports the
`windows-pc` extension at **0.2.64** (reloaded 8 Dec), above the 0.2.58 minimum. I did not need to restart Harness myself: the
only `Initializing Harness` line in the current `app.log` is 10 Dec 01:10 UTC, and this worker could not restart it anyway (a restart
ends its own session). I did not reset the secret-protection lock in the extension popup either (no control reaches it); it was
not needed, because the buyer origin was readable (the `bfi` and `iomg` tabs reported `readable`) and the click after each fill let
the page move on so the following read was allowed. `browser.health` still shows `secretObservationProtection.settingEnabled: true`
and `windows-pc … protectionEnabled: true, taintedOriginCount: 8` (observed about 2.6 hours earlier); I did not change the setting.

### Check 2, Both portals persist independently: PASS (shared-route diagnostic now shown live)

The earlier live evidence (separate rows, refresh independence, landing paths) stands from 13 November. The missing part was a
readable shared-route page outside both buyer prefixes. The same Windows Chrome already had two readable `supplier.in-tend.co.uk`
pages that sit under neither `/publicagroup` nor `/cpcatapult`: `…/bfi/home` ("e-procurement portal - BFI") and
`…/iomg/tenders/details/…` ("e-procurement portal - Isle of Man Government"). `check_session` with `autoRelogin: false` on each returned
`{state: "unknown", reason: "login_recipe_legacy_scope_unknown", reloggedIn: false, attempts: 0}`, with no `recipe` in the answer, no
fill and no click: neither buyer's recipe was borrowed, and it is a recipe-selection diagnostic rather than `page_text_read_failed`.
Wording note: the answer is `login_recipe_legacy_scope_unknown`, not `login_recipe_portal_changed`, because the legacy row
`legacy-0777e861…` (`portalPath: null`) still exists on this origin (`browser-login-recipe-store.ts` `resolve`: no recipe matches the
live path, and a legacy row exists). Without that row the same page would answer `no_fingerprint`; `login_recipe_portal_changed` is
the mid-relogin redirect answer, covered by `browser-login-multi-portal.spec.ts`. I did not remove the legacy row (rule above).

### Check 3, A genuinely new tab selects its portal: PASS (LT-1159 fixed live)

Two distinct new tabs, each opened through `example.com` then navigated (find_or_open reuses same-origin tabs): Catapult
`…:771607395:771609620` and Publica `…:771607395:771609623`. After the first `check_session` hit
`existing_tab_origin_not_allowed:host_not_allowed`, re-selecting the tab with `find_or_open` for the buyer URL fixed it (access policy,
as on 16 November).

- Catapult, logged out: `check_session` (`autoRelogin: false`) gave `logged_out / password_field_present`, 0 attempts, recipe selected
  (`recipeScope` = the node). With `autoRelogin: true`: `{state: "logged_in", reason: "fingerprint_matched", reloggedIn: true, attempts: 1}`,
  url `…/cpcatapult/tenders/current`. Audit order: `navigate` to `…/cpcatapult/home`, snapshot, form read (61 elements), `wait_for`,
  form read, `fill_credential` (2 fields), `click` under the existing grant, snapshot, form read. Real page text: Catapult menu with `Logout`.
  The 13 and 16 November failure (a 0-element form read about 30 ms after navigate, no fill) did not occur: LT-1159 is fixed live.
- Publica, logged out: same flow gave `{logged_in, fingerprint_matched, reloggedIn: true, attempts: 1}`, url `…/publicagroup/Home`; the audit
  shows `navigate` to `…/publicagroup/home`, `wait_for`, form read (65 elements), `fill_credential` (2 fields), `click`. Real text: `Good Morning,
  James … Company: Community Tech Ltd … Logout`, title `e-procurement portal - Publica Group`.
- Already-live sessions: Catapult tab then Publica tab `check_session` each returned `logged_in / fingerprint_matched`, `reloggedIn: false`,
  `attempts: 0`, each with its own recipe's markers. `list_login_recipes` afterwards: the Catapult and Publica rows' `lastOutcome` is
  `logged_in / fingerprint_matched` at 1796896297097 and 1796896307205 (their own ids); the legacy row is unchanged.

### Check 4, Restart persistence on the same coordinator: PASS

`list_login_recipes` for `https://supplier.in-tend.co.uk` on 10 December returns the same three rows as on 13 and 16 November, ids
unchanged (legacy `legacy-0777e861…` with `portalPath: null`; Catapult `5c7cd728-…`, `/cpcatapult`, account `5fc75990-…`; Publica `16a7b479-…`,
`/publicagroup`, account `56d5a42a-…`), same `createdAt` and `updatedAt` values (Catapult 1794596700265, Publica 1794596747380, legacy
1793092082562) and same node scope; only the Catapult and Publica `lastOutcome` changed, from my re-logins. These rows survived the real
coordinator stop and start recorded on 16 November and the later start at 10 Dec 01:10 UTC (the current process). The part left after 16
November, the signed-in different-tab check after the restart, was done above: a new tab per portal, signed in by the saved item,
then `check_session` returned `logged_in / fingerprint_matched`, 0 attempts, with the same ids, paths and accounts. Limit: I did not
perform a restart myself (it would end this session), so "after the restart" rests on the log's 01:10 UTC start line plus unchanged
timestamps.

### Check 5, Owning campaign rerun: results per original check

Original document: [recipe persistence](2026-09-23-browser-login-recipe-persistence_livetest.md).

- Its check 1 (recipe survives a restart and reaches a new tab): PASS, same evidence as checks 3 and 4 above (recipe scope is the
  windows-pc node, never `no_fingerprint`; an expired session re-logged in with real In-tend page text, `reloggedIn: true`; a live session
  gives `fingerprint_matched`).
- Its check 2 (read the WODC0653P correspondence after sign-in): PASS. On the Publica tab, `…/publicagroup/correspondence` showed the real
  list (3 entries). The mandatory System notifications panel (a security update and planned maintenance on 10 Dec 22:00 to 23:59 GMT) was
  acknowledged with its "Acknowledge message" button, under James's recorded approval of acknowledging this notice; the panel then read
  "There are no new messages". Only that notice was acknowledged: no declaration, reply, send, interest or return change. The three
  messages were opened read-only (they open as in-page dialogs; the click tool's "no effect" answer is only its URL-change check) and
  the live snapshots (audit rows `68625dee-…`, `2c99fff6-…`, `6709aabf-…`, "Captured fresh snapshot") returned this text, verbatim
  for Work Finder card `west-oxfordshire-witney-digital-map-2026-09`:

  1. 12/09/2026 18:57, Sent, "Clarification questions, WODC0653P Digital Interactive Map for Witney" (Project: Provision of a Digital
     Interactive Map for Witney, West Oxfordshire; Stage: ITT). Body: "1. Intellectual property, Appendix 1 clause 16. Clause 16 assigns
     to the Council absolutely all intellectual property rights prepared by or for the Contractor for use in relation to the Contract,
     and states that this applies after termination. As drafted this would also capture our pre-existing tools, libraries and components
     that we bring to the project rather than create for it. Would the Council accept an amendment that carves out the Contractor's
     background intellectual property, existing before the Contract or developed independently of it, and grants the Council a
     perpetual, irrevocable, royalty-free licence to use that background intellectual property for any purpose connected with the map and
     its continued operation? Newly created material specific to this Contract would still vest in the Council as clause 16 provides.
     2. Limit of liability. Appendix 1 contains several indemnities but no limit on the Contractor's liability. Would the Council accept a
     cap on the Contractor's aggregate liability set at the total contract price, with the usual exclusions from the cap for death or
     personal injury caused by negligence, fraud or fraudulent misrepresentation, and any liability that cannot lawfully be limited?
     3. Format of the response. Part A section 2 states that quotations and supporting documentation must be submitted in PDF format.
     Part C then states, against each quality criterion, "Written answer in Word in Bidder's response box below". Please confirm
     whether the Council requires the complete response as a single PDF, or Word documents for the Part C quality answers with other
     material in PDF. 4. Mapping and data licence costs. The pricing schedule requires third-party mapping licences, GIS services and data
     feeds to be included in a fixed five-year total, while the specification states the base map provider is to be confirmed. Could the
     Council confirm, first, whether it holds any existing mapping or data licence, for example an Ordnance Survey licence under the Public
     Sector Geospatial Agreement, that the appointed supplier may use for this service. Second, commercial map providers charge on usage, so
     the five-year cost depends on how heavily the map is used. Would the Council either provide an expected annual number of users or map
     loads, or confirm that bidders may state the usage assumption their fixed price is based on?"
  2. 22/09/2026 13:35, Received, "IMPORTANT - extension to the submission deadline". Body: "Good Afternoon, Due to an administrative error, we have
     identified that the clarification responses for this tender were not published as intended. In the interest of fairness and
     transparency, as a result, we have decided to extend the tender submission deadline to provide all tenderers with sufficient
     opportunity to review the clarification responses and amend and re-submit their tenders if required. Please note that no further
     clarification questions may be submitted during this extension period. Further information on the extension submission deadline and
     the responses to clarifications will be shared shortly. We can confirm that the tender opening ceremony has not taken place and,
     therefore, no tenders have been viewed and will not be viewed prior to this extension being implemented. We apologise for any
     inconvenience this may cause and thank you for your understanding."
  3. 22/10/2026 15:06, Received, "Notification of Award", has an attachment. Body: "Good Afternoon, Please see the attached award decision
     letter. Kind Regards, Publica Procurement Team". The attachment (award decision letter) was NOT opened or downloaded: it is outside what
     James approved and what this check asks for.
- Its check 3 (extension protection state): NOT re-demonstrated as written. The check expects `settingEnabled: false` and `protectionEnabled:
  false`; `browser.health` now shows `settingEnabled: true` and `windows-pc … protectionEnabled: true, taintedOriginCount: 8, taintedTabCount: 10`.
  Its own rule only calls it a defect when the setting is false, so this is not one. I did not change the setting (nobody authorised that and
  it is a protection control). The 13 November PASS stands as a dated observation; the current state is simply different. The extension
  runs 0.2.64 and the channel reports `reported: true`, which is what the LT-617 fix was about.

### Verification, scope and cleanup

- No source change this run; only the register row and section for LT-1159 were updated (fixed and live-verified). No new defect found.
- No dev app was started. Windows tabs `…771609620` (Catapult, signed in) and `…771609623` (Publica, signed in, correspondence page) are mine and
  left open: closing a tab needs a destructive grant. No other tab was touched; the `bfi` and `iomg` tabs were only read by `check_session`.
- Nothing was committed or renamed. No tests were re-run, since no code changed.

## Evidence run — 2026-12-12 (Plan Queue livetest worker)

Why this run: the 10 December checker would not pass check 5 because the campaign's check 3
([recipe persistence](2026-09-23-browser-login-recipe-persistence_livetest.md)) expects `settingEnabled: false` and
`protectionEnabled: false`, while James's Harness now has secret protection on. That setting is operator-only
(`get_setting browserSecretObservationProtectionEnabled` returns `value: true, writable: false, policyTier: read-only`), so it
was left alone. The check asks whether `browser.health` reports the extension's real protection state, and calls it a defect
only if the extension stays protected or tainted while the setting is off. Checks 1 to 4 are recorded as passed and were not
run again.

**Campaign check 3 as written, disposable copy (PASS).** A development copy of this branch (`f464390ae`) on the test Mac
(port 9798, data `/tmp/aio-lt-queue-5b9b778f`), with a disposable worker `7e930e41-…` over verified TLS and its own signed-out
test browser carrying the gateway extension. A session of that copy called `browser.list_targets {nodeId, refresh: true}`
through the copy's gateway, then health was read. Only the copy's own setting was changed.

| Copy's setting | `secretObservation` for the worker | `warnings` |
| --- | --- | --- |
| on (default), 20:08:00 UTC | `{reported: true, protectionEnabled: true, taintedOriginCount: 0, taintedTabCount: 0}` | `[]` |
| off, 20:08:16 UTC | `{reported: true, protectionEnabled: false, taintedOriginCount: 0, taintedTabCount: 0}` | `[]` |

With the setting off, `secretObservationProtection.settingEnabled: false`, the same in the renderer's health call and in
`browser.health` through the gateway. These are the check's expected values, on a test browser rather than `windows-pc`.

**The same check on the real `windows-pc` (read only).** `list_targets {nodeId: bb62e3ee-…, refresh: true}` (audit
`79e79e7d-…`), then `browser.health` at 20:08:35 UTC: extension 0.2.65, channel `fresh`, `secretObservation =
{reported: true, protectionEnabled: true, taintedOriginCount: 7, taintedTabCount: 10, ageMs: 1205}`,
`settingEnabled: true`, `warnings: []`. The extension agrees with the setting; tainted tabs are expected while protection is
on, and the check's defect condition (protected or tainted while the setting is off) does not apply. With the setting off,
`windows-pc` itself reported `protectionEnabled: false` on 13 November (check 5 of that run above).

**Recipes, read only.** `list_login_recipes` for `https://supplier.in-tend.co.uk` still returns the same three rows, ids,
portal paths and accounts; the Catapult and Publica rows' last outcome is `logged_in / fingerprint_matched` (11 December).
Nothing was filled, clicked or navigated on any portal.

**LT-1159 register.** The 10 December run's register update stayed on the held branch and never reached the base branch, so the
row still said the Windows re-check was pending. This run marked it fixed and live-verified from the 10 December evidence and
ran `npm run register:archive -- --apply`, which moved that one entry to the archive.

**Verification and cleanup.** `npm run test:quiet` on the five related browser-gateway specs and the register-archive spec:
6 files, 245 tests passed (on the Windows PC). No source file changed. The disposable worker was stopped (process gone,
browser gone, node revoked, folders and certificates removed), the test session ended, the copy's data folder deleted and the
copy stopped. The temporary helper scripts in `_scratch/` were deleted.

## Evidence run — 2026-12-13 (Plan Queue livetest worker, nothing to run)

All five checks above are already ticked with dated evidence (10 and 12 December), so there was no open check to run. No dev
app was started, no browser step was run, and no source file changed. The only open item is the "Needs you (2026-12-12)" line
under "Waiting": the `windows-pc` extension reads `protectionEnabled: true` because James's
`browserSecretObservationProtectionEnabled` setting is on, and that setting is operator-only. Turning it off for a re-check on
`windows-pc` needs his authority, so I did not touch it and did not re-run the campaign check that waits on it. The register's
LT-1159 row is already fixed and live-verified; `npm run register:archive -- --apply` had nothing to move.

## Evidence run — 2026-12-14 (Plan Queue livetest worker, nothing to run)

Read the document in full on 14 December. All five checks carry a ticked box and dated evidence (10 and 12 December), and the only
open item is the "Needs you (2026-12-13)" line under "Waiting", which is a real authority boundary (changing the shared
`browserSecretObservationProtectionEnabled` setting, which is operator-only). Per the rules for such a line I did not re-run the
campaign check that waits on it. No dev app was started, no browser step was run, no source file changed and nothing was filled,
clicked or navigated on any portal. No new defect, so no register entry was reserved. The commits listed as direct changes to the
Browser Gateway files since this plan was written touch no sentence of this document that I needed to rely on.

## Evidence run — 2026-12-15 (Plan Queue livetest worker, nothing to run)

Read the document in full. All five checks carry a ticked box and dated evidence (10 and 12 December). The only open item is the
"Needs you (2026-12-14)" line under "Waiting": it is about the campaign check 3 in the
[recipe persistence](2026-09-23-browser-login-recipe-persistence_livetest.md) document, which needs James's authority to change the
shared, operator-only `browserSecretObservationProtectionEnabled` setting (or his decision to accept the 12 December
disposable-browser result). Per the rules for a "Needs you" line it was not run again, and nothing was done to the setting.

Checked against current code, not memory: the register's LT-1159 row is marked fixed and live-verified (index row 435); the
portal-bound fill minimum is still `0.2.58` (`browser-extension-credential-compatibility.ts:43`), so the status line at the top of
this document is still true; the extension in the tree is now 0.2.68. None of the listed direct changes contradicts a sentence in
this document. No dev app was started, no browser step was run, no source file changed, and nothing was filled, clicked or navigated
on any portal. No new defect, so no register number was reserved.

## Verification round 1 follow-up — 2026-12-15 (register record filed)

- Verifier finding 1 (the original same-origin overwrite had no record in the shared register): filed as **LT-1372**
  (reserved with `next-lt-id.mjs --reserve`). It carries the 27 October reproduction (one row left, Catapult look-up returned
  Publica's), the root cause, the fix (migration 081, path-based recipe selection, the portal check inside the fill, extension 0.2.58
  or newer) and the live evidence in this document (13 November and 10 December). It is closed, so `npm run register:archive -- --apply`
  moved its detail section to the archive; the index row stays in the register. LT-1159 (the separate login-form timing defect) and
  the unrelated LT-708 record were left as they were. The campaign document's "LT-708" note now points to LT-1372.
- Verifier finding 2 (campaign check 3 on `windows-pc` with the shared protection off) is unchanged: it needs James's decision or
  authority, see the "Needs you" lines under "Waiting". Nothing was done to the setting.
- Verifier finding 3 (full test gate): `npm run test:quiet` was run again on 15 December and this time a test computer took it: it ran on
  the test Mac in 30 min 58 s, 57,859 tests, **1 failed** (exit 1), `scripts/__tests__/livetest-register-archive.spec.ts`, "keeps every
  archived entry as a register heading made only of link stubs". The failure is the closed **LT-1037** entry, which still has its
  "Findings, 14 December 2026" detail text in the register instead of a stub. It fails the same way on the committed register
  (`HEAD`, and `main`) without my change, so it was already failing before this work; my LT-1372 entry passes that rule (its
  archived heading is stubs only). I did not edit the LT-1037 entry (another job's closed record): it is listed as a follow-up.
  Everything else in the suite passed, including the browser-gateway specs.

## Evidence run — 2026-12-16 (verification round 2 follow-up)

The verifier's one finding is that the updated campaign lacks a `windows-pc` result with the protection off. A pass does exist from
13 November (check 5 of that run), on the multi-portal build then in service. Since then the coordinator's protection setting files and
the extension's state-report functions are unchanged; switching off now also cancels device sign-in handoffs and pending release
reviews (compared with commit `e0cb0ebbe`). Whether that pass counts is James's call. Read only, 15 December 22:29 UTC
(00:29 on 16 December local): `get_setting browserSecretObservationProtectionEnabled` returned `value: true, writable: false`;
`browser.health` showed `settingEnabled: true` and `windows-pc` `secretObservation = {reported: true, protectionEnabled: true,
taintedOriginCount: 0, taintedTabCount: 3}` (inventory not refreshed, observation about 159 s old), no warnings. The Plan Queue record holds no answer
from James. The setting was not changed and the check was not run again. Check 5 stays unticked until James decides. No code changed, no dev app was started and no new defect was found.

## Evidence run — 2026-12-18 (Plan Queue livetest worker, check 5 closed on James's decision)

Read the document in full. Checks 1 to 4 were already ticked with dated evidence (10 December). The only open box was check 5, and
James's recorded answer for this run is: accept the earlier passes (13 November on `windows-pc`, 12 December in a disposable test
browser) and close campaign check 3 without running it. So check 5 is ticked as accepted, not as re-run, and it carries a
"Passed (2026-12-18)" line saying so.

What I did and did not do:
- **Not run:** campaign check 3 on `windows-pc` with the protection off. The setting (`browserSecretObservationProtectionEnabled`) was not
  read or changed this run, no browser step was run, no dev app was started, and nothing was filled, clicked or navigated on any portal.
  The last reading of the real `windows-pc` remains the 16 December 02:36 UTC one above (protection on, extension agrees).
- **Checked against current code, not memory:** the portal-bound fill minimum is still `0.2.58`
  (`browser-extension-credential-compatibility.ts:43`); the extension in the tree is now `0.2.70` (`manifest.json`), above it. The register's
  LT-1159 and LT-1372 index rows are both fixed and live-verified (10 December). None of the listed direct changes (for example `cf14e1968`,
  `b924458cf`, `af698a09f`) contradicts a sentence I relied on, so there is no stale plan text to list. The older version numbers in the dated
  sections above are history.
- **Document edits:** the top status block now says all five checks are closed; the "Deferred live checks" section now reads "None" with a
  note of James's decision (it no longer lists a check to run).
- No new defect, so no register number was reserved and no source file changed.

## Deferred live checks

None. The four items deferred in earlier sections are done in the 10 December evidence above. The 11 November to 19 November
deferred notes are history.

The one item that was left (campaign check 3 on `windows-pc` with "Lock shared tabs after a credential fill" switched off) was settled
by James on 18 December 2026: he accepted the 13 November `windows-pc` pass and the 12 December disposable-browser pass, so it is not
deferred and needs no run. The setting was not changed.

> Plan Queue parked work: `queue/2026-10-27-browser-login-multi-ecefd6` — 20 commit(s), reason: needs-james.


> Plan Queue parked work: `queue/2026-10-27-browser-login-multi-57d82b` — 4 commit(s), reason: needs-james.

## Waiting (added by the queue)

> Settled by James on 18 December 2026 (was asked 2026-12-12): James’s authorization to temporarily set browserSecretObservationProtectionEnabled off on windows-pc, or his decision to formally replace that Windows-specific check with the disposable-copy check.
> Settled by James on 18 December 2026 (was asked 2026-12-13): James’s decision to accept the 12 December disposable-browser result in place of the Windows-specific check, or explicit authority for a production retest that temporarily changes the shared Harness protection setting and clears existing protection markers in connected browsers.
> Settled by James on 18 December 2026 (was asked 2026-12-14): James’s explicit approval to briefly switch off the shared Harness browser protection for a Windows retest and restore the switch afterward, or his decision to accept the 12 December disposable-browser result in place of the Windows-specific rerun.

## Evidence run — 2026-12-16 (resumed worker, nothing to run)

Read the document in full. Checks 1 to 4 are ticked with dated evidence (10 December). The only open box is check 5 (campaign rerun),
and it carries "Needs you (2026-12-16)": a real authority boundary (the shared, operator-only secret-protection setting), so per
the rules it was not run again. Read only: `get_setting browserSecretObservationProtectionEnabled` returns `value: true,
writable: false, policyTier: read-only`. The Plan Queue shows no answer from James for this item. The setting was not changed. No dev app was
started, no browser step was run, no source changed, and nothing was filled, clicked or navigated on any portal. No new defect, so
no register number was reserved. None of the listed direct changes (for example `b924458cf`, `af698a09f`) contradicts a sentence in this document.

## Evidence run — 2026-12-16 (resumed after verifier round 1)

The verifier's one finding (check 5 still needs a Windows PC result with shared browser protection off) is a human decision, not a
code problem, so nothing was worked around. Read only: `get_setting browserSecretObservationProtectionEnabled` again returns
`value: true, writable: false, policyTier: read-only`, so an agent cannot switch it off and the setting was not changed. The
"Needs you (2026-12-16)" line under check 5 and the choice under [Deferred live checks](#deferred-live-checks) stand as written. Check 5 stays
unticked. No dev app was started, no browser step was run, no source changed and no new defect was found.

## Evidence run — 2026-12-16 (resumed after verifier round 2)

The verifier's one finding (check 5 still lacks a `windows-pc` result with shared browser protection off, from the updated build) is a
human decision, so nothing was worked around. Read only: `get_setting browserSecretObservationProtectionEnabled` returns `value: true,
writable: false, policyTier: read-only`, so an agent cannot switch it off. The setting was not changed. The Plan Queue shows no
acceptance answer from James. Check 5 stays unticked and the "Needs you" lines under "Waiting" stand. What James can choose: (a) accept the
13 November `windows-pc` pass plus the 12 December disposable-browser pass as the evidence for the updated build, or (b) approve a short
`windows-pc` retest with "Lock shared tabs after a credential fill" switched off, then back on. No dev app was started, no browser step
was run, no source changed and no new defect was found.

## Evidence run — 2026-12-16 (stronger worker after verifier round 3)

The verifier's one finding is again the missing `windows-pc` reading with shared browser protection off. It is a decision for James,
not something a worker can produce, so nothing was worked around. Read only, 16 December:
- `get_setting browserSecretObservationProtectionEnabled`: `value: true, writable: false, policyTier: read-only`.
- `browser.list_targets {nodeId: bb62e3ee-…, refresh: true}` (audit `7a43b128-…`), then `browser.health` at 02:36:46 UTC: `windows-pc`
  channel `fresh`, `commandsDeliverable: true`, registration `ok`; `secretObservation = {reported: true, protectionEnabled: true,
  taintedOriginCount: 0, taintedTabCount: 0, ageMs: 744}`; `secretObservationProtection.settingEnabled: true`; `warnings: []`.
  The extension reports its real state and agrees with the setting, which is what the campaign check exists to show; only the
  "setting off" half is missing.
- Plan Queue for this item holds no answer from James.

Not tried, and why: a second disposable worker with its own test browser on the Windows PC would still not be the `windows-pc`
connection the check names, and would risk James's real browser connection on that computer. Check 5 stays unticked with its
"Needs you" line. No dev app was started, nothing was filled, clicked or navigated, no source changed and no new defect was found.

## Evidence run — 2026-12-16 (resumed after verifier round 4)

The verifier's one blocking finding is again marked needs-human: check 5 lacks a `windows-pc` reading with shared browser protection
off on the updated build. Nothing was worked around. Read only, 16 December: `get_setting browserSecretObservationProtectionEnabled`
returns `value: true, writable: false, policyTier: read-only`; `plan_queue_status` shows this item in `fixing`, round 1, with no answer
from James. The verifier's own 03:07:01 UTC `browser.health` reading (channel fresh, `protectionEnabled: true`, `settingEnabled: true`,
no warnings) agrees with the 02:36 UTC reading above, so it was not repeated. Check 5 stays unticked with its "Needs you" line, and the
choice under [Deferred live checks](#deferred-live-checks) stands. No dev app was started, no browser step was run, no source changed
and no new defect was found. The verifier's low-severity note about the archive link went to James and was left alone.

## Evidence run — 2026-12-16 (resumed after verifier round 2, second pass)

The verifier's one blocking finding is marked needs-human again: check 5 has no `windows-pc` reading with shared browser protection
off on the updated build. Nothing was worked around. Read only: `get_setting browserSecretObservationProtectionEnabled` returns
`value: true, writable: false, policyTier: read-only`; `plan_queue_status` shows this item in `fixing`, round 2, with no answer from
James. The verifier's own 03:28 UTC health reading (Windows channel healthy, protection on, setting on, no warnings) matches the
02:36 UTC reading above, so it was not repeated. Check 5 stays unticked with its "Needs you" line and the choice under
[Deferred live checks](#deferred-live-checks) stands. No dev app was started, no browser step was run, no source changed and no new
defect was found.


> Plan Queue parked work: `queue/2026-10-27-browser-login-multi-611c7d` — 4 commit(s), reason: round-limit.
