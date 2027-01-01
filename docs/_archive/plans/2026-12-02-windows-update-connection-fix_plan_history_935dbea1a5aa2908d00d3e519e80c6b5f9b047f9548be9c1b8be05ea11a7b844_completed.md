## Snapshot of 2026-12-02-windows-update-connection-fix_history.md

# History: Windows update-connection fix

## Round 1 (2 Dec 2026)

### Cause (reproduced on windows-pc, throwaway folder, fake node id, live worker untouched)
The bundled built CLI (commit fa1f41d) refused with the generic message. Running its PowerShell helper by hand
under Windows PowerShell 5.1.26100 (not elevated, .NET Framework) gave, at the last statement:
`Exception calling "Replace" with "3" argument(s): "The path is not of a legal form."` (System.ArgumentException,
HResult 0x80070057). GetAccessControl, the FileStream with the ACL, the write and flush all succeeded.
`[System.IO.File]::Replace(temp, config, $null)` fails because PowerShell passes `$null` to a .NET string parameter as
an empty string. `[NullString]::Value` succeeds. Access-section-only ACL, no-ACL stream and a real backup name were
not the cause. A ReadOnly+Hidden destination fails separately (UnauthorizedAccess) even with a real null.

### Changes
- `src/worker-agent/cli/update-connection-cli.ts`: refusals carry a plain reason (arguments, address, unreadable or
  unsafe file, not JSON, not an object, not paired, legacy keys, bad existing address, worker running, changed during
  update, ACL cannot be kept, Windows helper step/type/HResult/message with paths removed, timeout). Unknown errors
  show only a bare error code. Windows helper uses `[NullString]::Value` and prints one failure line.
- `update-connection-cli.spec.ts`: a spec per reason, the null-backup regression, helper failure scrubbing, timeout, and a
  win32-only spec that runs the real helper.

### Windows proof (fixed code bundled with esbuild, run on windows-pc against a throwaway copy, no tokens printed)
- Config had an extra explicit rule `Users:(R)`. Exit 0; stdout "Connection settings updated. Saved fallback addresses
  were removed..."; stderr empty.
- `(Get-Acl).Sddl` identical before and after (including the explicit rule and D:AI). Attributes Archive both times.
- coordinatorUrl now the wss address; coordinatorUrls and advertisedCoordinatorUrls gone; nodeId, namespace and
  nodeToken unchanged; folder held only worker-node.json (no .tmp); no lock file left in %TEMP%.
- ReadOnly file: exit 1, "...the Windows replace step failed (step=replace the config file; type=...MethodInvocationException;
  hresult=0x80131501; message=Exception calling "Replace" ... "Access to the path is denied."); nothing was written.";
  file unchanged, no .tmp.
- Bad config: exit 1, "...the config is not a paired worker config (...)".
- Throwaway folders and the uploaded bundle deleted.

### Checks
- `npm run test:quiet -- src/worker-agent/cli/update-connection-cli.spec.ts`: 47 passed (ran in WSL; win32-only spec skipped there).
- `npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all passed.
- Full `npm run test:quiet` not run by the worker (verifier's job).
- The live PC worker still runs older code until it is next rebuilt and deployed.
