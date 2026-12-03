# plan/execute A-B benchmark report

Session: /Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-10-14-local-model-plan-ex-7dbbde/_scratch/plan-execute-ab/pilot-r9-report
Created: 2026-11-28T10:46:59.194Z

## Results per arm

| Arm | Runs | Hidden tests pass | Solved (tests + no damage) | Solved % (95% range) | Avg time | Avg output tokens | Avg Claude tokens | Avg local tokens | Judge W/L/T |
|---|---|---|---|---|---|---|---|---|---|
| C2 | 10 | 3 | 3 | 30% (11%–60%) | 21.7 min | 13418 | 1225843 | 1085107 | 0/0/0 |
| C1 | 9 | 2 | 2 | 22% (6%–55%) | 11.8 min | 13788 | 1165520 | 866737 | 0/0/0 |
| A | 10 | 3 | 3 | 30% (11%–60%) | 0.0 min | 0 | 0 | 0 | 0/0/0 |
| D | 9 | 3 | 3 | 33% (12%–65%) | 0.0 min | 0 | 0 | 0 | 0/0/0 |
| G | 10 | 3 | 3 | 30% (11%–60%) | 0.0 min | 0 | 0 | 0 | 0/0/0 |

Claude tokens are the volume Opus/Sonnet processed (planner + Claude-billed coder + takeover, including cache reads/writes); local tokens are the local model's coder volume. Hosted-GLM and Codex coder tokens appear in neither column.

## Serving setups (fairness control)

- C2: llama-server-2.60.0-flash-next-65536-cpu-moe-translator-blocks-v2
- C1: llama-server-2.60.0-27b-65536-translator-blocks-v2

## Uncertainty (95% ranges)

The task is the unit: repeat runs of one task are not independent evidence, so ranges are Wilson score intervals over tasks. Overlapping ranges mean a gap can be noise — the plan's honest limits: 30 tasks can only show large differences, roughly 15–20 points.

| Arm | Solved | 95% range | Hidden tests pass | 95% range |
|---|---|---|---|---|
| C2 | 30% | 11%–60% | 30% | 11%–60% |
| C1 | 22% | 6%–55% | 22% | 6%–55% |
| A | 30% | 11%–60% | 30% | 11%–60% |
| D | 33% | 12%–65% | 33% | 12%–65% |
| G | 30% | 11%–60% | 30% | 11%–60% |

### Solved-rate gap vs arm A (percentage points)

| Arm | Gap vs A | 95% range | Reading |
|---|---|---|---|
| C2 | 0 | -36 to +36 | can be noise at this size |
| C1 | -8 | -42 to +30 | can be noise at this size |
| D | +3 | -34 to +40 | can be noise at this size |
| G | 0 | -36 to +36 | can be noise at this size |

Gaps use Newcombe's interval for two proportions. The arms share tasks, so a paired interval would be tighter when outcomes move together; this form is the conservative side.

## Cost (metered USD)

| Arm | Coder | Plans | Takeover | Total | Solved | Cost per solved |
|---|---|---|---|---|---|---|
| C2 | — | — | — | $0.00 | 3 | $0.00 |
| C1 | — | — | — | $0.00 | 2 | $0.00 |
| A | — | — | — | $0.00 | 3 | $0.00 |
| D | — | — | — | $0.00 | 3 | $0.00 |
| G | — | — | — | $0.00 | 3 | $0.00 |

- Shared Opus planners: $0.00 across the session's planned tasks.
- Shared Claude judging: $0.00 (Codex judging runs on ChatGPT plan limits — no metered cost).
- C2: local coder: no metered cost (its logs hold a nominal CLI estimate that is never billed)
- C2: includes the Opus planner cost of its tasks (one planner run per task, shared with every plan arm and counted in full, so cost per solved is this workflow standalone)
- C1: local coder: no metered cost (its logs hold a nominal CLI estimate that is never billed)
- C1: includes the Opus planner cost of its tasks (one planner run per task, shared with every plan arm and counted in full, so cost per solved is this workflow standalone)
- D: includes the Opus planner cost of its tasks (one planner run per task, shared with every plan arm and counted in full, so cost per solved is this workflow standalone)
- G: Codex runs on ChatGPT plan limits: no metered USD cost
- Figures are the CLI-reported total_cost_usd per invocation (what Anthropic billed).
- Plan cost is shared: one Opus planner run per task feeds every plan arm, and each arm is charged its tasks' plans in full — summing arm totals double-counts plans.
- Spend includes runs later quarantined: the money was spent either way.

## Failure modes

| Arm | Looped | Tool-call errors | Hit turn cap | Gave up | Run errors |
|---|---|---|---|---|---|
| C2 | 0 | 4 | 0 | 5 | 5 |
| C1 | 0 | 5 | 0 | 5 | 6 |
| A | 0 | 0 | 0 | 0 | 0 |
| D | 0 | 0 | 0 | 0 | 0 |
| G | 0 | 0 | 0 | 0 | 0 |

## Judges

- Judge pairs with both judges answering: 0
- Pairs where both judges gave the same verdict: 0
- Judge verdicts that conflict with hidden tests: 0 (tests never overridden)
- Judge verdicts that cannot be compared with hidden tests: 0 (missing or changed scored patch identity)

## Local model speeds

| Model | Measured at | Prompt tok/s | Write tok/s | Source | Gate |
|---|---|---|---|---|---|
| qwen3.6-35b-a3b | 2026-11-28T02:28:47.193Z | 11988 | 283.5 | wall-clock | n/a |
| qwen3.8-27b | 2026-11-28T02:32:26.794Z | 3037 | 59.2 | wall-clock | n/a |
| qwen3.8-flash-next | 2026-11-28T02:43:54.956Z | 740 | 26.3 | wall-clock | PASS (keep C2) |

- Speed gate (C2 / Flash-Next): PASS — keep C2 — prompt 740 tok/s and write 26.3 tok/s both clear the gate

### Per-run probe speeds

| Arm | Measured runs | Unmeasured runs | Avg prompt tok/s | Avg write tok/s |
|---|---|---|---|---|
| C2 | 8 | 2 | 793 | 49.0 |
| C1 | 9 | 0 | 3036 | 61.8 |

## Pre-agreed decision rules

- [not triggered] speed gate (setup): C2 needs 300+ prompt tok/s and 15+ write tok/s on a real 30k-token prompt
  - prompt 740 tok/s and write 26.3 tok/s both clear the gate
- [not triggered] pilot stop rule: stop if the better of C1/C2 is more than 25 points behind A on hidden tests
  - C1/C2 coverage or repeat-run coverage incomplete or unmatched to A — rule not evaluable yet (unless C2 was speed-gated out)
- [not triggered] C1 vs C2: keep C2 in the full run only if it beats C1 clearly (>= 20 points or 2+ tasks)
  - C1/C2 coverage or repeat-run coverage incomplete or unmatched to A — rule not evaluable yet

## Notes

- Arm G results are descriptive: equivalent execution limits with Claude have not been established. Codex reports completed model output, so stopping its stream cannot guarantee the same pre-execution budget. Do not use retained G comparisons for a quality, speed or subscription recommendation.