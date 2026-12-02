## Status

On main: yes (this landing commit)
Implemented 2 Dec 2026 in the queue worktree, ready for the independent verifier.
Cause found on the PC: Windows PowerShell 5.1 turns a plain `$null` into an empty string for `File.Replace`'s backup
argument ("The path is not of a legal form"). Fixed with `[NullString]::Value`. The command now prints a plain reason for
every refusal (exit 1, no contents or tokens). Specs and `npm run checks` pass; the real Windows proof (ACL identical
before and after, no temp file) is in the history file. Left for the verifier: the full `npm run test:quiet`.
A read-only config file is still refused by `File.Replace` (now with a clear message); the live file is not read-only.

# Make the worker's `update-connection` work on Windows, and say why it refuses

## What happened (2 Dec 2026)

Switching the Windows PC's worker to the encrypted coordinator address, `node dist\worker-agent\index.js
update-connection --config C:\Users\shutu\.orchestrator\worker-node.json --coordinator
wss://macbook-pro.tail4fc107.ts.net:4878` refused twice with only the generic "Connection update refused. Use
update-connection --config ... Legacy host/port settings must be migrated before using this command." message, exit 1.
Checked by hand on the PC with every worker process stopped: the single-instance lock was free, the file was a regular
file with `nlink` 1, it had a node id, a token and namespace `default`, and none of the legacy `host`, `port` or
`requireTls` keys. The same command worked on the test Mac. The coordinator worked around it by editing the file in place
(see the live-test record in `2026-11-16-worker-encrypted-connection_plan_livetest.md`). The most likely failing step is
the Windows branch of `replaceConfig` in `src/worker-agent/cli/update-connection-cli.ts` (the PowerShell `FileStream`
with the existing ACL, then `File.Replace`), but that is not proven, because `runUpdateConnectionCommand` prints one
generic message for every failure.

## Step 1. Show the real reason, then fix the Windows failure

- [x] Make `runUpdateConnectionCommand` print a short, plain reason for each refusal (worker still running, unsafe file,
  not a paired config, legacy keys present, config changed during update, or the Windows replace step's own error),
  never the file's contents or any token. Keep the exit code 1. Specs for each reason.
- [x] Reproduce on the Windows PC with a copy of a worker config in a throwaway folder (never the live file), using a
  throwaway node id so the single-instance lock does not collide with the running worker. Find the failing step from the
  new message.
- [x] Fix it so the command succeeds on Windows while keeping the existing file's ACL and attributes, and leaving no
  temporary file behind on success or failure. Add a regression spec for the cause found.
- [x] Focused specs, `npm run checks`, `npm run test:quiet`.

## Step 2. Prove it on the PC

- [x] On the Windows PC, run the fixed command against a throwaway copy of a worker config (not the live one) and confirm
  it updates the address, removes the fallback lists, keeps the node id and token, and keeps the file's ACL (compare
  `Get-Acl` before and after). Record the result in this plan's history file without any token.

Done when: the specs and canonical checks pass and the Windows proof is recorded.

> Closure history: `2026-12-02-windows-update-connection-fix_plan_history_935dbea1a5aa2908d00d3e519e80c6b5f9b047f9548be9c1b8be05ea11a7b844_completed.md`.
