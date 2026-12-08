# Live test: broken Codex tool server in a live-test copy

Plan: [capability-09b0612e-2176-4617-8bc8-ed36d6dcb0ec_plan.md](capability-09b0612e-2176-4617-8bc8-ed36d6dcb0ec_plan.md).
Defects found here go into `docs/plans/livetest-remediation-register.md` as a new LT-NNN (reserve with `node scripts/next-lt-id.mjs --reserve`); evidence stays in this file.

Prerequisites: the reviewed checkpoint built and started as a fresh dev copy with `dev-app.js start --port <p> --data /tmp/aio-lt-codex-overlay --mac` (Codex must be signed in, so the test Mac, not the PC). Stop and remove only this copy afterwards.

## Check 1: overlay reaches a real Codex session

- Steps: (1) `dev-app.js shell --port <p> 'umask 077; printf "[mcp_servers.broken_probe]\ncommand = \"/nonexistent/aio-broken-tool-server\"\n" > "$AIO_DEV_USER_DATA_PATH/codex-config-overlay.toml"'`. (2) In the copy, create a Codex session and send one short prompt. (3) Read the session's output and `app.log` in the data folder.
- Expected: the log shows "Applying the Codex live-test tool-server overlay" with server `broken_probe`; the session answers; the Codex tool-server diagnostic appears once per turn/category with the server's safe display name, raw detail only under Details. `~/.codex/config.toml` on that computer is byte-identical before and after.
- Why deferred: needs a rebuilt app, a signed-in Codex and a real provider turn.

## Check 2: refusal and cleanup

- Steps: replace the file with `model = "x"` and start another Codex session; then delete the file and start a third.
- Expected: the second session fails to start with an error naming the overlay rule (no silent fallback); the third starts with no broken server. Finally `dev-app.js stop --port <p>` and remove `/tmp/aio-lt-codex-overlay`.
- Why deferred: same as Check 1.

## Evidence run — 8 December 2026 (queue worker, test Mac dev copy)

Copy: `dev-app.js start --port 9512 --data /tmp/aio-lt-queue-a775bec4 --needs codex --mac`, started on `ct-test-mac` (Codex needs the signed-in Mac, so not the PC). Startup capabilities in the copy: `provider.codex` ready. Driven over CDP with focus emulation on. `~/.codex/config.toml` on the test Mac: sha256 `62368ac4…2759` before the overlay, after each session and after cleanup (identical).

### Check 1: PASS

- Overlay written with the step's exact content (mode 0600). Codex session created, one short prompt sent.
- `app.log`: `CodexLiveTestOverlay "Applying the Codex live-test tool-server overlay" {"servers":["broken_probe"]}` (logged at session home preparation; twice for the one session, 03:02:19).
- Session reached `idle` and answered `PONG`. One diagnostic in the session: "A tool server didn't start for this Codex session: broken_probe. What to do: Check the tool server in Settings, then try again." (category `tool-server`, non-fatal); the raw detail `MCP server broken_probe failed to start: … No such file or directory (os error 2)` is only in `errorPresentation.rawDetail`.
- Not separately measured: a second turn on the same session (the "once per turn/category" repeat). One turn showed exactly one notice.

### Check 2: PASS after a fix (LT-1268)

- First run (build before the fix): overlay replaced with `model = "x"`; the new session went to `error` with no silent fallback, but its Details read only "Failed to prepare isolated CODEX_HOME; refusing to start Codex without state isolation". The overlay rule appeared only as an `app.log` warning (`CodexHomeManager`: "may only define [mcp_servers.<name>] tables (found "model")"). The step expects an error naming the overlay rule, so this was a defect: filed as **LT-1268** (register), fixed in this branch (`codex-home-manager.ts` keeps `lastFailure`; `codex-base-adapter.ts` appends it to the start error), with a unit test in each of `codex-live-test-overlay.spec.ts` and `codex-cli-adapter.app-server.spec.ts`.
- Re-check on a rebuilt copy (same data folder, overlay still `model = "x"`): new session `error`, Details: "Failed to prepare isolated CODEX_HOME: The Codex live-test overlay may only define [mcp_servers.<name>] tables (found "model"); refusing to start Codex without state isolation".
- Overlay file deleted; third session started and answered `PONG` with no `broken_probe` notice and no new overlay log line. It did show notices for `stripe` and `comtech`: those are servers in the test Mac's own real Codex config, unrelated to the overlay.
- Cleanup: sessions terminated, scratch work folder removed, copy stopped (`dev-app.js stop --port 9512`; `status` shows no copies on the test Mac). `dev-app.js stop` removes the copy's checkout but not the data folder given with `--data`, and `shell` only works while a copy runs. Verifier round 1 flagged the leftover `/tmp/aio-lt-queue-a775bec4`; fixed on 8 December 2026: a second copy was started on the same folder to confirm it was still there (a `shell` clean-up scheduled from inside the copy is killed when `stop` ends the copy's process group, so it does not work), stopped, and the folder then removed on the test Mac over its SSH route (`rm -rf`). Re-checked afterwards over SSH: the folder is gone, no process mentions it, and `dev-app.js status` shows no copy on port 9512 (only another session's copy on 9555, which was left alone). The tooling gap (stop never removes a supplied data folder) is reported as a follow-up.

### Gates for the fix

Unit: overlay spec, home-manager spec and app-server adapter spec, 157 tests passed. `npm run checks -- "npm run typecheck" "npm run lint"`: both passed.
