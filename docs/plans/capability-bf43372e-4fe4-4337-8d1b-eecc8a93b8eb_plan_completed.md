# Capability repair bf43372e-4fe4-4337-8d1b-eecc8a93b8eb

## Status

On main: yes (this landing commit)
Round 3 (no code change; re-verified after merging main): the verifier's missing-test finding is fixed (an unreadable Chrome folder now has fixture tests: ENOTDIR on every platform, EACCES on POSIX). Everything else from round 1 stands: design (see "Refined design"), `extensionRelay.installRecord` reported by the worker and kept by the coordinator schema, `npm run checks` green. Next: the checker probes windows-pc (or the test Mac) once the reviewed build is running there, and the coordinator reruns Check 1. The round-1 probe could not start because the Queue snapshot did not match the reviewed tree (environment, not code). The old windows-pc worker reports no record until updated. Evidence: `capability-bf43372e-4fe4-4337-8d1b-eecc8a93b8eb_plan_history_1c8f8245d0bd06f1c1c47d1e4ee3cfc3a4ed41b8dd6391370e7416ad85fb85a1_completed.md`.

Probe route (decision recorded 11 December 2026, after round 2 parked because the only Windows worker runs an older build): do not wait for the real windows-pc worker to be updated, and do not enable an extension relay on a disposable worker, because it would compete with the real worker for the same Chrome. Instead:

1. Start the reviewed checkpoint as a Windows copy (`dev-app.js start … --checked-tree <tree>` with the PC chosen; keep its launch receipt).
2. In that copy's own checkout on windows-pc, run the checkpoint's `readExtensionInstallRecord` from `src/worker-agent/extension-install-record.ts` once, through `tsx`. It runs as the same Windows user as Chrome. Pass it the real worker's `extensionFolder` as reported by `list_remote_nodes` for windows-pc.
3. Record the function's output verbatim. It is read-only and returns only the allowed fields.

The output is the runtime evidence for the reviewed code against the real Chrome install. The `list_remote_nodes` read-back follows after landing, when the worker updates itself.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "read-extension-install-record",
  "check": "Check 1: open chrome://extensions on windows-pc and check the Harness Browser Gateway extension (enabled, development install, permissions, no re-approve banner)",
  "requiredAction": "Read the extension's install record (installType, enabled state, granted permissions, re-approval banner) on windows-pc without a person at the screen",
  "platform": "windows",
  "provider": "chrome",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Open chrome://extensions through the Browser Gateway",
      "observedAt": 1796591000000,
      "result": "Gateway accepts http(s) URLs only; returned invalid_browser_gateway_rpc_payload (recorded in the 27 Oct run)."
    },
    {
      "operation": "list_remote_nodes extension fields",
      "observedAt": 1796646775000,
      "result": "Shows extensionVersion 0.2.64, extensionReloadedAt and fresh contact, but no installType, permission list or banner state."
    },
    {
      "operation": "run_on_node read-only file inspection of Chrome's profile Preferences on windows-pc",
      "observedAt": 1796647019000,
      "result": "First wording refused by the shared-browser guard; reworded read-only task started but the agent never replied (idle, only the prompt recorded); terminated."
    }
  ],
  "alternative": "Version, fresh contact and working onAuthRequired handling (checks 2 and 3) show the extension is enabled and holds the permissions, but do not show the install type, permission wording or banner absence.",
  "expectedResult": "A redacted record showing the unpacked extension enabled, location unpacked, active permissions including webRequest and webRequestAuthProvider, and no disable or re-approval marker.",
  "implementation": "Add a worker-agent read-only extension-status report (for example in the extension relay status already sent in list_remote_nodes) that reads the extension entry from the Chrome profile's Preferences/Secure Preferences by the unpacked folder path and returns location, state, disable_reasons and active/granted API permission names only. Test the parser against a fixture Preferences file and confirm no other profile data is returned."
}
</capability_evidence>

## Refined design (round 1)

Reproduced on 9 Dec 2026 with `list_remote_nodes`: windows-pc `extensionRelay` carries `extensionVersion`, `extensionReloadedAt`, `lastExtensionContactAt`, `extensionFolder` but nothing about the Chrome install record. Real format checked against this Mac's Chrome (key names and enum values only): the extension list is in `Secure Preferences` (`extensions.settings`; `Preferences` holds none), `state` is absent, `disable_reasons` is an array of ints (absent = none), `location` 4 = unpacked, `active_permissions.api`/`granted_permissions.api` are name lists, and developer mode is `extensions.ui.developer_mode`.

Files:
- `src/worker-agent/extension-install-record.ts` (new): pure `parseExtensionInstallRecord` plus a read-only reader with a 60 s cache. Profiles = `Default` and `Profile N` folders of the platform's Chrome user-data folder, at most 20. Only the entry whose `path` equals this worker's unpacked `extensionFolder` is read, and only these fields leave: profile folder name, extension id, location, enabled, disableReasons, reapprovalRequired (reason 2), developerMode, active and granted API permission names. No host patterns, profile names, accounts or other extensions.
- `src/shared/types/worker-node.types.ts`: `installRecord?` on the relay summary. `src/main/remote-node/node-control-rpc-schemas.ts`: matching Zod schema, `.catch(undefined)` so a malformed record never fails the heartbeat or strips the rest.
- `src/worker-agent/capability-reporter.ts`: attach the record beside `extensionFolder` when the relay is enabled and the folder is known. `list_remote_nodes` already passes `extensionRelay` whole.
- `src/main/mcp/orchestrator-tool-copy.ts`: one sentence so agents find the field.

Acceptance: fixture tests for modern/legacy shapes, a disabled and a re-approval-required entry, a different extension path ignored, other profile folders ignored, an unreadable or absent Chrome folder, no other profile data in the output, cache reuse, schema round trip and malformed-record drop. Runtime probe: after landing and a worker update, `list_remote_nodes` on windows-pc shows `extensionRelay.installRecord` with location `unpacked`, enabled, `webRequest` and `webRequestAuthProvider` among active permissions, `reapprovalRequired: false`.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Check 1: open chrome://extensions on windows-pc and check the Harness Browser Gateway extension (enabled, development install, permissions, no re-approve banner)",
  "expectedResult": "A redacted record showing the unpacked extension enabled, location unpacked, active permissions including webRequest and webRequestAuthProvider, and no disable or re-approval marker."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
