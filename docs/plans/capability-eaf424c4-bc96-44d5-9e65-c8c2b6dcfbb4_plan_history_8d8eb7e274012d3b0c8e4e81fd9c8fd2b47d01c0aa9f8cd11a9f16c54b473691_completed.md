## Snapshot of capability-eaf424c4-bc96-44d5-9e65-c8c2b6dcfbb4_history.md

# Capability repair eaf424c4: round history

## Round 1, 9 December 2026

- `dev-app.js start --port 9536 --data /tmp/aio-lt-claude-ready-probe --mac --needs claude` from the queue worktree: exit 0, copy ready on the test Mac (receipt tree d951d8d2e1e9b07e41f28cb26204dd7e4167bbc3, computer ct-test-mac, needs claude).
- Read `getStartupCapabilities` over CDP on port 9536: overall `ready`; `provider.claude` status `ready`, summary "Claude is ready.", details overall `healthy`, no recommendations. Codex, Cursor and OpenCode also ready; Copilot not signed in (not needed here).
- A plain `claude auth status` through `dev-app.js shell` failed with "command not found" (non-login PATH), so the in-app check above is the evidence. No account details were read or kept.
- Stopped the copy (`stop --port 9536`); removed the temporary probe script and log.
- No source change was needed or made; the worktree has no edits.
- Not done: no scratch Claude turn was run. The originating check (scratch sessions in a rebuilt dev copy) is for the coordinator to rerun.
