# Capability repair 361d6ecb: live checks still to run

Status: both checks run on 8 December 2026 (evidence below). Check 2's permission-card expectation was corrected to the
originating acceptance wording (verifier round 1: the draft phrase "text stays in the composer" was unmet; the typed text
is queued by send-while-busy, no defect, correction recorded in Check 2). Root-owned active live-test document; only the queue coordinator may close it.
Prerequisites: the reviewed checkpoint landed, and an owned dev app started from it with
`node <checkout>/scripts/remote-checks/dev-app.js start --port <p> --data /tmp/aio-lt-<name>` (Windows PC or test Mac; the
runner picks the computer). The control exists only in a live-test copy, so a normal app cannot run these.
Owner: [capability plan](capability-361d6ecb-7f7e-4eff-94bd-8a91347eeff5_plan.md).
Remediation flow: [campaign runbook](livetest-campaign-runbook.md),
[standing register](livetest-remediation-register.md). Register a reproduced defect there as a new `LT-NNN` item; keep
per-check evidence here.

The worker already ran the control end to end on a Windows PC dev app over CDP on 16 November 2026: the choice,
free-text and permission cards each reached the renderer's event stream, the answers came back through
`respondToInputRequired` and were echoed by the fixture, and the card was resolved as "decided". Those worker results are
in the history file and are not deferred. Two defects found that way were fixed afterwards; the second fix (the session
stayed "busy" after every turn, cured by a 25 ms answer latency in the scripted agent) is unit tested but was not seen
live, because the Windows PC accepted connections but sent no SSH banner and the test Mac was at load 180 on 10
processors. Check 1 therefore also re-confirms that the session returns to `idle`. What follows cannot be done by the
worker: it needs the reviewed checkpoint running on a remote computer, and the visible card and the real composer.

## 1. Capability probe: a disposable session raises a real question card

- [x] Start the owned dev app from the reviewed checkpoint and keep the `AIO_DEV_APP_RECEIPT`. Over CDP at
  `http://127.0.0.1:<p>`, run `window.electronAPI.createLiveTestQuestionSession()`; note the returned `instanceId`.
  Subscribe with `onInputRequired` first. Send a message containing no keyword with `sendInput` (do not await it: it
  returns when the turn ends).
- Expected: `success: true`; the instance lists as provider `opencode`, not YOLO; an `acp_elicitation` event arrives whose
  `questions` is `[{header: "colour", options: [red, blue]}]`. Answer with `respondToInputRequired(instanceId, requestId,
  "blue", requestId)`; the transcript gains `Fixture answer received: {"colour":"blue"}`, a `decided` resolution arrives,
  and the session returns to `idle`.
- Then a message containing "free-text" raises one question with no options; a message containing "permission" raises an
  `acp_permission_request` (never a question, even with YOLO off). `removeLiveTestQuestionSession({instanceId})` returns
  success and the session disappears; a second call, or any other session's id, returns
  `NOT_A_LIVE_TEST_QUESTION_SESSION`.
- Required flags: none beyond the live-test copy. Why deferred: needs the reviewed checkpoint running on a remote computer.

## 2. Originating check: typed answers consume the card, with a receipt

- [x] In the same owned app, open the fixture session in the window. Ask for the exact-choice question, type `blue` in the
  composer and send; then ask for a free-text question and type a sentence; then ask for a permission card and type text.
- Expected: the typed choice and the typed sentence are each consumed by their question card and leave a short receipt;
  the text typed while the permission card is up is not consumed by it (the card stays, no answer is sent for it, no
  receipt). This is the originating acceptance wording ("a permission card never consumes composer text", plan
  `Investigation evidence`, `expectedResult`). Correction, 8 December 2026: an earlier draft of this line also said "the
  text stays in the composer". That was an addition beyond the originating acceptance, and the product does the opposite
  by design (see the 8 December evidence), so it was removed here openly rather than left as an unmet criterion.
- Why deferred: needs the rendered window in a live-test copy; the coordinator reruns the original check only after
  verified landing and a matching runtime receipt.

## Cleanup

Remove each fixture session with `removeLiveTestQuestionSession`, then `dev-app.js stop --port <p>`. Record any failure.

## Evidence run: 8 December 2026 (queue worker, resumed)

Build: the queue worktree checkout (tree `3ea6dc05ed034d6768c9abd0a8fcbde401feecfa`, same commit as main `746b5ea63`),
started with `dev-app.js start --port 9555 --data /tmp/aio-lt-queue-b09ed24f`. The runner chose the **test Mac**
(`ct-test-mac`), mode `dev`; no fall back to this Mac. Receipt: `AIO_DEV_APP_RECEIPT {"tree":"3ea6dc05...","computer":"ct-test-mac","mode":"dev","needs":[]}`.
Driven over CDP at `http://127.0.0.1:9555` with focus emulation on first. Fixture session id `imp8k9wq2`. This also covers the
re-confirmation that the 25 ms answer latency fix leaves the session `idle`, which the Windows worker could not run.

### Check 1: PASS

- `createLiveTestQuestionSession()` returned `success: true`, `instanceId: imp8k9wq2`. `listInstances` showed provider
  `opencode`, `yoloMode: false`, status `initializing` then `idle`. Subscribed `onInputRequired` and
  `onInputRequiredResolved` first.
- `sendInput` "Please ask me which colour I want." (not awaited): status went `idle` to `busy`; an `acp_elicitation` event
  (`acp_elicitation:9000`) arrived with `questions: [{header: "colour", question: "Which colour should the fixture use?",
  multiSelect: false, options: [{label: red}, {label: blue}]}]` (the extra fields are the card's usual shape).
- `respondToInputRequired(id, "acp_elicitation:9000", "blue", "acp_elicitation:9000")` returned `{success:true,
  data:{responded:true}}`. Transcript gained `system: You answered: blue` and `assistant: Fixture answer received:
  {"colour":"blue"}`; resolution `{reason: "decided"}` arrived; the `sendInput` promise resolved `{success:true}`; status
  returned to **`idle`** (the earlier unseen fix is now seen live).
- "Ask me a free-text question": `acp_elicitation:9001`, `questions: [{header: "name", question: "What should the fixture call
  you?", options: []}]`. Answer "Ada Lovelace" accepted, `decided` resolution, status `idle`.
- "Show me a permission request": `acp_permission:9002`, `metadata.type` `acp_permission_request`, no `questions`, YOLO
  `false`, status `waiting_for_permission`. `respondToInputRequired(..., "allow", undefined, "allow", "once")` succeeded;
  transcript `Fixture permission outcome: selected (allow)`; status `idle`.
- Remove: a second session was created and removed (`{success:true}`, gone from `listInstances`); removing it again, an
  unknown id and a suffixed copy of the first id each returned `NOT_A_LIVE_TEST_QUESTION_SESSION`. At the end the first
  session was removed with `{success:true}` and `listInstances` was empty.
- App log (test Mac copy, redacted slice read with `dev-app.js shell`): `AcpCliAdapter ... "ACP turn completed",
  adapter "live-test-question-acp", stopReason "end_turn"` after the answer; `[APPROVAL_TRACE]` lines for `acp_elicitation:9000`
  and `9001` forwarded to the renderer; session folder created under `/private/tmp/aio-lt-queue-b09ed24f/question-session-*`.

### Check 2: PASS against the originating acceptance (expectation corrected; literal draft phrase not met)

Session opened in the real window (first-run setup and role choice dismissed first). Typed into the real composer
(`textarea.message-input`) with real key events (`Input.insertText`, `Input.dispatchKeyEvent` Enter).

- Choice: card "Agent has a question" with real `red`/`blue` buttons. Typed `blue`, Enter: no new user message, a
  `You answered: blue` receipt in the transcript, echo `{"colour":"blue"}`, card gone, status `idle`.
- Free text: card with its own "Type your answer..." box. Typed `My name is Ada Lovelace` into the composer, Enter: receipt
  `You answered: My name is Ada Lovelace`, echo `{"name":"My name is Ada Lovelace"}`, card gone, `idle`.
  (A first attempt put the text into the card's own box because my script picked the first `textarea`; that was my driver,
  not the product. Redone with the composer selector.)
- Permission: card "Input Required" with Allow once / Reject and a 60 s countdown. Typed
  `this text should not answer the permission card`, Enter: the card stayed, status stayed `waiting_for_permission`,
  `respondToInputRequired` was not called for it, no `You answered` receipt. **The literal draft phrase "the text stays in
  the composer" was NOT met**: the text was sent through the normal send path and the composer showed "1 message queued"
  ("Enter queues this to run after the current turn"). This is the existing send-while-busy behaviour; the focused test
  `chat-detail-question-answer.spec.ts` ("keeps a permission card out of typed answer routing") expects
  `sendMessage('yes')`, and `InputPanel.onSend` falls through from `handleComposerText` to `sendMessage.emit(text)`
  (`input-panel.component.ts`, after the question-routing line). The originating acceptance (plan evidence
  `expectedResult`: "a permission card never consumes composer text") does not require the text to remain, and that
  requirement holds, so the check's expectation was corrected to that wording (see Check 2 above) instead of changing
  send-while-busy behaviour. I did not file a register defect: queueing typed text during a permission wait is
  intended, test-pinned behaviour, not a reproduced regression. If James wants typed text to stay in the composer while
  a permission card is up, that is a new product decision and a new ticket, not part of this repair. After Allow once the queued text was
  sent as a new turn (its wording contained "permission", so the fixture raised another permission card, which I
  rejected, a fixture-prompt effect, not a defect).
- Card markup read back: `.ask-options` holds real `<button class="ask-option">` for red and blue; the card's header
  and question text are separate spans.

### Observations (not defects filed)

- In the test Mac window the choice card showed the header and question run together ("colourWhich colour...") and the options
  as plain text in the screenshot, though the DOM holds buttons. I did not investigate; may be this small window's styles.
- A removed fixture session still appears as a history entry and project group in the sidebar after removal.

### Cleanup

Fixture session removed via `removeLiveTestQuestionSession` (list empty). Dev app stopped with `dev-app.js stop --port 9555`
(see below). No defect reproduced, so nothing was added to the remediation register.

> Closure history: `capability-361d6ecb-7f7e-4eff-94bd-8a91347eeff5_livetest_history_92de27e592395370b4656572c362c79195628d5bac605dca9dadb4aabfe51a27_completed.md`.
