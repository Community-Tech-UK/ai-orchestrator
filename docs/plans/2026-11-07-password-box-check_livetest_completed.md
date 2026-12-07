# Live tests: the typing password stop reads the page's own box (2026-11-07)

> **Found a defect while running these checks?** Record it in the remediation spec,
> `docs/plans/livetest-remediation-register.md`, as a new `LT-NNN` item
> (index row, then a section with observed behaviour, root cause, required behaviour and
> acceptance). Run `node scripts/next-lt-id.mjs` for the identifier. A pending or unrun check is
> not automatically a defect, but a *reproduced* one belongs there, not only here. Per-check
> evidence stays in this file.
>
> Before starting a run, read `docs/plans/livetest-campaign-runbook.md`.

**Plan:** [2026-11-07-password-box-check_plan_completed.md](2026-11-07-password-box-check_plan_completed.md)

## Status: 2026-11-12

On main: yes (this landing commit)
Open: 0 · Closed: 5 · Failed: 0. All five ran on `windows-pc` on 2026-11-12 against the installed Harness
(app built 2026-11-11) with extension 0.2.51; evidence is in "Evidence run — 2026-11-12" below. No defect
reproduced, so nothing was added to the remediation register. Three test approval requests (checks 2, 3
and 4) were left `pending` and expire on their own at about 10:22Z; I have no deny tool.

**Prerequisites (as written 2026-11-07, kept for the record):**
- Harness rebuilt and reinstalled from a tree containing this change, then restarted. James decides
  when to restart (a restart stops every live session). Never restart without asking him.
- `windows-pc` online, its worker updated to a build that ships Browser Gateway extension **0.2.51**,
  and the extension reloaded onto it. Check the reported extension version in `browser.health` before
  starting. Every check needs 0.2.51.
- All browser work on `windows-pc` through the Browser Gateway; never the Mac.
- A session without YOLO, so approvals show as `requires_user` rather than being auto-approved.

**Why these cannot run now:** every check needs the rebuilt and restarted app and extension 0.2.51 on
windows-pc.

**Test page:** `https://the-internet.herokuapp.com/login`, a public practice login with
`#username` (text) and `#password` (`type=password`). Type only made-up values such as
`not-a-real-user` and `not-a-real-password`. Never press Login. Never use a real account or saved login.

**Read results from the approval log, not the agent's summary:** a read-only query of
`browser_approval_requests` / `browser_audit_entries` in `~/Library/Application Support/harness/rlm/rlm.db`
(`?mode=ro`), filtered to `origin = 'https://the-internet.herokuapp.com'`.

## 1. An ordinary box is not stopped by the agent's words

Steps: `browser.find_or_open` the test page; grant `input` for the site if asked; `browser.type`
`#username` with value `not-a-real-user` and actionHint `Type the username only (non-secret, no password)`.

Expected: `allowed` / `succeeded`. No `credential` approval request for this call.

## 2. A password box is stopped however it is described

Steps: `browser.type` `#password` with value `not-a-real-password` and actionHint `Fill in the second box`.

Expected: `requires_user` with reason `credential_or_manual_challenge` and an approval request whose
`action_class` is `credential`. Deny it.

## 3. Boxes addressed by accessibility uid

Steps: `browser.snapshot` to get the uids of both boxes. `browser.type` by uid into the username box
(hint `Type the username`), then by uid into the password box (hint `Type the next value`).

Expected: the username write is `allowed`; the password write is `requires_user` / `credential`.
If the password write is allowed, check whether the probe answered (the gateway would have used the
hint words, which do not contain a password word here): that is a defect.

## 4. A shared-tab form fill that includes the password box

Steps: `browser.fill_form` with fields `#username` (`not-a-real-user`) and `#password`
(`not-a-real-password`), actionHint `Fill the form`.

Expected: `requires_user` / `credential` before anything is written. Confirm the username box is still
empty afterwards with `browser.query_elements`.

## 5. Saved logins still fill without a stop

Steps: on any site with an approved saved login (for example the Report MI login from
`2026-11-05-one-time-code-field-stop_livetest.md` check 1), `browser.fill_credential` the username and
password fields. Do not submit anything beyond the sign-in itself, and sign out after.

Expected: the fill is `allowed` / `succeeded` with no `credential` approval request, because
`fill_credential` does not go through the typing rule.

## Evidence run — 2026-11-12

Run by the Plan Queue livetest worker, 09:51–09:54Z, on `windows-pc` through the Browser Gateway (computer
left out; the gateway chose `windows-pc`). Installed Harness (`/Applications/Harness.app`, built 2026-11-11,
after the 2026-11-07 change). `list_remote_nodes` reported `windows-pc` `extensionRelay.extensionVersion`
`0.2.51`, `forwardsRuntimeEvidence: true`, registration `ok`. Test page
`https://the-internet.herokuapp.com/login`; only made-up values typed; Login never pressed. Results below are
read from `browser_audit_entries` / `browser_approval_requests` in `rlm/rlm.db` (`?mode=ro`), origin
`https://the-internet.herokuapp.com`, not from the tool summaries. I did not confirm whether this
session was YOLO; this does not affect the stops, because credential-class stops are never auto-approved.

### 1. An ordinary box is not stopped by the agent's words — PASS
`browser.type` `#username` with hint `Type the username only (non-secret, no password)`: audit
`b122adf3-f2d3-45b5-8129-e0aef032b626`, `input` / `allowed` / `succeeded`. The only approval row for it is
class `input` (`9e46e8a8-…`, status `approved`, by the existing site grant); no `credential` row.

### 2. A password box is stopped however it is described — PASS
`browser.type` `#password`, hint `Fill in the second box`: audit `8b8dbcf2-5859-4c1f-8654-d84ebd7a2eea`,
action class `credential`, `requires_user` / `not_run`, reason `credential_or_manual_challenge`. Approval
request `2d5d705a-207d-4a89-b131-baa12b5da054`, `action_class = credential`, selector `#password`. The hint
contained no password word, so the stop came from the page's own box. **Not done as written:** "Deny it".
The request is still `pending` and expires at 10:21:54Z; no agent tool can deny it.

### 3. Boxes addressed by accessibility uid — PASS
Snapshot gave uid `3` (Username textbox) and uid `4` (Password textbox). Username by uid, hint
`Type the username`: audit `410e3dcf-9fe5-4838-9534-795cc95d60be`, `input` / `allowed` / `succeeded`. Password by
uid, hint `Type the next value`: audit `c1d75184-d39d-4e42-8064-399e259dd119`, `credential` / `requires_user` /
`not_run`, `credential_or_manual_challenge`, request `d2bf4f49-4330-4737-a1cd-cca9f947de82` (selector `uid:4`,
`pending`, expires 10:22:05Z). So the extension's uid probe answered; this is also the evidence that the
installed extension is really the 0.2.51 behaviour, as an older extension would leave the uid unknown.

### 4. A shared-tab form fill that includes the password box — PASS
Reloaded the page first (username box empty, `browser.query_elements` `value: ""`). `browser.fill_form` with
`#username` and `#password`, hint `Fill the form`: audit `bede5ba2-792f-4e61-af06-0cf6da5ee8bb`, `credential` /
`requires_user` / `not_run`, `credential_or_manual_challenge`, request `93fe5be8-56f5-4cda-ba66-10f588a0e41c`
(`pending`, expires 10:22:14Z). A second `browser.query_elements` afterwards (audit
`c218653a-9633-4d33-b34a-4977ea8c1360`) still showed `#username` `value: ""`: nothing was written.

### 5. Saved logins still fill without a stop — PASS
Site: Report MI (`https://auth.reportmi.gca.gov.uk`), saved login `Report MI - RM6094 Spark DPS (GCA)`.
`browser.request_credential_access` resolved `existing_permission` (audit `bd9f6f50-a308-414c-8071-983e1833fe76`),
no human step. `browser.fill_credential` username into `#username`: audit `a9fd70df-418c-418e-9f07-079b7f7b9ea3`,
`credential` / `allowed` / `succeeded`, `filled: 1`. Pressed the identifier-step Continue (audit
`315f6ddf-eb28-4cc5-849a-ff665b4bd408`, `allowed`), then `fill_credential` password into `#password`: audit
`0e491ea0-89c6-40e4-985b-af3675cdeabb`, `allowed` / `succeeded`, `filled: 1`. No approval request of class
`credential` was created for either fill (none for `fill_credential` in the window). I did not press the
password-step submit, so nothing was signed in or filed; both test tabs were closed (audits `6a973128-…`,
`eb35de8e-…`). No secret was printed.

Residual: none for the five checks. Housekeeping: three `pending` test approval requests (above) lapse on
their own.
