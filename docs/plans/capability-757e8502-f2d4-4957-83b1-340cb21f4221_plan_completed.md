# Capability repair 757e8502-f2d4-4957-83b1-340cb21f4221

## Status

On main: yes (this landing commit)
Implemented and re-checked 16 Dec; awaiting independent review and the checker's runtime probe (item 5). The control is `dev-app.js worker-start --tls [--codex-login-identity <email>]`: a disposable Windows PC worker joins a test-Mac copy over certificate-verified `wss://`, trusting the copy's one-day authority for its own process only (`NODE_EXTRA_CA_CERTS`). The start proves the check is enforced: only an untrusted-certificate refusal counts, not a dropped connection or timeout. Source: `disposable-worker.js` (`prepare --tailnet-address`, `check-link`), `dev-app.js`, `remote-run.sh`. The three specs (296 tests, real PowerShell included) and all 7 `npm run checks` passed on the Windows PC. **Duplicate warning:** the same code was first built by the parked item `capability-a4cac5b8` (not landed); only one of the two should land. Not provided: browser relay on the PC worker, Codex sign-in, Browser Gateway approvals. Round evidence is in the history file beside this plan.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "disposable-windows-worker-verified-tls",
  "check": "Start a disposable session on `windows-pc` using the normal remote-session path. Pause, quit/relaunch the coordinator and Resume. Expect remote interruption/note/revival over the worker connection.",
  "requiredAction": "Join a disposable native Windows worker to the owned Harness test copy over certificate-verified TLS so its permitted Codex login can reach the normal identity and approval flow.",
  "platform": "windows",
  "provider": "codex",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Discover the current worker and device sign-in controls and read the Windows launch path",
      "observedAt": 1797172121000,
      "result": "The documented Windows worker-start delegates to scripts/remote-checks/remote-run.sh:1862, which always uses ws:// even when the identity policy is enabled. src/worker-agent/worker-codex-device-login.ts:97–114 requires an encrypted, authorized TLSSocket. An independent Dec 11 Windows setup run records the disposable node connected with the policy, and requireTls: false."
    },
    {
      "operation": "Check the worker roster and Browser Gateway channel",
      "observedAt": 1797171694642,
      "result": "The Windows PC is connected and advertises the Codex CLI. Browser Gateway health reports a fresh Windows extension channel with commands deliverable. This confirms that an offline computer or failed extension transport is not the reason."
    },
    {
      "operation": "Check the owned verified-TLS worker control and existing repairs",
      "observedAt": 1797172121000,
      "result": "The verified-TLS disposable helper configures loopback and launches on the test Mac with its own CA. The original item has no linked repair, and the Windows identity-policy control still supplies no TLS option. The Dec 13 Windows stand-in proved reconnection and revival while exercising neither the native sign-in link nor a real provider note."
    }
  ],
  "alternative": "The test Mac's isolated verified-TLS helper can test provider behavior there. Section 3 expressly calls for a Windows worker. Using the production Windows worker would require involving the running Harness, and the documented stand-in cannot supply a real provider note.",
  "expectedResult": "An owned Windows worker joins the owned coordinator on a verified TLS connection and advertises its native Codex sign-in capability; it can reach the normal identity-bound approval flow and cleanly remove the test worker and trust artifacts.",
  "implementation": "Extend the existing disposable Windows worker launch to accept a verified-TLS configuration for an owned copy, with a matching test certificate and trust scoped to the disposable worker process. Prove certificate verification and normal worker cleanup. Retain the existing exact-identity validation and approval, and leave the installed worker and system trust untouched.",
  "repairRepository": "/Users/suas/work/orchestrat0r/ai-orchestrator"
}
</capability_evidence>

## Refined design

Reproduction: on the base branch `dev-app.js worker-start` has no TLS option and `remote-run.sh` always writes `ws://`; `disposable-worker.js prepare` signs for loopback only, so a PC worker cannot verify a certificate at the Mac's Tailscale address.

Files (all under `scripts/remote-checks/`): `disposable-worker.js` (`prepare --tailnet-address`, `check-link`), `dev-app.js` (`worker-start --tls`, refused for a copy on the PC; link proved before the token is read; `verifiedTls` printed only when the copy lists the node connected now), `remote-run.sh` (`wss://` config, authority stored in the worker folder, `NODE_EXTRA_CA_CERTS` for the worker process only, enforcement probe, removed with the folder). Specs: `disposable-worker.spec.ts`, `dev-app.spec.ts`, `remote-run-winworker.spec.ts`. Docs: campaign runbook paragraph; capability runbook row already present.

Acceptance: the three specs and `npm run checks` pass; the checker starts a `--mac` copy, runs `prepare --tailnet-address`, restarts it, runs `worker-start --tls --codex-login-identity <email>` and reads `verifiedTls: true` with a `wss://` URL and `codexLoginPolicy: true`; `worker-stop` leaves no folder, certificate or node. The exact-identity check and the Browser Gateway approval stay as they were; the installed worker and every certificate store are untouched.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Start a disposable session on `windows-pc` using the normal remote-session path. Pause, quit/relaunch the coordinator and Resume. Expect remote interruption/note/revival over the worker connection.",
  "expectedResult": "An owned Windows worker joins the owned coordinator on a verified TLS connection and advertises its native Codex sign-in capability; it can reach the normal identity-bound approval flow and cleanly remove the test worker and trust artifacts."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-757e8502-f2d4-4957-83b1-340cb21f4221_plan_history_9b48f78c324aee6680ba489c35539ed2cf6b61bae185a0c358601046575f3d46_completed.md`.
