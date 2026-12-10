# Closed sign-in tab approval: live check

Status: all four steps now pass live. Steps 1 and 3 and the closed-tab half of step 2 passed on 13 November 2026 against the installed Harness. On 10 December 2026 the two open items (step 2's owner-facing expiry notice and approvals-panel refresh, and step 4's channel outage) were run in a disposable dev app on the test Mac with a test-owned shared tab on a disposable worker, and both passed. See the 10 December evidence run at the end.
Plan: [Repair plan](2026-10-26-closed-login-approval_plan_completed.md).

Prerequisites: a rebuilt and restarted Harness containing the repair, a disposable
session and saved test login, and Windows worker browser/channel preflight. Use
the saved-login approval flow; do not put credentials in messages or logs. Do not
quit the current Harness while it hosts active work without James's approval.
The shared-tab saved-login setting (`browserAllowSharedTabCredentialFill`) must
be enabled, with the secure extension connected and the test vault unlocked.

Routing: browser work uses `windows-pc` through Browser Gateway. Harness UI actions
require James because Harness is a denied Computer Use target. Never fall back to
a Mac browser without task-specific permission.

Remediation flow: read [the campaign runbook](livetest-campaign-runbook.md).
Record any reproduced defect in [the remediation register](livetest-remediation-register.md)
and add its matching implementation-status section to
`2026-07-19-livetest-failure-remediation_plan.md`. Keep per-check evidence here.
Rename this file `_livetest_completed.md` only when all checks pass.

Why deferred: this repair changes main-process code and needs a rebuilt/restarted
Harness. Restarting the current app would interrupt active sessions, and Harness
cannot be operated through Computer Use. This check requires its updated UI and
a real provider session. The agent-runnable runtime, persistence, notification,
retry, connection-failure and secure-fill checks run in the automated suite.

## Steps and expected results

1. In a disposable session, request saved-login access for a test sign-in page on
   `windows-pc`. Leave the request pending; confirm no saved-login permission exists.
2. Close that sign-in tab in the Windows browser, then click Approve in Harness.
   Expect no permission or browser fill, a plain-language closed-tab explanation
   if the error is still visible, and removal of the old request from pending
   approvals on the next refresh. The requesting session receives an expiry
   notice asking it to request access again.
3. Have that session find/open a fresh sign-in tab and request access again.
   Expect a new pending request that requires a new explicit decision. Approve
   it and confirm the permitted secure sign-in flow can proceed on the test site.
4. Repeat with a temporary browser-channel outage instead of closing the tab.
   Expect the request to remain pending and retryable once the channel recovers.

Evidence: see `## Evidence run — 13 November 2026` below. The original reported request and real vault were not changed
by this repair session.

## Evidence run — 13 November 2026

Run by a Plan Queue livetest worker against the **installed Harness** (not an isolated dev app): its `app.asar`
(modified 13 Nov 17:25) contains the repair (`dist/main/browser-gateway/browser-credential-access-runtime.js`
throws `CredentialVaultError('The sign-in tab has closed', 'target_closed')`). The Windows PC (`windows-pc`) is paired to
that app, so a dev app could not exercise the real worker channel. Browser work ran through Browser Gateway on
`windows-pc` only; nothing was opened on the Mac. James clicked Approve in Harness himself (readiness answer: "Yes, run it
and I will click Approve when the request appears"). Instance `cuo3j98sd`; test login "12steps Tester Account (dev + prod)",
site `https://dev.12steps.life/login`. No secret was read or printed.

Fixture note: `browser.request_credential_access` for plain `login` on the 12steps tester, MyShell dev test manager
(both returned `approved` / `existing_permission` straight away, because standing "remember" authorizations already existed)
could not be left pending, and PayPal sandbox was refused (`origin_mismatch`). Existing authorizations were left untouched.
A request with purposes `["login","email_code"]` and sender domain `12steps.life` is not covered by them, so it stayed pending.

| Step | Result | Evidence |
| --- | --- | --- |
| 1. Pending request, no permission | PASS | Request `4da94c03-cab0-4faa-ac4d-5b78208da430` on a fresh `windows-pc` tab: `status: pending`, reason `awaiting_approval` then `pending`. `browser.list_grants` shows no grant for `dev.12steps.life` or instance `cuo3j98sd`. |
| 2. Close tab, then Approve | PARTIAL: closed-tab handling verified; expiry notice and panel refresh NOT observed (open) | Tab closed via `browser.close_tab` (audit `d4f70515`). James clicked Approve. Audit `d4a63be4` (1794595889121): `decision: denied`, `reason: target_closed`; the request then reads `status: expired`, `operationError: target_closed`, with `decidedAt` equal to that time. No grant created (list_grants, as above); no fill attempted. Log `app.log` at 1794595889123, subsystem `BrowserGatewayHandlers`: "Browser gateway resume nudge suppressed pending instance readiness" for `cuo3j98sd`, `decision: expired`. So the expiry notice was sent to the owner via the existing resume path; it was held only because this worker session was mid-turn (`SessionAdmissionService: Automated write suppressed … not-ready`). Its delivery text and the approvals-panel refresh were **not observed** (Harness UI cannot be driven by an agent), so those two expectations of step 2 stay open. Re-checked 13 Nov (second round): `app.log` holds no later delivery line for this nudge, so there is no further evidence to add. Remaining human action: in the installed Harness, with a session that is idle (not mid-turn) when the request expires, read the expiry notice the session receives and watch the pending-approvals panel drop the old request on its next refresh; only James can see the Harness UI. |
| 3. Fresh tab, request again | PASS | New tab `…771597735`, new request `9f894906-e355-4468-a3a1-7b9a5a588244` returned `requires_user` / `pending` (old request stayed expired). James approved: status `approved`, grant `459236e7`, `decidedAt` 1794595974128. `browser.fill_credential` (username and password selectors) returned `filled: 2` on that tab; the sign-in form was not submitted. James chose the "remember" option, so a standing authorization (`f315921b…`) now exists for this item and site; it was not revoked by the worker. |
| 4. Browser-channel outage keeps request pending | OPEN: NOT RUN LIVE (needs James) | See below. |

Step 4 not run live: a real outage needs the `windows-pc` Chrome extension link or the worker connection taken down. That
would cut every other agent's and James's live sessions on his only shared browser computer (about 15 tabs, with other
work in progress), and the Mac must not be used. Automated cover that passes now (`npm run test:quiet` on
`browser-credential-access-runtime.spec.ts`, `browser-credential-access-service.spec.ts`, `browser-approval-store.spec.ts`:
3 files, 47 tests, exit 0, loadavg about 28): "distinguishes a confirmed closed tab from a temporary live-read failure" (runtime spec:118)
and "keeps a temporary connection failure pending so the same request can be retried" (service spec:137). This is not live proof.
Why only James can unblock step 4: taking the shared Windows extension or worker channel down interrupts his and other agents' live work, which the 13 Nov readiness answer ("I will click Approve") does not authorize. Remaining action for step 4: with a throwaway browser computer or a moment James agrees to a short Windows extension
disconnect, file a pending request, break the channel, click Approve, confirm the request is still `pending` with the
connection error, restore the channel, and approve again.

Cleanup: the three tabs I opened (12steps x2, MyShell, PayPal) were closed; the Bitwarden scratch copy was deleted; no dev app was
launched; no source changed.

## Evidence run — 7 December 2026

Run by a resumed Plan Queue livetest worker. Steps 1 and 3 and the closed-tab half of step 2 were proven live on 13 November (above) and are not repeated. This round looked for a way to close the two open items (step 2's owner-facing notice and approvals-panel refresh; step 4's channel outage) without touching James's shared `windows-pc` browser.

| Item | Result | Evidence |
| --- | --- | --- |
| Dev app for the check | NOT STARTED: exit 75 | `dev-app.js start --port 9818 --data /tmp/aio-lt-queue-35543fe7 --mac` printed "the test Mac: it already runs as many Harness copies as it takes" and exited 75 (this Mac being the only other computer for a `--mac` start). A copy on the PC has no signed-in AI tool, so it cannot host a session that owns a browser request. Not started on this Mac: see the gap below. Nothing was left running on port 9818 (`status` and `lsof` show no copy or listener). |
| Automated cover, re-run on current code | PASS | `npm run test:quiet` on `browser-credential-access-runtime.spec.ts`, `browser-credential-access-service.spec.ts`, `browser-approval-store.spec.ts`: 3 files, 83 tests, exit 0 (ran on the Windows PC, 50 s). This includes the closed-tab expiry case (service spec:121-128) and "keeps a temporary connection failure pending so the same request can be retried" (service spec:141). Not live proof. |
| Step 2, owner-facing expiry notice and panel refresh | OPEN | Still not observed. Code path read: `applyApproval` catch block (`browser-credential-access-service.ts:320-323`) sets `expired` and calls `notify`, which resumes the requesting session; the pending-approvals list is rebuilt from the store. Delivery text and the panel are only visible in a Harness window whose requesting session is idle. |
| Step 4, channel outage keeps the request pending | OPEN | Code path read: a disconnected computer makes `requireTarget` throw `computer_offline` (`browser-credential-access-runtime.ts:172-174`); `applyApproval` keeps the request `pending` with `operationError` and only `target_closed` expires it (service:320). Not run live. |

Why the remaining two cannot be run by an agent today (investigated, not assumed):

1. Both need a request on a **shared sign-in tab** on a browser computer that can be disconnected on purpose. The only such computer is James's `windows-pc` (about 15 tabs of other work); the test Mac is a separate computer that is full. Breaking the extension or worker link there would cut live work.
2. The runbook's disposable worker with its own test browser (`src/worker-agent/worker-test-browser.ts`) is only documented for discovery, health, preflight and tab listing. Nothing there shares a tab with Harness, and a saved-login request on a shared tab needs one (`requireTarget` in the runtime file, `shared` branch).
3. The dev-app route also needs a session of that copy that owns the request and can be idle when it expires, which needs a signed-in AI tool; the PC copy has none and the test Mac is full.

Remaining action: a test-owned way to attach a tab to a disposable browser computer, or a window James agrees to for a short `windows-pc` extension disconnect. Reported as a capability gap on this item. No source changed; the three tabs from the 13 November run were already closed; no secret was read.

## Evidence run — 10 December 2026

Run by a resumed Plan Queue livetest worker. This round closes the two items left open on 7 December (step 2's owner-facing expiry notice and approvals-panel refresh; step 4's channel outage) using the repair from `capability-501d3403-53b4-4e28-979a-45272c20ec11_plan.md` (a disposable worker whose test browser shares its own sign-in page; it is on this branch: `src/worker-agent/worker-test-browser-shared-tab.ts`). Nothing touched James's real `windows-pc` browser, the installed Harness, or any real vault. No secret was read or printed. The runbook recipe ("A shared sign-in tab on that browser") was followed; where this run differs from it is noted below.

Setup (all on the test Mac `ct-test-mac`, in a copy started with `dev-app.js start --mac --remote-only --port 9818 --data /tmp/aio-lt-queue-35543fe7`, tree `07299fc0ba31`):

- Copy settings written over CDP, then the copy restarted: `remoteNodesServerPort` 4979, `remoteNodesServerHost` `127.0.0.1`, `remoteNodesEnabled` true, `browserAllowSharedTabCredentialFill` true. `npm run build:worker-agent` run in the copy.
- Chrome for Testing 159.0.8154.59 installed into `/tmp/aio-lt-cft35543fe7` (pinned `@puppeteer/browsers@3.3.2`).
- Disposable worker `lt-disposable-worker` (node `176287c1…`) from a fresh home `/tmp/aio-lt-w35/home`, config in `/tmp/aio-lt-w35/home2/worker-node.json` (outside `<HOME>/.orchestrator`) with `extensionRelay: { enabled, legacyNameRegistration: false, testBrowserPath, testBrowserSharedTab: true }`; token via `AIO_WORKER_TOKEN` only, issued by the copy's own `remoteNodeIssuePairing`.
- Owner session: a real Claude session of the copy (`lt-owner-session`, `cbyzh64sz`, haiku, `browserToolsMode: eager`), because the `createLiveTestQuestionSession` fixture is synthetic (spawn log `pid: -1`, no process, so it has no tools socket to speak as). Requests were filed by speaking `orchestrator_tools.browser_credentials.request` over that session's own socket (read from its process environment on the same computer; never printed), purposes `["register"]`. The gateway's close-tab was called as that session through `gateway-balance.js call`.
- Approve was clicked on the real "Browser permission requested" banner in the copy's window by running `button.click()` over CDP (focus emulation on). This is a disposable copy with a throwaway session, so no real approval authority was used.

| Step | Result | Evidence |
| --- | --- | --- |
| Shared tab on the disposable worker | PASS | `remoteNodeList()` showed `extensionRelay.testBrowser.state: running` with `sharedTab.state` `pending`, then `shared` (extension 0.2.64 in contact). `browserListTargets` returned exactly one target, `existing-tab:n.176287c1…`, `mode: existing-tab`, `driver: extension`, title "Harness test sign-in", `http://127.0.0.1:55070/`, `nodeName: lt-disposable-worker`. The copy has no `windows-pc`, so the real browser cannot have received anything; this is a separate Harness. |
| 1. Pending request, no permission | PASS | Request `ae5d08e0-91c4-46e5-a733-bf8a4d560a44` returned `requires_user` / `awaiting_approval`, status `pending`; `browserListGrants` showed 0 grants. The banner showed the request with Approve and Deny. |
| 4. Channel outage keeps the request pending, retryable | PASS | Worker paused with `kill -STOP` (pid checked against `--config /tmp/aio-lt-w35/home2/worker-node.json`) at 08:35:01; the node went `connected`, `degraded` (about 50 s), `disconnected` (about 80 s). Approve clicked at 08:37:15: request stayed `status: pending`, `credentialAccess.operationError: computer_offline`, no grant; audit `f5560a0b` `decision: denied`, `reason: computer_offline`; the banner kept the request and showed "The browser computer for this tab is offline. Approve again once it has reconnected." `kill -CONT` at 08:37:39: node `connected` within 10 s, `sharedTab.state` still `shared`. Approve clicked again at 08:37:54: `status: approved`, `decidedAt 1796891874312`, 1 grant, banner emptied. Answer to the plan's open question: the shared tab survives the node disconnect, so the first Approve gives `computer_offline`, not `target_unavailable`. |
| 3. Fresh request needs its own decision | PASS (inferred from the same flow, then exercised) | A repeat request on the same tab while the first permission existed returned `allowed` / `existing_permission` straight away (audit `e4b992e6`), so the first permission and authorization were revoked in the copy (`browserRevokeCredentialAuthorization`, `browserRevokeGrant`); the next request `483f0398-882f-4512-9263-85843cf68cc4` returned `requires_user` and needed a new explicit click. The first request then reads `expired` (revoked), and its owner got the "expired or its permission was revoked" notice (below). |
| 2. Closed tab, then Approve | PASS | `browser.close_tab` as the owner session was first refused with `browser_close_last_tab_in_window_refused` (audit `f24e917c`): the gateway guards the last shared tab in a window. Called again with `allowCloseLastInWindow: true` on this throwaway browser: `closed: true`, audit `783f0195`. Request `483f0398` stayed `pending`. Approve clicked at 08:40:52.8: audit `118b39aa` `decision: denied`, `reason: target_closed`; request `status: expired`, `operationError: target_closed`, `decidedAt 1796892052820`; 0 grants; no fill. The screenshot taken 3 s later shows the plain-language line in the banner: "The sign-in tab has closed. The requesting session needs to open a fresh sign-in tab and request saved-login access again." |
| 2. Owner-facing expiry notice | PASS (this was open) | The owner session was idle. Its message list holds a `system` message at `1796892052822` (2 ms after the decision): "Browser Gateway approval request 483f0398-882f-4512-9263-85843cf68cc4 expired or its permission was revoked. It no longer grants permission. Request access again with browser.request_credential_access if it is still needed (purposes ["register"] for a new login)." `app.log` shows `InstanceCommunication sendInput called` for `cbyzh64sz` at `1796892052824`, and the model replied at `1796892054923` that the approval had expired and it had not requested again. The same message arrived at `1796891931781` for the revoked first request. |
| 2. Approvals panel drops the old request | PASS (this was open) | `browserListApprovalRequests` had 0 pending rows 3 s after the click; the banner still held the request text at 3 s (showing the closed-tab line) and was empty on the next poll 13 s later and on every poll for the following minute. |
| Cleanup (the plan's own check 4) | PASS | Worker stopped by SIGTERM after the command-line check (pid gone within 8 s); `/tmp/aio-lt-w35/home2/test-browser` absent straight after; port 55070 refused connections (`curl` code 000); no process named `aio-lt-w35` or the Chrome for Testing folder; node revoked with `remoteNodeRevokeNode(nodeId)` and gone from the roster within 10 s; the owner session terminated and the fixture session removed; `/tmp/aio-lt-w35`, `/tmp/aio-lt-cft35543fe7` and the helper scripts deleted; the copy stopped (port 9818 free, `dev-app.js status` lists no copy for it). The copy's data folder `/tmp/aio-lt-queue-35543fe7` on the test Mac could not be deleted after the stop (the runner's shell needs a running copy); it holds only this throwaway profile and clears when `/tmp` is cleared. |

Differences from the runbook recipe: the owner is a real Claude session rather than the synthetic `createLiveTestQuestionSession` one; the close needed `allowCloseLastInWindow: true`; the Approve clicks were driven on the banner over CDP; the same-tab repeat request needed the first permission revoked first. The first request showed the session's name in the banner and the second showed "Browser Gateway approval request" (the session's display name had changed after its first nudge turn; not investigated, cosmetic, and not part of this check).

Defects: none reproduced, so nothing was added to the remediation register. No source file changed. Automated cover is unchanged from 7 December (83 tests, runtime, service and approval-store specs).
