# Capability repair 030d7306-3046-45bc-a7d6-325ebab057ec

## Status

On main: yes (this landing commit)
Built, awaiting independent review and the checker's own runtime probe (9 Dec 2026). Control: `scripts/remote-checks/codex-hook-probe.js` (+ spec, listed in `mac-only.js`), run over SSH on a Mac where `sandbox-exec` works. Worker proof on ct-test-mac (codex-cli 0.174.0, rtk 0.52.0): PASS on all four criteria (receipt in history). Static checks green. Finding for 18c: Codex hooks are keyed by hooks.json path and start untrusted in a new home. Not done: the checker's probe on the reviewed checkpoint; the originating check is not marked passed. Evidence: `_history.md` (round 1).

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "native-sandbox-exec",
  "check": "Live check 4 (before 18c can be built)",
  "requiredAction": "Run the Codex app-server hook probe where macOS sandbox-exec works",
  "platform": "macos",
  "provider": "codex",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Run /usr/bin/sandbox-exec with an allow-default profile on /usr/bin/true",
      "observedAt": 1796622087838,
      "result": "sandbox_apply: Operation not permitted (exit 71); the dev app's own check also reports hardened mode unavailable."
    }
  ],
  "alternative": "The dev-app test Mac copy, which does not have Codex signed in.",
  "expectedResult": "Filtered rtk git status, no extra approval prompt, protect-files hook still fires.",
  "implementation": "Run the probe from an execution environment that allows macOS sandbox-exec (an unsandboxed operator terminal or a test machine with Codex signed in); no product change needed."
}
</capability_evidence>

## Refined proposal (as built)

No product change: the gap is where the probe can run, not what Harness can do. A queue worker's own `sandbox-exec` fails (exit 71) but `ct-test-mac` allows it and has Codex installed and signed in.

- `scripts/remote-checks/codex-hook-probe.js`: preflight (`sandbox-exec` exit 0, else exit 4), throwaway `CODEX_HOME` (auth symlinked, config minus MCP/plugins/notify/hook trust, RTK `hook codex` merged into hooks.json, own hooks trusted), disposable git repo, `codex app-server` over stdio with `on-request` and workspace-write; three turns; approvals declined; redacted receipt; everything but the receipt removed.
- `scripts/remote-checks/codex-hook-probe.spec.ts`: config/hooks/trust/evaluation logic, and a whole run against a fake Codex and RTK (links auth, drops MCP, declines approvals, refuses without sign-in or without `hook codex`, cleans up).
- `scripts/remote-checks/mac-only.js`: lists the spec so the whole-run tests run on a Mac.
- Acceptance: exit 0 with `plainGitStatusFiltered`, `codeModeCommandsFiltered`, `noExtraApproval`, `protectHookStillFires` all `pass`; exit 4 with a plain message where `sandbox-exec` fails; no credential read or copied.
- Checker probe: `ssh ct-test-mac 'export PATH=<node bin>:$PATH; node - --codex <codex> --rtk <resources/rtk/darwin-arm64/rtk> --out /tmp/aio-codex-hook-probe' < scripts/remote-checks/codex-hook-probe.js` using the checkpoint's copy of the script; report the receipt through `plan_queue_report_capability_probe`.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Live check 4 (before 18c can be built)",
  "expectedResult": "Filtered rtk git status, no extra approval prompt, protect-files hook still fires."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-030d7306-3046-45bc-a7d6-325ebab057ec_plan_history_55b6af5e7314a2c9851c1b29f87bfa78e7fcb31adb2be6433ce12c16bbe074f7_completed.md`.
