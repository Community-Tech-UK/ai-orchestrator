The plan is below. I couldn't save it to the plan file because file writing is turned off in this session.

**Why runs show as succeeded:** a new-instance automation finishes in `completeTrackedInstance` (`src/main/automations/automation-runner.ts:498`). It is called with `'succeeded'` as soon as the instance goes idle or completes after any non-empty assistant message (`:341`, `:399`, `:494`). When a CLI hits a limit, it prints the notice as an ordinary assistant message and exits 0, so the run is stored as succeeded and the failure streak is reset. The existing `isProviderNotice` (`src/main/cli/provider-notice.ts`) is too loose to reuse here: a bare "too many requests", "quota exceeded" or "resets 6pm" all count as a notice. Leave that file alone, because its other callers want the loose matching.

## 1. Steps

1. **Create `src/main/automations/automation-run-provider-limit.ts`** exporting `classifyFinalOutputProviderLimit(finalOutput: string | undefined): string | null`. It should be a pure function with no imports.
   - Return `null` for `undefined`, empty or whitespace-only input.
   - Treat the output as a notice only if all of these hold:
     - the trimmed text is at most about 600 characters;
     - it has at most 4 non-empty lines;
     - its **first non-empty line** matches one of the patterns below.
   - Put the patterns in one `PROVIDER_LIMIT_NOTICE_PATTERNS` array, each anchored to the start of the line, case-insensitive, with a comment naming the provider:
     - Claude/Codex: `you('ve| have) (hit|reached) your <up to 2 words> limit`
     - Claude legacy: `Claude (AI) usage limit reached` and `N-hour limit reached`
     - Generic: `(usage|session|rate|weekly|daily|monthly|spend(ing)) limit (reached|exceeded)`
     - Spend limits:
       - `(you've hit/reached/exceeded your)? (monthly|daily)? (spend(ing) limit|cap|budget) … (reached|exceeded|hit)`
       - `(your) credit balance is too low`
       - `spending cap reached`
     - Copilot:
       - `you('ve| have) (exceeded|reached) your … (quota|limit)`
       - `sorry, you have been rate-limited`
     - Gemini:
       - `quota exceeded for quota metric`
       - `usage limit reached for all`
       - `(Error: )(RetriableError: )[resource_exhausted]`
   - Add no pattern for a reset time on its own, "quota" mid-sentence, "too many requests" or "rate limit" in prose.
   - On a match, return `` `provider_limit: ${notice}` ``, where `notice` is the trimmed text with runs of whitespace collapsed to single spaces. Add a doc comment explaining why this is stricter than `isProviderNotice`.

2. **Wire it into `completeTrackedInstance`** before the `status === 'succeeded'` block. When the status is `'succeeded'` and `classifyFinalOutputProviderLimit(tracking.lastAssistantOutput)` returns a string:
   - set the status to `'failed'`, the error to that string, and `options` to `{ ...options, retryable: false }`;
   - log one `logger.warn` with the run, automation and instance ids.

   Use local `let` copies so the parameters aren't reassigned. This has these effects:
   - `markInstanceAutomationRunSucceeded` is skipped, so a hidden run that hit a limit stays visible.
   - `terminalizeRun` stores `failed` with the `provider_limit:` error and keeps the notice as the output summary.
   - `handleTerminalRun` fires `automation.run.failed` and calls `recordRunOutcome('failed', reason)`, which feeds the failure streak.
   - The run is not retried, because an immediate retry would hit the same limit. This follows the same reasoning as the wait-status failures at `:388`.

   The file is about 690 lines against its 749 cap (`scripts/check-ts-max-loc.ts:99`), and this adds about 10.

3. **Out of scope, no change:**
   - Thread wakeups count as succeeded once the prompt is delivered, not on model output (`thread-wakeup-runner.ts:82`).
   - Loop automations already have their own provider-limit handling (`loop-provider-limit-handler.ts`, `automation-loop-run.ts:216`).

4. **Tests**
   - New `automation-run-provider-limit.spec.ts`:
     - **Returns `null`:** `undefined`, `''` and whitespace.
     - **Recognised as limits:**
       - Claude: "You've hit your session limit · resets 6:30pm", "Claude AI usage limit reached|1767225600", "5-hour limit reached ∙ resets 3pm"
       - Codex: "You've hit your usage limit. Visit … try again at 5:01 PM. - [codex_error_info: usageLimitExceeded]"
       - Spend limits: "You've hit your spend limit", "Spending cap reached resets 9am", "Your monthly spend limit has been reached.", "Credit balance is too low"
       - Copilot: "You have exceeded your monthly quota", "Sorry, you have been rate-limited…"
       - Gemini: "Quota exceeded for quota metric …", "Error: RetriableError: [resource_exhausted] Error"
       - Assert the exact returned string for at least two of these, including one that checks whitespace is collapsed.
     - **Stays `null` (real completions):**
       - "Done. The nightly report is ready; the API quota resets at 6pm UTC."
       - "Fixed the retry handler so it backs off on 429 Too Many Requests."
       - "Summary: quota exceeded errors dropped 40% this week."
       - "I added a test for the 'usage limit reached' banner."
       - "Next run resets at 9:00 AM."
       - A long multi-paragraph report that quotes "You've hit your usage limit".
   - Extend `automation-runner.spec.ts` using the `fireHiddenRun` and `manager.emit('instance:event', …)` setup at `:512`:
     - **Limit notice, then idle:**
       - `terminalizeRun` is called with `'failed'` and a `'provider_limit: You've hit your usage limit…'` error.
       - `recordRunOutcome` gets `'failed'` with the same reason.
       - The run is not stamped `automationRunSucceeded` and no retry is scheduled.
     - **"All checks passed; the quota resets at 6pm." then idle:** `terminalizeRun` is called with `'succeeded'` and no error.

## 2. Files to touch
- `src/main/automations/automation-run-provider-limit.ts` (new)
- `src/main/automations/automation-run-provider-limit.spec.ts` (new)
- `src/main/automations/automation-runner.ts`: the import plus about 10 lines in `completeTrackedInstance`
- `src/main/automations/automation-runner.spec.ts`: the new cases

## 3. How to test
```bash
npm run test:quiet -- src/main/automations/automation-run-provider-limit.spec.ts
npm run test:quiet -- src/main/automations/automation-runner.spec.ts src/main/automations/automation-retry-integration.spec.ts
npx tsc --noEmit
npx tsc --noEmit -p tsconfig.spec.json
npm run lint
npm run check:ts-max-loc
npm run build:main
npm run build:renderer
npm run test:quiet
```

## 4. Done-when
- `classifyFinalOutputProviderLimit` is exported from the new module with the exact signature.
  - It returns `null` for `undefined` and ordinary output.
  - It returns `provider_limit: <notice>` for Claude, Codex, Copilot and Gemini limit notices, including spend-limit wording.
- Output that only mentions a reset time, quota wording or "too many requests" returns `null`, and a named test covers each case.
- A new-instance automation whose final assistant output is a limit notice:
  - is stored as failed with `error` set to `provider_limit: …`;
  - `recordRunOutcome` receives `failed` with that reason;
  - the `automation.run.failed` hook fires;
  - no retry is scheduled;
  - a hidden run is not marked as succeeded.
- A run with ordinary final output is still stored as succeeded.
- Every command in "How to test" passes, and `provider-notice.ts` and its callers are unchanged.