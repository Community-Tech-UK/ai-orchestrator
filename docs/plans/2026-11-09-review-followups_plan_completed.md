# Review follow-ups left from the Set aside merge

## Status

Completed 9 November 2026. Steps 1 and 3 implemented and verified; Step 2 closed with no code change. The in-app checks are deferred to [2026-11-09-review-followups_plan_livetest.md](2026-11-09-review-followups_plan_livetest.md).

- Decisions: 1 (a), 2 (a), 3 (b). Later on 9 November James also chose to keep the thin-client route, the Chats screen and the deny-with-note text unmarked (Decisions 4 and 5, both (a)).
- Changed from the plan: the old `agentAuthored` marker and `initialPromptAgentAuthored` were removed rather than kept beside the new rule; messages copied into a child drop `inputOrigin` instead. Only the read check and the edit-and-resend check use the stored marker; Land anyway still uses only the send-time registry and behaves as before.
- Not marked, by decision: thin-client send, create and loop starts (the land-anyway plan forbids a thin-client caller marking text as typed); the Chats screen (`chat-service.ts`) and the deny-with-note text (`user-action-request.component.ts`), because marking them would newly allow Land anyway.
- Verification: `npm run checks` 7 of 7 green; full `npm run test:quiet` 47,861 passed; four independent review rounds, the last PASS.

These follow-ups came from reviews during the Set aside merge ([2026-11-05-set-aside-merge_plan.md](2026-11-05-set-aside-merge_plan.md)).

## For James

1. **Agents can read other sessions more often than intended.** An agent may read another session's conversation when your own message points at it with an `@session` chip. Today Harness counts every message in the conversation as yours unless it carries one of three "not the user" labels. Plan Queue prompts, automation prompts, doc-review feedback, chat replays, channel messages and command templates carry none of those labels. If any of them contains the chip text (the tool's own instructions spell out its format), it unlocks that session. The fix flips the rule: only words a person really typed unlock a session.
2. **Pressing Enter on the red button in a dangerous confirm box does nothing.** That is what your October decision says ("Enter does not confirm" in dangerous boxes), and a test checks it. But someone who has deliberately moved to the red button with Tab and presses Enter gets no response at all. Decision 3 asks whether that should change.
3. **Two small extras for the one-job-per-step queue change:** a glossary entry for the word "job", and a missing test.

## Decisions

1. **Older messages after the read-permission change.** Messages saved before the change have no "typed by a person" label, so chips in them stop unlocking sessions.
   - (a) **Recommended:** accept it. The agent already gets "Ask the user to point at this session with @session", so the fix is to mention the session again. No old Plan Queue or automation text keeps the loophole.
   - (b) Keep the old rule for messages saved before the release date. Old chips keep working, and so does the loophole in old messages.
2. **Steering a running turn.** A chip typed into a steer is a person's words, but the label is deliberately left off steers today because it also decides who may land Plan Queue work without a passing check.
   - (a) **Recommended:** steers don't unlock sessions. Chips in steers are rare, and the land-without-check rule stays as it is.
   - (b) Add a second label just for reading, set on steers too.
3. **Enter on the red button.**
   - (a) **Recommended:** Enter on the focused red button confirms. Focus still starts on Cancel, and Enter anywhere else in the box still never confirms, so you have to Tab to the button first.
   - (b) Keep today's behaviour: only a click or Space confirms.
4. **The remote-control (thin-client) connection.** Any program with Harness's access key can send messages through it, so Harness cannot tell a person from a program.
   - (a) **Chosen:** keep it unmarked, as the land-anyway plan requires.
   - (b) Mark it, which would let any program with the key use Land anyway.
5. **The Chats screen and the deny-with-note text.** Both are a person's words, but marking them would also allow Land anyway.
   - (a) **Chosen:** leave both unmarked; mention the session again from the message box.
   - (b) Mark both. (c) Add a second label used only for reading.

## Step 1. Only typed words unlock another session (after decisions 1 and 2)

Evidence (traced 9 November):

- The grant check is `src/main/session/session-transcript-reader.ts:96-105`. It skips only `crossSessionMessage`, `internalInput`, `agentAuthored` and the relay wrapper text.
- A positive marker already exists: `metadata.inputOrigin = { kind: 'person', typedAt }` (`src/shared/types/input-provenance.types.ts:39-54`), stamped at `src/main/instance/instance-manager.ts:1736-1739`. Its comment already says a stored message without it "counts as not typed by a person".
- It is set only by the session composer, history-preview send and phone send. These typed paths don't set it: the first message of a new session (welcome composer, `instance-create-with-message.ts:64-70`; its schema has no `origin`, `packages/contracts/src/schemas/instance.schemas.ts:213-249`), `INSTANCE_CREATE` `initialPrompt` from fork and edit-and-resend (`lifecycle/initial-user-message.ts:25-45`), thin-client send (`thin-client-instance-commands.ts:61-70` drops it), typed native OpenCode commands (`instance-native-command-input.ts:20-23`, returning at `instance-manager.ts:1655`), and loop start or intervene typed by a person (`loop-transcript-dispatch.ts:48, 88`).
- Continuity drops it: `continuity-message-projection.ts:121-169` and `:243-291`, `session-continuity.types.ts:231-241`, `session-state-size-limit.ts:56-59` and `src/shared/utils/prompt-retention.ts:186-226` copy only the three "not the user" markers. Hibernate, wake and crash revival therefore remove it.
- Unmarked Harness text includes the Plan Queue worker, resume and checker prompts (`plan-queue-item-flow.ts:296-303`, `plan-queue-spawn.ts:83-84`, `plan-queue-checker-spawn.ts:44-49`), automation prompts (`automation-runner.ts:409`, `thread-wakeup-runner.ts:130, 225`), doc-review feedback (`doc-review-delivery-coordinator.ts:146, 263`), command-palette templates (`command-handlers.ts:221`), the chat replay (`chat-service.ts:520, 689-709`) and channel messages (`channel-admission-delivery.ts:68-70`).

Work:

- [x] 1.1 Declare `inputOrigin` in `OutputMessage.metadata` (`src/shared/types/instance.types.ts:274-280`) so it is typed, not an untyped record key.
- [x] 1.2 Carry `inputOrigin` through continuity both ways, through the size limit and through prompt retention. This is a persisted format, so the new field is optional and records without it still load.
- [x] 1.3 Stamp it on the typed paths listed above: the welcome composer (add `origin` to the create-with-message schema and pass it from the renderer), fork and edit-and-resend, thin-client send, typed native commands, and loop start or intervene only when the renderer sends what a person typed (not `/goal`, automations or Harness hints). Each follows the existing rule at `instance-manager.ts:1736`: never on internal, cross-session or auto-continuation text. Check the mobile steer at `mobile-gateway-instance-routes.ts:388` against decision 2. As built: welcome composer and its workflow start, the phone's new-session box, edit and resend (`initialPromptOrigin` on `SESSION_FORK`, kept by main only when the edited message was itself typed), typed native commands, a loop goal typed in the message box, and typed loop hints and follow-ups are marked; a loop goal taken from the panel with an empty box, a steer built from findings, `/goal`, chat-screen loops and the phone steer are not. Thin-client send is not marked (Decision 4 (a)); nor are the Chats screen or the deny-with-note text (Decision 5 (a)).
- [x] 1.4 Change the grant check to require `inputOrigin.kind === 'person'`. Keep the relay-text fallback as an extra refusal. Write it as if this had been the rule from the start, not as a branch beside the old list.
- [x] 1.5 If decision 1 is (b), add the dated cut-off for older messages, with a test either side of it. Not needed: decision 1 is (a).
- [x] 1.6 Make sure the land-without-check rule (`plan-queue-land-anyway-authority.ts:37, 91-96`) behaves the same for every newly stamped path. If a newly stamped path would newly authorise landing, decide with James before shipping.

Tests:

- [x] 1.7 `session-transcript-reader.spec.ts`: an unmarked user message no longer grants. The cases at about lines 46, 66, 124, 144 and 166 that expect bare user messages to grant change to marked messages, because the intended behaviour changed. A Plan Queue-style or automation-style prompt quoting the chip doesn't grant. A typed chip still grants after a hibernate/wake round trip.
- [x] 1.8 The spawn-site test the 6 November review asked for: child spawn prompts and parent-copied messages (`instance-manager.ts:1967-1977, 2301-2316`), `run_on_node` (`orchestrator-tools-step.ts:362-363`) and the Plan Queue worker prompt each produce a message that doesn't grant. No test covers these today.
- [x] 1.9 One test per newly stamped typed path showing the marker arrives, and continuity, size-limit and prompt-retention round-trip tests for the field.

Live check: moved to [2026-11-09-review-followups_plan_livetest.md](2026-11-09-review-followups_plan_livetest.md).

## Step 2. Enter on the red button (after decision 3)

Evidence: `src/renderer/app/shared/confirm/confirm-dialog.component.ts:76-100` stops the browser's own handling of every Enter and Escape in the box (`preventDefault` at 81), then confirms only when the box is not dangerous. A focused red button therefore ignores Enter. Space still works. The rule comes from Phase 5 decision 7 ([2026-10-10-oct-phase5-later_plan.md](2026-10-10-oct-phase5-later_plan.md), lines 1141 and 2083). The test is `confirm-dialog.component.spec.ts:38` ("blocks Enter on the action button").

- [x] 2.1 Not needed: decision 3 is (b). If (a): Enter on `button[data-confirm]` confirms in both kinds of box. Enter elsewhere in a dangerous box still does nothing. Focus still starts on Cancel. Update the test at line 38 to the new expected behaviour and keep the focus-loss test at line 122 (Enter with nothing focused still doesn't confirm a dangerous box).
- [x] 2.2 If (b): no code change. Closed 9 November: James kept today's behaviour (only a click or Space confirms a dangerous box).

## Step 3. One-job-per-step extras (can start now)

- [x] 3.1 Add a `job` entry to `src/shared/glossary/glossary.ts`: one piece of queue work, either a whole plan or one step of a big plan. The Plan Queue page already uses the word about 34 times and shows "Step 8 (job 2 of 5)" (`plan-queue-item-list.component.ts:46-48`). Check that the `worker` entry ("one queue agent doing one document", line 51) still reads correctly now that a worker can do one step. Follow `docs/screen-and-wording-guide.md`.
- [x] 3.2 Add a pump test in `src/main/plan-queue/plan-queue-step-jobs.spec.ts`, "running the steps in order": a plan whose steps 1-3 are ticked off has jobs only for steps 4 and 5, and step 4 starts in the first pump without waiting for a job that doesn't exist. Today's `steps()` helper always numbers from 1, so give it a starting section.

## Verification

`npm run checks` and `npm run test:quiet`. Then an independent review of the whole diff, with Step 1 checked hardest: every typed path is stamped, no Harness path is, and continuity keeps the field.
