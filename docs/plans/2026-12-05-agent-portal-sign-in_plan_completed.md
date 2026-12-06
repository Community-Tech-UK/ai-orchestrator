# Agents sign in to portals without asking James: implementation plan

## Status

On main: yes (this landing commit)
Active, 6 December 2026. Stages 1 to 5 are built and unit-tested in the queue worktree (extension 0.2.63, bundle hash
row updated); `npm run checks` and the full `npm run test:quiet` pass. Gate round 1 fixes: a protected tab that was
the last web tab is now dropped (the extension sends an empty inventory on its own); live checks are recorded in
[2026-12-05-agent-portal-sign-in_livetest.md](2026-12-05-agent-portal-sign-in_livetest.md). Not done: independent gate pass, the live
checks in section 4 (both browser computers must run 0.2.63 first), and the Stage 4 week of measurement (the
restart counter is in `chrome.storage.local`, key `browserGatewayWorkerRestartStats`; Stage 4 storage was built
anyway, in session storage as fingerprints and SHA-256 digests only). Decisions: a string cut to a page-side
length (120, 200, 300, 500, 1000, 2000, 120000) makes a masked read refuse; a failed session-storage write removes
the stored record; the tab inventory carries a fresh open-tab list read after the build. Accepted risk (6 Dec,
reviewer finding): `wait_for` selectors and `query_elements` text filters are agent-chosen, so a hostile agent
could test guesses against page text one bit at a time; typed values live in element properties, which attribute
selectors do not match. Until this ships, Community Tech agents follow
[/Users/suas/work/communitytech/docs/runbooks/portal-sign-in.md](/Users/suas/work/communitytech/docs/runbooks/portal-sign-in.md).

**Goal (James, 5 December 2026):** "Most of the work finder stuff is 'sign in'. Figure out how to automate the
signing in ... stop asking me." An agent that signs in to a buyer portal with a saved login (password, and an
emailed code where the portal sends one) can read and use the portal afterwards with no approval from James, in an
unattended evening run, on windows-pc.

**Not in scope:** robot checks, text or phone-app codes, identity checks, the AI-tool sign-ins in
[2026-11-15-codex-device-login-handoff_plan.md](2026-11-15-codex-device-login-handoff_plan.md). Secret protection
stays on and stays the only authority on what an agent may read; nothing here returns a saved secret to a model.

## 1. What James saw

On 5 December 2026, six of the twenty open Work Finder decisions were "please sign in" asks, covering four
portals (Sell2Wales three times, MultiQuote twice, Isle of Man In-tend once). Harness's own record
(`browser_approval_requests` in `rlm.db`, 20 Nov to 5 Dec) shows why: saved-login approvals for tender portals are
now mostly instant (standing permissions, 0 s), but nearly every agent sign-in was followed by a
`recover_secret_observation` request (about 30 in that period, across In-tend, Sell2Wales sign-on, MultiQuote,
EU-Supply, TAP, Charity Commission, BiP, Open UK). Each needs James's click; those raised by unattended runs
expired after 30 minutes and the run then put a sign-in question on the Desk.

## 2. Evidence (windows-pc, extension 0.2.62, 5 December 2026, 22:20 to 22:45 UTC)

1. **Stale tabs hold the lock.** Automatic release (`autoReleaseSecretProtectionLocked`,
   `resources/browser-extension/background.js` about line 2278) refuses while any open tab showing the site still
   holds a written value, or cannot be probed. Open at the time: four protected tabs on `wgsoclive.b2clogin.com`
   (Sell2Wales sign-on), three on `suppliers.multiquote.com`, one on `supplier.in-tend.co.uk`, all left by earlier
   runs (failed or half-finished sign-ins). After closing the single stale In-tend tab, the next read on a fresh
   In-tend tab succeeded with no approval. The same happened on MultiQuote after closing its three stale tabs.
2. **In-place sign-in forms keep the password in the page.** MultiQuote's Login is an ASP.NET/Telerik in-place
   update, and the Telerik control copies the typed value into a hidden `..._ClientState` JSON field. After
   fill and submit, reads stayed refused for over 30 s, so the agent cannot see whether the result was an error,
   an emailed-code box or success. `browser.navigate` of the same tab to `/` unlocked it at once (no residue left),
   and showed the sign-in page again: the sign-in had not completed, and the agent had no way to see why.
3. **Ghost protected tabs.** After `browser.close_tab`/`close_matching` closed protected MultiQuote tabs
   (extension returned `closed: true`; audit "Closed browser tab"), `browser.list_targets` with `refresh: true`
   still listed two of them as open and `secret_tainted`, and `browser.find_or_open` for
   `https://suppliers.multiquote.com/` and for `.../Page/Login.aspx?agentcheck=1` both returned one of those
   closed tabs (target `...:771608534`). A read on it gave `browser_secret_inspection_unavailable`. A protected
   tab's address is reported as the bare origin, so any URL on that site matches it. Workaround used: open a
   neutral page, then navigate it.
4. **The blocked-read message sends agents to James first in practice.** Its text (background.js about line 2545)
   ends with "If it stays, call browser.recover_secret_observation", and gives no way to find or clear the tabs
   holding the lock, so agents go straight to recovery, which always needs James.
5. **Emailed-code permissions are matched on the exact sender list.** Standing permissions exist for Sell2Wales
   and MultiQuote with `email_code` (approved 1 and 5 December, a year long). Requests that named a sender the
   standing permission did not list (for example `gov.wales` beside `microsoftonline.com`) created a new pending
   request instead (`browser-credential-access-service.ts`, "Standing consent must already name every requested
   sender"), and at night those expired (1 Dec 23:39, 2 Dec 07:01). The rule is right; agents need to be told
   which senders a permission names.

## 3. Changes

Ordered by how many asks each removes. Each is one stage with its own acceptance.

### Stage 1. Masked reads on a protected tab (removes evidence 2 and most recoveries)

When every value written to the site is known (`secretValuesKnown(origin)`), `snapshot`, `query_elements`,
`accessibility_snapshot` and `wait_for` on a protected tab run instead of refusing. Before the result leaves the
extension, every occurrence of a known value in any of the forms `rememberSecretValueCheck` records (as typed,
URL-encoded, form-encoded, JSON-escaped) is replaced with the fixed marker `[saved secret]`; password-type input
values are never returned (as today); a result that is truncated or too large to scan whole is refused as today.
`evaluate`, `console_messages`, `network_requests`, `download_file` and `screenshot` stay refused until release.
Values not known (written before the worker started, or over the 32-check limit): refused as today.

- Reuse the scan in `textsContainWrittenSecret`; add a replace variant over `collectResultStrings`. The marker is
  fixed text, never a length or hash.
- Risk accepted, same as the 17 November automatic-release decision 6: a page that transforms the value (for
  example base64) is not recognised. Structured reads do not run page code chosen by the agent.
- Acceptance: unit tests with the value in a visible field, a hidden field, a Telerik-style JSON ClientState,
  page text, an attribute, the URL and the title, each replaced; truncated result refused; unknown values
  refused; `evaluate` still refused. Live: MultiQuote sign-in on windows-pc, read straight after Login shows the
  next step (code box or dashboard) with no approval.

### Stage 2. No ghost tabs (evidence 3)

- A tab Chrome has closed is removed from the target registry on the extension's next inventory, protected or
  not, and `refresh: true` reflects that.
- `browser.find_or_open` never matches a protected tab by URL (its URL is redacted to the origin). It opens a new
  tab instead; an agent that wants that exact tab passes its target id.
- Acceptance: close a protected tab, refresh, it is gone; `find_or_open` on the same site opens a new tab.

### Stage 3. Clear stale protected tabs (evidence 1)

- The blocked-read error and the `fill_credential` result name the other tabs (target ids only) that hold the
  site's lock and that agents opened, and say "close these with browser.close_tab, or navigate this tab to
  another page on the site, then read again". `recover_secret_observation` is named last, as the step that asks
  the user.
- When a session ends, Harness closes the tabs that session opened which are still protected (agent-opened tabs
  only; tabs James opened are never closed).
- Before `fill_credential` writes to a site, protected tabs on that site that an agent opened and that no live
  session has used in the last 15 minutes are closed first.
- Acceptance: unit tests for each; live: leave a half-finished sign-in tab, end the session, the tab is closed
  and the next session's read on that site works with no approval.

### Stage 4. Keep written-value checks across extension restarts (only if needed)

Today the checks live only in service-worker memory, so a worker restart between fill and release leaves the
site locked until recovery. First measure: log each worker start (extension start time is already reported) and
count, over a week of evening runs, how often a restart fell between a fill and its release. If it happened,
keep the checks in `chrome.storage.session` (memory-only, cleared when Chrome quits) so release still works.
Acceptance: restart the worker between fill and read; the site still releases by itself.

### Stage 5. Tell agents which senders a code permission names (evidence 5)

`browser.request_credential_access` with `email_code` and no `senderDomains` reuses a standing permission for the
same item and site whatever senders it names, and the result lists those senders, so `fill_credential` can use
them. A request that names a sender outside the standing list still asks, as today.
Acceptance: unit test; live: Sell2Wales request with no senders is approved at once from the standing permission.

## 4. Done when

- Stages 1 to 3 and 5 are built and unit-tested; Stage 4 is measured and built if the measurement says so.
- `npm run checks` and `npm run test:quiet` pass; extension bundle hash row updated; both browser computers run
  the new extension.
- Live, unattended (an 18:30 tender run, nobody at the Mac): MultiQuote (password plus emailed code), Sell2Wales
  (Microsoft sign-on plus emailed code) and one In-tend buyer portal each sign in and are read with no
  `recover_secret_observation` request and no Desk question. Record in a `_livetest.md` beside this plan.
- A week of evening runs after release shows no `recover_secret_observation` request from an unattended run
  (query `browser_approval_requests` where `secret_recovery_json` is not null).
- Fresh-eyes completion gate PASS.
- Then remove the workaround steps from the Community Tech runbook that this makes unnecessary (steps 1, 2 and 6),
  keeping the two-attempts limit.

> Closure history: `2026-12-05-agent-portal-sign-in_plan_history_be3ddb77ff795f07fed1287ea1aa64aa5d97ab1a79fd9913f2b33479cf3fd3a7_completed.md`.
