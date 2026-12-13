# Live tests — emailed sign-in codes finish without James

> **Found a defect while running these checks?** Record it in the remediation spec —
> `docs/plans/livetest-remediation-register.md` — as a new `LT-NNN` item
> (index row, then a section with observed behaviour, root cause, required behaviour and
> acceptance), and add a matching implementation-status section to
> `docs/plans/2026-07-19-livetest-failure-remediation_plan_completed.md`. That is the spec's own rule 6:
> a pending or unrun check is not automatically a defect, but a *reproduced* one belongs there,
> not only here. Per-check evidence stays in this file.
>
> Before starting a run, read `docs/plans/livetest-campaign-runbook.md`.

**Plan:** `2026-11-01-emailed-code-verify-click_plan_completed.md`

## Status — 2026-12-13

On main: yes (this landing commit)
Open: 0 · Passed: 1 · Retired: 1 · Failed: 0

2026-12-13: James decided to retire check 2 as overtaken by events (the British Council tender closed 24 Nov and the
address is already registered on the portal). Check 1 passed in full on 2026-12-10. See the 2026-12-13 section at the
bottom. The older notes below are kept as history.

2026-12-10 run: James pressed Approve; check 1 passed (grant approved, database row correct; banner wording confirmed
in source only). Check 2 passed on the gateway side (code filled from the emailed message, Validate OTP click released
as an ordinary submit, nothing parked) but stays open: the portal says the address is already registered (account made
7 Nov) and the bid closed 24 Nov, so "page moves on" and steps 4 and 5 cannot run. See the 2026-12-10 section at the bottom.
Resumed run (2026-12-10, later): the rendered banner wording for check 1 is now seen in a real dev app, so check 1 is
fully closed. Check 2 is unchanged and needs a decision from James: retire it as overtaken by events, or supply a
not-yet-registered address and a live tender.

**Prerequisites:**
- Harness rebuilt and restarted on a build that contains this change (the
  `browser-one-time-code-submit.ts` module and the `email_code` purpose on
  `browser.request_credential_access`). The Harness that ran the 30 October attempt predates it, and
  Harness must not be restarted while sessions are live, so James restarts it when convenient.
- `windows-pc` online with a current Browser Gateway extension (shared-tab credential fill needs
  the secure extension runtime), and the shared-tab credential fill setting on, as it already is.
- The M365 mailbox reachable through the `imap` MCP account `communitytech`.

**Why these cannot run now:** both need the restarted app, and check 1 needs James to press
Approve on a real saved-login request.

## 1. Saved-login request for emailed codes shows the sender and grants it

Steps (from an agent session on the rebuilt Harness):
1. `browser.find_or_open` `https://tap.tcsapps.com/tap2/#/bc-supplier-registration` on windows-pc.
2. Create the Bitwarden item "British Council MyProcurement" in the `AIO-Agent` folder with the
   `bw` CLI: username `james@communitytech.co.uk`, a generated password, URI
   `https://tap.tcsapps.com` (read `~/.claude/docs/bitwarden-in-harness.md` first).
3. `browser.request_credential_access` with that tab, item "British Council MyProcurement",
   purposes `["login","email_code"]`, `senderDomains: ["britishcouncil.org"]` and a plain reason.

Expected:
- The Harness approval banner and the session's approval card read "… asks to read sign-in codes
  emailed from britishcouncil.org and sign in with this saved login on https://tap.tcsapps.com
  using windows-pc."
- After James approves, `browser.get_credential_access_status` reports `approved`, and the new
  row in `browser_credential_authorizations` (Harness `rlm/rlm.db`) has purposes
  `["email_code","login"]` and `allowed_sender_domains_json` `["britishcouncil.org"]`.

> Passed (2026-12-13): approved on 2026-12-10 with grant and authorization row as expected; rendered banner wording seen
> in a dev app the same day; the session approval card's rendered sender, website and computer rows confirmed by a
> component render on 2026-12-13. Evidence in the 2026-12-10 sections and the 2026-12-13 round 2 section below.

## 2. British Council registration completes past the emailed code

Steps, continuing on the same tab:
1. Type the email address, click **Validate Email** (an ordinary submit under the session's grant).
2. Within a minute, `browser.fill_credential` with the item's vault reference and one field of
   kind `email_code` on the OTP input (no `browser.type` of the code).
3. Immediately `browser.click` **Validate OTP**.
4. Complete the remaining registration fields under James's 7 July portal yes (company name
   Community Tech Ltd, United Kingdom-GB for both countries, names). Stop at any declaration or
   tender-specific agreement and ask on the card.
5. Sign in, read the UK_1552 pack, apply the bid rules, and update Work Finder card
   `british-council-bcms-103054-2026-10`, withdrawing the "have you created the account?" question.

Expected (Harness `browser_audit_entries` for that tab):
- `browser.fill_credential` `allowed` / `succeeded`.
- One row `reason = 'one_time_code_submit_after_gateway_fill'`, action class `submit`.
- The **Validate OTP** `browser.click` `allowed` / `succeeded` with a grant id, and no
  `two_factor_unavailable_parked_to_escalation_queue` row.
- The page moves on to the company details step.

Deadline context: clarifications close 10 November 2026 23:59, bids 24 November 2026 12:00.

> Retired (2026-12-13): overtaken by events, on James's decision. The gateway-side expectations (the `email_code` fill,
> the `one_time_code_submit_after_gateway_fill` row on the Validate OTP click, no parked row) passed on 2026-12-10. The
> rest (page moves on, steps 4 and 5) cannot run: the tender closed and the address is already registered. Not a pass of
> those remaining steps and not a defect.

## Evidence run — 2026-11-12 (Plan Queue livetest worker, resumed after a usage wait)

Result: checks 1 and 2 stay **open**. Both stop at the one step only James can do: pressing Approve on the
saved-login request. No product defect was reproduced, so nothing was added to the remediation register.

**Prerequisite state, checked this run**
- The Harness this session runs on already has the change: the `browser.request_credential_access` schema
  offers purposes `login | totp | email_code` and a `senderDomains` field. No dev app was launched; a dev app
  has no paired browser computer, and the request has to go through the real gateway.
- `browser.health`: local channel ready, extension 0.2.51. The gateway chose **ct-test-mac** (not this Mac's own
  browser) for `browser.find_or_open`, which returned the tab `Supplier Registration tcs TAP™` at
  `https://tap.tcsapps.com/tap2/#/bc-supplier-registration` (page 499876258, status `selected`).
- Check 1 step 2: the Bitwarden item "British Council MyProcurement" already exists. `bw list items` shows it in the
  Community Tech organisation, `AIO-Agent` folder, URI `https://tap.tcsapps.com`, last revised 2026-11-10 00:10Z.
  Nothing was created or changed; `bw sync` was run so the gateway's copy sees it. Scratch vault folder deleted and
  vault locked afterwards.

**Check 1 — what was observed**
- Step 3 sent `browser.request_credential_access` with purposes `["login","email_code"]`,
  `senderDomains ["britishcouncil.org"]` and a plain reason. The gateway answered `requires_user` /
  `awaiting_approval`, request id `4e98f313-28c6-4d28-b229-009000915fde`, created 2026-11-12 06:33Z, expires
  07:03Z. Its `credentialAccess` block carried `purposes ["email_code","login"]`, `senderDomains
  ["britishcouncil.org"]`, `origin https://tap.tcsapps.com`, `computerName ct-test-mac`, vault item
  `British Council MyProcurement`, `permission task`. So the new purpose and sender domain reach the approval
  request intact.
- Banner wording is built in `src/renderer/app/core/state/browser-approvals-banner.rules.ts:62-71`
  (`credentialAccessPurpose`): `read sign-in codes emailed from britishcouncil.org and sign in with this saved login`.
  That matches the expected text, but I read it in source only. I did not see the rendered banner or card.
- `browser.get_credential_access_status` was polled five times over about nine minutes (06:33–06:42Z) and stayed
  `pending`. A read-only query of `rlm/rlm.db` showed the newest `browser_audit_entries` row as
  `credential_access / requires_user / not_run / pending`, and no new `browser_credential_authorizations` row.
- Not yet shown: status `approved`, and the authorization row with purposes `["email_code","login"]` and
  `allowed_sender_domains_json ["britishcouncil.org"]`.

**Check 2 — not started.** It needs the approved grant from check 1. Also, `Validate Email` makes the portal send a
real email to `james@communitytech.co.uk` and the later steps create a real supplier account for Community Tech Ltd
on a third-party portal. Nothing was typed or clicked on the page.

**Why a human is still needed (exact reason):** the tool description says the request is "Always pending until the
operator approves, including YOLO". Approve is the credential-grant control this feature exists to test, so an agent
cannot press it for itself. Action for James: open the pending request in the Harness approval banner (or the
session card for "Queue · 2026-11-01-emailed-code-verify-click_livetest") and press Approve. If it has expired
(after 07:03Z on 2026-11-12), re-run check 1 step 3 on a fresh tab and approve that one. After approval, an agent can
run check 2 unattended up to the declaration steps.

## Evidence run — 2026-12-10 (Plan Queue livetest worker, James present to approve)

Result: check 1 **passed**. Check 2 **gateway behaviour passed; check stays open** because the portal side cannot be
completed any more. No product defect reproduced, so nothing went into the remediation register. No dev app was started:
the request has to go through the real gateway, which chose **ct-test-mac** for the tab (page 499882497).

**Check 1 — passed**
- `browser.request_credential_access` (item "British Council MyProcurement", purposes `["login","email_code"]`,
  `senderDomains ["britishcouncil.org"]`) answered `requires_user` / `awaiting_approval`, request
  `a1cd973f-1681-4a74-8ce7-dcd63a7b1d03`, created 16:23:28Z. The `credentialAccess` block carried purposes
  `["email_code","login"]`, sender `britishcouncil.org`, origin `https://tap.tcsapps.com`, computer `ct-test-mac`.
- James approved at about 16:24:17Z (about 50 seconds). `browser.get_credential_access_status` then reported
  `approved` with grant `f9ae005f-8f89-46e2-aeb1-409daffd40b7`. James chose "remember" (permission expires about
  Dec 2027, `permissionExpiresAt` 1828455851397), not the task-only default.
- Read-only query of `rlm/rlm.db`, `browser_credential_authorizations` row `e612c10c-d058-4edb-8a26-d6f5a0f145e8`:
  `purposes_json ["email_code","login"]`, `allowed_sender_domains_json ["britishcouncil.org"]`,
  `allowed_origins_json` tap.tcsapps.com only, not revoked.
- Not observed: the rendered banner or card wording. The Harness window is a hard-denied app for computer use, so I read
  the wording in source only (`browser-approvals-banner.rules.ts`, `credentialAccessPurpose`). James saw the real banner
  but I did not record what it said.

**Check 2 — steps 1 to 3 run, stopped before registration**
- Step 1: typed the Community Tech address, clicked Validate Email (16:25:12Z, `browser.type`/`browser.click`
  allowed/succeeded under grant `d0907137…`/`f66fc92f…`). The portal sent a new email "Supplier Registration Email
  Verification OTP" from `noreply.procurement@britishcouncil.org`, dated 16:25:13Z (read from the `communitytech`
  mailbox, metadata only; the code value was never read by me).
- Step 2: `browser.fill_credential` with the vault reference and one `email_code` field on the OTP input,
  16:25:35Z, `allowed` / `succeeded`, `filled: 1`. No `browser.type` of the code.
- Step 3, first attempt (selector only, no `actionHint`), 16:25:41Z: the click was `allowed` / `succeeded` under a
  grant, but classed `input`, with no `one_time_code_submit_after_gateway_fill` row. Without a hint the gateway had
  no button text for a shared tab, so it did not see a code submit; it was not parked either. The portal replied
  "The email address you entered is already registered with an existing British Council account" (Welcome email
  dated 7 Nov 18:36Z; account already exists).
- Step 3, second attempt, re-fill 16:26:27Z then `browser.click` with `actionHint "Validate OTP"`: audit rows
  16:26:32Z `browser.click` class `submit`, `allowed` / `not_run`, `reason = one_time_code_submit_after_gateway_fill`,
  then 16:26:33Z `browser.click` `allowed` / `succeeded` with grant `f0e5366a-4d22-4a02-b621-2731dd6a7923`.
  Count of `two_factor_unavailable_parked_to_escalation_queue` rows since 16:24Z: 0. This matches the expected audit
  evidence.
- Not met: "the page moves on to the company details step". The portal refuses this address as already registered,
  so it never advances.
- Not run, on purpose: steps 4 and 5 (company details, sign in, UK_1552 pack, bid rules, Work Finder card). The account
  already exists, so there is nothing to register; the bid closed 24 Nov 12:00 (clarifications 10 Nov); a second
  supplier account would be a new real account on a third-party portal and James's 7 July yes was for this tender.
  Nothing on the page was submitted beyond the two OTP clicks, and the Register button was never touched.

**Remaining for check 2:** the page-advance expectation and steps 4 and 5. They need either a not-yet-registered
address and a live tender, or James to retire the check as overtaken by events. Observation for the plan owner: on a
shared tab the one-time-code path only engages when the click carries an `actionHint` naming the button
("Validate OTP"); a bare selector click is not recognised as a code submit and is classed `input` instead.

## Evidence run — 2026-12-10, resumed after a usage wait (Plan Queue livetest worker)

Result: check 1 **passed in full** (the one gap from the earlier 2026-12-10 run, the rendered banner wording, is now
observed). Check 2 **unchanged: gateway behaviour passed, check stays open**. No defect reproduced; nothing added to the
remediation register (`npm run register:archive -- --apply` changed nothing).

**Check 1 — rendered banner wording, observed**
- Started a dev app (`dev-app.js start --port 9552`, it ran on **ct-test-mac**, fresh data folder under `/tmp`), cleared
  the first-run setup, enabled focus emulation, then put one seeded pending request into the app's own
  `BrowserApprovalsStore` over CDP (polling stopped so the seed was not overwritten). The seed mirrors the real request:
  item title "British Council MyProcurement", purposes `["email_code","login"]`, `senderDomains ["britishcouncil.org"]`,
  origin `https://tap.tcsapps.com`, computer `windows-pc`, session name "Queue · livetest seed". It holds no credential,
  no real vault reference and no real grant; it only exists in that copy's memory.
- The real `app-browser-approvals-banner` element rendered, in its `.credential-access-detail` lines:
  1. "Queue · livetest seed asks to read sign-in codes emailed from britishcouncil.org and sign in with this saved login on
     https://tap.tcsapps.com using windows-pc."
  2. "Saved login: British Council MyProcurement · Reason: Sign in and read the emailed code (seeded test)"
  3. "This login will stay in its current vault folder (AIO-Agent)."
  Line 1 is the expected text, word for word, apart from the session name and computer name filled in by the seed.
- Honest limit: this is a seeded request in a dev app, not the live request James approved earlier today, and I did not
  render the per-session approval card. That card builds its "Access" row from the same `credentialAccessPurpose` function
  (`src/renderer/app/features/instance-detail/browser-approval-request.rules.ts:290`), and
  `src/renderer/app/core/state/browser-approvals-banner.rules.spec.ts` covers the function.
- Unit specs run before the dev app: `browser-one-time-code-submit.spec.ts` and `browser-approvals-banner.rules.spec.ts`,
  2 files, 39 tests passed (exit 0).
- Cleanup: dev app stopped (port 9552 closed, confirmed), scratch helper scripts deleted. The dev app's data folder is under
  `/tmp` on the test Mac and is cleared on its restart.

**Check 2 — nothing further could be run, and why**
- The portal already holds a supplier account for `james@communitytech.co.uk` (created 7 Nov), and the bid closed
  24 Nov 12:00. "Page moves on to company details" and steps 4 and 5 therefore cannot run for this address and tender.
- Using any other address would create a new real supplier account on a third-party portal; James's 7 July yes covered
  this tender only. Not done.
- Action for James, one of: (a) retire check 2 as overtaken by events (the gateway-side expectations all passed on
  2026-12-10), or (b) name a not-yet-registered address and a live tender and say the portal registration is allowed.
- Plan-owner observation, repeated from the earlier run: on a shared tab the code-submit path engages only when the click
  carries an `actionHint` naming the button ("Validate OTP"); a bare selector click is classed `input`. Not filed as a defect:
  the plan's step 3 does not say which form of click, and I have not established that a hint-less click is meant to work.

## Evidence run — 2026-12-13 (Plan Queue livetest worker, closing the document)

Result: no check left open. Check 1 stays **passed** (2026-12-10 evidence above, nothing new to run). Check 2 is **retired
as overtaken by events**, following James's recorded answer to the readiness question: "Retire check 2 as overtaken by
events and close the document".

- Why retiring is right on the evidence already in this file: the portal already holds a supplier account for the Community
  Tech address (created 7 Nov), and the bid closed 24 Nov 12:00. The remaining expectation ("page moves on to the company
  details step") and steps 4 and 5 cannot happen for this address and tender, and a second account on a third-party portal
  was never authorised.
- What stays recorded as passed from check 2: the gateway-side audit expectations of 2026-12-10 (`fill_credential`
  `allowed`/`succeeded`; one `one_time_code_submit_after_gateway_fill` row with action class `submit`; the Validate OTP click
  `allowed`/`succeeded` under a grant; zero `two_factor_unavailable_parked_to_escalation_queue` rows).
- No dev app was started and no browser was driven this run: nothing was left to observe, and the only open item was a
  decision, not a measurement. No code was changed, no defect reproduced, nothing added to the remediation register.
- Plan-owner observation, carried forward and still unfiled: on a shared tab the code-submit path engages only when the click
  carries an `actionHint` naming the button ("Validate OTP"); a bare selector click is classed `input`. Not established as a
  defect because the plan's step 3 does not say which form of click is meant to work.

## Evidence run — 2026-12-13, round 2 (rendered session approval card)

A verifier noted that check 1 listed the session approval card but only the banner had been seen rendered. Closed with a
real Angular component render of the card, not an inference from source.

- Added one test to `src/renderer/app/features/instance-detail/browser-approval-request.component.spec.ts` (in the
  existing "a saved login" group, using its fixture) named "names the sender and website for an emailed-code request". It
  renders the real `BrowserApprovalRequestComponent` with a synthetic request (purposes `["email_code","login"]`,
  `senderDomains ["britishcouncil.org"]`, origin `https://tap.tcsapps.com`, computer `windows-pc`, placeholder item title and
  vault refs; no credential, no real grant) and reads the rendered facts list.
- Rendered result: the **Access** row contains "read sign-in codes emailed from britishcouncil.org and sign in with this
  saved login"; **Website** contains `tap.tcsapps.com`; **Computer** contains `windows-pc`. This is the card's counterpart of
  the banner line seen on 2026-12-10.
- Runs: the new test alone (`-t "emailed-code request"`), 1 test passed, exit 0. The card spec plus
  `browser-approvals-banner.rules.spec.ts`, 2 files, 75 tests passed, exit 0. ESLint on the spec: no issues.
  `npm run typecheck:spec`: exit 0.
- Honest limit: a component render in the test runner, not the card inside a live dev app session, and it uses a synthetic
  request rather than the real one James approved on 2026-12-10. The wording comes from the same function the banner uses.
- No dev app started this round; nothing to clean up. No defect, nothing added to the register.
