# Second-opinion concerns are sent to the agent automatically

## Status

- **State:** completed 25 Dec 2026. Built in the root checkout at James's request in chat; not committed.
- **Done:** all seven steps. Second-opinion concerns are sent to the reviewed session's agent automatically, with
  no limit on rounds; setting "Send concerns to the agent automatically" (on by default) in Settings → Review.
- **Verified:** `npm run checks` passed (all seven). Full suite: 60,045 of 60,047 passed; the two failures are in
  another session's uncommitted Plan Queue "set aside" work (`plan-queue-capability-service.spec.ts`,
  `plan-queue-coordinator-operator.spec.ts`). Independent review: two rounds found faults that were fixed (sleeping
  sessions, a late older review, account-limit holds); the third returned PASS.
- **Next:** live checks against a rebuilt app, in
  [the livetest file](2026-12-25-second-opinion-concerns-sent-automatically_plan_livetest.md). Not yet run.
- **Decisions (James, 25 Dec 2026):** send concerns without a click; "I'd rather they took longer and burnt more
  tokens than were wrong", so there is **no limit on rounds**. No "Fix all" button: with no round limit nothing is
  left for it to press.
- **Open issues:** none. Accepted gaps are listed under Behaviour.

## Why

James has to open each session and click "Ask <agent> to fix these". Measured from
`<userData>/cost-attribution/` for 25 Nov to 25 Dec 2026:

- about 1,930 second opinions finished; 19 in 20 raised a concern (Codex approved 42 of 1,745);
- he clicked the fix button 30 times and never clicked Dismiss on its own;
- 53 sessions from the last two days had concerns nobody had answered.

## Behaviour

1. When a second opinion finishes with concerns from a remote reviewer, Harness sends the same message the button
   sends to that session's agent, as an automatic Harness message ("Harness (automated)" in the conversation).
2. It applies to main chat sessions only: the ones that get automatic second opinions (`isMainChatSession`). A
   second opinion James asked for by hand in such a session is sent too.
3. There is no limit on rounds. A chain ends when:
   - a second opinion finds nothing; or
   - the agent's reply changes no files, so no second opinion runs (existing rule in `onInstanceIdle`); or
   - James types in the session, presses Stop, or dismisses the concerns; or
   - the daily second-opinion limit is reached (existing setting).
4. If the session cannot take the message when the second opinion finishes (busy on another automatic turn, waiting
   on background work or a permission prompt), the concerns wait and are sent when the session is next idle. A
   sleeping session is woken for a second opinion that has just finished. A newer second opinion starting for that
   session replaces them, as it already does on screen, and an older one that finishes after a newer one has started
   is ignored.
5. Setting `crossModelReviewAutoSendConcerns`, on by default, in Settings → Review. Off restores today's button.
6. The button stays for the cases the automatic send does not cover (setting off, other session kinds).
7. After an automatic send the window stops offering those concerns, and the review panel closes if it was open.

Known gaps, accepted:

- The "agent finished" notice still fires before a second opinion comes back.
- Concerns blocked for a reason other than the session being busy (Harness paused, an open hold) are retried only
  when the session next becomes idle or completes a turn. The button still works meanwhile.
- "James types" means a message that reaches the agent. Text sitting in the message box, or a message queued in the
  window while an automatic turn runs, does not hold the automatic send; his message then goes after the fix turn.
- Account limits. While a known account limit holds the session, or the session is being moved to another
  account, nothing is attempted; the concerns are tried again when the hold lifts. If the automatic send is itself
  the message that meets the limit, the provider-limit funnel keeps it. The funnel then delivers it after an account
  switch, an automatic resume or a click on Resume, and the listener recognises that delivery (the Harness message
  in the conversation) and does not send again. With automatic resume off, which is the default, the funnel only
  releases the hold at the reset and writes its usual "Your earlier message was not sent; re-send it" note; the
  listener then sends the concerns itself, so that note is followed at once by the concerns. A held session that
  has gone to sleep by the time the hold lifts is left asleep, like any other; its concerns are sent when it is next
  woken, and the button offers them meanwhile.
- A move to another account made ahead of a limit (the pool's "at turn boundary" option, off by default) is not
  seen as a hold, so if the automatic send is what starts that move the concerns could arrive twice.
- Recognising the funnel's delivery reads the conversation. It can miss when the notes contain a session reference
  that Harness resolves or the message has been trimmed out of a very long turn (the concerns are then sent a second
  time), and it counts a funnel re-send that was held again as delivered, in which case those concerns reach the
  agent only when the funnel sends its held turn. With "memory notes on every message" on, an automatic resume can
  also overlap the listener's own send.
- A second opinion that finishes while the session is busy on another automatic turn is sent when that turn ends,
  so it can describe the reply before last. It is sent rather than dropped so no concern is lost; a newer second
  opinion replaces it only if that one has already started.
- More rounds reach the daily second-opinion limit sooner; after that no automatic second opinions run that day.

## Design

- New continuation trigger `second-opinion` in `CONTINUATION_DISPATCH_POLICY`
  (`src/main/instance/turn-ending-continuation-policy.ts`): root only, may wake, no inhibitor bypass, priority 0, no
  budget and no limit. All sends go through `InstanceContinuationDispatch`, so pause, loops, Stop, stale turns and
  competing automatic replies are handled by the existing owner.
- New source listener `InstanceSecondOpinionFollowUp` (`src/main/instance/instance-second-opinion-follow-up.ts`),
  built by `InstanceContinuationRuntime` when the app supplies its externals (review events, the setting, a "sent"
  callback). It keeps at most one waiting review per session and only ever sends the newest one started. Its
  triggers are the review result, the session becoming idle or ready, and a turn's `complete` event, because a
  turn's completion revokes every queued automatic message and can arrive either side of the idle state; and, for a
  session waiting on a provider-limit hold, a session update (`instance:batch-update`), which is how a lifted hold
  is announced. It passes the loop predicate to `isMainChatSession`, so a second opinion asked for by hand during a
  loop is never held.
- New internal input source `second-opinion-follow-up`.
- `buildSecondOpinionFollowUp` moves from the renderer to `src/shared/utils/second-opinion-follow-up.ts` so the
  button and the automatic send build one text (house style rule 4). It gains a size ceiling for the notes and one
  line telling the agent to repeat a question it was waiting on (failure prevented: the question scrolls away
  behind the fix report). Logged as prompt surface `secondOpinionFollowUp` with a budget entry.
- `CrossModelReviewService` gains `markFollowUpSent` (records `auto-ask-primary` in the lifecycle ledger, emits
  `review:follow-up-sent`) and `dismissReview` (emits `review:dismissed`, called by the dismiss handler so a
  dismissed review is never sent later).
- New push channel `CROSS_MODEL_REVIEW_FOLLOW_UP_SENT` (`cross-model-review:follow-up-sent`): channel, schema,
  validation entry, preload listener, forwarder entry. The renderer service drops that session's review, so the
  header pill and panel stop offering concerns that were already sent.
- `InstanceDetailComponent` closes the review panel when its review goes away, so the next second opinion does not
  open it unasked.

## Steps

1. Shared builder: move, cap, question line; specs.
2. Setting: type, default, metadata, surfacing, control policy; specs that enumerate settings.
3. Policy trigger and internal source; specs.
4. Listener and runtime wiring; spec.
5. Service methods, dismiss handler, forwarder, channel, schema, validation, preload; specs.
6. Renderer service handler and spec; instance-detail import.
7. Prompt surface and budget entry; `npm run generate:ipc`.

## Checks

- Targeted specs for every file above.
- `npm run checks`, `npm run test:quiet`.
- Independent review (task-completion-gate) until PASS.
- The loop is covered in `cross-model-review-service.spec.ts` with the real review service, listener, dispatch owner
  and staleness rule, and a stand-in for the instance manager's send: concerns sent, the fix reviewed again, and the
  chain ending on a reply that changes no files.
- Live checks against a rebuilt app with real reviewers are in the livetest file.
