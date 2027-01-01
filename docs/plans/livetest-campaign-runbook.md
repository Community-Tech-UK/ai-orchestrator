# Live-Test Campaign Runbook

How to run a `*_livetest.md` campaign without rediscovering the same obstacles. Written after the
2026-07-26 session, which lost roughly an hour to problems this file now removes.

**Undated on purpose** — this is a standing runbook, not a plan or spec. It has no `_completed`
lifecycle. Keep it current; delete anything that stops being true.

---

## 1. The prompt to paste

> Run through the pending `*_livetest.md` docs older than 24 hours. Do as many as you can, don't
> stop to report between them.
>
> **Read `docs/plans/livetest-campaign-runbook.md` first and follow it.** In particular: launch the
> dev app yourself with a debug port, drive it over CDP, and don't restrict yourself to read-only
> evidence.
>
> Money on Codex/Claude/Antigravity is fine. Don't commit anything and don't rename any doc
> `_livetest_completed.md` unless every check in it genuinely passes.
>
> Any defect you reproduce goes into
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item
> (index row + a section with observed behaviour, root cause, required behaviour, acceptance), and
> implementation notes in the plan or livetest document that fixes it. The register index row owns
> the defect status. Run `node scripts/next-lt-id.mjs --reserve` before adding a row; keep the returned
> identifier for that defect and never delete its reservation. Per-check evidence still goes in the owning `*_livetest.md`.
> Read the register archive only when an index row points there; never add work to closed plans.
>
> Finish by updating `docs/plans/livetest-backlog.md`. Do **not** create a new dated
> status report — the fifteen that existed were merged into that one living document on
> 2026-09-06 and deleted.

If you want a narrower run, replace the first line with e.g. "Work only the reconciler-family
livetests" — everything else in the prompt still applies.

---

## 2. The single most important lesson

**Launch the dev app yourself, with a remote-debugging port, and drive its real IPC.**

The 2026-07-26 session first tried to work read-only against the packaged app, concluded "an agent
cannot send input to an instance, therefore most checks are undriveable", and wrote that up as the
headline blocker. That conclusion was wrong. Relaunching the dev app with a debug port found three
real product defects within about twenty minutes — including a P0 that destroys a live Claude
session on every YOLO toggle.

If a check needs a click, a keypress, a send, an interrupt or a terminate: **that is available**.
Do not report it as blocked without trying the CDP route.

Corollary: if the user says "we're working in the dev app", that is a scheduling conflict, not a
prohibition. Ask, or use it and stand it down cleanly afterwards — don't silently downgrade the
whole campaign.

---

## 3. Two environments, two different jobs

Turn the debug record on before a campaign that needs adapter-event evidence.
Leftover-folder removal is an ask-first action: review one folder, then get James’s confirmation before removing real folders or branches.

### Which AI accounts a test copy may use

James chose these between 27 and 29 December 2026. Treat the choice as answered instead of asking again:

- **Claude:** any account except the SUAS one.
- **Codex:** any account except the Community Tech OpenAI one. Never use it: it has no allowance, and James switched it off (28 and
  29 December 2026). Never add it back to Harness, switch it on or sign it in anywhere, even if its old sign-in still works.
- **Copilot:** James's personal account only, never the enterprise (EBRD work) seat.

This says which accounts may be used, nothing more. It does not approve a new sign-in, copying a login, paid extra usage,
confirming who owns an account, or removing one. Those still go through the normal approval steps.

### Dev app — for anything interactive

**Start it with `dev-app.js`, not by hand on this Mac.** This overrides an older instruction you may have been given to
"build and launch the dev app from your worktree" or to set `AIO_DEV_USER_DATA_PATH` and `--remote-debugging-port`
yourself: use the same port and data folder with the command below instead. On 13 November 2026 four or five
live-test copies at once, each with its own build and screens server, held James's Mac at a load of about 30 on 18
cores. `dev-app.js` sends your checkout's files (uncommitted ones included) to the first computer that isn't busy, in
James's order: the test Mac, then the Windows PC (its Linux space, on a screen nobody sees), then this Mac. It installs,
builds and starts Harness there and tunnels the debugging port back, so `http://127.0.0.1:<port>` here reaches it and
every CDP step below works unchanged. Run it from inside your checkout or queue worktree; the path below finds the main
checkout's copy of the script, so it works in a worktree made before the script existed:

```bash
DEV_APP="$(git rev-parse --path-format=absolute --git-common-dir)/../scripts/remote-checks/dev-app.js"
node "$DEV_APP" start --port 9444 --data /tmp/aio-lt-<batch>    # a few minutes; ~10 after a package change
curl -s http://127.0.0.1:9444/json/version                       # the copy, wherever it started
node "$DEV_APP" shell --port 9444 'ls "$AIO_DEV_USER_DATA_PATH"'  # its data folder is on that computer
node "$DEV_APP" stop --port 9444                                 # always, before you finish
```

- Give `start` your tool's longest timeout. If the tool cuts it off, run the same command again: it joins the copy
  that is still starting rather than building twice. Changed code? Run `start` again; it replaces the copy.
- A copy stops by itself 4 hours after it started (`start` and `status` print the time), and the connection here
  closes with it. Run `start` again for a fresh four hours, or keep that one copy running with
  `node "$DEV_APP" extend --port 9444 --hours <1-168>` (for a check that has to outlast a real sign-in expiry; never
  shortens, touches only that port's copy, refused past 7 days after the copy started; a copy that began before this
  option existed is refused and needs a fresh `start`). Stop it yourself when the check ends. The data folder stays on that computer after a stop (it
  is under `/tmp`, so a restart there clears it), and a start with the same `--data` on the same computer carries on
  with it.
- Use only the port and data folder you were given. A port held here by anything else, or on the far computer by
  another live test's copy, is refused and that copy is left alone.
- **Never judge a computer's load yourself, and never stop or end your turn because one is busy.** `start` does that:
  busy means a 5-minute load of 1.5 per processor or more, or (on the test Mac or the PC) already three copies. It
  passes a busy computer by (except one already running your port's copy from the same files, which a rerun joins; a
  changed copy on a busy computer is stopped and rebuilt on one that isn't), and when all three are busy it prints
  `every computer is busy (...)` and keeps looking every 2 minutes until one is free, then starts the copy there (or
  exits 75 if this Mac is the one). Leave it running (in the background if your tool cuts commands off, then check its
  output); if it is cut off anyway, run the same command again. On 14 November 2026 a session saw the test Mac at a
  load of 35, decided by itself to hold its live tests, and sat idle until James noticed.
- Exit 75 means this Mac is the one free computer: use "On this Mac" below. `--mac`, for a check that needs a
  signed-in AI tool (see below), skips the PC. A signed package (`--packaged`) needs a remote Mac: it skips the PC and
  this Mac, never exits 75, and waits for the test Mac.
- Add `--remote-only` to `start` when the launch must stay on a remote computer. It keeps checking eligible remotes
  without considering this Mac's load or returning exit 75, including when they are busy, paused or unavailable.
  Combine it with `--mac` or `--packaged` to wait for an eligible remote Mac; a free PC is still skipped. The usual
  load and copy limits remain in force. Stop, status and shell do not take this launch option.
- What a copy can use depends on where it runs. On 13 November 2026 one on the test Mac could use Claude (signed in)
  and no other AI tool. One on the PC (measured 14 November 2026) draws every screen but has no AI tool signed in, so
  it suits checks of screens, settings and stored data, not ones that need a model to answer. Neither has this Mac's
  real profile, paired workers or browser. Ask the copy itself what it can use
  (`window.electronAPI.getStartupCapabilities()` over CDP) rather than assuming: a command run through `shell` comes in
  over SSH, which on a Mac can't read the keychain, so there `claude auth status` says signed out whatever the copy
  sees. When a check needs a signed-in AI tool, start with `--mac`: it waits for the test Mac or this Mac rather than
  taking the PC. When a copy still lacks what a check needs, stop it and use "On this Mac", and say why in the
  evidence.
- Files the copy writes (its data folder, `app.log`, databases) are on that computer: read them with `shell`, which
  runs in the copy's checkout. Screenshots and anything else you take over CDP arrive here as usual.
- Anything `shell` starts ends when that `shell` command returns, `nohup` and `&` included: to wait on a command that
  takes a minute (a 60-second question, say), keep the `shell` command running until it finishes.
- Over SSH a Mac accepts no key presses, clicks or screen capture. For menus, the Dock menu, native message boxes
  (Allow, Don't allow, OK) and minimising, hiding or closing the window, use `electronAPI.liveTestNativeUi` over CDP, or
  `scripts/remote-checks/native-ui.js` through `shell` when the page is stopped (see the capability repair runbook).
  On a PC `--windows` copy the same control also lists the desktop notifications and taskbar overlay changes Harness
  made and clicks a notification (`notification-click`), so those checks need nobody watching the screen.
  A copy ends when Harness quits. For a check that quits Harness and opens it again, run `dev-app.js reopen --port <p>`
  first (Mac copies): the next quit is followed by a fresh opening with the same data, ready when `start` would be.
- A check that needs Harness to see a paid helper fallback (so it can be shown blocked at a limit) or to compact a chat
  by itself can use two test controls. `start ... --fake-key anthropic` (and/or `--fake-key openai`; repeatable, dev
  copies on another computer only, refused with `--packaged` or `--windows`) makes the copy act as if it held that
  provider's API key, so its helper ladder offers the paid rung. Only the name is passed (`AIO_LIVETEST_FAKE_KEYS`,
  honoured only by a verified live-test copy): no key value exists in the copy, so nothing can send one. A copy started
  with other fake keys is replaced, never joined. It does not apply when `start` exits 75 and you launch by hand.
  Then `node "$DEV_APP" shell --port <p> 'node scripts/remote-checks/fake-ollama.js start --overflow-on 2'` starts a
  loopback-only fake Ollama on 127.0.0.1:11434 (`--listen-port` moves it, but a chat only reaches the default) with one
  model, `livetest-local`. Make the local chat with `createInstance` and `modelRuntimeTarget` set to the
  `livetest-local:latest` entry of the copy's local-model inventory (`getLocalModelInventory`: kind `local-model`, source
  `this-device`, endpoint `ollama`); the `provider` argument does not take `ollama`. It gets a short fixed reply, except on
  the 1-based chat requests named by `--overflow-on` (a retry after compaction counts as the next one), which answer
  HTTP 400 `maximum context length exceeded`; `/api/generate` is always 500, so the local helper is unavailable.
  `fake-ollama.js status` prints counts only. Unlike other things `shell` starts, it keeps running after `shell`
  returns, until `fake-ollama.js stop` (run it in the clean-up), 4 hours, the copy's data folder being deleted, or the
  copy being stopped or replaced (its clean-up ends it; the next `start` or `stop` clears the record). It refuses a port
  something already answers on (a real Ollama is left alone: use another computer). Its `start`, `status` and `stop` work
  only in a profile `dev-app.js` made (one holding its `.aio-livetest-profile.json`) and touch nothing in any other folder.
  Each `start` makes its own `fake-ollama-XXXXXX` folder inside the copy's data folder for its record and logs. `stop`
  ends only this copy's own launches and removes only folders it can prove it made (holding its whole marker and only
  its own files); it never touches anything outside that data folder. A `start` or `stop` that was killed part way
  leaves nothing in the way: run it again, and it clears a folder that still carries its marker; one without it (empty,
  say) is only named in `stop`'s receipt and goes with the data folder. Harness compacts the
  overflowing local chat itself and retries the request once.
- A check about what OpenCode 2 does (the test computers carry OpenCode 1) can give the copy a pinned OpenCode 2.5.1 and a
  scripted model, on a Mac or Linux copy (not `--windows`), with no other OpenCode involved. Start the copy as usual (no
  `--needs opencode`), then `node "$DEV_APP" shell --port <p> 'node scripts/remote-checks/opencode-fixture.js install'`
  (downloads the pinned `@opencode/cli-<platform>` package, refuses it unless its sha512 is the one pinned in the script,
  and unpacks it into the copy's own `live-test-overrides/opencode-fixture/` with a launcher that keeps OpenCode's config,
  data, state and cache folders inside it). From then on the copy offers only that OpenCode (no restart needed; the machine's
  installs, desktop app and profile are never used). `... opencode-fixture.js start [--hold-ms 330000] [--request-timeout-ms
  <ms>]` starts a loopback model on 127.0.0.1:18795 and prints a receipt naming the (empty) working folder; the provider config
  (only provider `ltlocal`, models `ltlocal/scripted` and `ltlocal/scripted-b`) is OpenCode's global one inside the fixture. Make the session with `createInstance({provider:
  'opencode', model: 'ltlocal/scripted', workingDirectory: <the receipt's folder>})` and send a message containing
  `LT:silent`: the first request that carries tools gets the stream's headers and then nothing for `--hold-ms`; the retry
  is answered at once. `status` prints counts only (including how long the held stream lasted before OpenCode closed it);
  the scripted model reports about one prompt token per four request characters, so context readings rise with the history and
  fall after a compaction. OpenCode keeps a retry's cause only in its database write-ahead log (`opencode.db-wal`) once the
  retry has recovered: the current tables and `opencode.log` no longer show it;
  `stop` ends the server but keeps the install (end the session, `stop`, then `start` again for a second case: `start` is
  refused while a server runs); `remove` ends the server (and any OpenCode background service the fixture's launcher started) and deletes the fixture folder (run it in the clean-up).
  For OpenCode **2.0.18** (below the app's own minimum of 2.0.30, so only for observations made over ACP) use `install --opencode-version 2.0.18`,
  `start`, then `acp-check`: it drives the installed client over ACP, checks both `ltlocal/scripted` and `ltlocal/scripted-b` are offered, runs
  a turn on each, sends `/compact` and one more turn, and prints stop reasons, update kinds, compaction marker statuses, answer lengths
  and the number of updates that were not compaction markers (no text); exit 1 unless `/compact` ended `end_turn` having sent nothing but
  compaction markers (no answer chunk, not even an empty one), none `failed`, and the next turn answered with a request
  that carried the scripted summary (`summaryCarried`). That last part is the proof: 2.0.18 ends a failed compaction exactly like a
  successful one, `end_turn` with no update. The launcher replaces OpenCode's built-in model catalogue with an empty one, because 2.0.18's
  `acp` otherwise offered only its built-in models, taken before it had read the config (every start on Linux, about 1 in 12 on a Mac). 17 Dec 2026, on 2.5.1: with OpenCode's
  default timeout it waits the whole 330 s hold, and a stream the server then ends is retried as `provider.invalid-output`
  ("stream ended without finish_reason"); with `--request-timeout-ms 8000` it retries after 8 s as `provider.transport`
  ("Timed out waiting for the response to complete"), and `status` shows the held stream closed by the client at 8000 ms.
  For a check about a **compaction** (summary text, or cancelling one), the scripted model also recognises OpenCode's
  `/compact` request and answers it with a summary in OpenCode's own template, so the compaction completes (a plain "OK."
  makes OpenCode report it `failed`, and an instant answer leaves no time to cancel). `start --hold-compaction-ms 120000`
  holds the first compaction request open (headers, then nothing) so `interruptInstance` can cancel it while its row reads
  "Compacting the session…"; the next compaction is answered at once. Order: make the session, answer two or more turns,
  `start ... --hold-compaction-ms <ms>`, `compactInstance`, wait a second or two, `interruptInstance`, then read the row, the
  session's provider session id (it must not change) and the transcript (no "Context Compaction Continuity Package"), and
  `status` (`compactionHeldClosedByClient: 1`, `compactionHeldForMs`). On 2.5.1 a cancelled compaction arrives as
  `status: failed` with `error.type: aborted` ("Compaction cancelled") and the turn ends `stopReason: cancelled`, and the
  completed marker carries no summary text over the protocol (2.3.0 did). Each case needs `stop` then `start`.
- A check about what Harness does when Antigravity runs out of context (one summary, one continued request, a new
  provider session) can give the copy a stand-in `agy`, on a Mac or Linux copy (not `--windows`), with no real Antigravity
  turn and nothing sent to a provider. Before creating the session (the choice is made at creation; the copy's start empties
  the folder): `node "$DEV_APP" shell --port <p> 'mkdir -p -m 700 "$AIO_DEV_USER_DATA_PATH/live-test-overrides" && install -m 700
  scripts/remote-checks/antigravity-overflow-stand-in.js "$AIO_DEV_USER_DATA_PATH/live-test-overrides/agy" && printf "%s"
  "{\"marker\":\"LT-OVERFLOW-1\",\"overflowTimes\":1}" > "$AIO_DEV_USER_DATA_PATH/live-test-overrides/antigravity-stand-in.json"'`.
  Make an Antigravity chat with `createInstance({provider: 'antigravity', ...})`, send one ordinary message (it needs earlier
  history to summarise), then one containing the marker. The stand-in answers the first `overflowTimes` marker prompts with
  agy's too-long-input error and everything else with a short reply; read the chat for "Compacting conversation history", "Context compacted" and one reply,
  `instance.sessionId` before and after, and `dev-app.js shell --port <p> 'cat
  "$AIO_DEV_USER_DATA_PATH/live-test-overrides/antigravity-stand-in.log"'` (counts and flags only: `outcome`, `hasSummary`,
  `hasInterruptedRequest`, `markerCount`, a fresh `conversationId` per process). `overflowTimes: 2` overflows the retry too: Harness
  compacts once and then stops with "still too long after recovery" (observed on the test Mac, 18 Dec 2026). Cleanup: `dev-app.js shell --port <p> 'rm -rf
  "$AIO_DEV_USER_DATA_PATH/live-test-overrides"'`, then check the folder is gone; the next start of the same profile also empties
  it. Details and limits: the Antigravity row of the [capability repair runbook](livetest-capability-repair-runbook.md).
- The same check for Cursor can give the copy a stand-in `cursor-agent` (Agent Client Protocol), on a Mac or Linux copy (not
  `--windows`), with nothing sent to Cursor. Before creating the session: `node "$DEV_APP" shell --port <p> 'mkdir -p -m 700
  "$AIO_DEV_USER_DATA_PATH/live-test-overrides" && install -m 700 scripts/remote-checks/cursor-overflow-stand-in.js
  "$AIO_DEV_USER_DATA_PATH/live-test-overrides/cursor-agent" && printf "%s" "{\"marker\":\"LT-OVERFLOW-1\",\"overflowTimes\":1}" >
  "$AIO_DEV_USER_DATA_PATH/live-test-overrides/cursor-stand-in.json"'`. Make a chat with `createInstance({provider: 'cursor', ...})`,
  send one ordinary message, then one containing the marker. The stand-in fails the first `overflowTimes` marker prompts with a
  "Prompt is too long" error and answers everything else; read the chat, `instance.sessionId` before and after, and
  `cursor-stand-in.log` (counts and flags only, a session id per process). On 18 Dec 2026 the test Mac showed Harness seeing the
  overflow and not compacting (LT-1407), so until that is fixed the expected recovery does not happen. Cleanup as the
  Antigravity bullet. Details and limits: the Cursor row of the [capability repair runbook](livetest-capability-repair-runbook.md).
- Test the installed-app behaviour with a signed package: `start --packaged --signing-password-stdin`, the password
  piped from its vault item.

#### On this Mac (when `start` exits 75, or a check needs this Mac)

```bash
npm run build:main
# the renderer must be served; if nothing is on :4567 yet:
#   npm run start:renderer -- --port 4567
nohup npx electron . --remote-debugging-port=9444 > _scratch/dev-app.log 2>&1 &
sleep 25 && curl -s http://127.0.0.1:9444/json/version
```

Either way, evaluate JS in the renderer (expression read from a file to avoid shell quoting):

```bash
sed 's/9333/9444/' /tmp/cdp-eval.mjs > /tmp/cdp-eval2.mjs   # if the old helper exists
node /tmp/cdp-eval2.mjs /tmp/expr.js
```

#### ⚠ Enable focus emulation FIRST, or every DOM assertion lies to you

A dev app launched this way is **not visible**. `document.hidden` is `true`, `visibilityState` is
`'hidden'`, and **`requestAnimationFrame` never fires**. The renderer is zoneless, so Angular's
scheduler never flushes: signals and `computed`s are correct while **the DOM never updates**.

This does not merely hide real bugs — it *manufactures* them. On 2026-08-11 the `ToastService`
signal plainly held a toast while `.toast-stack` was absent from the DOM, which looked exactly like
a real "the error never reaches the user" defect. It was not one; `ng.applyChanges()` rendered it
instantly.

Send these on the CDP connection **before** `Runtime.evaluate`:

```
Emulation.setFocusEmulationEnabled  { enabled: true }
Page.setWebLifecycleState           { state: 'active' }
```

After that `document.hidden:false`, rAF fires, and the DOM updates on its own with no forced change
detection. A ready-made harness that does this: `_scratch/lt-2026-08-11/cdp-eval.mjs`.

**`Emulation.setPageVisibilityOverride` is gone.** On Chrome 144 / Electron 40 it returns
`-32601 'Emulation.setPageVisibilityOverride' wasn't found` (measured 2026-09-20). Treat the two
calls above as the current pair, and make the harness tolerate a missing method rather than abort on
it — an older helper that sends the removed call and dies takes the whole batch with it.

Same root cause as LT-032/LT-033 — but note it cuts the *other* way here. As a product defect the
stuck-frame shape hides behaviour; as a **harness** fault it invents it. Before filing any renderer
"never rendered" finding, rule this out. Any older CDP-driven finding of that shape, recorded before
focus emulation was used, is worth re-reading before it is trusted.

#### Running several agents at once

`harness-dev` is single-instance **per profile**, so parallel agents must not share one. Give each
its own `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-<batch>` and its own `--remote-debugging-port` (with `dev-app.js`,
its own `--data` and `--port`, and each copy gets its own screens server); copies started on this Mac can all reuse
one `ng serve` on `:4567`. Note an isolated profile is empty — checks needing the real
corpus, archived history or the paired worker still belong on the packaged app.

**Use the `AIO_DEV_USER_DATA_PATH` env var, not Electron's `--user-data-dir` flag.** The flag is
silently ignored for unpackaged launches because `app.setPath('userData', …)` overwrites it
unconditionally (`src/main/app/user-data-path.ts`); three batches once collided on one profile while
believing they were isolated. The env override was added as the fix (LT-060).

#### Subagents do not inherit MCP tools — use the stdio helper

A delegated batch agent gets Bash/Read/Edit/Write and **no `mcp__*` tool functions**. Briefing one to
"call `run_on_node`" or "call `graph_calendar_status`" therefore fails, and on 2026-08-18 that alone
made one batch report its whole subsystem "structurally unreachable".

All 44 orchestrator tools are reachable from any agent shell over stdio MCP, because the harness
injects `AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET` and `AI_ORCHESTRATOR_INSTANCE_ID`:

```bash
node _scratch/lt-2026-08-18/aio-tool.mjs list                    # tool names
node _scratch/lt-2026-08-18/aio-tool.mjs describe run_on_node    # full schema
node _scratch/lt-2026-08-18/aio-tool.mjs call list_remote_nodes '{}'
```

That covers `run_on_node`/`read_node_output`/`terminate_node_instance`, `sync_*`/`upload_*`/
`download_*`/`list_node_files`, `get_setting`/`set_setting`/`list_settings`/`reset_setting`,
`list_automations`/`create_automation`/`delete_automation`, `evidence_*`, `graph_calendar_*`,
`git_batch_pull`, `request_doc_review`. Keep a copy of that helper alive across campaigns.

Two limits. It talks to the **packaged/production** app, so every write lands on James's real state —
read originals first, restore them, re-read to confirm. And **browser-gateway is not reachable this
way**: its forwarder needs `AI_ORCHESTRATOR_BROWSER_GATEWAY_SOCKET`, which is absent from the shell.
Only the orchestrating session holds the browser tools, so browser checks must be proxied through it.

`window.electronAPI` exposes ~967 members, including everything a live test needs:
`createInstance`, `sendInput`, `interruptInstance`, `terminateInstance`, `toggleYoloMode`,
`changeModel`, `listInstances`, `skillsList`, …

`createInstance` accepts `provider`, `model`, `yoloMode`, `browserToolsMode`, `hardened`,
`launchMode`, `agentId`, `forceNodeId` — which is how you set up scenarios that no other path can
(e.g. `browserToolsMode: 'off'` for history-restore check 4, `hardened: true` for WS13).

Companion helpers from earlier sessions, if still present: `/tmp/cdp-emulate.mjs` (viewport override
via `Emulation.setDeviceMetricsOverride`), `/tmp/cdp-key.mjs` (real key events via
`Input.dispatchKeyEvent`), `/tmp/cdp-mouse.mjs`. `Runtime.evaluate` alone cannot do narrow-layout or
real-keyboard checks.

#### Status strip chips: Agents, Review and the second opinion

The strip above the message box (`session-status-dock.component.ts`) shows a chip only when it has content. No test hook
exists or is needed; use the owned dev app's own sessions (its `--data /tmp/aio-lt-*` copy, never a production session).

1. **Agents chip.** With the parent open, create the child from the renderer:
   `window.electronAPI.createInstance({ workingDirectory, parentInstanceId: <parent id>, displayName: 'lt-child' })`.
   The main process links it (`instance-lifecycle.ts`) and the renderer adds it to the parent's child list when
   `instance:created` arrives (`InstanceStateService.addInstance`). Expect "Agents (1)" and a panel listing the child.
   Before that renderer change the parent's list was only set when the parent loaded, so a child created later never
   showed. If the chip is missing, read the parent's `childrenIds` from the store before blaming the create.
2. **Review chip.** The Review workbench is not the second opinion. Open the parent and send a real Cmd/Ctrl+Shift+V key
   event (`Input.dispatchKeyEvent`; `Runtime.evaluate` cannot do it). The chip shows while its panel is open and keeps a
   "running" or issue-count badge once a review has started.
3. **Second opinion.** `window.electronAPI.crossModelReviewRequest({ instanceId })` reviews the session's last answer,
   so the session needs a completed assistant turn and at least one signed-in reviewer CLI on that computer (use
   `--mac`; the PC has none, where "skipped" or "unavailable" is a real result, not a defect). It opens from the header
   pill and is never a chip.
4. **Clean up.** `terminateInstance` the child, then the parent, then `dev-app.js stop`; terminate only ids this check
   created.

**Reaching Angular services:** `window.ng.getComponent(document.querySelector('app-root'))` gives
the root component; its injected fields (e.g. `ipcService`) are reachable from there. Note that
`contextBridge` objects are frozen — to inject a failure you must patch the **Angular service**, not
`window.electronAPI`.

#### A disposable worker node is something you can build, not something you wait for

Two checks in the Local AI Guard document sat unrun from 2026-07-29 to 2026-09-21 because they
needed "a disposable worker" and the only node ever connected is `windows-pc`, James's real one.
Nothing in those checks required a *separate machine* — only a worker that could be broken and
thrown away. A second worker agent on the coordinator Mac satisfies them, and costs about five
minutes:

```bash
npm run build:worker-agent            # dist/worker-agent/index.js, same commit as the dev app
# in the dev app renderer, over CDP:
#   setSetting('remoteNodesServerPort', 4979)   # NOT 4878 — the packaged Harness owns that
#   setSetting('remoteNodesServerHost', '127.0.0.1')
#   setSetting('remoteNodesEnabled', true)
#   then RESTART the dev app (see the last note below), and after it is up:
#   remoteNodeIssuePairing({ label: 'lt-disposable-worker' })   → one-shot token
cat > /tmp/aio-lt-<batch>-workerhome/.orchestrator/worker-node.json <<'JSON'
{ "nodeId": "<a real UUID>", "name": "lt-disposable-worker",
  "coordinatorUrl": "ws://127.0.0.1:4979", "namespace": "default",
  "maxConcurrentInstances": 1, "workingDirectories": ["/tmp/aio-lt-<batch>-workerhome/work"],
  "reconnectIntervalMs": 5000, "heartbeatIntervalMs": 10000, "fileTransfer": {"enabled": false} }
JSON
HOME=/tmp/aio-lt-<batch>-workerhome AIO_WORKER_TOKEN=<pairing token> \
  node dist/worker-agent/index.js --config /tmp/aio-lt-<batch>-workerhome/.orchestrator/worker-node.json
```

Four things that will cost you time otherwise:

- **`nodeId` must be a real UUID.** `node.register`'s param schema demands one, but the socket layer
  authenticates first, so a human-readable id is accepted, stored, and only then rejected by the
  router with `RPC validation failed … "Invalid UUID"` — which reads like an auth problem.
- **Override `HOME`,** so the worker's config and log files land in `/tmp` instead of James's real
  `~/.orchestrator` (the single-instance lock is keyed on `namespace:nodeId` in `os.tmpdir()`, so a
  fresh UUID already keeps it clear of a real worker). Pass the pairing token via `AIO_WORKER_TOKEN`, never `--token`,
  which puts it in the process table.
- **Use a non-default server port.** The packaged Harness holds 4878; starting a second server there
  either fails or steals his workers.
- **The setting must be on at launch.** Enabling remote nodes in a *running* app starts the server
  with no `RpcEventRouter`, so the worker authenticates, reports `Registration accepted`, and is
  still reported `disconnected` forever — filed as LT-604. Restart the dev app after writing the
  setting.

A worker built this way advertises whatever local model server is listening on the worker host's
`127.0.0.1:11434` / `:1234`, so a ~40-line fake Ollama (`/api/version`, `/api/tags`, `/api/ps`,
`POST /api/generate` returning the exact-token canary) is enough to enrol a Local AI target and then
break it on demand by killing one process. Check whether real Ollama/LM Studio are *running* first —
installed but stopped is the safe case, and it is the normal state on this Mac.

A worker that must really be **Windows** (a check of Windows paths, such as sidechat LT-SC-7) comes from the PC
instead. `dev-app.js start --pc ...` puts the copy on the PC's Linux space (never this Mac), and the same two settings
apply there (a free port, not 4878; on at launch): save the settings, then `stop` and `start` the copy with the same
data folder. Do not use `remoteNodeStartServer` to move a running server to another port: it reports the new port but
keeps listening on the old one, and `worker-start` then says nothing listens on the port. Windows reaches the copy's
server by the Linux space's own address (its loopback does not forward it). Issue the pairing token in the copy, then:

```bash
printf '%s\n' "$TOKEN" | node "$(git rev-parse --path-format=absolute --git-common-dir)/../scripts/remote-checks/dev-app.js" \
  worker-start --port <debugging port> --coordinator-port <remote nodes port>
node .../dev-app.js worker-stop --port <debugging port>
```

`worker-start` runs a copy of the installed Windows worker's files, as a separate worker, under a folder of its own in
Windows's temp folder (its own home, config, logs, node id and one workspace folder). The receipt gives the node id and
the Windows workspace to pass as `forceNodeId` and the working directory. It never touches the installed worker, its
pairing or its updates; `worker-stop` (or the copy stopping) kills it and removes the folder, and says whether both
are gone. `worker-stop` also revokes the worker's node in the copy through its debugging port and waits (up to a
minute; the copy drops a dead worker's connection after about 30 seconds) until `remoteNodeList()` no longer lists it.
The token goes through the environment only, never a command line or a file.

A check that also needs a **signed-in AI tool** (the PC's Linux space has none, so a Plan Queue run is refused there) puts the
copy on the test Mac instead: `dev-app.js start --mac ...`, the same two settings plus `remoteNodesServerHost` set to the Mac's
own Tailscale address (find it with `dev-app.js shell --port <p> 'ifconfig | grep "inet 100\."'`; `0.0.0.0` also works),
then stop and start the copy with the same data folder, issue the token and run the same `worker-start`. The Mac reports its
address (only 100.64.0.0/10 is accepted) and proves the port listens on it; the Windows worker on the PC then joins that
address, and the receipt adds `copyComputer` and `coordinatorAddress`. `worker-stop` works the same, and `stop` of the copy stops
and revokes the worker first. If the copy was lost without a stop, the worker ends by itself 4 hours after it started (the next
copy started on the PC removes it).

A check of a **worker-side change with a real signed-in Claude, before it is released**, adds `--checkout-program` to
`worker-start`. The worker runs the program built from the checkout the command is run from (build the copy from the same
one) with the PC user's own AI tool sign-ins, instead of the installed worker's program. It signs nothing in and works
with `--tls`, but not with `--claude-stand-in`, `--test-browser` or `--codex-login-identity`. Once the node is connected
and lists its Claude sign-ins, the receipt adds `checkoutProgram` (commit, whether there were uncommitted changes, program
checksum; `--test-browser` and `--claude-stand-in` receipts carry it too, as their program and files also come from the checkout
the command is run from), `claudeLinearRun`, `claudeReplyOnly` (null means that program does not have it) and `claudeSignIns` (profile id
and state, never an identity). It lists what that worker can use, not permission to use it: which account a turn may run
on still follows the account rules.

A check of **test runs from a job on the worker** adds `--remote-checks` to `worker-start`. The worker gets a
test-machine config of its own naming the PC's Linux space, so `npm run test:quiet` and `npm run checks` in its jobs go
there; the PC user's real settings are never read or changed. `worker-linux-space status|off|on --port <p>` reads or sets
that config's test-runs switch: with it `off` the Linux space is still configured but switched off, and a full
`npm run test:quiet` in a job stops at once with the reason, while `npm run checks` still goes to the Linux space. The
next run reads the change, so nothing restarts. Switch it `on` again for the rest of the check; `worker-stop` removes it
all. It says nothing about the installed worker, which reads the PC user's own settings file.

A check that needs a worker which **reports Claude as signed in but does no real work** (Plan Queue placement, waiting,
limits: LT-B2a to LT-B2c) adds `--claude-stand-in [--stand-in-seconds <1-3600>]` to `worker-start` (default 120 seconds per
turn). The worker gets a `claude` of its own in its `home\bin` folder, which that worker (only a worker whose config asks for
isolated sign-ins) searches before any Claude installed on the PC. It answers `auth status` as signed in with a placeholder
account and, for each turn, waits that long and reports success changing nothing (`scripts/remote-checks/claude-limit-stand-in.js`).
The start then waits (up to 180 seconds) until the copy lists that sign-in, which is what the Plan Queue needs before it places a
job there, and puts it in the receipt as `claudeSignIn`; if the copy never shows it, the start exits 1 saying what the copy showed.
In the copy the sign-ins are in `remoteNodeList()`'s `data[i].capabilities.signIns`, not a top-level field.
Pipe the **bare** token: a script that prints the token as JSON gives it in quotes, which the copy refuses as "Invalid or
expired pairing token" (seen 10 December 2026). Before the PC is asked anything the start checks, by the token's hash, that
the copy holds it unused with at least 420 seconds left (the longest the PC may take to register the worker), and exits 1 saying
so if not.
No real login is copied and no provider is contacted. `worker-hold --port <p>` ends only that worker's processes (the copy sees
the computer go away after about 30 seconds, and keeps what it saved for it); `worker-resume --port <p>` starts it again from
its own folder as the **same node** (it keeps a worker that is still running and registered, ends anything else left in that
folder first, and succeeds only once the copy lists the node as connected); `worker-stop` still removes and revokes it. A live-test copy keeps its own test-machine
file at `<data folder>/remote-checks/config.json` (never the computer's real `~/.ai-orchestrator/remote-checks/config.json`).
Make the stand-in the copy's "test Mac" with this switched off, then use the copy's own Computers and Plan Queue controls:

```bash
node .../dev-app.js shell --port <p> 'mkdir -p "$AIO_DEV_USER_DATA_PATH/remote-checks" && printf "%s\n" \
  "{\"host\":\"stand-in-test-mac\",\"label\":\"the test Mac\",\"platform\":\"darwin\",\"nodeName\":\"lt-disposable-windows-worker\",\"useThisMac\":false}" \
  > "$AIO_DEV_USER_DATA_PATH/remote-checks/config.json"'
# then, over CDP at http://127.0.0.1:<p>, with the receipt's node id:
#   electronAPI.computersChangeQueueJobs({nodeId, change: {takesJobs: true, jobsAtOnce: 1}})      # B2c's limit
#   electronAPI.computersCheckQueueProject({nodeId, repoRoot})   # once the fixture run below has made the queue work in repoRoot
#   electronAPI.planQueueLiveTestFixtureStart({parentInstanceId, routing: {workers: ['claude'], verifiers: ['claude']}, workload: 'small'})
#   B2a: worker-hold, start the run, read the job's reason, worker-resume.  B2b: hold past ten minutes.  B2c: three jobs, limit 1.
```

Only the fixture folder named for the owned port is ever touched; the installed Harness's port 4878 stays refused.

### A Windows screen reader on a `--windows` copy — what NVDA announces, as text

A check that needs to know what a real screen reader says (a tooltip host, a badge, an icon button) starts the copy with
`dev-app.js start --windows --port <p> --data /tmp/aio-lt-<name>` (and `seed --port <p>` when no AI tool is signed in), then:

```bash
node .../dev-app.js sr-start --port <p>        # fetches NVDA, runs it, brings the copy's window to the front
# drive the copy over CDP at http://127.0.0.1:<p> as usual: focus the control before the one to test, then press Tab
node .../dev-app.js sr-log --port <p> [--after <n>]   # the speech lines, with their times; --after skips lines already read
node .../dev-app.js sr-focus --port <p>        # the window back to the front, if another program took it
node .../dev-app.js sr-stop --port <p>         # quits NVDA and deletes its folder; stopping the copy does the same
```

What it is: NVDA 2025.3.3 (pinned, its SHA-256 checked before it runs; NVDA 2026.2 and 2026.3.1 do not start on the PC
because Windows keeps an older `liblouis.dll` in System32), made as a portable copy inside the copy's own folder on the PC,
nothing installed, its settings and log in that folder, eSpeak as the voice. It logs every line it speaks, and `sr-log`
turns that into text. Verified on 26 November 2026: with focus on the composer's button before the Steer button, one Tab
logged `Steer current turn now button unavailable Write a message or attach a file or folder before sending`, and Escape
then Tab moved on to `Stop current turn` with no trap.

Things to know:

- **It speaks whichever window is in front, and the PC is shared.** A small recorder in the folder notes which program is in
  front; `sr-log` returns only speech from while the copy's window was in front (with a moment's margin either side) and
  counts the rest as withheld. If `sr-log` reports lines withheld that you expected, the copy's window lost the front: run
  `sr-focus` and repeat. NVDA's own log in the copy's folder holds everything it saw while running, including keys typed
  anywhere on the PC; `sr-log` never returns that, and `sr-stop` deletes it. Keep runs short and stop them when done.
- It refuses to start if another NVDA is already running on the PC (a second one makes a running one quit), and never
  signals an NVDA that is not its own.
- NVDA's two accessibility helper files stay loaded in a program it watched until that program exits. After `sr-stop` the
  copy's own window may keep them, and they go when the copy stops. If another program has them (the PC's Chrome did when it
  was in front as NVDA started), the copy's folder keeps three small files and the next `start`'s tidy removes the rest
  once that program has closed.
- It reads the Windows desktop, not Narrator or JAWS: use it for what the page exposes, not for how a particular reader
  words it.

#### A disposable worker, and a session's Plan Queue tools, in a copy on the test Mac

Done by hand on 30 November 2026 (evidence: the existing-blockers history file). For a worker that must join over verified
TLS (every worker sign-in route needs it, and a plain `ws://` copy never has it), and optionally with its own test browser, a
runner script does the work: `scripts/remote-checks/disposable-worker.js`, run through `dev-app.js shell --port <p> '...'` in a
copy started with `--mac`.

1. `prepare --port <p> --coordinator-port <n>` (n free, not 4878): makes a one-day certificate authority and a loopback server
   certificate under `<data>-tls` (the authority's key is deleted once it has signed) and saves the copy's remote-node
   settings (on, `127.0.0.1`, `<n>`, custom certificate, require TLS). Stop and start the copy with the same `--data`, then run
   `dev-app.js shell --port <p> 'npm run build:worker-agent'`.
2. `start --port <p> --coordinator-port <n> [--codex-login-identity <email>] [--test-browser [--chrome-path <absolute path>]]`:
   refuses unless the server answers TLS that certificate verifies, issues the pairing token inside the copy (it reaches the
   worker's environment only, never a file, a command line or the output), starts a worker with a fresh home `<data>-worker`
   whose own environment trusts that one certificate, and prints `AIO_DISPOSABLE_WORKER_RECEIPT` (`verifiedTls`, node id, the
   node's capability names). `--codex-login-identity` writes the worker-local Codex sign-in policy, as `worker-start` does.
   `--test-browser` also gives the worker a test-owned Chrome for Testing carrying the Browser Gateway extension (the recipe
   in "A test-owned browser relay" below, done for you): the pinned build is fetched into `<data>-worker/cft` unless
   `--chrome-path` names one, the config gets browser automation and the extension relay, the start waits until `remoteNodeList()`
   shows the node with browser automation, `hasExtensionRelay` and `extensionRelay.testBrowser.state` of `running`, and the
   receipt adds those fields with `signedIn: false`. Stable Chrome, Windows and a data folder whose relay socket path passes
   100 bytes are refused. A failed start undoes itself, naming the worker's own reason when it refused the browser.
3. `stop --port <p>`: stops the worker only if its command line names its own config, ends a browser a killed worker left behind
   only if its command line names the worker's own profile, revokes its node, removes the worker folder (Chrome for Testing
   included) and the certificates, and says whether each happened (exit 1 when any could not be confirmed).
4. With `--test-browser`, `--sign-in-tab` also has the worker serve and share a sign-in page that holds no secret, and
   `--as-test-mac` registers the worker as `ct-test-mac`, the only way a live-test child started with browser tools can
   drive it (see the capability repair runbook).

**A Windows PC worker over the same verified link.** The worker above runs on the copy's own computer. To put a Windows worker
on the PC (the Windows Browser Gateway session of the Codex device-login check) on a `--mac` copy, add `--tailnet-address <the
Mac's own address, 100.64.0.0/10>` to `prepare` (the certificate then also names that address and the copy listens on it, not on
loopback), stop and start the copy, issue a pairing token in the copy, and pipe it to `dev-app.js worker-start --port <p>
--coordinator-port <n> --tls [--codex-login-identity <email>] [--test-browser]`. `--tls` first runs `disposable-worker.js check-link --port <p>
--coordinator-port <n> --tailnet-address <a>` in the copy (refused for any other address; proves the server answers TLS the
authority verifies for that address; prints the authority's public certificate in `ca`), reads no token until that passes, and
sends only that certificate to the PC with the start. The PC worker saves it under its own folder (`tls\ca.pem`), trusts it for
its own process only, and writes `wss://<address>:<n>`. Before it starts, the Windows side proves its own check holds: a probe
from its own Node environment connects to the copy's address with the authority and is refused without it (a computer setting that
turns certificate checks off is removed for the worker). The receipt has `verifiedTls: true` and `coordinatorUrl` only when the
Windows side reports that proof and the copy itself then lists the node connected (heard from in the last 25 seconds); a start that
was asked for `--tls` and got no such answers fails and says to run `worker-stop`. A worker already running is joined again only
when the same proof holds at that moment. `--tls` is refused for a copy on the PC. Without `--test-browser` this worker has no Browser Gateway relay and no
browser. With it (see "A test-owned browser and relay on a disposable Windows PC worker" below) it has its own Chrome for Testing
and a relay that never uses the PC's real workers' registrations. Stop with `worker-stop --port <p>` (folder, certificate and node)
and then `disposable-worker.js stop --port <p>` in the copy (the Mac's certificates).

It signs nothing in and copies no login. The worker's browser starts signed out and its home has no AI tool signed in. Signing
the browser in to a test identity (for example OpenAI for the Codex device login) is a separate step through the Browser Gateway's
secure credential route and its approvals for that exact account, on that node's tab; this script never types or reads a secret.
The plain `ws://` recipe below still serves checks that need no sign-in.
The test Mac already runs James's own worker, so this worker must never be started with its default config or home.

1. Save `remoteNodesServerPort` (free, not 4878), `remoteNodesServerHost` `127.0.0.1` and `remoteNodesEnabled` `true` in
   the copy, then `stop` and `start` it with the same `--data`. A restart deletes `dist/worker-agent`, so run
   `dev-app.js shell --port <p> 'npm run build:worker-agent'` after every start: the worker is then built from the copy's
   own snapshot.
2. Issue the pairing token **on the test Mac**, from a script run through `shell` that calls the copy's own debugging port
   (`remoteNodeIssuePairing`) and starts the worker with the token in `AIO_WORKER_TOKEN` only. The token never reaches this
   Mac, a command line or a file. Start the worker detached (`perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV'`, output to
   files), because `shell` kills its whole process group when it ends. Use a fresh `HOME`, a `--config` of its own (new
   UUID, `workingDirectories` of one scratch folder, the copy's port) and `maxConcurrentInstances` 2.
3. Never run `dist/worker-agent/index.js` with `--help` or any unknown flag: it ignores the flag and starts a worker from
   the default config (it exited here only because James's worker held the lock).
4. A fresh `HOME` has no sign-ins. Which AI tools it finds depends on the `PATH` it inherits, so read
   `supportedClis` from `remoteNodeList()` (on 22 December 2026 the `disposable-worker.js` worker on the test Mac
   reported Codex and Copilot). Do not copy a login into it. Without a sign-in a session on it can run only a scripted
   stand-in `claude` placed first on that worker's `PATH` (label any result "scripted stand-in", never a provider
   result); `node` shebang, answers `--version`/`--help`, replies `OK` in stream-json.
5. Stop it by the recorded pid only after checking that its command line names your config path, revoke its node with
   `remoteNodeRevokeNode` (a killed worker still shows `connected` for up to about 30 seconds), and delete its folder.
   Restarting the same config without a token reconnects it; a session that was on it stays in `error` until
   `restartInstance`.

To prove which Plan Queue tools a session really has, speak the orchestrator-tools RPC as that session instead of asking a
model: read the session's own `AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET` and `..._CAPABILITY` from `ps eww` (only
sessions of your own disposable copy, on the same computer; never print the capability), then write one newline-ended
`{"jsonrpc":"2.0","id":1,"method":"orchestrator_tools.plan_queue_start","params":{"instanceId":…,"capability":…,"payload":{…}}}`
line to the socket. An ordinary session reaches the handler (an unlisted or relative `workspace` and a bad `kind` are each
refused in words, and the persisted run count does not change); a queue-spawned worker gets `plan_queue_start tool
unavailable`, and the same for `plan_queue_set_aside`, `plan_queue_set_aside_clear` and
`plan_queue_authorize_capability_repairs`, while `plan_queue_status` answers. Queue workers last about a minute on a small
fixture, so run all calls in one go. `planQueueLiveTestFixtureStart` runs need the starter session to be idle, and at most
three fixtures can exist: remove finished ones first.

#### A test-owned browser relay on a disposable worker (test Mac)

A worker's heartbeat is not browser readiness. To preflight Browser Gateway against a disposable worker only, give that
worker its own browser. Source: `src/worker-agent/worker-test-browser.ts`. It works on a Mac or Linux worker started
from a **non-default home** (the recipe above) and refuses the default home. On Windows use the PC recipe below: the
native-host registry there is machine-wide and the PC's workers hold the `..._relay` and `..._relay_home_base` entries.

1. Get a Chrome for Testing or Chromium build. Stable Chrome 137+ ignores `--load-extension` and the worker refuses it by
   path. Use one already on the computer, or install a pinned one into the check's own folder:
   `npx --yes @puppeteer/browsers install chrome@<version> --path /tmp/aio-lt-<name>-cft` (a download from Google's Chrome
   for Testing storage; delete the folder in cleanup). Note the executable's absolute path.
2. Keep the config file in a folder that is **not** `$HOME/.orchestrator`, even with `HOME` overridden (for example `<home>/cfg/worker-node.json`). The worker's home is the config file's folder, and `isDefaultWorkerHome` compares it with `os.homedir()/.orchestrator`, which follows the overridden `HOME`, so the recipe's `.orchestrator` location is refused with `test_browser_needs_disposable_home` (seen 7 December 2026). Also pick the Chrome folder by the `mac_arm-*` (or `mac_x64-*`) directory name, because `@puppeteer/browsers` leaves a hidden `.metadata` folder beside it. In the disposable worker's own config file (never the real one; the coordinator cannot set this) add
   `"extensionRelay": { "enabled": true, "legacyNameRegistration": false, "testBrowserPath": "<absolute path>" }`, then start
   the worker as in the recipe above, from the copy's own build (`npm run build:worker-agent`, so the extension folder
   `resources/browser-extension` sits beside it). **Keep the config out of `<HOME>/.orchestrator`.** The worker's
   "default home" is `$HOME/.orchestrator` read after any `HOME` override, so the recipe's own layout
   (`HOME=/tmp/x`, config in `/tmp/x/.orchestrator/`) is the default home and the worker refuses the browser with
   `test_browser_needs_disposable_home` (seen 7 December 2026). Put the config in another folder, for example
   `/tmp/x/home2/worker-node.json`, and keep `HOME=/tmp/x` so the real `~/.orchestrator` is still untouched.
3. On connect the worker writes its relay manifest into `<home>/test-browser/profile/NativeMessagingHosts` (the folder that browser reads for its
   own profile; no real manifest is touched, though Chrome also reads the system-wide folder, which is never written), starts the browser headless on that profile with the
   unpacked extension, and records `<home>/test-browser/owner.json`.
4. Read it back: `remoteNodeList()` in the copy shows the node with `hasExtensionRelay: true` and
   `extensionRelay.testBrowser.state` of `running`; `extensionRelay.lastExtensionContactAt` appears once the extension
   polls. A `refused` or `failed` state carries a stable reason (for example `test_browser_must_not_be_stable_chrome`).
   Only then run Browser Gateway discovery, health, preflight and tab list against that node, twice, and read the
   forwarder log lines.
5. Stopping the worker stops the browser and deletes `<home>/test-browser`. After a kill, the next start of the same
   home signals the old browser only if its command line still names that profile; with no restart, kill the pid in
   `owner.json` after the same check, then delete the worker's home and the Chrome for Testing folder, and revoke the node.

##### A test-owned browser and relay on a disposable Windows PC worker

Source: `scripts/remote-checks/dev-app.js` (`worker-start --test-browser`), `scripts/remote-checks/remote-run.sh` (`WINWORKER_PS`),
`src/worker-agent/worker-test-browser.ts`, `worker-test-browser-extension.ts`, `worker-home.ts`. Added 18 December 2026 for the
Windows Browser Gateway leg of the Codex device-login check (capability `windows-disposable-browser-gateway-relay`).

Windows lets Chrome find a native host only through `HKCU\Software\Google\Chrome\NativeMessagingHosts`, one folder for the whole
user, where the PC's real workers hold `..._relay` and `..._relay_home_base`. So the disposable worker never uses those names:

- its worker names its relay `com.ai_orchestrator.browser_gateway_relay_test_<12 hex digits of its home>` (`workerTestBrowserRelayHostName`)
  and registers that one entry, pointing at a manifest inside its own folder. An entry under that name that already points at
  another manifest is left alone: the relay reports `registration: contested` (`foreign_registry_key`) and the start fails;
- its Chrome for Testing (the pinned 159 build, fetched by `npx @puppeteer/browsers` into `<fixture>\cft`, never stable Chrome) loads a
  private copy of the extension, `<fixture>\home\test-browser\extension`, whose third bridge name is rewritten to that name. A build
  with no such bridge is refused (`test_browser_extension_has_no_test_bridge`) and the real extension folder is never edited;
- the worker program is the checkout's (built and sent like a stand-in worker's), and so is the extension: `resources/browser-extension`
  of the checkout you run the command from (never the folder `dev-app.js` is in, so the main checkout's script sends a queue worktree's
  program and extension when run from that worktree; the script and `remote-run.sh` are the tool, not what is tested) is sent packed, unpacked by the PC's Linux side (plain files and folders only, `manifest.json` at the top), and the
  Windows side answers with the hash of what it was sent, which must match and is in the receipt as `testBrowser.extensionSha256`. A
  running worker is joined only when its program and extension are the same build. The program's build id is named from its own
  content (`nameBuildByContent` in `dev-app.js`), so the same checkout sends the same bytes and a repeated start joins. A start that
  ends an earlier worker for the port (another build, say) revokes that worker's node in the copy; the receipt lists the earlier
  workers' nodes as `replacedNodeIds` with `replacedNodeRevoked`. When one could not be revoked the start exits 1, keeps the new worker
  and prints the command that removes it. The PC keeps every earlier node it replaced on the port (also one a start cut off part way
  had ended) until the copy goes, and every later `worker-start` and `worker-stop` of the port names them all again and revokes them
  (the PC cannot tell that an answer arrived; revoking a node twice changes nothing).

Start the copy on the test Mac (`--mac`), prepare the verified link as in the previous section, issue a pairing token, then
`dev-app.js worker-start --port <p> --coordinator-port <n> --tls --test-browser < token` (add `--codex-login-identity <email>` for the
sign-in route). The start waits (up to 7 minutes: the browser is fetched) until the copy lists the node with browser automation, the
relay, `extensionRelay.testBrowser.state` `running` with its sign-in tab shared, `extensionRelay.registration` `ok` or `repaired`, and the
copy's own Browser Gateway health (`browserGetHealth`, `remoteExtensions.nodes`) showing that node's channel `fresh` with `commandsDeliverable`
and a request from the extension that reached the copy after everything else was ready (`coordinatorPollAgeMs`, on the copy's clock). The
worker's `extensionRelay.lastExtensionContactAt` proves nothing here: the relay stamps it before forwarding, so it moves on while nothing
reaches the copy (`relay_not_forwarding`). The receipt's `testBrowser` carries `channelState`, `commandsDeliverable`, `hostEntry`, `extensionSha256`,
`signedIn: false` and `installedRelayUnchanged: true` (the real workers' three entries and the manifest files they name, hashed, read before
and after). A start that falls short of any of this, after the worker came up, stops the worker, removes its folder and entry and revokes its
node; it says so, or that the clean-up could not be confirmed.
Then run Browser Gateway health, preflight and the tab list against that node, as for the Mac recipe above.

`worker-stop --port <p>` ends the worker and every `node.exe`, `cmd.exe` and `chrome.exe` whose command line names the fixture
folder, deletes the registry entry (only the one its own worker registers, exactly as it registers it: the host name worked out
from its home, whose value is plain text (`REG_SZ`) that is, character for character, that home's own manifest path; any other
entry, even one pointing into the folder, one of another value type such as `REG_EXPAND_SZ`, or one that differs only by case, a
soft hyphen or a trailing dot, is left alone), then the folder. The receipt says `registryGone` and `installedRelayUnchanged`;
`registryGone` and `folderGone` are false while any entry under that host name remains, one it left alone included, and the runner reports
the stop as not clean if the real entries changed. The folder holds the node id and the real entries' baseline, so it is kept until the
processes and the entry are confirmed gone (a registry that cannot be read keeps it), and a start for that port refuses to make a new
worker over it. A stop that is not clean keeps the PC's record of the worker, so the copy's own stop
asks again; if that is not clean either, a `winworker-<port>.remote` mark (`copy-stopped`) has the next start's tidy on the PC retry it. Not proved by this: that a person can sign in on that browser, the device login
or its approvals, or anything in the PC's everyday Chrome profiles.

##### Opening a tab no gateway session shares, in that test-owned browser

To check what Chrome and the extension do with a tab the Browser Gateway never shared (for example the sign-in prompt of a
protected site), use the `probe_test_browser_unshared_tab {node, url, waitMs?}` tool against the disposable worker once its
`extensionRelay.testBrowser.state` is `running`. Source: `src/worker-agent/worker-test-browser-probe.ts`. It drives the
browser over the worker's private DevTools pipe (no port), the same one the control action uses, so it also works with
`testBrowserSharedTab` on; a browser whose pipe has closed refuses with `test_browser_devtools_unavailable`.
The worker opens a NEW tab there, navigates it, and reads the extension through its own service worker with one fixed script
(nothing the caller sends is evaluated; Chrome's own component extensions also run a `background.js` worker, so it
tries each until one holds the Harness extension's state). It returns the page's status and challenge scheme, Chrome's
network error when the navigation failed (`navigation.errorText`), whether the tab is in the
extension's shared-tab inventory, controlled or observed by the gateway, whether a challenge is recorded for it or would be
reported to the gateway, and `tabHeldOnPromptPage` (the extension's own test for Chrome's blocked-on-prompt page). It then
closes the tab and reports `tabClosed`. Refused: a node with no running test-owned browser (so never a real browser
computer's Chrome, and never Windows), a second probe at once, and any URL that is not http(s) or carries a user name or
password. It makes **no image of Chrome's own dialog**: the browser is headless and the debugging protocol cannot capture
browser windows. A check that needs the dialog's **text** can get it on the test Mac without Screen Recording permission
(proved 22 December 2026): run a **headed** Chrome for Testing there with its own throwaway `--user-data-dir`, a loopback
`--remote-debugging-port` and the copy's `resources/browser-extension`, open the URL in a new tab, then open
`chrome://accessibility` in a **new window** and click "Show accessibility tree" on the row for the fixture's browser
window. That is Chrome's own window tree and includes the `dialog ... name=Sign in` subtree with its labels, fields and
buttons. An image of the dialog is still a human or desktop-capture step. A fixture that answers `401` with
`WWW-Authenticate: Basic realm="x"` is enough (for example a one-line `node:http` server on the worker's loopback; stop it
in cleanup). Check it answers (`curl -si http://127.0.0.1:<port>/` shows `401`) right before the probe: a fixture started
in the background of a shell that has since exited is usually gone. Headless Chrome for Testing 159 gives up on the
challenge, so a working fixture returns `status: 401`, `challengeScheme: "Basic"` and
`errorText: "net::ERR_INVALID_AUTH_CREDENTIALS"` (measured 10 December 2026). No status with
`errorText: "net::ERR_CONNECTION_REFUSED"` means nothing was listening; `tabHeldOnPromptPage` is still true then, because
Chrome's network error page passes the extension's prompt-page test too.

##### A shared sign-in tab on that browser (saved-login requests, browser-channel outage)

Source: `src/worker-agent/worker-test-browser-shared-tab.ts`. To try saved-login access on a shared tab without touching
the real `windows-pc` browser, add `"testBrowserSharedTab": true` beside `testBrowserPath` in the same disposable config
(file only; the coordinator cannot set it). The worker then starts the browser with `--remote-debugging-pipe` (inherited
pipes, no port), serves a local sign-in page on `127.0.0.1` (a username box and a password box, no secret, posts
nowhere), opens it, and shares it by sending the extension its own `share_active_tab` message (what the popup's Share
button sends), retrying about once a second for up to a minute until the relay has a coordinator.

1. Read it back: `extensionRelay.testBrowser.sharedTab.state` in `remoteNodeList()` is `pending`, then `shared`
   (`failed` carries a stable reason such as `shared_tab_no_recipient` or `cdp_timeout:<method>`). The tab then shows in
   the copy's Browser Gateway tab list for that node as an `existing-tab:` profile on `http://127.0.0.1:<port>/`.
2. In the copy, `browserAllowSharedTabCredentialFill` must be `true` (a setting in that copy only).
3. File the request as a session of the copy: `createLiveTestQuestionSession()`, then speak
   `orchestrator_tools.browser_credentials.request` as that session (the socket recipe above), with `purposes: ["register"]`
   so no password-manager item is needed, and that tab's `profileId`/`targetId`. Read the exact payload from
   `BrowserCredentialsCliRequestPayloadSchema` (`src/main/mcp/browser-credentials-cli-contracts.ts`).
4. Outage: pause the worker process (`kill -STOP <worker pid>`, after checking its command line names your config) until
   the copy's roster shows the node disconnected (about 30 s), click Approve, and read that the request stays pending with
   `operationError: computer_offline`. `kill -CONT <worker pid>`, wait for `connected`, approve again. A restart is not a
   recovery here: the browser dies with the worker and the tab is then gone (`target_closed`).
5. Closed tab: close the shared tab (the gateway's own close-tab tool on that target) and approve; expect `expired`, the
   owner session's expiry message and the approvals panel dropping the request. Stopping the worker removes the browser,
   the page server and `<home>/test-browser`.

Steps 3 to 5 are the recipe for the originating check; they were not run when this was written. Record anything that
differs in the check's evidence.

#### Two browser-ready disposable computers, and calling the gateway as a chosen session (test Mac)

For a check about how browser work is shared between computers. Source: `scripts/remote-checks/gateway-balance.js`, run on
the copy's own computer through the runner's shell (which gives it the copy's data folder). Proved on the test Mac on 9
December 2026 with a Chrome for Testing 159 build. Start the copy with `start --mac` (a worker's test browser is refused on
Windows) and a short data folder name (the workers' relay sockets must fit macOS's 104-byte limit; `start` refuses a long one).
Each step is `dev-app.js shell --port <p> 'node scripts/remote-checks/gateway-balance.js <action> ...'`.

1. `prepare --port <p> --coordinator-port <n>` (a free port, not 4878) saves the settings the copy reads only at launch:
   remote nodes on, loopback only, browser work offloaded to connected computers. Then `dev-app.js stop` and `start` the
   copy again with the same `--data`. Without this the copy sends browser work to its own local browser.
2. `start --port <p> --coordinator-port <n>` (`--count 3` for three; `--chrome-path` to use a build already there) installs a
   pinned Chrome for Testing under `<data>-gw/cft`, builds `dist/worker-agent` from the copy's files if it is missing, and
   starts the workers, each with its own `HOME`, a config outside `<HOME>/.orchestrator`, a workspace, a log, browser
   automation on (that is what makes the copy count it as a browser computer; its own Chrome only launches when a session
   runs on it, and none does) and a test browser. Their Computers choice is "no agent sessions". It returns only when every
   node reports a connection, browser automation and a `running` test browser; otherwise it undoes everything and says which
   worker and why. The last line, `AIO_GATEWAY_BALANCE_RECEIPT`, lists the node ids and names.
3. Make two or more sessions in the copy (`electronAPI.createInstance`, a provider the computer has, `browserToolsMode`
   `eager`) and note their instance ids. The helper finds a session by the exact instance id in the environment of a process
   of this user (the browser tools' forwarder), reads that session's gateway socket and capability, and never prints them.
4. `call --port <p> --session <id> --method browser.find_or_open --payload '{"url":"http://127.0.0.1:<fixture port>/a.html"}'`
   speaks the gateway as that session. Only `browser.health`, `list_targets`, `preflight_target`, `find_or_open`,
   `select_target`, `navigate`, `snapshot` and `close_tab` are accepted, only for loopback pages, and only for a socket
   inside the copy's own folder. The gateway applies its own approvals as always. Read `nodeName` in each reply. Serve the
   fixture pages yourself on loopback (for example `python3 -m http.server <port> --bind 127.0.0.1`, stopped afterwards).
   The balancer sends a session to a computer that already has a tab on the same website, so to see two sessions land on
   different computers give them different websites (`127.0.0.1:8765` against `localhost:8765`); a follow-up from the same
   session stays; a request carrying `"computer":"<name>"` goes there.
5. `pause --port <p> --node <id>` and `resume` set that computer's pause the way the Computers page does, for a node this
   runner started only: with one paused, a new session lands on the other.
6. `stop --port <p>` stops the workers (only processes whose command line names their own config), revokes their nodes,
   removes the runner's Computers choices, ends the browsers and deletes `<data>-gw`, Chrome for Testing included; it says
   what it could not confirm and then leaves that folder. Run it before stopping the copy, then stop your fixture servers.

##### Two Chrome profiles on one disposable computer

For a check about choosing between Chrome profiles on one computer (`chromeProfile`), without opening anything in a real
browser. Used on the test Mac on 16 December 2026. After step 2 above, start a second Chrome for Testing for the first
worker, detached so it outlives the `shell` command:

- the `chromePath` from `<data>-gw/state.json`, with the flags `worker-test-browser.ts` uses (`--headless=new`,
  `--load-extension` and `--disable-extensions-except` naming the copy's `resources/browser-extension`,
  `--use-mock-keychain`, `--password-store=basic`, `about:blank`);
- its own `--user-data-dir`, for example `<data>-gw/n1/cfg/second-chrome-profile`, into which you first copy that worker's
  `test-browser/profile/NativeMessagingHosts` folder.

It connects to the same relay with its own extension install id, which the gateway treats as a second Chrome profile.
`find_or_open` with `chromeProfile: "deadbeef"` names the ids that are connected (only the first one before you start
the second, so you can tell them apart). Give each profile a second shared tab before `close_tab`, which refuses a
window's last shared tab. `stop` does not know about this browser: end its process group first, because `stop` deletes
its folder.

**Restarting Chrome for a check.** This second browser is also the way to see what survives a Chrome restart, because its
profile folder outlives the process (a worker's own test browser loses its profile with the worker): send it SIGTERM, wait
until the process has gone, start it again with the same `--user-data-dir`, then `find_or_open` the site with the same
`chromeProfile`. That clears `chrome.storage.session` and keeps `chrome.storage.local`. `stop-service-worker` keeps both, so
it cannot show the deeper-read refusal on a site whose protection lifted by itself. Used on the Windows PC's Linux space on
31 December 2026; there, put a `google-chrome` link to the Chrome for Testing build first on `PATH` and pass `--chrome-path`
to `gateway-balance.js start`, or the workers do not count as browser computers.

**A session that calls the browser tools itself, with no real AI.** Run `opencode-fixture.js install`, `start` and `stop` (which
leaves its config pointing at 127.0.0.1:18795), then serve your own scripted model on that port. OpenCode 2 offers the
gateway tools only inside its `execute` tool, so have the model call `execute` with
`return await tools["browser-gateway"].browser_evaluate({...})`. Create the session with `browserToolsMode: 'eager'` and
`yoloMode: true`. It shows the tools' real answers and the real wake-up message, never what an agent would decide to do.

### The phone app, in a simulator on the test Mac

James, 8 November 2026: no physical iPhones or iPads, test on the simulator. Proved on 22 December 2026 (pairing, Loops,
Resume).

1. Start the copy with `--mac --remote-only`. In its checkout (`dev-app.js shell`), with `/opt/homebrew/bin` on `PATH` and
   `LANG=en_US.UTF-8`, run in `apps/mobile`: `npm ci`, `npm run build`, `npx cap sync ios`; delete the
   `CapacitorMlkitBarcodeScanning` line from **that checkout's** `ios/App/Podfile` (no Apple-silicon simulator slice),
   `pod install` in `ios/App`, then `xcodebuild -workspace ios/App/App.xcworkspace -scheme App -sdk iphonesimulator
   -destination 'generic/platform=iOS Simulator' ARCHS=arm64 CODE_SIGNING_ALLOWED=NO -derivedDataPath <your folder> build`.
2. Make your own simulator (`xcrun simctl create`), wait about two minutes after its first boot, install the `.app`.
3. In the copy set `mobileGatewayEnabled` true, `mobileGatewayBindInterface` `tailscale` and a free `mobileGatewayPort`.
   `mobileGatewayIssuePairing()` gives the code: pass `{v:1,host,port,pairingToken}` over stdin into a `MAESTRO_CODE`
   environment variable (never a command line), and have Maestro use "Paste connection code".
4. The thin-client WebSocket is on by default (port 4880; if another copy holds it, set `thinClientWsPort` and restart).
   Its token is `ipcAuthToken` from `electronAPI.appReady()`. The page itself could not open the socket, so connect from a
   Node script on the copy's computer and keep the token in memory.
5. Clean up: the simulator, build folder, Maestro output, and `apps/mobile`'s `node_modules` and `Pods` in the checkout.

### Signed test package — for packaged behaviour without the real profile

Use the same remote runner with `start --packaged --port <owned-port> --data /tmp/aio-lt-<owned-name>`.
It builds the normal signed directory package in its owned copy and starts it with a validated private profile;
it neither installs nor publishes the app. Keep its launch and runtime receipts. Use `--checked-tree` when a
checker must prove the running build matches its reviewed checkpoint. Follow the
[capability-repair runbook](livetest-capability-repair-runbook.md) for signing credentials and cleanup.
Do not substitute a fake home or symlink a keychain to obtain profile isolation.

### Installed production app — only for checks requiring the real profile

`/Applications/Harness.app` has **no debug port**. Use it when a check specifically needs the real
profile: the 2.9 GB RLM corpus, real archived history, the live `windows-pc` worker, real long-lived
sessions. What you can drive there:

- **Automations** (`create_automation` with `runAt` + `provider` + `workingDirectory`) — the only
  agent-reachable way to spawn a real provider session in the packaged app.
- Read-only assertions against `~/Library/Application Support/harness/{logs/app.log,
  conversation-ledger/conversation-ledger.db, rlm/rlm.db}`.
- Orchestrator MCP (settings, remote nodes, file transfer), browser-gateway MCP, verified `kill -9`.

**Automations deliver their prompt as the instance's *initial prompt at spawn*.** That path does not
run `buildInputContexts`, so it never triggers RLM/unified-memory/skill retrieval. Any check about
context injection, skill activation or send-time behaviour **cannot** be tested via an automation —
use the dev app and a real `sendInput`.

---

## 4. Gotchas that will cost you time

| Symptom | Cause / fix |
| --- | --- |
| `ERR_DLOPEN_FAILED` running any script that opens a DB | `better-sqlite3` is built for Electron's ABI. Run under Electron's node: `ELECTRON_RUN_AS_NODE=1 npx electron ./node_modules/tsx/dist/cli.mjs scripts/…`. **Never rebuild the module** — it breaks `npm run dev`. |
| A signal/`computed` is right but the DOM never changes; a toast/banner "never renders" | The dev-app window is occluded, so rAF never fires and the zoneless scheduler never flushes. **Not a product bug.** Enable focus emulation (above) before asserting on the DOM. |
| `terminateInstance('id')` fails with `expected object, received string` | Most IPC takes an object: `terminateInstance({instanceId})`, `sendInput({instanceId, message})`, `compactInstance({instanceId})`. |
| A provider swap you expected to be refused succeeds | `antigravity` is **detected and available** even though `command -v antigravity` finds nothing. For a guaranteed local refusal use `gemini` — a valid `CliType` deliberately excluded from `SUPPORTED_CLIS`. |
| Dev-app log lines appear in the production log | Historical builds selected their profile after importing loggers. Current `main-process-entry.ts` sets the validated profile before importing the app. Read logs through the owned remote runner and verify the runtime receipt's profile; production-log contamination on a current build is a defect, not an expected testing shortcut. |
| Renderer behaves unlike current source | A pre-existing `ng serve` may be days old. Either restart it or treat renderer-side conclusions as provisional. Main-process answers (IPC results, DB rows) are unaffected. |
| `window.ng` is `undefined`, so no component, store or router is reachable | You served a **production** renderer build. `ng build --configuration production` strips the debug global; `ng build --configuration development` (~14 s) keeps it. Without it you cannot click a real button or read a real signal, only the preload API — which is exactly how a broken renderer→preload seam gets missed. |
| The app reloads into a 404 page after `location.reload()` | Whatever is serving `dist/renderer/browser` has no SPA fallback (`python3 -m http.server` does not), so a deep link like `/skills` 404s. Serve it with a fallback to `index.html`, or drive routing through the Angular router instead of reloading. |
| Dev app won't start | `harness-dev` is single-instance. Check for a stale `SingletonLock` and any existing `electron .` process. |
| A session the dev app starts (a Plan Queue worker, say) calls a Harness tool and the answer comes from the real app ("Plan queue item not found") | The dev app inherited `AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET`, `AI_ORCHESTRATOR_INSTANCE_ID`, `AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_CAPABILITY`, `AIO_MCP` and `CLAUDE_CONFIG_DIR` from the Harness session whose shell launched it, so its sessions' tool bridge points at the packaged app. Launch the dev app with a clean environment: `env -i HOME="$HOME" USER="$USER" PATH="$PATH" TMPDIR="$TMPDIR" PORT=<port> AIO_DEV_USER_DATA_PATH=/tmp/<yours> <Electron binary> … --remote-debugging-port=<yours>`. Confirmed 2026-11-12 (worker-report live check). |
| Sessions the dev app starts have no Harness tools at all (spawn log: `Orchestrator-tools MCP not configured — aio-mcp SEA binary, RPC socket or instance capability missing`) | A worktree has no `dist/aio-mcp-cli-sea/aio-mcp` until you run `npm run build:aio-mcp-dist` (about a minute). `build:main` alone does not make it. The builds can also rewrite `src/main/cli/adapters/codex/generated/app-server-protocol.gen.ts` to the installed Codex version; revert it with `git checkout` before you finish. A scratch repository's `main` also moves whenever a queue run lands, so reset it to its first commit between runs. |
| `sqlite3` says "command not found" mid-pipeline | `timeout` is not on macOS by default either. Avoid both in compound commands. |
| Killing a Codex CLI seems to kill unrelated sessions | It doesn't — `codex app-server` is **per-instance** (there can be 20+ parented to Harness). But gate every kill anyway (below). |
| The packaged app suddenly reports `localExtension: {state: "not_installed"}` mid-campaign | A batch's dev app took the machine's Chrome native-messaging manifest. It lives at `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.ai_orchestrator.browser_gateway.json`, is **machine-global**, and `AIO_DEV_USER_DATA_PATH` never isolated it — so the last app to start owns the local extension channel and the other one reports itself uninstalled with remediation text that wrongly blames the extension. Filed and fixed as LT-520 (packaged always wins; an unpackaged app declines unless `AIO_CLAIM_LOCAL_BROWSER_MANIFEST=1`). **Confirmed live 2026-08-25 and no longer a hazard:** the packaged app now claims the manifest at start-up, and seven dev apps launched afterwards all declined it, logging `Another Harness install owns the Chrome native-messaging manifest — leaving it alone`. You no longer need to restore the manifest, and deleting a `/tmp/aio-lt-*` profile can no longer break the user's local channel. If you *do* still see this symptom, check the manifest's mtime against your dev app's start time before assuming the fix regressed — and note a dev app deliberately has no local extension channel of its own, so `browser.health` from a dev app reporting no local extension is expected, not a fault. Remote (`windows-pc`) browser work goes over the worker relay and is unaffected. **One exception found 2026-09-20 (LT-540):** a *packaged* app in startup-smoke mode (`AIO_STARTUP_SMOKE=1` + `AIO_STARTUP_SMOKE_USER_DATA_PATH`) still claims the manifest and points it at its throwaway profile, because the claim gate reads `app.isPackaged` and the manifest path comes from `os.homedir()`, not `userData`. If you build and run a packaged app during a campaign, snapshot that manifest's sha1 first and restore it afterwards. |
| A tool call returns "requires approval" for the wrong machine | Browser-gateway prompts **once per session** about main-vs-worker routing ("Approve = run it here on the main machine. Deny = reroute…"). **Just retry the same call — the gate trips on the first browser-gateway call of the session whatever arguments you pass, and the second call is allowed.** Resolved 2026-08-19 in a fresh session, which is what the 2026-08-18 row said was needed to separate the two hypotheses: that day's "lead with `computer`, not `nodeId`" advice was right by accident. Measured 2026-08-19: first call *with* `computer: "windows-pc"` → gate; identical retry → allowed. So neither argument disambiguates anything; it is purely once-per-session. It is not a permanent block and needs no input from James, and clearing it implies no local-Mac work — a `computer`/`nodeId`-scoped call returns only that node's tabs. A whole browser batch was once written off as "structurally unreachable" on the original (inverted) advice. |
| Packaging from an AIO worktree produces an app that exits 0 instantly with no window and no log | electron-builder cannot walk a `<repo>/.worktrees/*` `node_modules`, which is a **symlink farm** into the root checkout. It logs `cannot find path for dependency` for ~120 packages, silently omits them from the asar, and the app dies on the first `require` that needs one (`Cannot find module 'ret'`, via `safe-regex2` ← `settings-validators.js`). To see the error at all you must pass `--js-flags=--max-old-space-size=8192` yourself: without it `startHarnessMainProcess` relaunches and `app.exit(0)`s before anything is printed. Fix: materialise the unresolved symlinks as real directories (`rm node_modules/<d>; cp -R "$(readlink …)" node_modules/<d>`) and repackage; repeat until the warning is gone (three passes, 124 → 38 → 5 → 0, on 2026-09-20). Not a product defect. |
| You need a running signed package on an isolated profile | Use the owned remote runner's `--packaged` route above. Its explicit live-test context validates profile ownership and executable identity before imports. Do not use the old fake-home/keychain-symlink workaround. Provider authentication must still be checked through the actual running package and selected account. |
| You need a hardened instance sitting in `error` with a sandbox-denial classification (WS13 checks 10/11) | Three sessions failed to find a lever because they tried to make the CLI crash on its own startup write. Don't. Stage it: give the hardened instance a **real** jail denial in its output buffer (ask it to write outside the writable roots — `Operation not permitted` lands in the buffer), make it busy, `interruptInstance`, then `kill -9` its CLI within ~35 s. `interrupt-respawn-handler.ts:413` sets `autoRespawnSuppressedUntil = requestedAt + INTERRUPT_FORCE_ABORT_MS + 5_000`, which is what forces the exit down the **terminal** branch (`instance-communication.ts:2196`) that calls `noteSandboxDenialOnExit`, instead of auto-respawning. Levers that do **not** work: a child instance (auto-terminated the instant its turn completes), `restartInstance` to exhaust `restartCount < 5` (returns `Illegal transition: initializing → busy` and wedges the instance), and repeated kills (the respawn circuit breaker backs off 10 s then 30 s and the instance is terminated at restartCount 4). |
| A session sits in `waiting_for_permission` while `permissionGetPendingBatch()` is empty | That list never holds a CLI tool's approval (nothing adds to it, LT-1460), so empty says nothing. Open the session and look for the card (`app-user-action-request`, button "Allow this once"), or search `app.log` for `[APPROVAL_TRACE]` and the instance id. Until the card is checked it is not a hidden prompt. Seen with a Codex session created without `yoloMode`, 22 December 2026. |
| A hardened spawn shows no `sandbox-exec` process in `ps` | Expected, not a bug. `buildSeatbeltCommand` returns `/usr/bin/sandbox-exec -p <policy> -D WRITABLE_ROOT_n=… -- <cmd>`, and `sandbox-exec` **`exec`s the target in place** — the jail survives, the argv does not. Any livetest step that says "`ps` shows the sandbox-exec invocation" is unobservable; assert on the `BaseCliAdapter: Spawning CLI under Seatbelt hardened mode` log line (it carries `grantedRoots`) plus an actual allow/deny write probe instead. |

### Host overload is the thing that will actually kill your run

Measured 2026-08-20. Eight batch agents died on the harness's 600s stream watchdog across two waves,
several while doing nothing heavier than reading files, and a full-suite run reported **18 failures
across nine unrelated spec files**. All nine passed **171/171 in isolation**, and none of them had
been modified. The cause was not the code, the API, or the agents:

```
load averages: 56.56  295.87  307.69
```

**Loadavg ~300, with memory fine at 78% free.** Pure CPU saturation. This is the same failure mode
already recorded in this project's history, where a loadavg of 290 killed healthy Codex sessions
through calm-weather watchdog timeouts.

What tipped it: an 8 GB-heap full suite (vitest spawns many workers) running at the same time as four
batch agents, their dev apps, the packaged app, a rebuild, and half a dozen loop agents the live app
was already running.

**Rules that follow, and they are cheap:**

- **Never run the full suite while batch agents are live.** It is the single biggest load contributor
  and it is exactly what the orchestrator is tempted to do "while waiting". Run it once, at the end,
  alone.
- **`uptime` before dispatching and before the suite.** Above ~30, wait, checking again every few minutes; never end
  your turn on it. The brief already says this; the point is that the *orchestrator* has to obey it too, not just the
  batch agents. This is about this Mac's own work: for a dev app copy, `dev-app.js start` checks every computer's load
  itself and waits when all are busy.
- **Do not diagnose a stall or a test failure without checking loadavg first.** Two hypotheses were
  wasted on this — API contention, then "no confirmed cause" — before anyone looked at `uptime`. The
  5- and 15-minute averages matter more than the 1-minute, which can look calm while the box is still
  digging out.
- **A failure that vanishes in isolation is a load artefact, not a flake to be retried.** Re-run the
  failing spec files alone before you touch anything; if they pass, the tree is green and the suite
  result is invalid, not the code.
- **Persist evidence incrementally.** A watchdog death under load costs whatever the agent had not yet
  written. Two agents lost a batch's worth of work this way; one had left an orphan register row with
  no section, and two more stalled mid revert-and-restore, which is the moment that leaves source in a
  reverted state.

### Safety gates before any `kill -9`

Snapshot pre-existing pids first, then require **all** of:

1. pid absent from the pre-campaign snapshot,
2. `ppid` equals the Harness main-process pid,
3. command line matches the expected CLI.

Refuse and abort otherwise. The packaged app hosts real user sessions and possibly the agent's own
session — never kill by pattern match alone.

---

## 5. Recording rules

The current backlog classification and operator punch-list live in
[`livetest-backlog.md`](livetest-backlog.md#environment-preflight--verified-2026-09-06).
Do not use `_scratch/livetest-matrix.md`, `_scratch/livetest-human-punchlist.md`, or an older dated
status report as present-tense authority; they are disposable or historical. Rebuild the current
matrix from active `*_livetest.md` files and the remediation register when the linked report ages.

“Needs James” is reserved for a real operator-only boundary: login/OAuth/MFA, credential entry,
TCC/System Settings, a hard-denied app, a physical device, destructive/release action, production
routing change, or an unresolved product choice. Local UI in general is not in that category: use
`windows-pc` first. After a failed preflight, report the result and ask whether to use the Mac,
wait or skip the browser step. Unattended campaigns must leave that step blocked; no answer means no. A
disconnected worker, missing fixture, open defect, absent read surface, or unimplemented feature is
a technical/external prerequisite, not a James action.

- **Per-check evidence** → the owning `*_livetest.md`, as a new dated `## Evidence run — <date>`
  section. Preserve prior dated sections; never rewrite history.
- **Reproduced defects** → `docs/plans/livetest-remediation-register.md`
  (index row + full section). The index row owns status; implementation notes go in the plan or
  livetest document that fixes it. Use `node scripts/next-lt-id.mjs --reserve` before adding the row. Reservations use the
  common root register and durable Git ledger; remote clones must ask the coordinator to reserve
  there. Never allocate from read-only output or delete reservations. See
  [defect identifier reservations](../defect-id-reservations.md). Read the archive only when an index row points there.
  Closed entries move to the archive with `npm run register:archive -- --apply`, which live-test jobs run when they finish.
- **Cross-cutting rollup** → `docs/plans/livetest-backlog.md` (update in place). **Not
  `_scratch/`** — that is disposable and the user will not find it there. `_scratch/` is fine for
  the working matrix and scratch scripts.
- **A quoted main-process log line needs a source that outlives the run.** Redirecting Electron's
  stdout does not capture every structured log. Current startup selects the isolated profile before
  importing loggers. Read its logs through the owned remote runner, copy the redacted slice into the
  evidence directory before cleanup, and retain its timestamp and run/instance identifier. Removing
  the owned profile removes its logs; a citation to a temporary path alone is not retained evidence.
- **Running a doc as a Plan Queue item:** an item that reproduces no defect legitimately ends with
  **zero commits** on its branch. That is not lost work — the coordinator reads the untracked
  document from the root checkout and puts its `_completed` copy into the landing commit itself
  (`prepareClosedDocuments` → `buildLandingCommit`, `src/main/plan-queue/plan-queue-doc-close.ts`,
  `plan-queue-squash.ts`), and only after a verifier PASS. Do not copy the document into the
  worktree or commit it yourself.
- **Never** rename a doc `_livetest_completed.md` unless *every* check in it passes with current
  evidence. Partial passes stay open with the residual stated plainly.
- **Never** add content to a file already named `_completed`.
- Don't commit. Don't create branches or worktrees.

A pre-commit hook now **enforces** the last point across every project: staging any `_spec.md`,
`_spec_planned.md`, `_plan.md` or `_livetest.md` is refused. See `~/.config/git/hooks/README.md`.
If you hit it, that is the rule working — rename to a closed state or unstage; don't reach for
`--no-verify`.

To confirm coverage at any time (it tests the hooks for real rather than inspecting config):

```sh
sh ~/.config/git/hooks/verify-guard-coverage.sh
```

Be precise about confidence. "Exists in source" is not "runs on this path". If a probe fails,
establish whether the *feature* is broken or your *call* was wrong before writing it up — the
2026-07-26 session nearly filed a bogus "IPC broken end-to-end" finding that was actually a stale
renderer bundle plus an unused preload wrapper.

### Nightly run and the lines under a check

Harness runs the open live-check files by itself each night. A saved job, `Nightly live checks`
(`0 21 * * *`), has one session call `plan_queue_start` with `kind: "livetests"` and
`window_ends_at: "01:30"`; Harness then ends the run at 01:30 itself, on the test computers only
(never this Mac). A job the end time cuts off is discarded the same night when its branch holds
nothing.

Two lines under a check tell the run what not to try again. A worker writes them directly under the
check (and ticks the box of a check that passes):

- `> Needs you (<date>): <what is missing>` for a check that waits for James or for something only
  he can supply.
- `> Failed (<date>): LT-<number>` for a check that failed and whose defect was filed.

A check that carries either line is not run again: a `Failed` line only while the register still
lists the defect as OPEN, REPRODUCED, REOPENED or NOT FIXED (a defect with no register row yet counts
as open for 14 days). In a file with no tick boxes, `> Passed (<date>)` under a check marks it passed.

The run leaves a whole file out when every open check in it is waiting this way, when its last nightly
job was set aside as `needs-setup` or `needs-james` less than seven days ago, or when its last
nightly job ran less than seven days ago and found nothing to run (`passed 0; failed 0; needs you 0`).
Each file that ran gets one `nightly-file-result` line in the job's history.

---

## 6. Cleanup checklist

- [ ] Delete every automation created (`list_automations` → `delete_automation`), including any
      auto-created "Resume session after … quota reset" the run provoked.
- [ ] Terminate disposable instances — `terminateInstance` works in the dev app; **the packaged app
      has no agent-reachable delete**, so instances created there must be listed for the user.
      Run them in a `/tmp/aio-lt-*` folder: an everyday app built with the 22 Dec 2026 change archives the
      session as it closes, so it drops out of James's session list. In an older build, or in any other
      folder, it stays listed.
- [ ] Remove `/tmp/aio-lt-*` workspaces and `_scratch/` fixtures. (Since LT-520 was confirmed live on 2026-08-25, this no longer risks the Chrome native-messaging manifest — dev apps decline to claim it.)
- [ ] Restore any setting you changed.
- [ ] Stop the dev app (it holds the `harness-dev` single-instance lock and will block the user).
- [ ] `git status --short` — confirm only intended changes, nothing staged, no `_completed` rename.
- [ ] `git worktree list` / `git branch --list` — confirm you created nothing.
- [ ] Run the gates: `npx tsc --noEmit`, `npm run typecheck:spec`, and the targeted
      suites for anything you touched.

---

## 7. Realistic expectations

- A pending doc typically has 4–10 checks, and the *last* one is usually the expensive one. Getting
  a doc to "5 of 6" is normal; getting to 6 of 6 often needs a human artifact (an old binary, a
  signed release, an OAuth login) or a code fix.
- Expect to find defects. A campaign that reports "everything blocked, nothing found" is more likely
  under-driving the app than describing reality.
- Budget real time for provider turns. A session that must settle between sends costs 20–60 s per
  turn; a six-send skill probe is ~5 minutes of wall clock.
- Some blockers are genuinely external and no amount of effort moves them: unsigned releases
  (needs CI secrets + a pushed tag), an exhausted provider quota, an extension/binary build that no
  longer exists on disk. Record them plainly and move on — see the current operator list in
  [`livetest-backlog.md`](livetest-backlog.md#recommended-order-of-work).
