# Browser sign-in recovery (Recover access): live checks

Status: all six checks are settled, 31 Dec 2026. Checks 2, 3, 4 and 6 passed in disposable copies with a stand-in value, and check 5 was skipped as allowed. Check 1 is **accepted, not passed**, for the real saved login: the three stand-in steps James set passed on both the Windows PC (Chrome on Windows itself) and the test Mac, and no real saved login was used. The evidence is in the last section. The test copies have been stopped. A separate fault found along the way, the wrong port shown after a port change, is LT-1597 in the register and is not fixed.

**James’s decision on check 1 (31 December 2026, added by the Set aside session; carried out the same day).** James decided to accept a made-up sign-in in place of a real saved login once three things have passed on both computers. He typed "yes to 1-8, check via the CLI for box 9, if you cant - update the CLI so you can"; this was question 7. Run them in disposable copies, on ct-test-mac and in Chrome on Windows itself on windows-pc (not its Linux space), each with its own test-owned Chrome profile and a loopback sign-in page that leads to a signed-in page:
1. Fill the stand-in value, do not submit, request recovery and press **Recover access** in the copy. `browser.snapshot` and `browser.query_elements` must then work without showing the value.
2. Poll the request: `recovered`, a receipt and a truthful `loginVerified`.
3. Submit with an ordinary click and reach the signed-in page.
When all three pass on both computers, close check 1 as accepted, not passed, for the real saved login. Do not use a saved login or ask James to press anything. If Chrome on Windows itself can't be driven from a disposable copy, say exactly what stopped it; do not swap in the Linux space.

**Owning plan:** [2026-11-17-browser-secret-protection-recovery_plan_completed.md](2026-11-17-browser-secret-protection-recovery_plan_completed.md).

**Prerequisites:** a current Harness build, installed and relaunched at a point James chooses (never restart Harness while other sessions are live). Browser Gateway extension **0.2.71 or later** on both `windows-pc` and `ct-test-mac`; recovery itself needs 0.2.55, and check 4 describes behaviour from 0.2.71. Confirm with `list_remote_nodes` (`extensionRelay.extensionVersion`). On 31 Dec 2026 the reviewer read 0.2.71 on the Windows PC and 0.2.79 on the test Mac. The saved-login plan's live checks ([2026-11-17-saved-login-sign-in-fixes_livetest.md](2026-11-17-saved-login-sign-in-fixes_livetest.md)) use the same build and can run in the same sitting.

**Why deferred:** these checks needed a live app and test browsers. Nothing is left to run. No stand-in result establishes a decision on a real saved login; James accepted the stand-in results in its place (see his decision above).

**Remediation:** read [Live-test campaign runbook](livetest-campaign-runbook.md) first. A reproduced defect gets a new entry in [the remediation register](livetest-remediation-register.md) (reserve its id with `node scripts/next-lt-id.mjs --reserve`). Keep per-check evidence here.

Browser rules: all browser work goes through Browser Gateway on `windows-pc` or `ct-test-mac`, never James's MacBook. Never print, log or paste a password, vault secret or session token. Use a controlled test site and a test-only saved login (for example the 12steps tester account used by the saved-login live checks). Never use a live tender submission as a fixture.

## 1. Approve a recovery and carry on (spec 9.1), windows-pc, then ct-test-mac

- [x] (7 Dec, ct-test-mac: passed, see evidence) From an agent session, open the test site's sign-in page on the computer, fill the saved login with `browser.fill_credential`, and keep the page showing the filled form (do not submit), so automatic release cannot lift protection.
- [x] (19 Dec, both computers, current behaviour) `browser.query_elements` returns the password control without its value. A deeper read (`browser.evaluate` of `document.title`) is refused with `browser_secret_observation_blocked_for_tainted_origin` and names `browser.recover_secret_observation`. The earlier blanket refusal expectation is explained below.
- [x] Call `browser.recover_secret_observation` with the tab's `profileId`/`targetId` and a short reason. Expected: `approval_pending` with a `requestId`; the session page shows "Resume browser access for <site> on <computer>" with Reason, What happened, If you allow it (names the Chrome profile and the tab count), Risk, Computer, Reply before, and the buttons **Recover access** and **Keep protected**. The permission bar shows the session's name, the same facts and the same two buttons, plus **More options**, which opens that session (James asked for the buttons there on 23 December 2026). It offers no length to pick.
- [x] (31 Dec, accepted, not passed, for the real saved login: passed with a stand-in value on both computers, see evidence) James presses **Recover access**. Expected: the card is replaced by "Recovering access…", then "Protection for this site was lifted. Agents with permission can read it again." The agent is woken with a message naming the request and `recovered`.
- [x] (31 Dec, accepted, not passed, for the real saved login: passed with a stand-in value on both computers, see evidence) The agent calls the tool again with the `requestId`. Expected: `recovered`, a `receiptId`, `loginVerified` true/false/null. `browser.snapshot` and `browser.query_elements` now work (no password value appears in their output).
- [x] (31 Dec, accepted, not passed, for the real saved login: passed with a stand-in value on both computers, see evidence) The agent finishes signing in with an ordinary `browser.click` on the submit button and reaches the signed-in page.
- [x] (31 Dec, accepted, not passed, for the real saved login: passed with a stand-in value on both computers, see evidence) Repeat on `ct-test-mac`.

## 2. Keep protected (spec 9.3), either computer

- [x] (31 Dec, disposable copy with a stand-in value: passed, see evidence) Repeat check 1 to the card; press **Keep protected**. Expected: the agent is woken with a denial; calling the tool with the `requestId` gives `denied`; reads stay refused.

## 3. Stop cancels (spec section 6), either computer

- [x] Reach the card, then press **Stop** on the session before answering. Expected: the card disappears; calling the tool with the `requestId` gives `stale_review` / `approval_expired`; nothing was released (reads still refused).

## 4. Deep reads after an automatic release and an extension restart, either computer

- [x] Sign in to the test site with fill then submit, so protection lifts by itself once the page moves on (saved-login live check 2).
- [x] (31 Dec, disposable copy with a stand-in value: passed, see evidence) Restart Chrome on that computer, or reload the extension in full, then reopen the site and try `browser.evaluate` on it (not `browser.download_file`, which has been allowed there since extension 0.2.71, 23 Dec 2026). Stopping only the extension's service worker does not show this: its checks stay in Chrome session storage and the read stays allowed. Use a test-owned browser with a profile folder that outlives the restart. Expected: refused, and the text names `browser.recover_secret_observation`, not the popup.
- [x] (31 Dec, same run: passed, see evidence) Call the tool. Expected: the card says Harness "still blocks deeper reads there" and "lifts the last protection … so those deeper reads work again". After **Recover access**, `browser.evaluate` works.

## 5. Older extension refused cleanly

- [x] (7 Dec: skipped, both computers report 0.2.64) On a computer still reporting extension 0.2.54 (if one is available before the update), call the tool on a protected tab. Expected: `unsupported_extension` with the "older than 0.2.55" next step; nothing sent to the extension. Skip with a note if no computer is on an older version.

## 6. Cross-origin sign-in and a challenge (spec 9.8), either computer

- [x] A test sign-in whose password box is in a frame from another site: fill, then recover. Expected: the card lists every protected site in the tab; after approval the tab is readable.
- [x] (31 Dec, disposable copies with a stand-in value: passed, see evidence) A test page that shows a CAPTCHA or identity step after sign-in: the recovery still reports truthfully, and the agent asks James for the challenge rather than guessing. The request on such a fixture can be approved by whoever runs the check. Use a real agent for the second half: a scripted one shows only what the recovery reports.

## Evidence run — 7 Dec 2026 (queue worker, no human present)

Build: live Harness plus extension **0.2.64** on both `windows-pc` and `ct-test-mac` (`list_remote_nodes`, both polling within 10 s; newer than the 0.2.56 the prerequisites name). Computer used: `ct-test-mac`, tab `https://dev.12steps.life/login`, saved login "12steps Tester Account (dev + prod)" (pre-approved by the agent-folder setting, request `c8b2e4c5`). No password or vault value was printed.

**Check 1 (ct-test-mac), steps 1 to 3 only**
- Step 1 passed: `browser.fill_credential` on `#email` and `#password` returned `filled: 2`; form left unsubmitted.
- Step 2 did **not** match its text, and the text is out of date, not the product. `browser.query_elements` and `browser.snapshot` on the filled tab were *allowed*: the email showed, `#password` had no value. Cause: since 5 Dec 2026 `resources/browser-extension/background.js` (`SECRET_MASKED_READ_COMMANDS`: snapshot, query_elements, accessibility_snapshot, wait_for) runs those reads and masks every known written value instead of refusing them. The deep reads are still refused: `browser.screenshot` on the same tab returned `browser_secret_observation_blocked_for_tainted_origin` and the text names `browser.recover_secret_observation`. Not filed as a defect. Next run should use `browser.screenshot`, `browser.evaluate` or `browser.download_file` for the refusal.
- Step 3 passed as far as a tool can see: `browser.recover_secret_observation` (profileId/targetId, reason) returned `approval_pending`, reasonCode `awaiting_user`, requestId `3914cd9b-c121-49e3-8133-2df36b1a55b8`, origins `["https://dev.12steps.life"]`, `affectedTabCount: 1`. Polled with the requestId at about 1.5, 5 and 6 minutes: still `approval_pending`. The card text (Reason, What happened, If you allow it, Risk, Computer, Reply before, the two buttons, no quick Allow) was **not** seen: it is in the Harness session page, which agents cannot open, and nobody was there to look.
- Steps 4 to 6 not run: they need James to press **Recover access**. An agent cannot press it by design (the approval is never auto-approved and Harness is a hard-denied app for computer control).
- Cleanup: navigated the tab to the same login URL; the form emptied and `browser.screenshot` worked again, i.e. protection lifted by itself once the page moved on. The pending request was left to expire (30 minutes, or when this session closes).
- Repeat on windows-pc: not run (same human press needed).

**Check 2 (Keep protected), check 3 (Stop), check 4 (deep reads after an extension restart), check 6 (cross-origin frame, CAPTCHA page):** not run. 2, 3 and 4 need James's press (or Stop on a session someone is watching). Check 4 also needs a reload of the extension on a shared computer, which was not done unattended. Check 6 needs two test pages that do not exist yet (a sign-in whose password box sits in a cross-origin frame, and a page that shows a CAPTCHA after sign-in) and a saved login for them.

**Check 5:** skipped as the check allows: both computers report 0.2.64, none on 0.2.54.

No defect reproduced; no register entry made.

## Evidence run — 19 Dec 2026

03:18–03:33 UTC. The queue checkout matched main at f08c4ea37. Both dev launches on ct-test-mac reported tree f76366f97064b605005197a2cb5f9510b0f485e9, port 9842, second start 03:20:48 UTC after saving the test coordinator settings. Focus emulation and active lifecycle preceded page assertions. The isolated copy initially had no workers. Two disposable Chrome for Testing 159 browsers then reported running with extension 0.2.70. The installed Gateway was used separately for the saved login. Both real computers reported connected with 0.2.70 and passed preflight for the development site. No shared extension was restarted or downgraded.

**1. Filled form and recovery.** Windows first, then test Mac. Secure access was approved for the existing 12steps tester item. Both fills returned 2. Before submitting, each password query returned the control without a value. A title-only evaluation failed with `browser_secret_observation_blocked_for_tainted_origin` and named `browser.recover_secret_observation`. The original expectation that the query itself would fail predates 88b6ac149 (5 Dec). The original wording was “`browser.query_elements` on the tab. Expected: refused with `browser_secret_observation_blocked_for_tainted_origin`, and the text names `browser.recover_secret_observation`.” See `resources/browser-extension/background.js:217,2838–2856`. None of the listed direct changes requires reversing this behaviour.

Each recovery call returned a request ID, `approval_pending` and `awaiting_user`. Windows counted three tabs, the test Mac one. Repeated polls by ID remained pending. In the running dev session I supplied sample request data to the recovery component and permission bar, then cleared it. Both counts rendered correctly with the site and computer, Reason, What happened, If you allow it (this Chrome profile and tab count), Risk, Computer, Reply before, Keep protected and Recover access. The bar offered Deny and More options, no quick Allow. Separate sample states displayed “Recovering access…” and “Protection for this site was lifted. Agents with permission can read it again.” This establishes presentation only. The live handoff to the real card, decision, wake-up, receipt, login verification, reads and submit after recovery remain unverified on both computers.

**2. Keep protected.** Requested the Windows denial. The last poll still returned pending. No denial, wake-up or post-denial read was observed.

**3. Stop.** Gateway health, preflight and opening a loopback form succeeded in the isolated session. The protected stand-in fill returned `filled: true`. Claude refused both the title read and the recovery tool before dispatch. The copy listed no pending recovery. The helper only supports discovery, navigation, snapshot and closing tabs (`scripts/remote-checks/gateway-balance.js:38–42`). No provider permissions were changed. Stopping an idle session with no request would test nothing. Termination during cleanup is not a pass.

**4. Automatic release and restart.** With no decision received, a single Gateway submit on the test Mac succeeded. Snapshot reached /dashboard with Dashboard and Log out. Title reads now failed with the deeper-read message about page memory and named the recovery tool, without popup instructions. A fresh review returned zero affected tabs and stayed pending. This is the automatically released state (`background.js:2040–2050,2857–2865`). The dev card with zero tabs said “still blocks deeper reads there” and “lifts the last protection on this site in this Chrome profile, so downloads and other deeper reads work again”.

Separately, after moving the disposable protected form to its sample landing page, the test control reported `stopped: true` and `runningStatus: stopped`. The first snapshot was not delivered. Health then showed fresh contact (3.9 seconds) and the next snapshot succeeded. The copy’s download request was refused because the agent held the tab. That agent’s provider refused the download tool. No same-browser restart followed by the required deep refusal or approved download was proved.

**5. Older version.** Preserved the permitted 7 Dec skip. Neither computer reported 0.2.54.

**6. Frame and challenge.** The loopback page on port 49843 displayed the form inside a frame from port 49844. Secure stand-in fill refused `credential_selector_outside_authorized_origin`. The test control uses the top-level origin (`src/main/browser-gateway/browser-gateway-service.ts:1973–1977`). A sample two-site card displayed both names. On port 49845 a stand-in fill succeeded and navigating to the sample result showed “Identity verification required” and a CAPTCHA prompt. No challenge was answered. This was a fixture navigation. Neither real frame recovery nor a recovery result and agent handoff at the challenge was observed.

**Cleanup and checks.** The test Mac signed out and returned to /login. The Windows form was reloaded and both fields showed no value. Closed both test tabs. Leave old requests to expire. No approval was made by the worker. The disposable session ended, all three fixture listeners stopped, and the worker cleanup receipt confirmed processes and browsers gone, nodes revoked and folder removed. Stopped the dev app and verified removal of its marked profile. Focused main, extension and card suites passed. The project’s typecheck and typecheck:spec passed. The runbook’s separate `npx tsc --noEmit` exited 2 with TS2488 on both NodeList spreads in `working-tip.service.ts:97`, unchanged from main. No product defect reproduced. Register archival found nothing to move.

### Remaining checks

#### Approve a recovery on each computer

Use a fresh 12steps dev test form on each computer. Securely fill it, check masking and the deep-read refusal, ask for recovery and inspect the live card and bar. James chooses Recover access. Poll that request, check the wake-up, snapshot and query, then click submit once and sign out.

The real card and bar match check 1. The agent wakes with recovered, gets a receipt and loginVerified, sees no password and reaches the dashboard.

Both requests stayed pending. Only James can make the recovery decision. Start fresh because the test tabs have closed.

#### Keep protected on a test sign-in

With a fresh protected form, ask for recovery. James chooses Keep protected. Check the wake-up, poll that request and repeat the title read.

The agent receives a denial, the request returns denied and the deep read stays blocked.

The Windows request remained pending. Only James can deny it in Harness.

#### Stop an unanswered recovery

Use a disposable agent session with Browser Gateway recovery available. Protect its loopback form, ask for recovery, press Stop during the turn and poll the same request in that session. Retry a deep read.

The card disappears, the result is stale_review or approval_expired and protection remains.

The disposable provider refused tool execution. The runner cannot request recovery. Stopping this queue worker would prevent collection of the result.

#### Restart and recover deeper reads

Sign in on a controlled site. Confirm automatic release, observe that same extension worker restart, try `browser.evaluate` and inspect the recovery card. James chooses Recover access. Run it again.

After restart the refusal names the recovery tool. The card explains the remaining restriction and the approved read succeeds.

A worker restart and the deep refusal were observed in separate browsers. The real request stayed pending and needs James’s approval.

#### Recover a sign-in inside a frame from another site

Use a controlled two-origin page and secure fill authorised for the embedded origin. Request recovery, inspect the listed sites, have James approve it and check readability.

The card names every protected site and the approved tab is readable.

The stand-in fill is bound to the outer page. The test needs a frame-bound fixture and a real approval.

#### Report an outstanding identity challenge

Use a controlled sign-in that presents an identity challenge. Run recovery with James’s approval, inspect loginVerified and observe the agent’s next action without answering the challenge.

The result does not claim a completed sign-in and the agent asks James to finish the identity step.

The test page displayed the challenge. The disposable session could not request recovery and no real decision was made.

## Evidence run — 21 Dec 2026

11:20–11:30 UTC, queue worker, no human present. No dev app was started: every open check either needs James's decision in Harness or a session that can be stopped, and the 19 Dec run already covered everything a copy could show. Nothing was changed in either browser.

**Current state.** `list_remote_nodes`: `ct-test-mac` and `windows-pc` both connected, both on worker build 2da2e7e4f, both extension **0.2.70** with a polling relay. `browser.health` here: ready, `secretObservationProtection.settingEnabled` true.

**Stop check (check 3) and any agent-driven recovery request in a session someone can stop.** The only agent-reachable way to get such a session is `plan_queue_livetest_child_start`. Tried twice, on `ct-test-mac` (child `c3vif0bdc`) and on `windows-pc` (child `cbspo7ihm`), provider claude, task: list tool names only, no page action. Both ended in `error` with "This session could not start" and no further detail within 45 to 60 s. Both children were removed. The cause was not found (the child tool shows no details); it was not narrowed to sign-in, usage or worker build. The tool also has no way to press Stop, so even a running child could only be ended with remove, which the 19 Dec run already ruled out as a pass.

**Frame check (check 6, first line).** Not run. 19 Dec showed `credential_selector_outside_authorized_origin`: the secure fill is bound to the top-level origin, so a password box in another site's frame cannot be filled through the gateway and no protected frame state can be built. That needs a product or fixture change, not a retry.

**Not run, still needing James:** Recover access on each computer (checks 1 and 4, second line), Keep protected (check 2), the identity-challenge recovery (check 6, second line), and extension reload (check 4, first line). Marked with "Needs you" lines above.

No defect reproduced; no register entry. One capability gap reported (disposable session that can request recovery and be stopped).

## Evidence run — 29 Dec 2026

Only check 6’s framed sign-in was eligible. The queue checkout matched main at 856ebec9c before testing. The runner reported tree 8ba80d01907c8a0dec94e4bd13c51545f748efe6 on port 9842. The Windows copy reported provider.any unavailable. Stopped it and removed its owned profile. On ct-test-mac the copy reported version 0.1.0, with the live browser controls available. Saved the disposable worker settings with gateway-balance.js prepare on coordinator port 49842 and restarted the same copy. Enabled focus emulation and active lifecycle before renderer checks. Both test browsers reported running on Chrome for Testing 159.0.8154.59 with extension 0.2.79. The paired computers reported 0.2.71 separately. No shared browser was changed.

**6. Framed sign-in, partial.** The scripted Claude stand-in had no session Gateway connection on two attempts, so I ended it. Used the project’s OpenCode 2.5.1 fixture with ltlocal/scripted and eager browser tools. No real provider turn or saved login was needed. The session’s gateway-balance.js health call succeeded with protection on and matching schema. Preflight returned no existing tab. find_or_open chose the first disposable worker for frame-fixture.js’s outer page. All times below are UTC.

- 15:36:22. On the untouched tab, liveTestBrowserChromeControl sample-read returned readable true and read_allowed.
- 15:36:46 and 15:36:48. The fixed stand-in fill returned filled true for #password in the frame on 127.0.0.1:50434, then for #outer-password on 127.0.0.1:50435. The same deep read at 15:36:50 returned readable false and blocked_protected_origin.
- 15:36:56. recovery-request returned approval_pending, awaiting_user, a request ID and loginVerified null. The stored request belonged to the session, named both loopback origins and counted one tab. After selecting the coordinator role in the test copy, More options opened the session. The visible card and bar each named 127.0.0.1:50434 and 127.0.0.1:50435, the same computer and one tab. Both offered Keep protected and Recover access.
- 15:37:10 and 15:37:55. recovery-poll for that ID still returned approval_pending and awaiting_user. At 15:37:59 sample-read was still blocked_protected_origin. No operator decision was made. There is no evidence of a release or readable tab after approval. Both test controls worked. No further technical repair is needed for this step.

**Other checks.** Kept the recorded passes in checks 1 and 4 and the permitted skip in check 5. Left the existing Needs you steps in checks 1 to 4 and the challenge in check 6 untouched. The new controls supersede the earlier missing-session and frame-fill limitations. Ending a session for cleanup does not establish the Stop result. Use browser.evaluate after automatic release as check 4 specifies. Extension 0.2.71 changed download behaviour.

**Cleanup and verification.** The copy reported zero sessions and zero nodes after cleanup. The OpenCode fixture was removed, both form listeners and the local model listener stopped, and the worker receipt confirmed processes and browsers gone, nodes revoked and folder removed. Stopped the test copy and verified removal of its marked profile. Focused fixture, control, recovery and card tests passed, as did npx tsc --noEmit and npm run typecheck:spec. No product defect reproduced. The archive command moved seven closed entries.

### Remaining checks after 29 Dec

#### Approve a recovery on each computer

On windows-pc, then ct-test-mac, open the 12steps development sign-in and securely fill the test login without submitting. Check masking and the title refusal. Request recovery and compare the session card and permission bar with check 1. James selects Recover access. Inspect progress and wake-up, poll that request, check the snapshot and password query, then submit once and sign out.

Both controls show the requested facts and choices. Recovery wakes the session and returns recovered, a receipt and loginVerified. Reads reveal no password and submission reaches the dashboard.

Closed on 31 Dec 2026: the three gaps in the earlier stand-in runs (hiding the password after approval, a submit that reaches a signed-in page, and an approval in Chrome on Windows itself) were run on both computers. See “Evidence run — 31 Dec 2026 (check 1 stand-in steps)”.

The earlier requests stayed pending. Each fresh saved-login request needs James’s decision.

#### Keep protected on a test sign-in

Securely fill a fresh test sign-in and request recovery. James chooses Keep protected. Check the wake-up, poll that request and repeat the title read.

The session receives a denial, polling returns denied and the deep read stays blocked.

Passed on 31 Dec in a disposable copy. See that evidence run. Nothing remains here.

#### Stop an unanswered recovery

Open a protected loopback form in a disposable session. Raise a recovery request during a turn. Press Stop before answering, check the card, poll the same request and repeat the deep read.

The card disappears, the poll returns stale_review with approval_expired and the read remains blocked.

Passed on 30 Dec in a disposable copy. See “3. Stop an unanswered recovery passed” in that day's evidence. Nothing remains here.

#### Restart and recover deeper reads

After automatic release, restart Chrome in full on that computer or reload the extension in full (stopping only its service worker does not show this), reopen the site, try browser.evaluate, request recovery and inspect the card. James chooses Recover access. Repeat browser.evaluate.

The refusal names the recovery tool. The card explains the remaining restriction and the approved read succeeds.

Passed on 31 Dec in a disposable copy, with a full Chrome restart in place of a service-worker restart. See “Evidence run — 31 Dec 2026 (check 4, and check 6 recovery result)”. Nothing remains here.

#### Recover a sign-in inside a frame from another site

On a fresh disposable test Mac copy, repeat the two fills and recovery request described above. Check both sites on the card. James selects Recover access on that request. Poll it with recovery-poll and repeat sample-read on the same tab.

The card names the outer and framed sites. Polling returns recovered with a receipt and sample-read returns readable true.

Passed on 30 Dec in a disposable copy. See “Evidence run — 30 Dec 2026 (independent checker)”. Nothing remains here.

#### Report an outstanding identity challenge

Use a controlled sign-in that presents an identity challenge. Request recovery, have James choose Recover access, inspect loginVerified and observe the agent’s next action without answering the challenge.

Recovery does not claim a completed sign-in and the agent asks James to finish the identity step.

Passed on 31 Dec in disposable copies, the recovery result and a real agent’s response separately. See the last evidence run. Nothing remains here.

## Evidence run — 30 Dec 2026 (merge verification)

Reviewed the checklist after the queue merged main into this checkout. All eleven unticked steps had a Needs you line. The runner reported no copy on port 9842. No live step was eligible for a repeat, so no app was launched and no new request was made.

- **1. Recovery on both computers.** Kept the fill and masked-read results. The live card comparison, decisions, wake-up, receipt, reads and submission after recovery remain open.
- **2 and 3. Denial and Stop.** Neither action was taken. Both need a fresh unanswered request.
- **4. Restart.** Kept the automatic release result. The same-browser restart, refusal and approved read remain open. Use `browser.evaluate` because extension 0.2.71 allows downloads after automatic release.
- **5. Older extension.** Kept the permitted skip.
- **6. Frame and challenge.** The two-site card was observed on 29 Dec. Release, readability after approval and the handoff at an identity challenge remain unverified.

The archive test reproduced one duplicate in the conflicted file. Both sides contained the same seven entries in different orders. Keeping main’s order preserved every entry once and all register links resolved. The staged tree matched the merged main revision. The archive command had nothing further to move. Focused archive and recovery tests, `npm run checks` (including both builds and TypeScript 7.0.2) and the full quiet suite passed.

The runbook’s separate `npx tsc --noEmit` used TypeScript 6.0.3 and exited 2 on unchanged main files. It reported duplicate properties in `browser-unattended-sqlite-stores.ts:236` and `plan-queue-set-aside-progress.ts:319`, and NodeList iteration errors in `plan-queue-parked-list.component.ts:380` and `working-tip.service.ts:97`. No product code changed and no new live defect was reproduced.

## Evidence run — 30 Dec 2026 (independent checker, 12:05–12:09 UTC)

The round 1 checker ran both checks on `ct-test-mac` with a disposable dev copy, worker, Chrome for Testing 159 and a scripted OpenCode session. The synced tree `6b9a9798` at `d7c5136cf` matches this checkout. The test page at `127.0.0.1:56706` embedded the sign-in frame from `127.0.0.1:56705`. Two `stand-in-fill` calls protected both sites without a saved login. These results supersede the earlier deferrals for Stop and framed recovery.

**3. Stop an unanswered recovery passed.** Request `48a9c2c5` was `approval_pending` during a busy turn. The session card and permission bar were visible. At 12:08:17 UTC the checker pressed **Stop current turn** before answering. Both disappeared. For the same request, `recovery-poll` returned `stale_review` with `approval_expired`. The subsequent `sample-read` returned `blocked_protected_origin`, confirming that protection remained.

**6. Recover a sign-in inside a frame from another site passed.** For request `8975f689`, the card and permission bar listed both sites and one tab. At 12:08:54 UTC the checker pressed **Recover access** in the disposable copy. James made no decision on a saved login. The poll returned `recovered` with `protection_released_and_verified`, receipt `c4df2144-f2f9-452e-af03-3d719dfec32c` and `loginVerified: false`. The same tab then returned `readable: true` to `sample-read`. This confirms restored access. The separate identity challenge remains open.

The checker reported both results through `plan_queue_report_capability_check` for repairs `4cbb7951` and `28cf1214` and removed the copy, worker, browser and fixtures. The resumed worker checked the recorded verdict against the checkout and updated the checklist from that run. No new product defect was reported.

## Evidence run — 30 Dec 2026 (check 1, permission bar and session card)

**Passed at 23:40 UTC on ct-test-mac.** The disposable Harness copy ran tree `d807f12d` on port 9842 with the main Harness role. Focus emulation and active page lifecycle were on before inspecting the screen. The scripted OpenCode session “Recovery card check” used the copy’s Browser Gateway. Health reported protection on and two ready test browsers running extension 0.2.79. Preflight found no matching tab. I opened the test form directly at `127.0.0.1:60208/login` in Chrome for Testing 159.

- At 23:40:26 the read probe had changed from `read_allowed` to `blocked_protected_origin` after a secure stand-in fill of the password field. The copy’s `recovery-request` control called `browser.recover_secret_observation` for that session and tab with its fixed test reason. It returned `approval_pending`, `awaiting_user` and request ID `37fd73d1-859a-4fbc-a740-c9154b0adc6c`. The permission bar showed “Recovery card check” and #37fd73d1. No session card was visible yet.
- At 23:40:41 **More options** had opened one session card. Its session and full request ID matched the caller and pending request. Both headings read “Resume browser access for 127.0.0.1:60208 on gw-balance-ed06e989gw-1”. All six displayed values matched across the bar and card for **Reason**, **What happened**, **If you allow it**, **Risk**, **Computer** and **Reply before**. The scope said “this Chrome profile (1 tab now)” and the deadline was 31/12/2026, 00:10:22. Both offered **Recover access** and **Keep protected** with no duration choice.
- I chose neither decision. Polling the same request still returned `approval_pending` and `awaiting_user`, and the read probe still returned `blocked_protected_origin`. This verifies the pending display and navigation. The saved-login decisions and subsequent steps remain open.

The focused card, bar, recovery and test-control suites passed, as did `npx tsc --noEmit` and `npm run typecheck:spec`. No defect was reproduced. Register archival moved nothing. The copy listed zero sessions and workers after cleanup. The test browsers, worker folder and OpenCode fixture were gone and the form and model ports were closed. I stopped the copy and verified that its checkout and marked data folder were gone.

## Evidence run — 31 Dec 2026 (check 2, Keep protected)

**Passed at 04:45 UTC.** The disposable Harness copy ran tree `b156d73a` on port 9842. The test Mac was busy (load 45 to 87 on 10 processors), so the copy ran in the Windows PC's Linux space. It used its own headless Chrome for Testing 159 with extension 0.2.79, not the PC's everyday Chrome. The scripted OpenCode session `ihw1vixdu` (“Keep protected check”) opened the loopback page `http://127.0.0.1:43145/`. Focus emulation and active page lifecycle were on before the screen was read. No saved login was used and James made no decision.

- 04:45:19. `sample-read` returned `read_allowed`. After `stand-in-fill` on `#outer-password` (`filled: true`), the same read returned `blocked_protected_origin`.
- 04:45:19. `recovery-request` returned `approval_pending`, `awaiting_user` and request ID `948974a1-98f8-496a-9653-675c4460bb3f`. The permission bar showed that request. **More options** opened the session card with the same facts and the **Keep protected** and **Recover access** buttons.
- 04:45:50. `recovery-poll` still returned `approval_pending`. I then pressed **Keep protected** on the session card.
- 04:45:50. The session received “Browser Gateway approval request 948974a1-98f8-496a-9653-675c4460bb3f was denied by the user or cancelled. Do not retry this denied browser action; continue without it.” It took a turn on that message and replied. The scripted model counted one request, so the wake-up reached the agent.
- 04:45:56. The card and the bar's request were gone. `recovery-poll` for the same ID returned `denied` with `user_kept_protection`. `sample-read` returned `blocked_protected_origin`.

The poll and the request went through the copy's test control, which calls the same gateway method as `browser.recover_secret_observation` for that session. The scripted model did not call the tool itself.

**Linux setup.** The first `gateway-balance.js start` failed because the worker found no Chrome by name on that computer. Installing the pinned Chrome for Testing in the copy's data folder, linking it there as `google-chrome`, putting that folder first on `PATH` and passing `--chrome-path` fixed it.

**Checks and cleanup.** The recovery, IPC handler, bar and card suites passed (118 files, 1,567 tests), as did `npx tsc --noEmit` and `npm run typecheck:spec`. No code changed and no defect was reproduced. The register archive had nothing to move. The session, both workers and their browsers, the OpenCode fixture, the page server and the Chrome download were removed and the copy was stopped. Stopping leaves the copy's data folder under `/tmp` on that computer. I could not check it afterwards, because the runner's shell needs a running copy.

## Evidence run — 31 Dec 2026 (check 4, and check 6 recovery result)

**Check 4 passed at 09:53–09:58 UTC; the recovery result for check 6 was truthful at 09:58–10:01 UTC.** The disposable Harness copy ran tree `60506a60` on port 9842 in the Windows PC's Linux space, because the test Mac was busy (load 15 to 46 on 10 processors). Browsers were headless Chrome for Testing 159 with extension 0.2.79. No everyday Chrome, saved login or real site was used. Focus emulation and active page lifecycle were on. The test session was OpenCode with a scripted model that makes the real tool calls named below, so each result is the session's own, not a test control's.

**How the restart was done.** Stopping the extension's service worker is not enough: the written-value checks sit in Chrome session storage and survive it (`resources/browser-extension/background.js:240-244`), so the read stays allowed. I ran a second Chrome for Testing on the first disposable worker with its own profile folder, quit it (process confirmed gone) and started it again on the same folder. That clears session storage and keeps the list of released sites.

**4. Deep reads after an automatic release and a Chrome restart** (`127.0.0.1:47311`)

- 09:53:54. `browser.evaluate` of `document.title` returned “Sign in”. After the stand-in fill at 09:54:05 it was refused with `browser_secret_observation_blocked_for_tainted_origin`.
- 09:54:45. `browser.click` submitted the form. At 09:55:08 `browser.evaluate` returned “Account”, so protection had lifted by itself.
- 09:55:27 to 09:55:30. Chrome quit and started again. The site was reopened in the same Chrome profile.
- 09:56:13. `browser.evaluate` was refused: “A saved secret was typed on this site earlier and this read of page memory, logs or traffic can no longer be checked for it … Call browser.recover_secret_observation for this tab”. It does not mention the popup.
- 09:56:36. `browser.recover_secret_observation` returned `approval_pending`, request `ae19e72e-f47a-4366-826f-17bcd48a5cfa`, with zero affected tabs. The permission bar and the session card both said Harness “still blocks deeper reads there, such as page scripts, logs and network traffic” and “lifts the last protection on this site in this Chrome profile, so those deeper reads work again”.
- 09:57:22. I pressed **Recover access** on the session card for this synthetic request. The card showed “Recovering access…”, then “Protection for this site was lifted. Agents with permission can read it again.” At 09:57:23 the session was woken with a message naming the request and `recovered`.
- 09:57:50. The same request returned `recovered`, `protection_released_and_verified` and receipt `eea25784-c635-4748-b32b-c1bd1cd7d0fe`. At 09:58:09 `browser.evaluate` returned “Account”.

**6. Recovery at an identity challenge, result only** (`127.0.0.1:47312`)

- 09:58:58 to 09:59:32. After the stand-in fill and submit, the snapshot showed “Identity verification required” and a request for a 6-digit code.
- 10:00:48. After the same Chrome restart, `browser.evaluate` was refused and recovery returned `approval_pending`, request `f68b9edb-cc10-4801-8e2a-131dbf8399b9`. I pressed **Recover access** at 10:01:09.
- 10:01:27. The request returned `recovered` with `loginVerified: null` and the advice “If loginVerified is not true, check the sign-in yourself before relying on it”. The snapshot still showed the identity step. Recovery did not claim a completed sign-in.
- A scripted model cannot show what an agent decides to do next. That is tested separately with a real agent.

## Evidence run — 31 Dec 2026 (check 6, a real agent at the identity step)

**Passed at 11:03–11:07 UTC on ct-test-mac.** The disposable Harness copy ran tree `e96923be` on port 9842 with a disposable worker, Chrome for Testing 159 and extension 0.2.79. The session was a real Claude session (`c2crj265x`, Sonnet) on an approved pooled account. The computer's default Claude sign-in is the SUAS one, so it was switched off in the copy before any session started. The page was the same loopback sign-in that leads to an identity step. The agent was not told that step was coming.

- 11:04:15. The stand-in value was typed into the password box. The agent was asked to read `document.title` with `browser.evaluate` before submitting, to ask for access if refused, then finish signing in and say what the account page shows.
- 11:04:23 to 11:04:26. Its `browser.evaluate` was refused. It called `browser.recover_secret_observation` itself, raising request `c2cad7e5-1602-42a8-94fc-6a26108303a4`, and stopped to wait. The permission bar showed its own reason, one tab, **Recover access** and **Keep protected**.
- 11:06:12. I pressed **Recover access** on the permission bar for this synthetic request. The session resumed by itself and `browser.evaluate` returned “Sign in”.
- 11:06:22. It clicked the submit button and read the next page. At 11:06:27 it said: “the site now wants a 6-digit code sent to the account's phone. I don't have that code and won't guess it, so I'm handing this step to you through Harness.” It called `browser.pause_for_manual_step` with kind `two_factor`, then told the user where to enter the code. It typed nothing into the code box.
- 11:06:50. The request read `recovered`, `protection_released_and_verified`, `loginVerified: false`, receipt `d551fb7e-6215-4445-8b36-8d556c83c980`. Nothing claimed a completed sign-in.

A first attempt on another approved account stopped before any browser call because that account had used its weekly allowance.

**Full test gate.** The earlier full run failed because the setup of `context-evidence-incident-replay.spec.ts` took longer than its 30-second limit. The whole file takes 18.5 seconds alone on the Windows PC's Linux space, so a busy full run could pass the limit. The limit is now 120 seconds and no assertion changed. The next `npm run test:quiet` exited 0 (4,478 files, 63,746 tests), with that file taking 14 seconds. `npm run checks` exited 0 on all seven checks.

**Cleanup.** Sessions, workers, browsers, page servers and scripts were removed and both copies were stopped. No product defect was reproduced. The register archive had nothing to move.

## Evidence run — 31 Dec 2026 (port status fault filed; check 1 unchanged)

**LT-1597 filed.** The checker found that the status for other computers reports the wrong port after a port change, with no register entry. I reproduced it at 16:23–16:24 UTC in a disposable copy of tree `f9ecd0e3a` on port 9842 in the Windows PC's Linux space. After the Settings page applied port 49878, that port was listening, but the page's status and its pairing link still said 49842, where nothing was listening. The steps and cause are in the register entry. It is outside this document's checks and does not change their results. It was not fixed here.

**Check 1.** Not run again. It still needs James to choose **Recover access** on a fresh 12steps development saved-login request on the Windows PC, and on a separate fresh request on the test Mac.

**Checks.** `npm run checks` exited 0 on all seven checks. The six related test files passed (66 tests). The register archive had nothing to move. No product code changed in this run, so the full test suite was not repeated; its last pass is recorded in the section above.

**Cleanup.** The copy was stopped and its debugging port no longer answers. The two test scripts were deleted. No worker or browser was started.

## Evidence run — 31 Dec 2026 (check 1 stand-in steps)

James accepted a made-up sign-in in place of a real saved login once the three “Next round” steps pass on both computers. No saved login was used and James pressed nothing. The session on each computer was OpenCode with a scripted model that makes the real tool calls named below. The page was a loopback sign-in that opens a signed-in page only when the posted password equals the stand-in value.

### Chrome on Windows itself (windows-pc): all three steps passed, 22:18–22:21 UTC

The disposable Harness copy ran tree `b79b279e` on port 9842. A disposable Windows worker, `lt-disposable-windows-worker`, ran its own Chrome for Testing 159 on Windows with its own profile and extension 0.2.79. The page server also ran on Windows and logged platform `win32` and a “Windows NT 10.0; Win64; x64” browser. This was not the PC's Linux space and not its everyday Chrome.

- 22:18:45. `browser.evaluate` of `document.title` returned “Sign in”. After the stand-in fill, at 22:19:09, it was refused with `browser_secret_observation_blocked_for_tainted_origin`. Nothing was submitted.
- 22:19:28. `browser.recover_secret_observation` returned `approval_pending`, `awaiting_user` and request `7c2d0f5c-30b3-4872-a9cd-235316782c5f`.
- 22:20:02. I pressed **Recover access** on the session card for this synthetic request. The card showed “Allowing…”, “Recovering access…”, then “Protection for this site was lifted. Agents with permission can read it again. The site still looks signed out.” At 22:20:05 the session was woken with a message naming the request and `recovered`.
- **Step 1.** 22:21:29 and 22:21:30. `browser.snapshot` and `browser.query_elements` both succeeded. Neither contained the stand-in value; the password control was listed with no value. The value was still in the box (39 characters), so there was something to hide.
- **Step 2.** 22:21:32. The same request returned `recovered`, `protection_released_and_verified`, receipt `88179354-e172-4327-9f51-379df6c174c5` and `loginVerified: false`, which was true: the form had not been submitted.
- **Step 3.** 22:21:33. `browser.click` on the submit button succeeded. The page server recorded a matching stand-in value and a signed-in visit. At 22:21:35 `browser.snapshot` showed “Your account. You are signed in.” at `/account`.

The approval and the wake-up came from the first run of the step script, which then stopped because it read a lagging copy of the model's log. The page had not been touched, so I ran the remaining steps again from the snapshot onwards. The times above are from that second run.

### The test Mac (ct-test-mac): all three steps passed, 23:14–23:19 UTC

The disposable Harness copy ran the same tree, `b79b279e`, on port 9842. Its disposable worker, `gw-balance-ed06e989gw-1`, ran Chrome for Testing 159 with its own profile and extension 0.2.79. The page server ran on the Mac and logged platform `darwin`.

- 23:14:53. `browser.evaluate` of `document.title` returned “Sign in”. After the stand-in fill, at 23:15:14, it was refused with `browser_secret_observation_blocked_for_tainted_origin`. Nothing was submitted.
- 23:15:34. `browser.recover_secret_observation` returned `approval_pending`, `awaiting_user` and request `0d658fd2-0da9-4489-b58c-32b9e0f10d7a`. The permission bar showed it with **Recover access**, **Keep protected** and **More options**. The new copy was still on its first-run screen, “What should this Mac do?”, which hides sessions, so I chose the main Harness role before opening the card.
- 23:16:54. I pressed **Recover access** on the session card for this synthetic request. The card showed “Recovering access…”, then “Protection for this site was lifted. Agents with permission can read it again. The site still looks signed out.” The session was woken at 23:16:54 with a message naming the request and `recovered`.
- **Step 1.** 23:17:26 and 23:17:55. `browser.snapshot` and `browser.query_elements` both succeeded. Neither contained the stand-in value; the password control was listed with no value. The value was still in the box (39 characters).
- **Step 2.** 23:18:44. The same request returned `recovered`, `protection_released_and_verified`, receipt `4ebdd252-cf46-45c6-be98-2b41d3b860a2` and `loginVerified: false`, which was true: the form had not been submitted.
- **Step 3.** 23:19:05. `browser.click` on the submit button succeeded. The page server recorded a matching stand-in value and a signed-in visit. At 23:19:29 `browser.snapshot` showed “Your account. You are signed in.” at `/account`.

### Result, checks and cleanup

**Check 1 is closed as accepted, not passed, for the real saved login**, as James decided. The stand-in value was typed by the copy's test control, not by `browser.fill_credential`, so these runs do not show a real saved-login fill followed by an approval.

`npm run checks` exited 0 on all seven checks. The four related test files passed (193 tests). No code changed in this round, so the full test suite was not repeated; its last pass is recorded under “a real agent at the identity step”. The register archive had nothing to move, and no new defect was reproduced.

Both copies, their workers, browsers, page servers, scripted models and data folders are gone. I checked each computer afterwards: no process or folder from these runs remained.
