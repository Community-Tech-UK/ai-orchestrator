## Snapshot of 2026-10-27-campaign-defects-runtime-followup_history.md

# Campaign defects runtime follow-up: history

## Round 5 resume (26 Nov 2026): usage-limit wait

Resumed after waiting for provider usage. No unticked plan items remained. Findings:

- Branch `queue/2026-10-27-campaign-defects-ru-fb7243` HEAD `4e23f5f36`, base `73ff52bef`; main has moved far ahead
  and already holds the hand-merged code (`67adab3ec`). `git merge-tree HEAD main` reports conflicts in
  `codex-app-server-turn-adapter.ts`, `instance-list-load-failure.component.spec.ts` (add/add) and
  `instance-list.component.ts`; no source change was made here, landing should keep main's versions.
- Checks on the branch: `npx tsc --noEmit` exit 0; `npm run typecheck:spec` clean; `npm run lint` all files pass;
  `npm run test:quiet` on five focused files (crash-recovery readiness, claude interrupted result, codex provider-turn
  follow, rail load-failure component, instance-list store) 94 tests pass.
- Live acceptance: 12 Nov queue run (`_evidence/2026-11-12-queue-b66c0914/report.md`) passed all sections except
  "genuine failed completion stays an error" (no safe real provider failure available); that stays open in the `_livetest.md`.
- Not run: full suite, builds, new live checks (verifier / live-test owners).
