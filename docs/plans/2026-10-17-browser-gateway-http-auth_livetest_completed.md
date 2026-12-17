# Browser Gateway: HTTP Basic/Digest sign-in prompts — live checks

Status: pending. Prerequisites: this change committed and the `windows-pc`
worker updated through the normal deployment pipeline, so the unpacked
extension on disk is **0.2.43** (`webRequest` + `webRequestAuthProvider`
permissions, `http_auth_navigate`). The extension then reloads itself on the
version mismatch (at most once per six hours) or reload it manually via the
Harness popup on `windows-pc`. A real Bitwarden vault (AIO-Agent folder) is
required. Do not use the real dev site until check 5.

Plan: [Browser Gateway: answer HTTP Basic/Digest sign-in prompts from the vault](2026-10-17-browser-gateway-http-auth_plan_completed.md).

> **If a defect is reproduced:** read [the live-test campaign runbook](livetest-campaign-runbook.md), record it in [the remediation register](livetest-remediation-register.md), and link an active remediation plan. Never add content to a closed `_completed` plan. Keep per-check evidence here and never include cookies, signed URLs, tokens or credential screenshots.

## 1. Chrome accepts the new permissions without re-approval

- [x] After the worker update and extension reload, open `chrome://extensions` on `windows-pc` and check the Harness Browser Gateway extension.
- Expected: still enabled, `installType: development` (unpacked), version
  0.2.43, no "re-approve permissions" banner. Its details list Web Request and
  Web RequestAuthProvider. The Browser Gateway channel shows fresh contact
  (`browser.health` ready) and extension version 0.2.43.
- Evidence: extension version + enabled state + a `browser.health` summary.
- Why deferred: needs the rebuilt extension on the real Chrome profile; the
  auto-reload path (`background.js` version-follow, at most once per six hours)
  has never been exercised with a permission change.

## 2. A protected fixture page signs in from the saved login

- [x] Serve or use a Basic-Auth test endpoint (loopback fixture or a public
  test endpoint with placeholder credentials — NOT the dev site). Enrol a
  matching test login into the AIO-Agent vault folder and approve it for that
  origin (browser.request_credential_access), or reuse an already-approved
  saved login whose bound origin matches.
- [x] Open the fixture URL through `browser.find_or_open` on `windows-pc` and
  confirm the result/`snapshot` payload reports `httpAuthChallenge`.
- [x] Call `browser.fill_http_auth({profileId, targetId, vaultItemRef})`.
- Expected: result `{ httpAuth: 'answered', tab: {...} }`; the tab payload shows
  the protected page content; the password appears nowhere in the tool result,
  audit log, or page DOM.
- Evidence: the result JSON (redacted) + the post-sign-in snapshot text.
- Why deferred: needs a rebuilt extension on `windows-pc` and a vault item with
  a live authorisation for the fixture origin (only James can approve one).

## 3. A wrong saved password is refused once, with no prompt loop

- [x] As check 2, but with a vault item whose password is wrong for the
  fixture, then call `browser.fill_http_auth`.
- Expected: result reports `httpAuth: 'rejected'` (reason `http_auth_rejected`)
  with a summary telling the agent not to ask the user to type it; Chrome's
  dialog does not keep re-appearing; after the command ends no credential
  remains staged (a repeat call must re-resolve from the vault, not reuse
  anything).
- Evidence: the result JSON + a screenshot of the tab state (no password).
- Why deferred: same prerequisites as check 2.

## 4. An unshared tab still gets Chrome's normal dialog

- [x] On `windows-pc`, open the fixture URL in a NEW tab that is NOT shared
  with the Browser Gateway (not driven, not shared via the popup).

> Passed (2026-12-18): James chose to accept the isolated test evidence for this check instead of a person looking at the native dialog in `windows-pc`'s Chrome (see "Evidence run — 2026-12-18"). The earlier "Needs you" lines (2026-12-11, 2026-12-13) are resolved by that decision.

- Expected: Chrome's own username/password pop-up appears normally; the
  extension never records a challenge for it (`httpAuthChallenge` is absent
  from every payload for that tab) and never answers it.
- Evidence: screenshot of the dialog + a `browser.list_targets`/snapshot
  listing showing no `httpAuthChallenge` for that tab.
- Why deferred: needs the rebuilt extension and a human eye on the dialog.

## 5. The real dev site ("Dev site access" login)

- [x] Once checks 2-4 pass: open the dev site on `windows-pc`, wait for the
  sign-in prompt, and call `browser.fill_http_auth` with the "Dev site access"
  vault item (approved for that origin via browser.request_credential_access).

> Passed (2026-12-13): recorded 2026-11-21 (see "Check 5 evidence — 2026-11-21 (via LT-1197)" above and the completed LT-1197 live test, audit 3891d618 `httpAuth: answered`, audit 13ccfb37 readable WordPress login page behind the prompt, no password in results or audit rows). Not rerun: the evidence was already on record and the real-site login needs no new approval beyond the one then granted. Checks 2 and 3 passed on 2026-12-07; check 4's native-dialog half still awaits a person (below).
- Expected: `httpAuth: 'answered'` and the protected area becomes readable to
  the agent; the password never appears in the tool result or page.
- Evidence: redacted result + a snapshot of the protected page.
- Why deferred: plan step 0 explicitly forbade using the real dev site for
  reproduction; only James can approve the real login for that origin.

## Evidence run — 2026-10-27

Scope: the Plan Queue livetest worker ran every open check it could reach on
`windows-pc` through the Browser Gateway, with James's standing answer to "run
available Windows checks and retain any approval-dependent steps". No check is
ticked. Nothing here is a pass.

Dev app: not launched. None of checks 1-5 drives the Electron renderer. Starting
a desktop window on the local Mac needs James to ask for the Mac for this task,
and he did not. The Windows PC is the only target used.

Prerequisite note: the repo manifest is at **0.2.44**, not the 0.2.43 this doc
names (`resources/browser-extension/manifest.json:4`). It still carries
`webRequest` and `webRequestAuthProvider` (lines 17-18). 0.2.44 is above the
0.2.43 floor (`browser-extension-credential-compatibility.ts:13`).

### Check 1 — extension on windows-pc: partial

- Observed: `browser.health` at about 20:10 UTC reports the `windows-pc` remote
  extension `ready`, `channelState: fresh`, `commandsDeliverable: true`, last
  contact about 0.5 s before the check, `registration: ok`, `silent: false`.
- Not observed: the installed extension version on `windows-pc`, `installType`,
  enabled state, and any re-approve-permissions banner. The health payload gives
  a version only for the local Mac channel (0.2.44), not for the Windows node.
  `chrome://extensions` cannot be opened through the gateway (it accepts http(s)
  only; the attempt returned `invalid_browser_gateway_rpc_payload`).
- Remaining: read `chrome://extensions` on `windows-pc` by a route that is not
  the gateway. Not done here.

### Check 2 — signed-in fixture: opened, approval pending

- Fixture: public `https://httpbin.org/basic-auth/user/passwd` (published
  placeholder login, not a secret). Not the dev site.
- Done: `browser.find_or_open` on `windows-pc` opened the fixture in a new shared
  tab. The payload had no `httpAuthChallenge`. `browser.snapshot` and a refreshed
  `browser.list_targets` also had none. The tab read as
  `inspection_unavailable` / `page_text_read_failed`, the same symptom as the
  pre-change reproduction in the plan.
- Done: a vault item titled `LT HTTP auth fixture (httpbin placeholder)` was
  created in the AIO-Agent folder with the `bw` CLI and synced. It holds the
  published placeholder pair, no real credential. Gateway approval needs the item
  in its copy, which the sync provides.
- Done: `browser.request_credential_access` returned **pending**, requestId
  `9bd82c84-26f2-4bad-96b4-d863cec8f55a`, origin `https://httpbin.org`, scope
  `task`. It expires 30 minutes after creation. Only James can approve it in
  Harness.
- Not run: `browser.fill_http_auth`. Blocked until that approval exists.
- Earlier attempt, before the item existed: `bw_command_failed` (item not in
  Harness's copy). Not a broken vault.

### Check 3 — wrong password: blocked

Needs the same approval as check 2, plus a deliberately wrong password in a second
placeholder item. Not created, because that needs a decision on the fixture.

### Check 4 — unshared tab keeps Chrome's own dialog: open

The gateway only opens shared tabs, so an unshared tab cannot be created from the
gateway. The worker has no other route used in this run. No approval is needed.
The Chrome dialog must also be seen on screen, so this stays open. A verifier must
look at the dialog.

### Check 5 — real dev site: blocked

Depends on checks 2-4 and on James approving the real "Dev site access" login for
that origin. Not touched.

### Open question: no challenge is reported on the fixture tab

The fixture tab shows no `httpAuthChallenge` in three payloads. The two candidate
causes are not yet separated:

- (a) The Windows extension is older than 0.2.43. The gate that would say so runs
  after the authorisation gate (`browser-http-auth-fill-operation.ts:190-226`), so
  the refusal received today (`credential_not_authorized` for httpbin.org) does not
  settle it.
- (b) The extension is current, but the observe-only record is not surfacing. No
  test has separated this.

A clean separating test exists after the approval above. `browser.fill_http_auth`
on that tab either reaches the vault and answers the prompt, or returns
`shared_tab_http_auth_unavailable` (old extension). Alternatively, read the installed
version on `windows-pc`.

No defect is filed in the remediation register, because the cause is not reproduced.

### Left in place

- Shared tab `https://httpbin.org/basic-auth/user/passwd` on `windows-pc`. It may
  show Chrome's sign-in dialog. James can close it.
- Pending credential request `9bd82c84-26f2-4bad-96b4-d863cec8f55a`.
- Vault item `LT HTTP auth fixture (httpbin placeholder)` in AIO-Agent. Delete it
  after the livetest, or keep it for the rerun.

### Needs James (only these)

1. Approve the pending request `9bd82c84-26f2-4bad-96b4-d863cec8f55a` in Harness
   within 30 minutes, or ask for a new one. This unblocks checks 2 and 3.
2. Later, approve the real dev site login for check 5. He decides that himself.

## Evidence run — 2026-11-11

Scope: Plan Queue livetest worker, resumed after a provider-usage wait. Browser
work went through the Browser Gateway on `windows-pc` and `ct-test-mac` only; the
local Mac was not used. No dev app was launched (no check drives the renderer) and
no code was changed. No check is ticked. Nothing here is a pass.

### Check 1 — extension on windows-pc: partial (version now observed)

- Observed: `list_remote_nodes` reports `windows-pc` `extensionRelay` running,
  `registration: ok`, **`extensionVersion: 0.2.51`**, `extensionReloadedAt`
  1794359464945 (about 6.7 h before this run), `lastExtensionContactAt` within
  about 10 s of the read. `ct-test-mac` reports 0.2.51 too. Both are above the 0.2.43
  floor. The repo manifest is 0.2.51 and lists `webRequest` and
  `webRequestAuthProvider` (`resources/browser-extension/manifest.json:4,17-18`).
- Observed: the extension reloaded itself after the update and kept polling, so
  Chrome did not park it for a permission re-approval (an extension waiting for
  re-approval is disabled and cannot contact the relay).
- Still not observed: `installType: development`, the Web Request wording in the
  extension details, and absence of a banner. `chrome://extensions` is not
  reachable through the gateway. Stays open.

### Check 2 — signed-in fixture: still blocked on approval

- Done: `browser.find_or_open` on `windows-pc` found the existing fixture tab
  (`https://httpbin.org/basic-auth/user/passwd`). Payload: `inspection_unavailable`
  / `page_text_read_failed`, **no `httpAuthChallenge`**.
- Done: new `browser.request_credential_access` for the existing vault item
  `LT HTTP auth fixture (httpbin placeholder)` (AIO-Agent). Request
  `ecddd546-187d-4f60-a72c-4667157e2dae`, origin `https://httpbin.org`, status
  `pending`. Polled for about 6 minutes with no approval. The tool says this is
  always pending until the operator approves, including YOLO. This is the genuine
  human boundary, and the earlier request `9bd82c84…` expired unapproved.
- `browser.fill_http_auth` with the vault ref was refused as designed:
  `credential_not_authorized:origin_not_authorized` for `https://httpbin.org`. No
  password was exposed. This again does not separate old extension from hidden
  prompt, because the authorisation gate runs first.

### Check 3 — wrong password: blocked

Same approval needed, plus a second placeholder item with a deliberately wrong
password. Not created, since it could not be used without the approval.

### Check 4 — unshared tab keeps Chrome's own dialog: open

The gateway only opens shared tabs, so an unshared tab cannot be created from it.
Needs the dialog seen on screen. Unchanged.

### Check 5 — real dev site: blocked

Depends on checks 2-4 and on James approving the real "Dev site access" login.
Not touched.

### Open question narrowed: no challenge on the fixture tab

Candidate (a), "Windows extension older than 0.2.43", is now **ruled out**: it is
0.2.51. The same fixture on `ct-test-mac` (also 0.2.51), opened via
`find_or_open` and read with `snapshot`, shows the same: empty text,
`page_text_read_failed`, no `httpAuthChallenge`. So the observe-only record is not
surfacing on either machine. This is the candidate-(b) symptom, but it is not yet a
reproduced defect: it is unproven that Chrome fired `onAuthRequired` with the tab
observed at that moment. Static reading
(`resources/browser-extension/background.js:355-405,448-476,5716`) shows the record is
written only when `isGatewayObservedTab(tabId)` is true, and
`chrome.tabs.onUpdated` clears it on `status: complete`. The one test that
separates the causes is `browser.fill_http_auth` after approval: `answered` means
the prompt was real and the observe-only surfacing is the fault;
`shared_tab_http_auth_unavailable` or `not_challenged` points elsewhere. No
register item is filed.

### Left in place

- Shared tab `https://httpbin.org/basic-auth/user/passwd` on `windows-pc`, and a
  second one on `ct-test-mac` opened this run. Closing needs a destructive grant,
  which was not requested. They may show Chrome's sign-in dialog.
- Pending credential request `ecddd546-187d-4f60-a72c-4667157e2dae` (expires about
  30 minutes after creation, at 1794385613370 ms).
- Vault item `LT HTTP auth fixture (httpbin placeholder)` in AIO-Agent.

### Needs James (only these)

1. Check 1: open `chrome://extensions` on `windows-pc` and read the Harness
   Browser Gateway entry (enabled, `installType: development`, Web Request and
   Web RequestAuthProvider listed, no re-approve banner). Only a person at that
   screen can do this: the gateway accepts http(s) URLs only and so cannot open
   `chrome://extensions`, and no other agent route to that page exists. The
   version (0.2.51) and fresh contact are already evidenced above.
2. Check 2 and 3: approve a credential request for the fixture login in Harness (a
   fresh one is cheap to make; the tools refuse to auto-approve). It unblocks
   checks 2 and 3 and settles the open question above.
3. Check 4: look at the Chrome dialog on an unshared tab.
4. Check 5: later, approve the real dev site login.

## Cause of the missing challenge found — 2026-11-21

The open question above ("no challenge is reported on the fixture tab") is answered and filed as
[LT-1197](livetest-remediation-register.md#lt-1197). Chrome commits a blank error page under its
prompt and marks the tab loaded about 20 ms after the challenge; the extension deleted the record
on every completed load, so it never surfaced on either computer. Measured with a throwaway
Chrome for Testing 158 on `ct-test-mac` against the httpbin fixture. The fix (extension 0.2.59)
is in [the LT-1197 plan](2026-11-21-http-auth-prompt-on-protected-computer_plan_completed.md). Checks 2-5
here should be rerun after `windows-pc` runs 0.2.59.

### Check 5 evidence — 2026-11-21 (via LT-1197)

The real dev site was answered from the "Dev site access" saved login on `windows-pc` with
extension 0.2.59 and the rebuilt Harness: `httpAuth: answered`, then a readable snapshot of the
WordPress login page behind the prompt. Evidence and audit ids are in
[the LT-1197 live test](2026-11-21-http-auth-prompt-on-protected-computer_plan_livetest_completed.md).
Checks 1-4 here are not covered by that run and stay open.

## Evidence run — 2026-12-07

Scope: Plan Queue livetest worker, resumed after a provider-usage wait. Browser work went through the Browser
Gateway on `windows-pc` only; the operator Mac's Chrome and desktop were not used. No dev app was launched (no
check drives the renderer) and no code was changed. Fixture: the public `https://httpbin.org/basic-auth/user/...`
endpoint with its published placeholder login (not the dev site). Checks 2 and 3 pass (ticked above); checks 1
and 4 stay open; check 5 was already covered (see the 2026-11-21 section).

Prerequisites observed: `list_remote_nodes` at about 12:33 UTC: `windows-pc` and `ct-test-mac` both on build
`fdfdd98dc`, extension **0.2.64** (above the 0.2.43 floor), `registration: ok`, last extension contact within
about 10 s. `windows-pc` `extensionReloadedAt` 1796636726033 (about 2.8 h before the run). `browser.health`: `ready`.

### Check 1 — extension on windows-pc: still partial

- Observed (new): version 0.2.64 on `windows-pc`, fresh contact, no sign of a parked extension. The repo manifest is
  0.2.64 and still lists `webRequest` and `webRequestAuthProvider`.
- Behavioural proof that the permissions are live: checks 2 and 3 below could only work if Chrome delivered
  `webRequest.onAuthRequired` to the extension (the challenge was reported, answered, and refused on a wrong
  password). An extension waiting for re-approval is disabled and would do none of that.
- Still not observed: `installType: development` as Chrome displays it, the Web Request wording in the details
  page, and the absence of a banner. The gateway accepts http(s) URLs only. A read-only file-inspection task on
  `windows-pc` (to read the extension's record in Chrome's profile) was started through `run_on_node`; the agent never
  replied (status idle, only the prompt recorded) and was terminated. Not done.

### Check 2 — signed-in fixture: PASS

- `browser.find_or_open` of `https://httpbin.org/basic-auth/user/passwd` on `windows-pc` (existing tab matched):
  `inspectionState: inspection_unavailable`, `url: https://redacted.invalid/`, and
  `httpAuthChallenge: { origin: "https://httpbin.org", scheme: "basic", realm: "Fake Realm" }`
  (audit f7b39bbf). The earlier runs of 27 Oct and 11 Nov saw no challenge at all; that was LT-1197, fixed in 0.2.59.
- `browser.request_credential_access` for `LT HTTP auth fixture (httpbin placeholder)`: first call refused
  `vault_locked` (audit 2437840b; the gateway's vault copy was locked). The identical retry about 50 s later was
  `approved`, reason `preapproved_by_setting` (request 34a48cab, origin `https://httpbin.org`, computer `windows-pc`).
  The human approval that blocked the earlier runs was not needed: the agent-folder setting now pre-approves this folder.
- `browser.fill_http_auth` with that item and the fixture URL: `{ httpAuth: "answered" }` (audit d6c922b2).
- `browser.snapshot` then returned the protected page: title `httpbin.org/basic-auth/user/passwd`, body
  `{"authenticated": true, "user": "user", "authorized": true}`. No password in the tool result. The audit rows for the
  call carry no username or password (their summaries are generic text).
- Not separately checked: the page DOM for the password (the fixture page is JSON the server renders without the
  password; nothing was typed into the page).

### Check 3 — wrong saved password: PASS

- Created `LT HTTP auth fixture WRONG password (httpbin placeholder)` (`bw` CLI, Community Tech organisation,
  collection and AIO-Agent folder copied from the first fixture item; item id 8d43602f…, placeholder wrong password,
  no real credential). Checked the saved item has an `organizationId`. Real-vault `bw sync` run; my scratch copy of the
  vault, its session and the temporary JSON were removed. Request by title failed `bw_command_failed` (Harness's copy was
  stale); by item id it was `approved`, `preapproved_by_setting` (request 6418f208).
- `browser.navigate` of the fixture tab to `https://httpbin.org/basic-auth/user/lt-check3-secret` (a path Chrome had no
  saved login for, to force a fresh prompt); the tab then read `browser_secret_inspection_unavailable`, i.e. waiting on
  the prompt.
- `browser.fill_http_auth` with the wrong item: `{ httpAuth: "rejected" }`, reason `http_auth_rejected` (audit
  5f4ee7d4). Audit summary: "the site refused this saved login on https://httpbin.org. The prompt was cancelled and will
  not loop; do not ask the user to type it — the saved password is wrong for this site."
- Repeat on a second fresh challenge tab (new tab, challenge reported with realm "Fake Realm"): again `rejected`
  (audit f5ffc8e8), returned promptly and the tab no longer reported `httpAuthChallenge` afterwards, so there was no
  prompt loop and the repeat call produced its own fresh refusal. Code reading agrees:
  `background.js` `resolveHttpAuthRequiredResponse` cancels on the second challenge for the same request id and never
  re-offers after `stage.rejected`; `finally` runs `clearHttpAuthStage` at the end of every command
  (`background.js:447-470,6180-6205`). The code reading is context, the observations above are the evidence.
- Gap against the written evidence line: no screenshot of the tab state. `browser.screenshot` is refused on a tab
  behind Chrome's prompt (`browser_secret_inspection_unavailable`, by design), and the gateway cannot capture Chrome's
  native dialog.

### Check 4 — unshared tab keeps Chrome's own dialog: open

No route exists for an agent to open a tab in `windows-pc`'s real Chrome that is not shared, and to look at Chrome's native
dialog. The gateway opens only shared tabs; `exec_on_node` states it never launches or drives the operator's shared
Chrome, and `run_on_node` browser work is a separate worker-managed profile that does not carry the extension, so it
cannot test this extension's behaviour. The code does say unshared tabs are never recorded
(`background.js:522-553`, `isGatewayObservedTab`), but that is reading, not evidence. Reported as a capability gap.

### Check 5 — real dev site

Unchanged: covered on 2026-11-21 (LT-1197 live test).

### Left in place / cleaned up

- Closed the two fixture tabs opened this run on `windows-pc`. Older closed or stale fixture tabs from 27 Oct and
  11 Nov remain in the tab list as `closed`.
- Vault items kept for the rerun (both placeholders, in the Community Tech organisation, AIO-Agent folder):
  `LT HTTP auth fixture (httpbin placeholder)` and `LT HTTP auth fixture WRONG password (httpbin placeholder)`.
  Delete both once checks 1 and 4 close.
- Credential requests 34a48cab and 6418f208 are approved for task scope; the older pending ones have expired.

### Remaining for checks 1 and 4

1. Check 1: read `chrome://extensions` on `windows-pc` (enabled, development install, Web Request and
   Web RequestAuthProvider listed, no re-approve banner). Needs a screen-reading route that is not the gateway.
2. Check 4: open the fixture URL in a Chrome tab on `windows-pc` that is not shared, and look at the dialog. Needs a
   sanctioned way to open an unshared tab and capture Chrome's native dialog.

## Evidence run — 2026-12-11

Scope: Plan Queue livetest worker, resumed after the two capability repairs landed (install-record reader and
unshared-tab probe). Only checks 1 and 4 were open; 2 and 3 passed on 2026-12-07 and 5 was covered on 2026-11-21. Browser
and desktop work used `windows-pc` and `ct-test-mac` only; the operator Mac was not used. No product code was changed and
no defect was found, so nothing is filed in the register.

Why the new reporting is not visible yet: `list_remote_nodes` at about 21:38 UTC shows both workers on build
`e2cf53870`, which does not contain `src/worker-agent/extension-install-record.ts` or
`src/worker-agent/worker-test-browser-probe.ts` (checked with `git cat-file`), and neither worker reports
`extensionRelay.installRecord`. Both extensions report 0.2.64 with fresh contact. So the repairs were exercised from
disposable copies of this branch's tree (`afcd68eb…`, launched with `--checked-tree`), as the repair plans describe.

### Check 1 — extension install record on windows-pc: PASS

- Route: `dev-app.js start --windows --checked-tree afcd68eb…` on `windows-pc` (receipt computer `windows-pc`, mode
  `windows`), then the branch's `readExtensionInstallRecord` (transpiled, run by that copy's own Windows Electron as
  node) against the real worker's `extensionFolder`
  `C:\Users\shutu\Documents\Work\orchestrat0r\ai-orchestrator\resources\browser-extension`. It runs as the same Windows
  user as Chrome, is read-only and returns only the allow-listed fields. Run at about 21:46 UTC.
- Output (verbatim fields, trimmed of nothing but whitespace): four Chrome profiles hold this unpacked extension (id
  `jbkobgefdoglecnehdhfpgjamiginjfo`), each with `location: "unpacked"`, `enabled: true`, `disableReasons: []`,
  `reapprovalRequired: false`, `developerMode: true`.
  - `Default` and `Profile 7`: active and granted permissions both include `webRequest` and `webRequestAuthProvider`
    (full list: activeTab, alarms, cookies, debugger, downloads, nativeMessaging, storage, tabs, webNavigation,
    webRequest, tabGroups, scripting, webRequestAuthProvider).
  - `Profile 5`: `webRequest` and `webRequestAuthProvider` are in `activePermissions` but not yet in
    `grantedPermissions`; no disable reason, no re-approval marker.
  - `Profile 4`: older record with neither permission (no `cookies`/`webNavigation` either), enabled, no marker. Its
    version is not part of the record.
- Reading: the extension that contacts the relay (0.2.64, fresh contact within seconds, and which answered and refused
  HTTP prompts in checks 2 and 3) must be one of the profiles that holds `webRequest`; none of the four has a disable
  reason or a re-approval marker. The record cannot say which profile the relay uses, which is why the profile-level
  difference is stated rather than hidden.
- Combined with the earlier evidence (0.2.64, fresh contact, `registration: ok`, checks 2 and 3 working), the check's
  expectation is met: enabled, unpacked (development), Web Request and Web RequestAuthProvider present, no re-approval
  banner state. The only thing not looked at is Chrome's page wording itself, which the stored record replaces.
- Cleanup: the copy's temporary script folder was removed and the Windows copy stopped (`stopped the Harness copy on
  port 9768`).

### Check 4 — unshared tab: second half evidenced, native dialog image still open

- Route: copy on `ct-test-mac` (`start --mac`), then `disposable-worker.js prepare/start --test-browser`
  (verified TLS, test-owned Chrome for Testing, `testBrowser.state: running`, not signed in). A loopback fixture
  answering `401` with `WWW-Authenticate: Basic realm="probe"` was checked with `curl -si` (`HTTP/1.1 401`) right before
  the call. A Claude session in that copy (auto-approved, `yoloMode`) called `probe_test_browser_unshared_tab`.
- Call 1 (`lt-disposable-tls-worker`, the fixture URL), raw result: `navigation.status` 401,
  `challengeScheme` "Basic", `errorText` "net::ERR_INVALID_AUTH_CREDENTIALS" (headless Chrome for Testing gives up on the
  challenge, as the runbook says); `extension.reached: true`, `version: "0.2.64"`, `tabHeldOnPromptPage: true`,
  `tabInSharedInventory: false`, `sharedTabCount: 0`, `tabControlledByGateway: false`, `tabObservedByGateway: false`,
  `challengeRecorded: false`, `recordedChallengeCount: 0`, `challengeReportedToGateway: false`; `tabClosed: true`.
  This is the check's "extension never records a challenge and never answers it" half, observed on a real tab in a real
  Chrome that never shared it.
- Call 2 (`node: "ct-test-mac"`): refused, "No worker node with name or id ct-test-mac". That is the copy's own roster
  (it has no such node), so it shows nothing about the refusal for a real browser computer. Not run as evidence.
- Call 3 (`file:///etc/hosts`): refused `probe_url_scheme_refused` ("The probe URL must be http or https").
- Not observed: Chrome's native username/password dialog. The probe's browser is headless and draws none; the
  debugging protocol cannot capture browser windows. The real Chrome on `windows-pc` is the operator's signed-in
  browser, and no agent route opens an unshared tab in it (the gateway opens only shared tabs, and the computer-use tools
  reach only this Mac, which is off limits for this task). I did not launch that Chrome by other means. The check stays
  open, with a "Needs you" line under it.
- Cleanup: the session was terminated, the disposable worker stopped (`processGone`, `browserGone`, `nodeRevoked`,
  `homeGone`, `tlsGone` all true), the fixture process stopped after checking its command line, and the copy stopped.

### Check 5

Unchanged: covered on 2026-11-21.

### Remaining

1. Check 4: one look at Chrome's own dialog on `windows-pc` in an unshared tab, or James accepting the probe's evidence
   instead. Everything else in this document is evidenced.
2. Vault items `LT HTTP auth fixture (httpbin placeholder)` and `LT HTTP auth fixture WRONG password (httpbin
   placeholder)` can be deleted once check 4 closes.

## Evidence run — 2026-12-18

Scope: Plan Queue livetest worker. Only check 4 was open (1 and 2-3 passed on 2026-12-11 and 2026-12-07; 5 was covered on
2026-11-21). No dev app was launched: no check drives the renderer, and the browser step needs no new browser work. No
browser or desktop app on the operator Mac was used. No product code was changed and no defect was found, so nothing is
filed in the register.

### Check 4 — unshared tab keeps Chrome's own dialog: PASS (James accepted the isolated evidence)

- Decision: asked whether Chrome on `windows-pc` should be seen showing its username and password dialog in a new unshared
  tab, or whether the isolated test evidence should count, James answered: accept the isolated test evidence for this check.
  This is the option the 2026-12-11 "Needs you" line offered. The two "Needs you" lines (2026-12-11, 2026-12-13) that sat
  under the check and in the "Waiting" block are removed as resolved.
- Evidence relied on, unchanged from "Evidence run — 2026-12-11": the unshared-tab probe in a test-owned Chrome for Testing
  (extension 0.2.64) opened the fixture (`401`, `WWW-Authenticate: Basic`) in a new tab the gateway never shared and
  returned `tabInSharedInventory: false`, `tabControlledByGateway: false`, `tabObservedByGateway: false`,
  `challengeRecorded: false`, `recordedChallengeCount: 0`, `challengeReportedToGateway: false`. So no `httpAuthChallenge`
  can appear for such a tab and the extension never answers it. What this evidence does not show is an image of Chrome's own
  native dialog (headless browser, no capture route); that part is accepted on James's decision, not observed.
- Re-check against the current extension (the evidence is from 0.2.64; the repo manifest is now 0.2.70). The only extension
  changes since then in `background.js` that name a tab address are in the secret auto-release path (cf14e1968, 0.2.69:
  `tabCarriesOrigin`), not the HTTP sign-in record. `recordHttpAuthChallenge` (`background.js:528-549`) still returns before
  recording unless `isGatewayObservedTab(tabId)` (controlled lease or shared-tab entry, `background.js:551-554`) is true, with
  the comment "unshared tabs (the user's own browsing) are never recorded". That is reading, not a fresh probe; the probe
  result above is the observation.
- Command: `npm run test:quiet -- src/main/browser-gateway/browser-extension-assets.spec.ts`: 1 file, 274 tests passed (ran on
  the Windows PC, 83 s).

### Left in place

- Vault items `LT HTTP auth fixture (httpbin placeholder)` and `LT HTTP auth fixture WRONG password (httpbin placeholder)`
  (Community Tech organisation, AIO-Agent folder, published placeholder logins, no real credential). Check 4 is closed, so
  they can now be deleted. Not deleted here: plain `bw` is refused inside Harness sessions and Harness's own copy of the vault
  does not offer a delete.

### Status of every check

1. Passed (2026-12-11). 2. Passed (2026-12-07). 3. Passed (2026-12-07). 4. Passed (2026-12-18, isolated evidence accepted by
James). 5. Passed (recorded 2026-11-21, noted 2026-12-13).
