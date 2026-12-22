# Unshared-tab probe: live checks

> **Found a defect while running these checks?** Record it in `docs/plans/livetest-remediation-register.md` as a new
> `LT-NNN` item (index row plus observed behaviour, root cause, required behaviour, and acceptance); reserve the id with
> `node scripts/next-lt-id.mjs --reserve`. Per-check evidence stays in this file. Before continuing, read
> `docs/plans/livetest-campaign-runbook.md`.

Plan: [capability-9f51c40c-2945-4fc1-92bd-8347bbb02d65_plan.md](capability-9f51c40c-2945-4fc1-92bd-8347bbb02d65_plan.md).

Prerequisites: the coordinator app running on this change must have been rebuilt and restarted (the new MCP tool
`probe_test_browser_unshared_tab` is only advertised by a build that contains it; do not restart Harness while live
sessions would be cut off), and the worker must run the same build. Browser work goes to `ct-test-mac` (the PC is
refused: its test-owned browser is not allowed on Windows). The probe drives the test browser over the worker's private DevTools pipe (no port), so `testBrowserSharedTab` may be on or off. Never record passwords, cookies or tokens.

Calling the tool (decision recorded 11 December 2026): make the call from a session inside the disposable copy that
needs no approval. Over CDP, `window.electronAPI.createInstance({ workingDirectory: <scratch folder>, provider: 'claude',
yoloMode: true, displayName: 'lt-probe' })` (Claude is signed in on the test Mac), then `sendInput` the exact call and read
the raw result. The copy and its session belong to the check, so an approval inside it is not James's decision and is no
reason to park. On 11 December a Codex session created without auto-approval (`xjotcw6k1`) sat in
`waiting_for_permission` while `permissionGetPendingBatch()` was empty. If a session that is not on auto-approval shows
that again, record it as a defect (a prompt nobody can see or answer), not as missing setup, and still run step 3 from an
auto-approved session.
Followed up on 22 December (last section below): the session's approval card does show and can be answered; the empty
list is a separate defect, LT-1460.

## Check 1: the probe on a disposable worker (test Mac)

> Passed (2026-12-22)

Title: Unshared-tab probe on the test Mac

Steps:
1. Follow the runbook section "A test-owned browser relay on a disposable worker (test Mac)" until
   `remoteNodeList()` shows `extensionRelay.testBrowser.state` of `running` for the disposable worker.
2. Start a one-line fixture on that computer's loopback that answers every request with `401` and
   `WWW-Authenticate: Basic realm="probe"` (for example `node -e "require('http').createServer((q,r)=>{r.writeHead(401,{'WWW-Authenticate':'Basic realm=\"probe\"'});r.end()}).listen(<port>,'127.0.0.1')"`).
   Keep it running for the whole check (a server started in the background of a shell that then exits is killed with
   it), and right before step 3 confirm it answers: `curl -si http://127.0.0.1:<port>/` shows `HTTP/1.1 401`.
3. Call `probe_test_browser_unshared_tab {node: "<disposable worker name>", url: "http://127.0.0.1:<port>/"}`.
4. Call it once more against `ct-test-mac` itself (the real worker, no test-owned browser) and once with
   `file:///etc/hosts`.
5. Cleanup: stop the fixture, stop the disposable worker (it stops its browser and deletes `<home>/test-browser`), delete
   the Chrome for Testing folder, revoke the node.

Expected result: step 3 returns `navigation.status` 401 and `challengeScheme` `Basic` (headless Chrome for Testing 159
also reports `errorText` `net::ERR_INVALID_AUTH_CREDENTIALS`, because it gives up on the challenge; measured 10 December
2026), and, with `extension.reached` true,
`tabInSharedInventory`, `tabControlledByGateway`, `tabObservedByGateway`, `challengeRecorded` and
`challengeReportedToGateway` all false, `recordedChallengeCount` 0 and `tabClosed` true. Step 4 is refused in words
(`no running test-owned browser`, then the URL refusal) and the real worker's Chrome is untouched. No tab is left in the
disposable browser. No status with `errorText` `net::ERR_CONNECTION_REFUSED` means the fixture was not listening:
restart it and repeat step 3; it is not a probe defect.

Why deferred: it needs the rebuilt, restarted coordinator and a worker on this build, plus a Chrome for Testing build on the
test Mac; the checker runs it as the capability probe.

## Check 2: an image of Chrome's own sign-in dialog

> Passed (2026-12-22)

Title: Image of Chrome's own sign-in dialog

Steps: with a headed Chrome, open the fixture URL in a new tab that is not shared and capture the dialog with a desktop
capture of that window (a person, or Computer Use on a computer where the app is granted).

Expected result: an image or accessibility text of Chrome's own username and password dialog, beside the probe's
`challengeRecorded: false` for the same URL.

Why deferred: the probe cannot produce it. The test-owned browser is headless (it draws no dialog), the debugging protocol
cannot capture browser windows, and a real Chrome on `windows-pc` is the operator's own signed-in browser, which the
probe never opens tabs in. The originating check stays open until this is evidenced or James accepts the probe's
structured evidence in its place.

## Evidence run — 2026-12-22

Build and computers: a disposable copy of this branch (tree `9bc891c29b1f7f40ee503ba02a421c9cbb7af3f9`) started with
`dev-app.js start --mac --port 9624` on `ct-test-mac` (macOS 27.2.1); a disposable worker from
`disposable-worker.js start --test-browser` (node `lt-disposable-tls-worker`, verified TLS, `testBrowser.state`
`running`, signed in to nothing, extension last contact recorded). Fixture: the one-line `node:http` 401 server on
`127.0.0.1:18931`; `curl -si` showed `HTTP/1.1 401 Unauthorized` and `WWW-Authenticate: Basic realm="probe"` right
before the call. Extension 0.2.70.

### Check 1: passed

Call made by an auto-approved Claude session inside the copy (`c4ne3456e`). Raw tool results read from that session's
transcript, not from the model's summary.

- `{node: "lt-disposable-tls-worker", url: "http://127.0.0.1:18931/"}` (09:10:33Z) returned:
  `{"origin":"http://127.0.0.1:18931","navigation":{"status":401,"challengeScheme":"Basic","errorText":"net::ERR_INVALID_AUTH_CREDENTIALS"},"extension":{"reached":true,"version":"0.2.70","tabId":298943146,"tabHeldOnPromptPage":true,"tabInSharedInventory":false,"sharedTabCount":0,"tabControlledByGateway":false,"tabObservedByGateway":false,"challengeRecorded":false,"recordedChallengeCount":0,"challengeReportedToGateway":false},"tabClosed":true}`
- `file:///etc/hosts` (09:10:34Z) was refused: `The probe URL must be http or https (probe_url_scheme_refused)`.
- The real worker: the running Harness app (which has the tool) was asked to probe the connected `ct-test-mac` by node
  id and refused: `ct-test-mac has no running test-owned browser (extensionRelay.testBrowser is absent in
  list_remote_nodes); this probe never touches a real browser computer's Chrome`. The refusal is raised by the
  coordinator before any request is sent to the worker (`test-browser-probe-service.ts`, `resolveTestBrowserNode`), so
  its Chrome was not touched.

### Check 2: passed (accessibility text)

Same computer, fixture and URL as check 1. A headed Chrome for Testing 159.0.8154.59 (the disposable worker's download)
ran on `ct-test-mac` with a throwaway profile and the branch's unpacked extension, which had no gateway session. A new
tab opened over the DevTools port loaded the fixture: 401, then Chrome's sign-in prompt over its error page. A desktop
capture was not possible (`screencapture` over SSH: `could not create image from display`), so the text comes from
Chrome itself: `chrome://accessibility` in a second window, "Show accessibility tree" on the fixture's browser window.
That is Chrome's native window tree, not the web page's. Window: `name=127.0.0.1:18931 – Network error – Google Chrome
for Testing url=http://127.0.0.1:18931/`. The dialog subtree (layout positions and actions trimmed):

```
dialog class_name=RootView name=Sign in
  client class_name=NonClientView
    client class_name=BubbleFrameView
      unknown class_name=BoxLayoutView
        heading class_name=Label name=Sign in level=1
      client class_name=DialogClientView
        unknown class_name=LoginView
          unknown class_name=BoxLayoutView
            staticText class_name=Label name=http://127.0.0.1:18931
          unknown class_name=TableLayoutView
            staticText class_name=Label name=Username
            textField EDITABLE FOCUSABLE class_name=Textfield name=Username
            staticText class_name=Label name=Password
            textField EDITABLE FOCUSABLE PROTECTED class_name=Textfield name=Password
        unknown class_name=DialogClientView::ButtonRowContainer
          button FOCUSABLE class_name=MdTextButton name=Cancel
          button DEFAULT FOCUSABLE class_name=MdTextButton name=Sign In
```

While the dialog was up, the extension in that same headed browser reported for the tab: `held: true`,
`inShared: false`, `sharedCount: 0`, `controlled: false`, `observed: false`, `recorded: false`, `recordedCount: 0`,
`reported: false` (the probe's fixed expression). Nothing was typed into the dialog. This sits beside the probe's
`challengeRecorded: false` for the same URL above.

Not covered: a picture of the dialog, and Chrome on `windows-pc` (the check asks for a headed Chrome, not that one).

### Cleanup

Session terminated (copy left with none); worker stop receipt `processGone`, `browserGone`, `nodeRevoked`, `homeGone`
(Chrome for Testing was inside that home) and `tlsGone` all true; fixture process ended; the headed Chrome was ended by
the script (nothing left listening on its port); throwaway profile, session transcript, data folder removed; copy on
9624 stopped.

## Evidence run — 2026-12-22 (the 11 December approval stall)

After verification round 1: the stall had no register entry. It was reproduced on a fresh copy of this branch (tree
`f38f947824c4af3df7b28bced27640ae0b68c528`, `dev-app.js start --needs codex`, placed on `ct-test-mac`) with a real
Codex session created with `yoloMode: false` and asked to call `probe_test_browser_unshared_tab` with node `lt-none`
(a name that does not exist, so nothing could be probed).

- Both runs (sessions `xod2y8y80`, `x5ortnhsa`): `waiting_for_permission`, `permissionGetPendingBatch()`
  `{ requests: [] }`, the same two symptoms as 11 December.
- The approval card was there: "Permission Required: Allow the orchestrator MCP server to run tool
  "orchestrator.tool_execute"?" with Don't allow, Auto-approve, Allow this once. Allow this once logged "You allowed
  once"; the call returned `No worker node with name or id "lt-none"` and the session went idle. Main log for the
  request: `[APPROVAL_TRACE] manager_forward_to_renderer`, request `codex_mcp_elicitation:0`, instance `xod2y8y80`.
- Settings, Permissions, Requests said "Nothing waiting for your approval" while the second session was still waiting.
  Filed as LT-1460 (nothing in the app adds to that list).
- So the stall is not a prompt nobody can see or answer. That the 11 December session showed this card is inferred; the
  session itself is gone.

Cleanup: both sessions terminated, copy on 9624 stopped, its data folder deleted on `ct-test-mac`, no Codex transcript
for the scratch folder left there, local helper scripts deleted.
