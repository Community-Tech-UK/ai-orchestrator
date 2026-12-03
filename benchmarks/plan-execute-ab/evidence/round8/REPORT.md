# Round 8, 27 November 2026: first real serving window on the Windows PC with the new helper

**Status: whole experiment still INCOMPLETE.** This round ran A2 (serving and security proof) and part of
A3/A4 for the 35B model only. No cloud model ran and nothing was spent.

## What ran

1. `scripts/remote-checks/serving-window.js` from main (sha256 `6b907c58…9a4c`, uploaded and hash-checked on the PC)
   run by a Codex node agent. The benchmark key came from Bitwarden (item `aa6710e9…`, never printed), was
   uploaded to the PC, locked to current user and SYSTEM, and its sha256 matched the Bitwarden value.
   Harness helper routing was set `off` for the window and put back to `local-first`.
2. `start` (receipt: `receipt-start.json`): exit 0. Helper `qwen/qwen3.6-35b-a3b` unloaded, GPU 3,258 MiB after
   unload (desktop apps), frozen backend 2.60.0 started on `100.113.93.104:1235` with ctx 65536, parallel 1,
   batch/ubatch 4096, threads 12, `--api-key-file`. Key probe 401 (none) / 401 (wrong) / 200 (configured).
   Only listener: `100.113.93.104:1235`, owned by the started pid. `status` agreed; `Get-NetTCPConnection` agreed.
3. **A4 smoke, 35B** (`smoke-result.json`, `smoke-agent.log`, `smoke.mts.txt`): real Claude Code CLI through the
   translator on port 8900. Tools used Read, Edit, Bash; zero tool errors; 4 turns; `answer.txt` is `42`; an
   independent `node --test` passed. Native server log (`server.stderr.log`): request 1 = 18,018 uncached tokens,
   prompt eval 1,856.6 ms (9,705 tok/s); request 2 = 21 new tokens, prompt eval 96.9 ms (LCP similarity 0.999,
   rest from cache); requests 3 and 4 = 98 new tokens each, about 75 ms. So second-turn cache survival and a
   second-request prompt time far below the first are shown from native timings, for this model only.
4. **A3 probe, 35B** (`speed-gate.json`): real-task prompt (AIO-04 task text plus real source files at the parent
   revision, assembled, not a wire capture of the CLI; `real-agent-prompt.sha256`). Both probes measured 29,675 and
   29,671 tokens, **just under the 30,000 floor, so the gate withholds a decision** (and the gate is for
   Flash-Next only). Native timings: prompt eval 7.6 s for 29,675 tokens (3,902 tok/s). **Generation at that depth
   ran at 2.60 tok/s for 256 tokens (98 s)**, against 230 to 246 tok/s at 18k context in the smoke. The
   runner's wall-clock figure (3.4 write tok/s) is only a derived number; the native 2.60 is the real one.
   GPU memory read 31,044 of 32,607 MiB straight afterwards. **Cause not proven.** A reasonable suspect is the
   card running out of memory (35B plus desktop apps) and spilling to system memory, but no test separated
   that from anything else. At this speed a 30k-token cell is unusable for B; it needs an explanation before
   any matrix runs.
5. PCIe (one idle reading after the run): gen 1, width 16 of 16. Not taken under load; gen 1 at idle is normally
   the card's power saving. The "during inference" reading is still open.
6. Close-down: first `stop` exited 1 ("server 66828 is still running after the kill; the record was kept"), a
   timing problem (liveness checked straight after the kill); the repeat `stop` exited 0 and found the server gone.
   Port 1235 empty. The helper came back idle / queued 0 / ctx 229376 / parallel 2 **but with only 8.4 GB on the
   GPU (it had 29.7 GB)**, the known "offload level can't be read back" limit. I reloaded it with
   `lms load qwen/qwen3.6-35b-a3b --gpu max --context-length 229376 --parallel 2` (exit 0, 21 s): 29,428 MiB, idle.
   Key copies on the PC (window folder and transfer folder) and the transferred script were deleted; the
   local key file was deleted straight after upload and the Bitwarden mirror folder was removed.

## Not done

A3 admissible gate (needs at least 30,000 tokens and Flash-Next); the same A2/A4 for 27B and Flash-Next; PCIe under
load; B, C1, C2 matrices; pilot report; replacement tasks; 30-task run; subscription recommendation.

## Follow-ups found

- `serving-window.js stop` needs to wait for the process to exit after the kill, not check at once.
- `serving-window.js stop` should reload the helper with full GPU offload (it came back at 8.4 GB used).
- Explain the 2.6 tok/s at 30k context before any local matrix.
