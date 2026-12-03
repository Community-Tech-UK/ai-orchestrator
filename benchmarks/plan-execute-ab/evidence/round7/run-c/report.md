# plan/execute A-B benchmark report

Session: /Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-10-14-local-model-plan-ex-7dbbde/_scratch/plan-execute-ab/amended-names-20261127-c
Created: 2026-11-27T12:49:50.146Z

## Results per arm

| Arm | Runs | Hidden tests pass | Solved (tests + no damage) | Solved % (95% range) | Avg time | Avg output tokens | Avg Claude tokens | Avg local tokens | Judge W/L/T |
|---|---|---|---|---|---|---|---|---|---|
| A | 1 | 0 | 0 | 0% (0%–79%) | 10.8 min | 24347 | 4027439 | 0 | 0/0/0 |

Claude tokens are the volume Opus/Sonnet processed (planner + Claude-billed coder + takeover, including cache reads/writes); local tokens are the local model's coder volume. Hosted-GLM and Codex coder tokens appear in neither column.

## Uncertainty (95% ranges)

The task is the unit: repeat runs of one task are not independent evidence, so ranges are Wilson score intervals over tasks. Overlapping ranges mean a gap can be noise — the plan's honest limits: 30 tasks can only show large differences, roughly 15–20 points.

| Arm | Solved | 95% range | Hidden tests pass | 95% range |
|---|---|---|---|---|
| A | 0% | 0%–79% | 0% | 0%–79% |

Arm A has no runs in this session, so no gap vs baseline can be computed.

## Cost (metered USD)

| Arm | Coder | Plans | Takeover | Total | Solved | Cost per solved |
|---|---|---|---|---|---|---|
| A | $1.97 | — | — | $1.97 | 0 | — |

- Shared Opus planners: $0.00 across the session's planned tasks.
- Shared Claude judging: $0.00 (Codex judging runs on ChatGPT plan limits — no metered cost).
- Figures are the CLI-reported total_cost_usd per invocation (what Anthropic billed).
- Plan cost is shared: one Opus planner run per task feeds every plan arm, and each arm is charged its tasks' plans in full — summing arm totals double-counts plans.
- Spend includes runs later quarantined: the money was spent either way.

## Failure modes

| Arm | Looped | Tool-call errors | Hit turn cap | Gave up | Run errors |
|---|---|---|---|---|---|
| A | 0 | 1 | 0 | 0 | 0 |

## Judges

- Judge pairs with both judges answering: 0
- Pairs where both judges gave the same verdict: 0
- Judge verdicts that conflict with hidden tests: 0 (tests never overridden)
- Judge verdicts that cannot be compared with hidden tests: 0 (missing or changed scored patch identity)

## Local model speeds

- Speed gate (C2 / Flash-Next): not measured in this session

## Pre-agreed decision rules

- [not triggered] speed gate (setup): C2 needs 300+ prompt tok/s and 15+ write tok/s on a real 30k-token prompt
  - not measured in this session
- [not triggered] pilot stop rule: stop if the better of C1/C2 is more than 25 points behind A on hidden tests
  - C1/C2 coverage or repeat-run coverage incomplete or unmatched to A — rule not evaluable yet (unless C2 was speed-gated out)
- [not triggered] C1 vs C2: keep C2 in the full run only if it beats C1 clearly (>= 20 points or 2+ tasks)
  - C1/C2 coverage or repeat-run coverage incomplete or unmatched to A — rule not evaluable yet