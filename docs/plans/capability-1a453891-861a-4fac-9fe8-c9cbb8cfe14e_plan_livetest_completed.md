# Live checks for capability repair 1a453891 (serving window helper)

Plan: [capability-1a453891-861a-4fac-9fe8-c9cbb8cfe14e_plan.md](capability-1a453891-861a-4fac-9fe8-c9cbb8cfe14e_plan.md) (link name may carry the `_completed` suffix after review).
Remediation flow: [livetest-remediation-register.md](livetest-remediation-register.md); a reproduced defect gets an `LT-NNN` item via `node scripts/next-lt-id.mjs --reserve`.

Prerequisites: the reviewed checkpoint's `scripts/remote-checks/serving-window.js` on `windows-pc` (upload with `upload_to_node`, keep the sha256), a `run_on_node` agent there (Codex works), Node 24 on PATH (verified 27 Nov), `lms` and `nvidia-smi` on PATH (verified 27 Nov). The probe uses a **disposable random key generated on the PC**, never the benchmark key, and a disposable folder named `plan-ex-ab-probe-<date>`. A real A2 window with the benchmark key is the originating check, not this probe.

## Probe 1: serving window opens, proves 401/401/200 and Tailscale-only, closes, helper restored

Steps (on windows-pc, by the agent; paths are examples, resolve the real ones):
1. Pause Harness helper routing from a Harness session: read `auxiliaryLlmRoutingMode`, note it, set `off`. Use `$AIO_MCP settings get/set` where the session has that command; otherwise use the Harness `get_setting` and `set_setting` tools, which reach the same setting (it is open to agents: writable, no restart). If neither is available, stop and say so; do not run the probe with routing on, because LM Studio may reload a helper into the freed memory.
2. Write `config.json` in the probe folder with `windowDir` (`...\plan-ex-ab-probe-<date>`), `backendDir` (`C:\Users\shutu\.lmstudio\extensions\backends\llama.cpp-win-x86_64-nvidia-cuda12-avx2-2.60.0`), `vendorDir` (`C:\Users\shutu\.lmstudio\extensions\backends\vendor\win-llama-cuda12-vendor-v2`; required: without it `llama-server.exe` dies at once with 0xC0000135 and writes nothing, see the 8 Dec evidence), `modelFile` (the 35B Q4_K_M .gguf found under the LM Studio models folder), `keyFile` (a new random 64-character file in the probe folder), `host` `100.113.93.104`, `port` 1235.
3. `node serving-window.js inventory config.json`: expect `ok:true`, one idle helper, no listener on 1235.
4. `node serving-window.js start config.json`: expect exit 0 and a receipt with `keyProbe` 401/401/200, `listeners` only `100.113.93.104:1235` owned by the reported pid, `helpersUnloaded` the helper, `gpuUsedMiBAfterUnload` at most 4096 (the default since round 2; the checker's first probe used the old 2048 default and stopped at 3,279 MiB, so the checkout must contain the 4096 default, or set `maxGpuUsedMiB` 4096 in `config.json`).
   Why 4096, not the earlier 2048 (decided 27 Nov 2026): the RTX 5090 also drives the PC's screen, and James's everyday
   desktop apps hold about 3.3 GB on it with every model unloaded (read with `nvidia-smi` on 27 Nov). 4096 still leaves
   about 28 GB for the 22 GB probe model and its context. Each real trial window sets its own ceiling from its model's
   size.
5. `node serving-window.js stop config.json`: expect exit 0, `serverStopped:true`, `helpersRestored:true`; then `lms ps --json` shows the helper again, idle, queued 0, context 229376, parallel 2; port 1235 has no listener; the pid is gone.
6. Repeat `stop`: expect `nothingToStop:true`, no action.
7. Delete the probe key file and folder; restore `auxiliaryLlmRoutingMode` to the noted value and read it back.

Expected result: the receipts of steps 3 to 6 (redacted, in the probe folder) match the above and the helper is back as before.
Why deferred: needs the real Windows PC, its GPU, LM Studio and the 2.60.0 backend; the unit tests use a pretend PC.

## Probe 2: refusal and rollback on the real PC

1. `start` with `host` set to the PC's LAN address `192.168.0.2`: expect exit 2, nothing unloaded.
2. `start` with `maxGpuUsedMiB` 100 (the GPU will not be that empty): expect exit 1, the helper reloaded, no server left, no record file.
Expected result: helper identical to before in both cases. Why deferred: same as Probe 1.

## Evidence run — 8 Dec 2026 (queue worker, windows-pc)

Build: `scripts/remote-checks/serving-window.js` at the queue branch head (746b5ea63), sha256 `12d019950a87c2fa23715497d257e20dc6d25a8c2e5c7b401e34af33b4c605f0`, uploaded with `upload_to_node` (hash checked) and run by a Codex `run_on_node` agent on `windows-pc`. Default `maxGpuUsedMiB` confirmed 4096. The probe used a fresh random key made on the PC (never printed) in `plan-ex-ab-probe-2026-12-08`; no benchmark key was used. `auxiliaryLlmRoutingMode` was read as `local-first`, set `off` through `set_setting`, and restored to `local-first` and read back after the last probe step.

### Attempt 1: first `start` failed (config gap, not a script fault)

`inventory` passed (ok, one idle helper `qwen/qwen3.6-35b-a3b`, ctx 229376, parallel 2, no listener on 1235). `start` exited 1: `the started server exited at once; see server.stderr.log`, with the helper unloaded (GPU 2,010 MiB, under 4096), then reloaded by the script's own rollback (`helpersRestored: true`; `lms ps --json` identical afterwards; no listener, no record file). Both server logs were empty.
Cause, tested separately by a read-only diagnostic agent (nothing unloaded): `llama-server.exe --version` spawned from Node with only the 2.60.0 backend folder on PATH exits 3221225781 (0xC0000135, DLL not found) with no output; adding `...\backends\vendor\win-llama-cuda12-vendor-v2` (holds `cudart64_12.dll`, `cublas64_12.dll`, `cublasLt64_12.dll`) makes it exit 0 with `version: 0.7.0-dev (build 1, commit 2a66703)`. The import chain is llama-server.exe, llama-server-impl.dll, llama.dll, ggml_llamacpp.dll, ggml-cuda.dll, then the three CUDA 12 DLLs. The script already supports `vendorDir`; the probe config simply left it out. Fixed in Probe 1 step 2 above. No product defect, so no LT item.

### Attempt 2: with `vendorDir` set, both probes pass

| Step | Exit | Observed | Result |
|---|---:|---|---|
| P1.3 `inventory` | 0 | ok:true, one idle helper, no listener on 1235, no record | PASS |
| P1.4 `start` | 0 | keyProbe missing 401, wrong 401, configured 200; listeners only `100.113.93.104:1235` pid 53540 (also read separately with `Get-NetTCPConnection`); helpersUnloaded `qwen/qwen3.6-35b-a3b`; gpuUsedMiBAfterUnload 2,010 (limit 4,096); args show `<key file>` not the key | PASS |
| P1.5 `stop` | 0 | serverStopped and helpersRestored true; `lms ps --json` shows the helper idle, queued 0, context 229376, parallel 2; no listener on 1235; pid 53540 gone | PASS |
| P1.6 `stop` again | 0 | `nothingToStop:true`, no action | PASS |
| P1.7 cleanup | n/a | key, configs, receipts, probe folder deleted (verified); routing restored to `local-first` and read back | PASS |
| P2.1 `start`, host 192.168.0.2 | 2 | refused: "config.host must be a Tailscale address, never a wildcard, LAN or loopback address"; helper identical before and after | PASS |
| P2.2 `start`, maxGpuUsedMiB 100 | 1 | refused after unload (2,010 > 100); helper reloaded and idle; no listener on 1235; no record file | PASS |

GPU memory.used: 28,504 MiB before, 25,135 MiB while serving, 28,466 MiB after (helper reload read-back 28,455 to 28,466 against 28,503 to 28,504 before; the GPU offload level of the reloaded helper still cannot be read from `lms ps`, as recorded in the plan).

Not tested here, by design: inference through the window, translator or tool behaviour (A3/A4) and the real A2 window with the benchmark key. This probe proves the open/prove/close/restore mechanics only.

Cleanup: both agents terminated; no `/tmp` or worktree runtime was created on this Mac (no dev app was started, since the check runs on the PC); the PC probe folder was removed.

### Residual / follow-up

- `start` reports `the started server exited at once; see server.stderr.log` even when the logs are empty (a missing-DLL exit). Reporting the child's exit code would have made attempt 1 self-explanatory. Small improvement, not needed for these checks.
