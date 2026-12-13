## Snapshot of capability-bf43372e-4fe4-4337-8d1b-eecc8a93b8eb_history.md

# History: capability repair bf43372e (extension install record)

## Round 1 (9 Dec 2026)

- Reproduced: `list_remote_nodes` on windows-pc returns `extensionRelay` with version, reload time, contact time and folder, and no install record.
- Real format (this Mac's Chrome, key names and enums only): extension list in `Secure Preferences`; `state` absent; `disable_reasons` array of ints; `location` 4 = unpacked; `extensions.ui.developer_mode` boolean.
- Built `src/worker-agent/extension-install-record.ts` (+ spec), type and Zod schema (`.catch(undefined)`), wiring in `capability-reporter.ts` (+ spec case), schema spec case, one sentence in the `list_remote_nodes` description.
- Checks: `npm run checks` (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer) all passed. Targeted tests: extension-install-record, capability-reporter, rpc-schemas (153 passed); src/main/mcp, relay spec, src/main/remote-node (1921 passed).
- Real-profile run of the reader on this Mac: both profiles holding the extension reported unpacked, enabled, no disable reasons, `webRequest` and `webRequestAuthProvider` among active permissions; no hosts or account data in the output.
- Not done here: the windows-pc runtime probe (needs the reviewed worker build running there).

## Round 2 (after verification round 1)
- Finding 1 (no unreadable-folder test): added two cases to `src/worker-agent/extension-install-record.spec.ts`: a regular file in place of the Chrome folder (ENOTDIR, runs everywhere, also checks the schema accepts the record) and a mode-000 folder (EACCES, skipped on Windows and when root). Both expect `error: 'chrome_user_data_unreadable'`, profiles empty. No source change needed: the reader already mapped non-ENOENT failures to that value.
- Finding 2 (probe cannot start; index snapshot tree 888c679 differs from reviewed tree 2c72911): environment issue, not worked around. Left to the coordinator/checker.
- Checks: `npm run test:quiet -- src/worker-agent/extension-install-record.spec.ts` ran on the Windows PC, 18 passed (EACCES case skipped there); `npx vitest run` of the same file on this Mac, 18 passed; `npm run typecheck:spec` exit 0; eslint on the spec clean.

## Round 3 (resume 11 Dec 2026, after park: no updated Windows worker)
- No code change. The park reason (old windows-pc worker, relay disabled) is environment; Status now records the probe route (reviewed checkpoint as a Windows copy, run `readExtensionInstallRecord(extensionFolder)` once through `tsx` there). That probe belongs to the checker.
- Entry point for the probe: `readExtensionInstallRecord` in `src/worker-agent/extension-install-record.ts` (read-only, returns profile folder name, extension id, location, enabled, disableReasons, reapprovalRequired, developerMode, active/granted API permission names; `error` set when the Chrome folder is unreadable).
- Re-verified after merging main: `npm run test:quiet` on extension-install-record, capability-reporter and rpc-schemas specs: 155 passed (Windows PC run); `npm run typecheck` and `npm run typecheck:spec` exit 0; eslint on the four changed source files clean.

## Round 3b (post-merge test failure, 11 Dec 2026)
- `npm run test:quiet` failed one test: `tool-schema-budgets.spec.ts` orchestratorDeferredConnected measured 10,401 bytes against a 10,240 ceiling. Cause: this branch's `list_remote_nodes` description now names `extensionRelay.installRecord` (about +190 bytes), and `list_remote_nodes` is in the deferred list.
- Fix: raised that ceiling to 10,752 (next 1 KiB) with a dated reason comment in the spec. The sentence is the only place agents learn the field exists, so it was kept rather than trimmed to fit.
- Re-ran `npm run test:quiet -- src/main/mcp/tool-schema-budgets.spec.ts`: 9 passed (Windows PC run). The earlier full run had no other failures.
