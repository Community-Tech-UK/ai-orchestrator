I couldn't save the plan to a file because writing files is switched off in this session, so the full plan is below. All four sections are filled in. I only read the code; I haven't changed or run anything.

**What's wrong now.** Later messages go through the normal send path, which has the provider-limit checks. The first message skips that path (`instance-lifecycle.ts:1005` sends straight to the adapter), and its error handler (`lifecycle/initial-prompt-recovery.ts:29`) turns every failure into the generic "could not be delivered" notice. So a usage limit on the first message never parks. If the limit arrives as an error event instead, the session parks with no prompt saved, so nothing is re-sent when the limit lifts.

- **Raw rate-limit updates:** `isParsedCodexSnapshot` (`account-telemetry-bridge.ts:141`) treats any object with `primary` and `rateLimitReachedType` as already parsed. The raw Codex update (`codex-app-server-adapter.ts:152`) has both keys, so reset times stay in seconds instead of milliseconds and the `credits` field is ignored.
- **Re-sends after a park:** `resumeNow` uses `entry?.resumePrompt ?? fallback`. An empty saved prompt hides a good fallback, so the turn is dropped, and a whitespace-only prompt still gets sent. `resumeFromAutomation`'s branch for when nothing is parked sends the fallback with no check.
- **Possible double handling:** once the first message is wired in, a turn that both rejects and emits an error event would reach the funnel twice. That gives an extra "Still parked" notice and, with account pools, a second account switch and re-send.

## 1. Steps

1. **Fix the raw rate-limit check** in `account-telemetry-bridge.ts`. Only treat a payload as already parsed if it has all five parsed keys (`primary`, `secondary`, `planType`, `rateLimitReachedType`, `creditsAvailable`) and no raw `credits` key. Raw Codex updates never carry `creditsAvailable`, so they will now go through `parseCodexRateLimitSnapshot`.
2. **Add one helper for choosing the re-send prompt** in `instance-provider-limit-handler.ts`: `pickContinuationPrompt(parked, fallback)`.
   - It returns the parked prompt if it has real text, else the fallback if that has text, else `null`.
   - Use it in `resumeNow` (line 493), in `resumeFromAutomation`'s branch for when nothing is parked (line 536), and in `maybeSwitchPreemptively`'s `sendOnCurrentAccount`.
   - Keep the existing `lastResumeAt` dedupe, with at most one `resendInput` call per resume, made after the dedupe stamp is set.
3. **Let communication remember a turn as sent.** Add `rememberDispatchedTurn(instanceId, turn)` to `instance-communication.ts`, which calls `this.overflow.rememberLastSent`. Keep it to about 3 lines, because the file is at its size limit.
4. **Route first-message errors through the funnel** in `lifecycle/initial-prompt-recovery.ts`.
   - Add optional deps: `checkKnownLimit`, `tryParkOnLimit`, `rememberSent` and `isParked`.
   - `deliverInitialPromptAfterSpawn` gains an `initialPrompt` argument. Pass the user's raw text (`initialUserMessage.content`), because the re-send through `InstanceManager.sendInput` adds the context block again.
   - Before sending: if `checkKnownLimit` returns true, don't call `send()`, settle to idle and post no failure notice. The message stays undelivered and the park holds it.
   - Call `rememberSent` with the raw prompt just before `send()`, so a limit that arrives through the error event or completion also parks with the first message.
   - On error:
     - keep the abort rethrow first;
     - if `isParked` is already true (the error event parked it while `send()` was waiting), treat the turn as handled and don't call the funnel again;
     - else, if `tryParkOnLimit` returns true, settle to idle quietly and return;
     - otherwise call `preserveSession` as today, so the failure notice still shows when the funnel declines.
5. **Wire the lifecycle.**
   - Add three optional callbacks to `LifecycleDependencies` (`instance-lifecycle.types.ts:35`): `checkKnownProviderLimitBeforeSend`, `tryParkInitialPromptOnProviderLimit` and `rememberInitialTurn`.
   - Pass them through `initialPromptRecoveryDeps` (`instance-lifecycle.ts:232`).
   - At both call sites (lines ~1691 and ~1787), pass `initialUserMessage.content` and `config.attachments`.
   - Keep the diff small, because `instance-lifecycle.ts` is at its size limit of 3591 lines.
6. **Supply the callbacks from `InstanceManager`** (`instance-manager.ts`, around line 533).
   - Build `createProviderLimitCommunicationCallbacks` once and share it between the communication deps and the lifecycle deps.
   - Known-limit check: use `shouldSkipKnownProviderLimitDispatch`, with the first message as the prompt.
   - Funnel: use `tryParkOnProviderLimit`, with `getResumePrompt: () => initialPrompt`, the instance's adapter and the existing output and status helpers.
   - Remember: `this.communication.rememberDispatchedTurn`.
   - `isParked`: `getInstanceProviderLimitHandler().isParked`.
7. **Update the doc comments** in `initial-prompt-recovery.ts` and `instance-communication-provider-limit.ts` (whose comment says the funnel serves "two" paths) to mention the first-message path.

## 2. Files to touch

- `src/main/providers/account-pool/account-telemetry-bridge.ts` and its `.spec.ts`
- `src/main/instance/instance-provider-limit-handler.ts` and its `.spec.ts`
- `src/main/instance/lifecycle/initial-prompt-recovery.ts` and its `.spec.ts`
- `src/main/instance/instance-lifecycle.types.ts`
- `src/main/instance/instance-lifecycle.ts` (a few lines only)
- `src/main/instance/instance-communication.ts` (a few lines only)
- `src/main/instance/instance-communication-provider-limit.ts` (comment only)
- `src/main/instance/instance-manager.ts`
- For a test that runs the whole first-message flow: `src/main/instance/__tests__/instance-manager.create.spec.ts` (or `instance-lifecycle-spawn-rollback.spec.ts`)

## 3. How to test

Targeted tests:
```bash
npm run test:quiet -- src/main/providers/account-pool/account-telemetry-bridge.spec.ts src/main/cli/adapters/codex/account-rate-limits.spec.ts
npm run test:quiet -- src/main/instance/instance-provider-limit-handler.spec.ts
npm run test:quiet -- src/main/instance/lifecycle/initial-prompt-recovery.spec.ts
npm run test:quiet -- src/main/instance/instance-communication.spec.ts src/main/instance/instance-provider-limit-detection.spec.ts
npm run test:quiet -- src/main/instance/__tests__/instance-manager.create.spec.ts src/main/instance/__tests__/instance-lifecycle-spawn-rollback.spec.ts
npm run test:quiet -- src/main/automations/automation-runner.spec.ts src/main/automations/provider-limit-resume-reconciler.spec.ts
```
Project checks:
```bash
npx tsc --noEmit
npx tsc --noEmit -p tsconfig.spec.json
npm run lint
npm run check:ts-max-loc
npm run build:main
npm run build:renderer
npm run test:quiet
```

New tests to write:
- **Rate-limit bridge:**
  - A raw update `{ primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1_800_000_000 }, rateLimitReachedType: 'rate_limit_reached', credits: { hasCredits: true } }` gives `codex.5h` a `resetsAt` of `1_800_000_000_000` and `creditsAvailable: true`.
  - An already-parsed snapshot still passes through unchanged.
- **Re-sends after a park:**
  - A saved prompt of `''` with a fallback of `'go'` sends `'go'` once.
  - A saved prompt of `'   '` with no fallback sends nothing but still clears the park and wait reason.
  - The saved prompt wins over a different fallback.
  - `resumeFromAutomation` followed by the timer's `resumeNow` sends exactly once.
  - `resumeFromAutomation` with nothing parked and an empty fallback sends nothing and returns `'resent'`.
- **First-message recovery:**
  - A limit error that the funnel handles: no failure notice, instance idle, and the funnel received the raw first message.
  - A limit error the funnel declines: the failure notice still appears.
  - A known limit at send time: `send` is never called and there's no notice.
  - A rejection while already parked: no second funnel call and no extra notice.
  - An aborted signal: the error is rethrown.
  - `rememberSent` is called with the raw prompt before `send`.
- **Whole first-message flow:** with `instanceProviderLimitResumeEnabled` on and a first `sendInput` that rejects with a usage-limit error carrying a reset time:
  - the instance ends idle with a `quota-park` wait reason;
  - `resumeNow` re-sends the first message exactly once.

## 4. Done-when

- A usage limit on a session's first message parks it: the `quota-park` wait reason is set, the "Provider limit reached… parked" notice appears and a resume is scheduled, with the first message saved. When the limit lifts, that message is sent once.
- If a known limit is already active at create time, the first message is never handed to the adapter, and the park holds it.
- A first-turn limit that arrives through the error event or completion also parks with the first message, not with nothing.
- A first-turn error the funnel declines still shows "The initial message could not be delivered… Reason: …" and leaves the session idle. Aborts still roll back as before.
- A first turn that both rejects and emits an error event gives one park, one notice, and no second account switch or re-send.
- A raw Codex rate-limit update that carries a rate-limit-reached type is parsed properly: reset times are in milliseconds and the credits answer comes from `credits`.
- Re-sends after a park use the saved prompt if it has text, else the fallback, else nothing. Whichever of the timer, the scheduled automation or the early-lift check fires first, the message is sent at most once.
- Every project check passes, including the file-size check, without raising any size limit.