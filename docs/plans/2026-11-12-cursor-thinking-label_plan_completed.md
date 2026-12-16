# Cursor thinking level on the input card

## Status
Complete. Cursor thinking now displays beside the model, using an explicit model-selector effort when available and Cursor default otherwise. Independent reasoning cannot affect the label or Max/Workflow tooltip. Execution is unchanged. Focused rendering checks, the full suite and all seven canonical checks pass on the final code. A second fresh completion reviewer returned VERDICT: PASS with no unresolved findings. Evidence: [history](2026-11-12-cursor-thinking-label_history_completed.md). No commits or branches were created.

## Scope and decision
Show a thinking label for Cursor beside the model. Read an explicit effort from the Cursor model selector (including documented bracket overrides), and otherwise show “Cursor default”. Ignore an independent reasoningEffort for Cursor because the adapter does not forward that field. Keep model selection and execution unchanged. Explicit effort variants remain available through the existing model menu.

## Work
- [x] Reproduce the missing label and run the existing focused tests.
- [x] Update the compact picker display; check default, encoded efforts, fast/thinking variants and bracket overrides through Angular rendering.
- [x] Add regression coverage without changing existing expectations.
- [x] Run npm run checks and npm run test:quiet. Independently review this task’s diff with task-completion-gate; preserve all unrelated work.

## Risks and verification
An inferred effort could mislead the user. Only known explicit values may become named levels; missing or unfamiliar values remain Cursor default. Claude, Codex, Copilot and other provider behaviour stays unchanged. Automated rendering and build checks cover the display; no live model turn is needed because execution is unchanged.
