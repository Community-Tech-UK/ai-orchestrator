# Capability repair 0a572848-5e2d-4040-88a3-2c827d96d2a8

## Status

On main: yes (this landing commit). Closed on 29 December 2026.
Round 25 (29 Dec): fixed both open findings from the Set aside review. 1) `accountWeeks` in `scripts/spare-week-report.mjs` now works out the baseline weeks' summed used share once per account, as one exact decimal, and rescales it for each qualifying week; results unchanged (the exact-comparison test, which mixes precisions, still passes; the real log still gives 0 qualifying weeks). 2) `loop-coordinator-degraded-retry.spec.ts` is back to `main`'s version except "retries a void iteration before seq advances", whose two waits are 9 s each (was 5 s; the one test recorded as timing out, Round 4). Gates: both specs 122 passed; `npm run checks` all 7 pass. Evidence: history, Round 25.

Built in the worktree: `npm run audit:spare-week` (read-only report of which account-weeks can settle check 9). Waiting on: the independent check, then the checker's runtime probe on the Windows PC or test Mac. A repaired control never marks check 9 passed; the real measurement still needs a real week.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "spare-time-weekly-credit-evidence",
  "check": "9. Across one real reset",
  "requiredAction": "Keep one eligible account enabled all week with ready tickets. Capture credits before and after reset and compare the unused share with the same account's baseline.",
  "platform": "macos",
  "provider": "claude",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Read Linear list and refresh, pool and original sign-ins in the owned copy after native quit and reopen",
      "observedAt": 1797657195777,
      "result": "Zero Linear connectors, not-set-up, no ready teams or tickets. Original profiles only. The message and startup holds both expired on time with a test Claude reading."
    },
    {
      "operation": "Read installed claims and usage history by account and verify Linear status history for the two disposable tickets",
      "observedAt": 1797657255000,
      "result": "One cancelled pooled attempt, zero landed jobs. No matching end-of-job reading before reset. Neither original account inside 36 hours. Two in-window pool accounts had stale full readings."
    }
  ],
  "alternative": "No complete qualifying week with both credit samples and an account-specific baseline. The original account's last reset lacks an after reading for credits.",
  "expectedResult": "Lower unused share and unchanged paid credits.",
  "implementation": "Collect the missing real measurements during an authorised eligible run. No synthetic billing or historical readings."
}
</capability_evidence>

## Design (refined before code)

The real week cannot be built or faked; only measured. What is missing is a repeatable, read-only way to say whether an
account has a qualifying week yet. Today it is done by hand against `~/.usage/history.jsonl` (the evidence's attempt 2).
Reproduced locally: the log has `weekly` and `weekly <model>` windows for six Claude sign-ins but a `credits` window
only for the original (unlabelled) sign-in (2,920 rows); `reset_at` jitters by sub-seconds, so a week must be grouped.

Control: `scripts/spare-week-report.mjs` (+ `.d.mts`, spec `scripts/__tests__/spare-week-report.spec.ts`, npm script
`audit:spare-week`, one row in the capability-repair runbook, a section in `scripts/audit/README.md`). Read-only: opens one
file (`--history`, default `~/.usage/history.jsonl`), no network, no writes, no provider call, prints no secret. Per
account it groups weekly readings into account-weeks (resets within 15 minutes are one week), takes the last reading at or
before the reset (must be within 6 hours of every reset time the week names, measured from the exact times, else
`end-unknown`), unused share = 100 minus the fullest weekly window (spec rule 4), credits before/after = nearest `credits`
readings within 6 hours either side (same exact measure), compared only as whole amounts in one currency (commas only as
thousands separators); an unusable nearest reading stands for its side with no amount, never replaced by a further one,
and a model weekly window resetting more than 15 minutes before its line's all-models reset leaves that line's end
figure unknown. A week ends at the latest reset time its readings name. The log cannot tell when the switch
went on, so the person who switched it on names the sign-in and gives `--account` with `--enabled-from` (the time is
refused without a name, so it never applies to several sign-ins): the baseline is the mean unused share of that account's
completed weeks ending at or before it (at least 2), and only a week that began at or after it can `qualify` (a week it
began inside is `partial-week`; without the flag no week qualifies). A week began 7 days before its reset, or at the
account's previous recorded reset if that is earlier and less than two weeks before. Credits moved means any change in the
paid amount, to the last digit shown; readings with a time, reset or percentage that is not a real number are skipped. A qualifying week states whether unused share is lower
than baseline and whether paid credits moved. It never says the check passed: that the switch was on all week with ready
tickets is not in the log and stays a human/app-state fact.

Acceptance: spec covers grouping with jitter, stale post-reset rows ignored, end-unknown, missing credits, too few
baseline weeks, a qualifying week (lower and not lower, credits moved and unmoved, amounts in two currencies or not amounts at all), open week excluded, a baseline week whose reset times straddle the switch, enabled-from missing, inside
a week or after an earlier recorded reset, or given without an account, other sign-in's credits ignored, bad lines and a directory/missing path refused. Out-of-scope inputs: provider other than `claude`/`codex` log names are just filtered by
`--provider`; no account is ever created or switched. Stale ownership, cleanup and cancellation do not apply (no
resource is owned).

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "9. Across one real reset",
  "expectedResult": "Lower unused share and unchanged paid credits."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-0a572848-5e2d-4040-88a3-2c827d96d2a8_plan_history_56a9114075bae5512e172dff8289dbfe4314f35375ceb244735688a5ca1f3b13_completed.md`.
