# MiMo account-state remediation: round history

> **Superseded 30 Nov 2026:** James decided to stop using MiMo, so this document is closed without running its remaining work or checks. Nothing in it was verified by this closure; the code already on `main` is unchanged.

## 2026-11-10 queue round, item 0b24c0 (branch `queue/2026-10-27-mimo-account-state-0b24c0`)

Finding: the base already contains the account-state code (`9bb035697`, hand-merged 6 Nov),
the native-finality repair (`0389bf165`) and `vitest ^5.1.0`. No code edits were needed.

Verified present and wired (read the diff of `9bb035697`):
- `provider-account-chip.component.ts`: per-option `[selected]` bindings (LT-1008).
- `runtime-reconciler-account-handoff.ts` + `runtime-reconciler.ts`: in-place and respawn
  handoffs call `updateState` and `writeThroughIdentityLocked`; cursor kept for account-only
  changes; save failure publishes actual account and emits `ACCOUNT_HANDOFF_SAVE_WARNING` (LT-1009).
- `acp-jsonrpc-errors.ts`: redacted ACP envelope in `Error.cause` (LT-1010).

Commands (worktree, foreground):
- `npm run test:quiet -- <6 account/ACP/chip specs>`: exit 0, 6 files / 61 tests.
- `npm run test:quiet -- default-loop-native-finality, runtime-reconciler-account-handoff,
  provider-event-capture-service, provider-event-capture-maintenance specs`: exit 0, 4 files / 74 tests.
- `npm run checks`: exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints,
  build:main, build:renderer; ran on the Windows PC, 1m47s).
- `npm run generate:ipc && generate:aliases && generate:architecture`: exit 0, `git status` clean.

Not run: full suite (verifier owns it), independent completion gate, all live checks.
Plan note: the `2026-10-27-mimo-account-state-verification/` receipts folder it links to is
not in this checkout (left on the parked branch). No runtime was created by this round.
