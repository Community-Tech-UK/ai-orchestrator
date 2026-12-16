# MiMo stops and misleading remote startup failures

## Status

Implemented and verified in a repair-only installer. All seven canonical checks, the final full suite, real OpenCode replay, packaged native-runtime/dependency checks, signature and disk-image integrity pass. Fresh independent verdict: PASS, no actionable findings. The installer is `release/Harness-0.1.0-mac-arm64-2026-11-13-mimo-stops.dmg`; it has not been installed. Existing unfinished checkout work was excluded and preserved. Hosted MiMo repetition is not claimed eliminated. Installed-app checks require an authorised restart and remain in [live checks](2026-11-13-mimo-stops_livetest_superseded.md). No feature branch, worktree, commit, restart or deployment was performed; temporary source/dependency/app staging is removed after verification.

## Acceptance and work

- [x] Compare native provider calls, Harness logs and installed code; distinguish legitimate protection from false command identification.
- [x] Return remote helper identity after successful initial-input dispatch and actual worker activity, without waiting for the full turn; preserve startup failures and owned completion/recovery.
- [x] Persist a plain-English transcript explanation for automatic tool-loop stops and failed automatic stops; stop blaming the user for automatic cancellations. Keep protection enabled; do not claim the model defect is fixed.
- [x] Do not classify deliberate hibernation as a crash, including detection/recovery work completing after sleep or wake. Keep genuine unexpected-exit recovery and existing hibernation policy.
- [x] Include and reverify the existing [November 12 fixes](2026-11-12-opencode-basic-command-reliability_plan_completed.md): distinguish completed commands after partial input, retain real repetition detection, and keep late output from restarting a settled turn's watchdog. Do not change the completed source plan.
- [x] Reproduce executing paths before/after changes, then add regression coverage without weakening existing tests.
- [x] Run focused verification, canonical checks and the full suite; record pre-existing failures separately.
- [x] Obtain a genuinely fresh task-completion-gate review of this task's changes and fix findings.
- [x] Prepare an updated local build if the verification gates permit it. Keep installed-app checks explicitly pending until safely installed/restarted.

## Scope and decisions

Use existing automatic-startup ownership and event-forwarding/persistence paths. Remote startup acceptance must not bypass startup errors or detach unhandled promises. Transcript notices must not include commands, arguments or raw tool names, must distinguish a pending stop from a failed stop, and must not label genuine completion as a model crash. MiMo's model-side repetition cannot be eliminated by repairing Harness; fresh-context or model changes remain an explicit user choice.

Main agent owns `src/main/orchestration/tool-loop-notice.ts`, `src/main/app/instance-event-forwarding.ts`, shared interrupt copy and their focused tests. Independent helper owns the remote tool acceptance path, `src/main/instance/lifecycle/idle-monitor.ts` and their tests. Preserve all unrelated changes already present in this checkout.

The delivery candidate adopts only eight existing source diffs: the provider-event contract/schema, `instance-tool-loop-wiring.ts`, `adapter-runtime-event-bridge.ts`, `doom-loop-detector.ts`, `tool-call-argument-material.ts`, `tool-observation-hash.ts` and `instance-communication.ts`, plus the two existing OpenCode/late-output regression files. The dirty `instance-communication-provider-events.ts` cost attribution change is explicitly excluded. The root working tree is preserved; candidate files must match the root repair files byte for byte.

The one disposable source copy is `_scratch/mimo-stops/clean-source`, detached at saved commit `00eb0b32a68588c7411f05632dbb7e645adf5677`. It is a local clone for verification/build, not a new feature branch or worktree. External dependencies are reused through a shallow symlink overlay; workspace packages resolve to candidate sources. No package installation or shared dependency mutation occurs. Remove this copy and unpacked app after verification, retaining only the installer and small evidence.

## Evidence

Local read-only evidence: `_scratch/mimo-stops/evidence.md` (helper). Native OpenCode store: session `ses_e2f79d98bffe0zEyDfgn95Uin4`; Harness instance `iodog0f83`. App log at 2026-11-13 01:05:15 UTC records critical repeat-no-progress and `tool-loop-auto` interrupt. The remote helper was spawned at 00:47:08; the calling tool timed out at 00:48:02 while initial send completed at 00:48:25.

Upstream primary reports: https://github.com/anomalyco/opencode/issues/57584 and https://mimo.xiaomi.com/blog/mimo-v2-6-tool-call-repetition. These corroborate model repetition but do not establish any particular API model has received a fix.

Baseline focused command-identity/late-output tests pass; real installed OpenCode against deterministic local model executes distinct commands without stop on current source. Baseline canonical checks reported file-size failures in unrelated `claude-cli-adapter.ts` and `session-continuity.ts`; a later parallel checkout change also crossed the existing `instance-lifecycle.ts` limit. These are not modified by this task. Inspect final command output before classifying remaining gates. Local packaging preparation initially used Homebrew Node, which lacks the standalone-binary build fuse; worker/loop/MCP binaries were subsequently built successfully with the project's pinned Node 24.22.1. Main and renderer builds pass.

## Final delivery evidence

Small retained receipts are under `_scratch/mimo-stops/`:

- `clean-candidate-final-manifest.json` and `reviewed-source.tgz`: exact saved baseline plus 24 repair source/test files, matching the original working-tree repair bytes. No unrelated cost/stopped-helper changes are included.
- `clean-final-checks-results.json`: every canonical check exits zero, on the Windows PC. `clean-build-final.log`: complete local main/renderer/helper/standalone executable builds pass using pinned Node.
- `clean-final-full-results.json`: success, zero failures, 46,949 passed and 11 existing pending/platform cases. Mac-only results are included. `clean-final-full-console.log` reports 3,703 files passing. Focused/adjacent verification also passes; `fresh-clean-focused-vitest.log` retains the independent focused rerun.
- `native-final-counted.log`: actual installed OpenCode plus deterministic loopback model completes seven distinct commands with equal output; seven results, no false detection or stop. Auxiliary title requests are excluded from the fixture command counter. Genuine repetitions remain covered by adapter/detector tests and the observed incident record.
- `fresh-clean-gate.md`: genuinely fresh independent task-completion-gate PASS, including source integrity, test integrity, wiring, async state, security/performance and package checks.
- `package-content-final.json`: all 14 repaired runtime modules in the archive equal the compiled candidate; excluded cost mapper remains baseline. `package-runtime-final.log`: 443 reachable dependency packages, 676 dependency edges, no resolution outside the package, real in-memory SQLite query and native terminal/ONNX module loads pass under Electron 42.11.18/ABI 146. No application/browser window was started.
- `installer-receipt.json`: final installer path, bytes and checksum. `dmg-verification.log`: disk image checksum valid. App code signature passes deep/strict verification, independently repeated by the verifier.

The first original-checkout test runs failed in unrelated unfinished work (210 then 207 failures); those builds are not delivered. Both symlink-based package attempts omitted dependencies and were deleted. Final packaging uses a physical lockfile-exact production install with scripts disabled and same-version trusted native artifacts, recorded in `clean-physical-native-artifacts.json` and `clean-physical-package-receipt.json`. The exact Electron version was supplied as a packaging-only option because production staging omits the development Electron package. No manifest, lockfile, compiler or test configuration was changed. Shared original dependencies are unchanged. Local signing follows the normal local-build policy; notarization is disabled for this local installer.
