# plan/execute A-B benchmark report

Session: /tmp/aio-r11-results/pilot-r11
Created: 2026-12-02T11:08:29.786Z

## Results per arm

| Arm | Runs | Hidden tests pass | Solved (tests + no damage) | Solved % (95% range) | Avg time | Avg output tokens | Avg Claude tokens | Avg local tokens | Judge W/L/T |
|---|---|---|---|---|---|---|---|---|---|
| B | 4 | 0 | 0 | 0% (0%–49%) | 49.1 min | 9786 | 0 | 1924112 | 0/0/0 |

Claude tokens are the volume Opus/Sonnet processed (planner + Claude-billed coder + takeover, including cache reads/writes); local tokens are the local model's coder volume. Hosted-GLM and Codex coder tokens appear in neither column.

## Serving setups (fairness control)

- B: llama-server-2.60.0-35b-131072-translator-blocks-v2

## Uncertainty (95% ranges)

The task is the unit: repeat runs of one task are not independent evidence, so ranges are Wilson score intervals over tasks. Overlapping ranges mean a gap can be noise — the plan's honest limits: 30 tasks can only show large differences, roughly 15–20 points.

| Arm | Solved | 95% range | Hidden tests pass | 95% range |
|---|---|---|---|---|
| B | 0% | 0%–49% | 0% | 0%–49% |

Arm A has no runs in this session, so no gap vs baseline can be computed.

## Cost (metered USD)

| Arm | Coder | Plans | Takeover | Total | Solved | Cost per solved |
|---|---|---|---|---|---|---|
| B | — | — | — | $0.00 | 0 | — |

- Shared Opus planners: $0.00 across the session's planned tasks.
- Shared Claude judging: $0.00 (Codex judging runs on ChatGPT plan limits — no metered cost).
- B: local coder: no metered cost (its logs hold a nominal CLI estimate that is never billed)
- Figures are the CLI-reported total_cost_usd per invocation (what Anthropic billed).
- Plan cost is shared: one Opus planner run per task feeds every plan arm, and each arm is charged its tasks' plans in full — summing arm totals double-counts plans.
- Spend includes runs later quarantined: the money was spent either way.

## Failure modes

| Arm | Looped | Tool-call errors | Hit turn cap | Gave up | Run errors |
|---|---|---|---|---|---|
| B | 0 | 2 | 0 | 3 | 3 |

## Judges

- Judge pairs with both judges answering: 0
- Pairs where both judges gave the same verdict: 0
- Judge verdicts that conflict with hidden tests: 0 (tests never overridden)
- Judge verdicts that cannot be compared with hidden tests: 0 (missing or changed scored patch identity)

## Local model speeds

- Speed gate (C2 / Flash-Next): not measured in this session

### Per-run probe speeds

| Arm | Measured runs | Unmeasured runs | Avg prompt tok/s | Avg write tok/s |
|---|---|---|---|---|
| B | 4 | 0 | 5358 | 70.3 |

## Pre-agreed decision rules

- [not triggered] speed gate (setup): C2 needs 300+ prompt tok/s and 15+ write tok/s on a real 30k-token prompt
  - not measured in this session
- [not triggered] pilot stop rule: stop if the better of C1/C2 is more than 25 points behind A on hidden tests
  - arm A results missing
- [not triggered] C1 vs C2: keep C2 in the full run only if it beats C1 clearly (>= 20 points or 2+ tasks)
  - C1/C2 coverage or repeat-run coverage incomplete or unmatched to A — rule not evaluable yet

## Notes

- Local-only mode: existing frozen plans required; judges deferred; no cloud coder or takeover.