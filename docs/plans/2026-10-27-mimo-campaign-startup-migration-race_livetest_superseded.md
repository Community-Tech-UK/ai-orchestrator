# MiMo campaign migration repair: desktop startup

> **Superseded 30 Nov 2026:** James decided to stop using MiMo, so this document is closed without running its remaining work or checks. Nothing in it was verified by this closure; the code already on `main` is unchanged.

Status: OPEN. 3 Nov 2026: compiled native cold/warm database and context-worker startup passed. 12 Nov 2026: full desktop cold and warm startup passed with Chromium sandbox and GPU turned off (no migration error, worker healthy, migrations unchanged), but the acceptance needs them on, and a hardened agent session cannot start that (see the 12 Nov evidence run). Both checks stay open for a desktop session outside the jail.

Plan: [MiMo startup migration follow-up](2026-10-27-mimo-campaign-startup-migration-race_plan.md). Prerequisites: rebuild the assigned development checkout with the Node version in `.nvmrc`, a new disposable profile, a supported desktop session and authority to launch/control the development Harness there. No provider login, paid prompt, production profile or feature flag is required. Do not restart the installed Harness or interrupt its sessions.

## Remediation flow

Read [the campaign runbook](livetest-campaign-runbook.md). Record a reproduced defect in [the remediation register](livetest-remediation-register.md) with an implementation-status entry in the active remediation plan. Never extend a completed plan. Keep per-check evidence here, without credentials. Only the coordinator may close/rename this queue document after all checks pass.

## Remaining acceptance

- [ ] **Cold desktop startup.** From the assigned checkout, run the normal project builds (`rtk npm run build:main` and `rtk npm run build:renderer`). If needed, start the development renderer with `rtk npm run start:renderer -- --port 4567`. Choose a new empty disposable directory and launch the development app using `AIO_DEV_USER_DATA_PATH=<owned-disposable-directory> rtk npm run electron:dev`. Use the environment override, not `--user-data-dir`. In the supported desktop session record the build, time, safe startup log slice and observed window. Expected: the window opens; Work controls initializes without the migration-name uniqueness error or any other migration error; the context worker becomes ready, answers a request and remains healthy through startup without crashing or exhausting restarts. A spawn message alone is insufficient. Record Chromium sandbox/GPU failures separately; do not disable the sandbox to claim this acceptance.
- [ ] **Warm desktop startup.** Close only that disposable app normally. With it closed, retain metadata from its `rlm/rlm.db` using a read-only native connection: `SELECT name, applied_at, checksum FROM _migrations ORDER BY id`. Relaunch the same build with exactly the same `AIO_DEV_USER_DATA_PATH`. Expected: the window and Work controls initialize and the worker stays healthy again. Close it, compare the same metadata read-only, and confirm every known migration occurs once, none is pending, and checksums/timestamps are unchanged. Remove only the owned disposable profile and stop any renderer started for this check. Retain startup/health/metadata evidence and cleanup confirmation.

## Why these remain open

The worker exercised the actual compiled database facade and context-worker entrypoint with native SQLite, released both at migration entry on an empty profile, verified ready/request/shutdown, and compared all cold/warm migration rows. That short command-line run uses Electron as a Node runtime and child-process IPC. It does not exercise the desktop window or Electron's production utility-process transport. Current instructions prohibit opening a local Mac desktop without task-specific permission and hard-deny controlling Harness through Computer Use. The worker did not try to bypass these boundaries, open a local browser, or infer a Windows-worker outage. A separate authorized desktop run is required.

The runbook's older local-CDP/fallback wording does not override those current rules. This document preserves only this migration follow-up's cold/warm startup acceptance. The originating MiMo campaign's login, account identity, Chrome-closed and provider checks remain in [its own live-test document](2026-10-11-mimo-saved-usage-session_livetest_superseded.md).

## Evidence run — 2026-11-12 (Plan Queue livetest worker, item 4ff4f140)

Build: commit `1e25ac28b` in the queue worktree, Node v24.22.1 (matches `.nvmrc`). `npm run build:main` exit 0 and `npm run build:renderer` exit 0 (only the usual initial-bundle budget warning). The built renderer was served from a throwaway static server with index.html fallback on port 4583 (`PORT=4583`, which `window-manager.ts:123` reads), so another agent's `ng serve` on 4567/4440/4651 was not touched. App launched with `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-a6712fea` (environment override, not `--user-data-dir`) and `--remote-debugging-port=9583`. Focus emulation (`Emulation.setFocusEmulationEnabled` + `Page.setWebLifecycleState active`) was sent before every DOM assertion. Port 9583 was confirmed unused before launch. No credentials, provider login or paid prompt were used. No defect was reproduced, so nothing was added to the remediation register.

### Attempt 1 — normal launch, Chromium sandbox ON (the acceptance configuration). Result: window never opened

Started 2026-11-12T02:59:28Z with a fresh empty profile, no `--no-sandbox`, no `--disable-gpu`. This worker runs inside a Seatbelt-hardened Harness session, so Chromium's own sandbox cannot start:

```
sandbox_extension_issue_file_to_process failed for …/Electron.app: 1 (Operation not permitted)
sandbox initialization failed: Operation not permitted
Failed to initialize sandbox.
[ERROR] [RuntimeDiagnostics] Electron child process exited unexpectedly { type: 'GPU', reason: 'crashed', exitCode: 6 }
[ERROR] [RuntimeDiagnostics] Electron child process exited unexpectedly { type: 'Utility', reason: 'crashed', exitCode: 6, name: 'Network Service' }
[FATAL:…/gpu_data_manager_impl_private.cc:418] GPU process isn't usable. Goodbye.
```

The whole app exited about 1.3 s after start. No renderer page ever existed (`/json/version` answered only while the browser process was alive; no page target). This is a Chromium sandbox/GPU failure caused by running under the jail. It is recorded separately as the runbook asks and is **not** a migration failure. The main process did get as far as the parts this follow-up is about, before the GPU process killed it:

```
02:59:29.629Z [ContextWorkerClient] Context worker started
02:59:29.739Z [App] Initializing: Work controls
02:59:29.766Z [App] Initialized: Work controls
02:59:29.774Z [RLMContextManager] RLM persistence load summary { processRole: 'context-worker', … }
```

No migration-name uniqueness error and no other migration error appeared in the 425-line log. After the exit, a read-only native connection (`SELECT id,name,applied_at,checksum FROM _migrations ORDER BY id` through Electron-as-Node with the project's `better-sqlite3`) returned 82 rows, 0 duplicate names, last row `084_copilot_credits`.

### Attempt 2 — supplementary only: same build, `--no-sandbox --disable-gpu`, fresh profile

The runbook says the sandbox must not be disabled to claim this acceptance, so this run **does not tick either box**. It was done only to learn whether anything past the GPU failure would break. The profile from attempt 1 was deleted first.

Cold start, 2026-11-12T03:00:23Z:
- A window opened: page target title `Harness`, URL `http://localhost:4583/setup` (the first-run wizard of an empty profile), `document.hidden` false after focus emulation, body text length 381.
- Log: `Context worker started` 03:00:24.956Z, `Initialized: Work controls` 03:00:25.115Z. Zero lines matching worker restart/crash/exit. No migration error of any kind.
- The context worker answered real requests through the preload bridge: `rlmListStores` (`success:true`, 0 ms), `rlmGetStorageStats` (`residency.processRole: "context-worker"`, which proves the answer came from the worker), `rlmStorageGetHealth` (`level: "healthy"`, database 2,212,448 bytes). Run again about 30 s after start with the same result.
- Closed normally with `Browser.close` over CDP; port 9583 stopped answering and `pgrep` for the profile path/port found nothing.
- Read-only `_migrations` after the cold run: 82 rows, 0 duplicate names, sha1 of the dump `947ecdd3…`. The 82 names are exactly the 81 names in `src/main/persistence/rlm/rlm-migrations-*.ts` plus `083_automation_run_policy` in `rlm-schema.ts:30`, so nothing is pending.

Warm start (same build, same profile path), 2026-11-12T03:01:35Z:
- Window opened again (same title/URL), worker started at 03:01:36.427Z, `Initialized: Work controls` 03:01:36.450Z, zero worker restart/crash lines. The same three worker requests succeeded (`rlmListStores` now shows the `episodic-unified-store` created by the first run, so the second start really read the first start's database).
- Closed normally; read-only `_migrations` after the warm run is byte-for-byte identical to the one after the cold run (`cmp` identical, same sha1 `947ecdd3…`): 82 rows, no duplicates, no new rows, every `applied_at` and `checksum` unchanged.
- Names and checksums from attempt 1 (a separate fresh profile) equal those from attempt 2, so the checksums are deterministic across profiles.

Unrelated lines seen in attempt 2 and not counted as migration problems: `Thin-client WebSocket … EADDRINUSE 127.0.0.1:4880` (the installed Harness or another dev app already owns that port; it is logged as an initialisation failure of that one subsystem and startup continues), `Leftover process check failed { error: 'spawn EPERM' }` and a `sandbox-exec` probe failure (both caused by this session's Seatbelt jail), and `ENOENT … scandir '.claude/skills'` (the empty dev profile).

### What this settles and what it does not

- Settled by evidence: on this build the desktop main process, with a real Electron utility-process context worker, starts cold and warm with no migration error, the worker answers requests and stays up, migrations apply once and are untouched on the second start.
- **Not** settled: the acceptance as written requires the same thing with Chromium's sandbox and GPU on. A hardened agent session cannot start that, and the instructions forbid disabling the sandbox to claim it. Both boxes above stay unticked.

### Deferred live checks (need a desktop session that is not inside an agent's Seatbelt jail)

**Cold desktop startup**
1. In a normal Terminal (not a hardened agent session), from this branch: `npm run build:main && npm run build:renderer`, then serve `dist/renderer/browser` on a free port with index.html fallback, or run `npm run start:renderer -- --port 4567`.
2. `rm -rf /tmp/aio-lt-queue-a6712fea && mkdir /tmp/aio-lt-queue-a6712fea`, then `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-a6712fea PORT=<port> npx electron . --remote-debugging-port=9583` (no `--no-sandbox`, no `--disable-gpu`).
3. Send focus emulation over CDP, then call `rlmListStores`, `rlmGetStorageStats`, `rlmStorageGetHealth` from the renderer; capture the startup log lines for `Context worker started`, `Initialized: Work controls` and any `ERROR` lines.
Expected: window opens on `/setup`; no migration error; worker answers with `processRole: "context-worker"`; no worker restart lines; no Chromium sandbox/GPU crash.
Why deferred: attempt 1 above shows the GPU process cannot sandbox inside a hardened agent session, so the app exits before a window exists.

**Warm desktop startup**
1. After the cold run, close the app normally (`Browser.close` over CDP or Cmd+Q) and dump `SELECT name, applied_at, checksum FROM _migrations ORDER BY id` read-only from `/tmp/aio-lt-queue-a6712fea/rlm/rlm.db` (Electron-as-Node with the project's `better-sqlite3`, `readonly: true`).
2. Relaunch with exactly the same `AIO_DEV_USER_DATA_PATH`, repeat the worker checks, close, dump again and compare.
Expected: window and worker healthy again; dumps identical; every migration appears once; none pending. Then remove only `/tmp/aio-lt-queue-a6712fea` and stop any renderer server started for the check.
Why deferred: same as the cold check; it also depends on the cold run having produced a profile.
