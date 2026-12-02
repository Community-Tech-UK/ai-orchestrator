## Snapshot of 2026-12-01-agent-operated-setup_history.md

# Agent-operated setup: round evidence

Active history for [the plan](2026-12-01-agent-operated-setup_plan.md). Read only if the plan's Status points here.

## Round 1 (1-2 Dec 2026, queue worker)

Method: steps 1 and 2 written by the worker; steps 3 and 6, step 4 and step 5 each written by a separate agent in the same
worktree, then checked together. One independent read-only review agent traced the security-sensitive paths.

### What exists

- Step 1: `src/main/global-pause/safe-restart.ts` (+ runtime), `aio-mcp pause restart`, boot step "Safe restart follow-up".
  Reuses `GlobalPauseService.pauseForRestart`, `resume`; adds `addResumeNote`/`resumeNoteFor` (wake-up line for one
  session) and `abandonCollection` (lets `resume` run when a session hung).
- Step 2: `src/main/mcp/orchestrator-tools-rpc-settings-proposal.ts`, `aio-mcp settings propose`; card action
  `settings_change_proposal` through the existing permission queue; applied only for `granted && decidedBy === 'user'`.
- Steps 3 and 6: `src/main/home-base/*`, `aio-mcp home-base ...`, mobile gateway routes for phone invitations.
- Step 4: `src/main/browser-gateway/cli-device-sign-in-*.ts` behind `browser.start_device_login {provider:'github'}`.
- Step 5: `src/main/admin-actions/*`, `aio-mcp admin-action`, `scripts/windows-admin/install-harness-admin-actions.ps1`.
- Six off-by-default operator-only settings: `agentSafeRestartEnabled`, `agentSettingProposalsEnabled`,
  `agentAdminActionsEnabled`, `agentDeviceSignInGithubAccount` (empty is off), `homeBasePairingEnabled`,
  `homeBaseOperatorEnabled`. Operator-only anchor count 34 to 40 (spec and both CLI docs updated).

### Review findings and what was done

1. Confirmed: a refused restart (session that would not stop) left all work paused, because `resume()` returned the hung
   collection. Fixed with `abandonCollection()` plus a generation guard; new spec runs the real service with a runtime
   whose interrupt never resolves.
2. A paired Harness's token had the whole phone API. Fixed: allow-list of four routes in
   `MobileGatewayHomeBaseHandlers.permits`, wired in the gateway server; specs at handler and server level.
3. An agent could pair with a public host and invite the phone to it. Fixed: addresses must be private, `.local` or
   Tailscale; specs for both lists.
4. Proposals use the same value checks as the Settings screen (closed keys with a schema are schema-checked). Accepted.
5. Phone approval card for `settings_change_proposal` and `admin_action_run`: not built (needs a new phone prompt kind and
   app work). Reported as a follow-up.
6. Fixed: concurrent accept left a spare code; an unreadable restart record is now removed instead of failing each boot.

### Commands run (worktree)

- `npm run checks`: typecheck, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all passed; typecheck:spec
  failed once on a mock type in `safe-restart.spec.ts`, fixed, then `npm run checks -- "npm run typecheck:spec"` passed.
- `npm run generate:architecture`, `generate:ipc`, `generate:aliases`: no tracked file changed.
- Focused specs over global-pause, home-base, admin-actions, cli-device-sign-in, mobile-gateway, mcp, core/config,
  shared/types, settings screens, approvals banner rules, app init steps, computers and device-login: 362 files, 6,026
  tests passed (run before the review fixes); after the fixes: global-pause + home-base + mobile-gateway + home-base CLI/RPC,
  561 tests passed, and `mobile-gateway-server.spec.ts` 120 passed.
- Not run: full `npm run test:quiet` (verifier), anything on the real test Mac, Windows PC, GitHub, phone or a restart.

### Live uses

None yet. Record each of the seven checks from the live-test doc here once run, without codes, tokens or passwords.

## Round 2 (2 Dec 2026): post-merge headroom failure

`oct-settings-headroom.spec.ts` failed after merging main: `settings.types.ts` and `settings-control-policy.ts` had to keep 130 lines under their ceilings, and the new settings used up too many. Moved the four `agent*` settings into `src/shared/types/agent-setup-settings.types.ts` (extended by `AppSettings`) and those plus the two home-base switches into `src/main/core/config/settings-agent-setup-policy.ts` (spread into the policy). No ceilings raised. `npm run checks` 7/7 green; full `npm run test:quiet`: 4103 files, 53858 tests passed.

## Round 3 (2 Dec 2026, queue worker, after verifier round 2)

Verifier findings: (1) no phone approval card for protected-setting and administrator requests; (2) no phone invitation
screen or accept-route call. Both were client work, so both are built, not deferred.

### What was built

- Gateway: new prompt kind `protected` (`MobilePromptDto.protectedDetails` = labelled lines). `MobileGatewayProtectedApprovalHandlers`
  (`mobile-gateway-protected-approval-handlers.ts`) listens to the permission queue (`permission:requested` /
  `permission:resolved`, plus anything already waiting at attach), projects only `settings_change_proposal` and
  `admin_action_run`, and answers on `POST /api/protected-approvals/:id/respond` with `registry.resolve(id, granted, 'user')`
  so the proposal path still sees `decidedBy: user`. Either side answering first closes the other card; a late tap gets 404
  or 409 and changes nothing. Wired through `MobileGatewayAwayFeatures`.
- Owner only: `isOwnerOnlyPrompt` (browser and protected) now drives snapshot profile routing, push profile, clear-event
  routing and the member respond guard; a paired Harness's route allow-list (`permits`) does not include the new route; the
  generic session respond route answers 409 for a protected prompt so it can never resolve it by the wrong path.
- Push: protected alert uses category `AIO_PROTECTED_APPROVAL` (no Approve/Deny buttons on the alert; read the card first)
  and carries no before/after values.
- Phone: approval sheet branch for `protected` (title, message, labelled before/after lines, Allow/Deny, no scope choice);
  `ApprovalPresentationStore.decide` calls `respondProtected`; `GatewayClient` gains `respondProtected`,
  `pairingInvitations`, `acceptPairingInvitation`, `declinePairingInvitation`; new `PairingInvitationsComponent` on the
  Hosts screen (lists, Pair, Not now, refresh every 15 s); accept pairs with the returned address and one-time code via the
  existing `pairWithHost`, adds the home base host and keeps the selected host; a push tap with `kind: pairing_invitation`
  opens the Hosts screen on the sending host.
- Contracts: new `mobile-gateway-approvals.types.ts` (browser/protected answers, invitation DTOs) re-exported by
  `mobile-gateway.types.ts` with `export type *`, because that file sat exactly at its 700-line limit and its spec forbids
  `import` lines there.

### Commands run (worktree)

- `npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all passed.
- `npm run test:quiet -- src/main/mobile-gateway src/main/home-base src/main/mcp packages/contracts src/renderer/app/core/state`:
  275 files, 3148 tests passed. New specs: protected-approval handlers (14), snapshot, push; contracts ownership spec passes.
- Phone (`apps/mobile`, dependency folder cloned from the root checkout): `node scripts/run-tests-quiet.cjs` 705 tests passed,
  `tsc -p tsconfig.app.json --noEmit` clean, eslint on the touched files clean.
- `generate:architecture`, `generate:ipc`, `generate:aliases` run; only the architecture inventory changed.

### Known limits

- A paired Harness (operator) device also receives the owner's WebSocket snapshot, so it can read a pending card's
  before/after text (non-secret tier only; secrets cannot be proposed). It still cannot answer. Same as browser approvals today.
- Live phone taps (both cards, the invitation) need the rebuilt phone app and are in the live-test doc.
