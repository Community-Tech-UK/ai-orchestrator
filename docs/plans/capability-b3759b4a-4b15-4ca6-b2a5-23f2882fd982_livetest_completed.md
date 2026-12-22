# Capability repair b3759b4a: Bitwarden stand-in for the rendered enrol form, live checks

Status: check 1 passed on 22 December 2026 (test Mac copy); independent verification pending. Known open defect LT-1308 (repeated error banner) was seen again; it does not change this check's result.
Prerequisites: the change is on the reviewed checkpoint and a copy is built from it. Run on a disposable copy only
(`node scripts/remote-checks/dev-app.js start --port <owned-port> --data /tmp/aio-lt-bw-stand-in --mac`) on the test Mac
(or without `--mac`, which may also pick the PC's Linux space). Not `--windows`: the stand-in is a script the copy runs
directly, which a native Windows copy cannot do. Never against James's own app, his real vault or his Bitwarden folder.
Check the copy's checkout has `scripts/remote-checks/bw-stand-in.js` and `resolveLiveTestBwStandIn` in
`src/main/app/live-test-context.ts` before starting.
Owner: [capability repair plan](capability-b3759b4a-4b15-4ca6-b2a5-23f2882fd982_plan.md).
Remediation flow: [campaign runbook](livetest-campaign-runbook.md),
[standing register](livetest-remediation-register.md). Register a reproduced defect there; do not reopen a closed plan.

What this proves and what it does not: that the real renderer form, the real IPC handler, the real credential vault and
the real unlock code work together against an **unlocked** vault, including the jail refusal, the move into the folder,
the origin binding and the restoration, with the one `bw` command-line program swapped for a test-owned stand-in. It does
not touch the real Bitwarden vault (the real vault's half was proven on 2026-12-10 through the same backend method; see
`browser-gateway-credential-login_livetest.md`). Whether this satisfies the originating check's words "real unlocked
Bitwarden vault" is the originating check's owner's call, not this repair's.

## 1. The rendered form against an unlocked stand-in vault

- [x] Start the copy (above). Install the stand-in and read its placeholder master-password path:
  `node scripts/remote-checks/dev-app.js shell --port <p> 'node scripts/remote-checks/bw-stand-in.js __stand_in__ install "$AIO_DEV_USER_DATA_PATH/live-test-overrides"'`
  (prints `{"script":..., "masterPasswordFile":...}`). Over CDP on the copy (with focus emulation on first, see the campaign
  runbook): `await electronAPI.setSetting('browserVaultMasterPasswordFile', <masterPasswordFile>)`. Open Browser, then the
  Unattended tab, and press `vault-unlock-button`. Expected: the vault control reads "Unlocked".
- [x] Read the fixture: `... shell --port <p> 'node "$AIO_DEV_USER_DATA_PATH/live-test-overrides/bw" __stand_in__ inspect'`.
  Expected: one item named `Live-test stand-in login (placeholder)` with `folderName: null`; no username or password shown.
- [x] In the form: item `Live-test stand-in login (placeholder)`, origin `https://aio-livetest.invalid`, "Move it into the agent
  vault folder" **off**, press `enrol-submit`. Expected: an `.error-banner` containing "is not inside the AIO-Agent folder";
  no `enrol-result`; `inspect` still shows `folderName: null`.
- [x] Tick `enrol-move-toggle`, press `enrol-submit` again. Expected: `enrol-result` reads
  `Bound stand-in-user (<item id>) · moved into the vault folder`; `inspect` shows `folderName: "AIO-Agent"`.
- [x] Restore: `... node "$AIO_DEV_USER_DATA_PATH/live-test-overrides/bw" __stand_in__ restore`. Expected: `folderName: null`,
  `folders: []`, `locked: true`. Stop the copy with `dev-app.js stop --port <p>`.
- Why deferred: it needs the rebuilt copy running Electron on a computer that can start it, and a person or checker driving
  the rendered form. The worker's own sandbox cannot start Electron's window process, and the unit tests cover the
  backend, runner and resolver but not the rendered form.

Cleanup: stop the copy; its profile under `/tmp` holds only the stand-in, its placeholder password file and the fixture.

## Evidence run — 2026-12-22 (Plan Queue live-check worker)

**Result: check 1 passed.** All five steps behaved as expected on a disposable copy on the test Mac, driven through the
rendered form with real clicks and typing over CDP (focus emulation on, `document.hidden` false).

- **Build:** `dev-app.js start --port 9849 --data /tmp/aio-lt-queue-d0541517 --remote-only`; receipt `computer: ct-test-mac`,
  `mode: dev`, `tree: ef68f6522eb34ade2251fc6a9c02af604005fbd3`, started 2026-12-22T10:30:16Z. That tree equals the
  tree of `f5558e95f`, the queue branch head (clean worktree). The copy's checkout held `scripts/remote-checks/bw-stand-in.js`,
  and `resolveLiveTestBwStandIn` in `live-test-context.ts`, `browser-bw-runner.ts` and their built `dist/main` files.
- **Setup:** fresh profile, so first-run setup and the role choice were dismissed first. Stand-in installed in
  `/tmp/aio-lt-queue-d0541517/live-test-overrides/`; `setSetting('browserVaultMasterPasswordFile', ...)` succeeded.
- **Unlock:** on Browser > Unattended the vault control read "Locked", then "Unlocked" after `vault-unlock-button`.
- **Fixture:** `inspect` showed `locked: false`, `folders: []`, one item `Live-test stand-in login (placeholder)` with
  `folderName: null`; no username or password shown.
- **Refusal (move off):** the enrol form showed `.error-banner` "Vault item d735b904-7b94-48a9-b7e3-eb76ef96153d is not
  inside the AIO-Agent folder"; no `enrol-result`; the item stayed `folderName: null`. The attempt did create the empty
  `AIO-Agent` folder (`folders: ["AIO-Agent"]`).
- **Move and bind (move on):** `enrol-result` read "Bound stand-in-user (d735b904-7b94-48a9-b7e3-eb76ef96153d) · moved into
  the vault folder"; the form cleared and no banner remained; `inspect` showed `folderName: "AIO-Agent"`.
- **Binding persisted (extra probe):** enrolling the same item for `https://other-origin.invalid` was refused with "The saved
  login is already bound to a different website"; no `enrol-result`.
- **Restore:** `restore`, then `inspect`, showed `locked: true`, `folders: []`, `folderName: null`.
- **Seen again, LT-1308 (open):** each refusal appeared in two visible banners inside the authorization panel (its top
  banner and the enrol form's). This run did not count the campaign and escalation panels the register also names.
- **Cleanup:** `live-test-overrides` removed, copy stopped (`dev-app.js stop --port 9849`, exit 0; port closed). The empty
  disposable profile folder remains in `/tmp` on the test Mac.
- **Related specs:** `npm run test:quiet -- scripts/remote-checks/bw-stand-in.spec.ts src/main/app/live-test-context.spec.ts
  src/main/browser-gateway/browser-bw-runner.spec.ts`: exit 0, 3 files, 68 tests (ran on the Windows PC).

Limits: this used the stand-in vault with made-up logins (James's 11 December decision), not the real Bitwarden vault or
`bw`. Screenshots were read during the run and not kept.
