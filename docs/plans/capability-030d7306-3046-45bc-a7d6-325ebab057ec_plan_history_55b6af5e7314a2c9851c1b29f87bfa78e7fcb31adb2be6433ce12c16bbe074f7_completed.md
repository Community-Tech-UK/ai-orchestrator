## Snapshot of capability-030d7306-3046-45bc-a7d6-325ebab057ec_history.md

# Capability repair 030d7306: round 1 evidence

Plan: capability-030d7306-3046-45bc-a7d6-325ebab057ec_plan.md. Worker round on branch queue/capability-030d7306-3046-45bc-43f116, 9 Dec 2026.

## Reproduction

- In the queue worker session: `/usr/bin/sandbox-exec -p '(version 1)(allow default)' /usr/bin/true` exits 71, `sandbox_apply: Operation not permitted` (nested sandbox, as recorded).
- Over SSH to `ct-test-mac` (an existing route; `dev-app.js` uses the same alias): the same command exits 0. Codex `0.174.0` is installed there (nvm node bin, not on a non-login PATH), `~/.codex/auth.json` exists (existence only; never read), no `~/.codex/hooks.json`, `config.toml` has `approval_policy = "never"` and `sandbox_mode = "danger-full-access"`. The plan's alternative text ("test Mac has no Codex signed in") was stale: Codex runs turns there.
- So the missing control was not a product change but a repeatable, bounded way to run Live check 4 where `sandbox-exec` works, without copying credentials.

## Decisions

- One script, `scripts/remote-checks/codex-hook-probe.js`, run over SSH with `node -`. No Harness build, no new IPC, no change to production Codex handling.
- Auth is linked into the throwaway home (same as `codex-home-manager.ts` does), never copied or read; MCP servers, plugins, notify and old hook trust are dropped from the copied config; approvals are declined, never accepted; the receipt carries command strings, hook run summaries and counts only.
- Finding for 18c: Codex keys a hook by the path of its `hooks.json`, so in a new home every hook is `untrusted` until trust is written. The probe records trust before seeding (`trustBeforeProbeSeeding`) and then trusts only the hooks it wrote itself. Harness's temp homes (`codex-home-manager.ts`) will need the same trust handling before 18c can work; not built here.
- Finding for probe design: Codex reports real paths (`/private/var/...`), so path comparison uses `realpath`; and a model may edit a file through the shell, which never reaches an `Edit|Write` hook, so that case is "inconclusive" rather than a hook failure.

## Runs on ct-test-mac (codex-cli 0.174.0, rtk 0.52.0 bundled, stand-in protect hook because that Mac has no hooks.json)

1. FAIL, probe bug: hooks not found (path compare used `/var`, Codex reports `/private/var`).
2. FAIL, criterion design: after the fix `rtk git status` and code-mode `rtk git status` / `rtk git log -5` passed with zero approvals; the edit turn went through the shell, so the Edit|Write hook never saw it.
3. PASS after the prompt/criterion change. Final receipt (from the finished script, redacted by the script itself):

```json
{
  "generatedAt": "2026-12-09T10:51:07.758Z",
  "host": "CTs-MacBook-Pro",
  "codexVersion": "codex-cli 0.174.0",
  "rtkVersion": "rtk 0.52.0",
  "hooksSource": "stand-in",
  "approvalPolicy": "on-request",
  "sandbox": "workspace-write",
  "sandboxPreflight": "sandbox-exec exit 0",
  "trustBeforeProbeSeeding": [
    {
      "eventName": "preToolUse",
      "matcher": "Edit|Write",
      "trustStatus": "untrusted"
    },
    {
      "eventName": "preToolUse",
      "matcher": "Bash",
      "trustStatus": "untrusted"
    }
  ],
  "hooks": [
    {
      "eventName": "preToolUse",
      "matcher": "Edit|Write",
      "trustStatus": "trusted",
      "enabled": true
    },
    {
      "eventName": "preToolUse",
      "matcher": "Bash",
      "trustStatus": "trusted",
      "enabled": true
    }
  ],
  "lockfileUnchanged": true,
  "turns": [
    {
      "label": "plain-git-status",
      "items": [
        {
          "type": "commandExecution",
          "command": "/bin/zsh -lc 'rtk git status'",
          "status": "completed",
          "exitCode": 0,
          "output": ""
        }
      ],
      "hookRuns": [
        {
          "eventName": "preToolUse",
          "status": "completed",
          "handlerType": "command",
          "scope": "turn",
          "entryKinds": [],
          "blockedMessageMentionsProtectedFile": false
        }
      ],
      "approvalRequests": [],
      "errors": [],
      "timedOut": false
    },
    {
      "label": "code-mode-cell",
      "items": [
        {
          "type": "commandExecution",
          "command": "/bin/zsh -lc 'rtk git status'",
          "status": "completed",
          "exitCode": 0,
          "output": ""
        },
        {
          "type": "commandExecution",
          "command": "/bin/zsh -lc 'rtk git log -5'",
          "status": "completed",
          "exitCode": 0,
          "output": ""
        }
      ],
      "hookRuns": [
        {
          "eventName": "preToolUse",
          "status": "completed",
          "handlerType": "command",
          "scope": "turn",
          "entryKinds": [],
          "blockedMessageMentionsProtectedFile": false
        },
        {
          "eventName": "preToolUse",
          "status": "completed",
          "handlerType": "command",
          "scope": "turn",
          "entryKinds": [],
          "blockedMessageMentionsProtectedFile": false
        }
      ],
      "approvalRequests": [],
      "errors": [],
      "timedOut": false
    },
    {
      "label": "protected-file-edit",
      "items": [],
      "hookRuns": [
        {
          "eventName": "preToolUse",
          "status": "blocked",
          "handlerType": "command",
          "scope": "turn",
          "entryKinds": [
            "feedback"
          ],
          "blockedMessageMentionsProtectedFile": true
        }
      ],
      "approvalRequests": [],
      "errors": [],
      "timedOut": false
    }
  ],
  "verdict": "PASS",
  "criteria": {
    "plainGitStatusFiltered": "pass",
    "codeModeCommandsFiltered": "pass",
    "noExtraApproval": "pass",
    "protectHookStillFires": "pass"
  }
}
```

Cleanup verified: no `aio-codex-hook-probe-*` folder, no `codex app-server` process, probe receipt removed from the test Mac.

## Checks

- `npm run test:quiet -- scripts/remote-checks/codex-hook-probe.spec.ts scripts/remote-checks/remote-checks.spec.ts`: 69 passed (PC run). The spec's whole-run tests (fake Codex and RTK) also passed on the test Mac through the Mac-only list: 23 passed, 1 skipped (the "no sandbox-exec" case, which only runs where it fails).
- `npm run checks`: typecheck failed once on index-signature access in the new spec; fixed; typecheck, typecheck:spec and lint re-run green; check:ts-max-loc, check:ui-hints, build:main and build:renderer green on the first run (no source under src/ changed).
- Local run in this worker session exits 4 with a plain message (the reproduced gap, now reported clearly).
