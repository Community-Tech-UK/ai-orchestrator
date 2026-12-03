# plan/execute A-B benchmark report

Session: /Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-10-14-local-model-plan-ex-7dbbde/_scratch/plan-execute-ab/amended-names-20261127
Created: 2026-11-27T12:14:28.700Z

## Results per arm

| Arm | Runs | Hidden tests pass | Solved (tests + no damage) | Solved % (95% range) | Avg time | Avg output tokens | Avg Claude tokens | Avg local tokens | Judge W/L/T |
|---|---|---|---|---|---|---|---|---|---|
| A | 3 | 0 | 0 | 0% (0%–56%) | 21.8 min | 41103 | 8437118 | 0 | 0/0/0 |
| D | 3 | 0 | 0 | 0% (0%–56%) | 2.1 min | 9814 | 2132657 | 0 | 0/5/1 |
| G | 3 | 0 | 0 | 0% (0%–56%) | 13.7 min | 23663 | 0 | 0 | 3/2/1 |

Claude tokens are the volume Opus/Sonnet processed (planner + Claude-billed coder + takeover, including cache reads/writes); local tokens are the local model's coder volume. Hosted-GLM and Codex coder tokens appear in neither column.

## Uncertainty (95% ranges)

The task is the unit: repeat runs of one task are not independent evidence, so ranges are Wilson score intervals over tasks. Overlapping ranges mean a gap can be noise — the plan's honest limits: 30 tasks can only show large differences, roughly 15–20 points.

| Arm | Solved | 95% range | Hidden tests pass | 95% range |
|---|---|---|---|---|
| A | 0% | 0%–56% | 0% | 0%–56% |
| D | 0% | 0%–56% | 0% | 0%–56% |
| G | 0% | 0%–56% | 0% | 0%–56% |

### Solved-rate gap vs arm A (percentage points)

| Arm | Gap vs A | 95% range | Reading |
|---|---|---|---|
| D | 0 | -56 to +56 | can be noise at this size |
| G | 0 | -56 to +56 | can be noise at this size |

Gaps use Newcombe's interval for two proportions. The arms share tasks, so a paired interval would be tighter when outcomes move together; this form is the conservative side.

## Cost (metered USD)

| Arm | Coder | Plans | Takeover | Total | Solved | Cost per solved |
|---|---|---|---|---|---|---|
| A | $13.82 | — | — | $13.82 | 0 | — |
| D | $1.47 | $3.85 | — | $5.33 | 0 | — |
| G | — | — | — | $0.00 | 0 | — |

- Shared Opus planners: $3.85 across the session's planned tasks.
- Shared Claude judging: $7.71 (Codex judging runs on ChatGPT plan limits — no metered cost).
- D: includes the Opus planner cost of its tasks (one planner run per task, shared with every plan arm and counted in full, so cost per solved is this workflow standalone)
- G: Codex runs on ChatGPT plan limits: no metered USD cost
- Figures are the CLI-reported total_cost_usd per invocation (what Anthropic billed).
- Plan cost is shared: one Opus planner run per task feeds every plan arm, and each arm is charged its tasks' plans in full — summing arm totals double-counts plans.
- Spend includes runs later quarantined: the money was spent either way.

## Failure modes

| Arm | Looped | Tool-call errors | Hit turn cap | Gave up | Run errors |
|---|---|---|---|---|---|
| A | 0 | 1 | 0 | 0 | 0 |
| D | 0 | 0 | 0 | 0 | 0 |
| G | 1 | 3 | 0 | 0 | 0 |

## Judges

- Judge pairs with both judges answering: 6
- Pairs where both judges gave the same verdict: 3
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

## Notes

- Arm G results are descriptive: equivalent execution limits with Claude have not been established. Codex reports completed model output, so stopping its stream cannot guarantee the same pre-execution budget. Do not use retained G comparisons for a quality, speed or subscription recommendation.