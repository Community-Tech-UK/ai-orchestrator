# Capability repair 9a409379-a149-4a58-8f62-5d1095a17c52

## Status

On main: yes (this landing commit)
Built and run for real. `dev-app.js sr-start|sr-focus|sr-log|sr-stop` runs a pinned portable NVDA (2025.3.3; 2026.2 and 2026.3.1 crash on the PC on System32's liblouis.dll) inside a `--windows` copy's folder on the PC and reads its speech as text. Probe on the PC (26 Nov): Tab to the composer Steer button logged its name and description; Escape then Tab went on to "Stop current turn"; stop left no NVDA process, recorder, flag or folder. Review fixes (1 Dec): the folder check now requires the account's own `<home>\.aio-devapps\apps`; stop now treats a PowerShell as its own only when its command line is exactly the recorder start launched (`-File <run>\foreground.ps1 <run>`), so a PowerShell that merely names the folder is never stopped (shape confirmed against the PC's real recorded command line; new test); a start whose recorder or NVDA cannot be launched (or that hits any other unexpected error after making its run folder) now removes everything it made, recorder included (two new tests). Open: independent review and the checker's own probe (a probe report was earlier refused with "This item does not own a capability repair": coordinator linkage). The originating check is not passed by this repair. Evidence: the history file beside this plan.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "windows-screen-reader-speech-capture",
  "check": "Screen reader",
  "requiredAction": "Run a Windows screen reader against the owned native Windows dev-app copy and capture what it announces as text, so announcements for the tooltip hosts, the pending-steer badge, the swept icon buttons and the Workflow Preflight subtitle can be recorded without a person.",
  "platform": "windows",
  "provider": "harness",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Read the three open checks and the 11, 16, 18 and 19 November evidence",
      "observedAt": 1795000000000,
      "result": "Only Chrome's accessibility tree has been observed (names, disabled state, descriptions). No screen-reader speech has ever been captured."
    },
    {
      "operation": "Searched scripts/remote-checks/*.js and *.sh for narrator, nvda and screen reader",
      "observedAt": 1795000100000,
      "result": "Only the --windows help text mentions a screen reader. Nothing launches one or reads its output."
    },
    {
      "operation": "Checked tool discovery: Browser Gateway, Computer Use and orchestrator tools",
      "observedAt": 1795000200000,
      "result": "None exposes a screen reader's speech. Computer Use targets this Mac. exec_on_node is recorded as unusable on Windows."
    },
    {
      "operation": "dev-app.js status",
      "observedAt": 1795000300000,
      "result": "No copies running on the test Mac or the PC, so the existing --windows route is available but cannot capture speech."
    }
  ],
  "alternative": "The browser accessibility tree is the programmatic side and already agrees. A person with a Windows screen reader can run the checks. Narrator ships with Windows but writes no speech log.",
  "expectedResult": "A text log from a real Windows screen reader, taken on the Win32 copy, shows the announced name and description for each focused host and shows focus returning to normal after Escape.",
  "implementation": "Extend scripts/remote-checks (windows-copy.js and dev-app.js) with a bounded option, for example dev-app.js sr-start/sr-stop --port \u003cp>. It would fetch a pinned, checksum-verified NVDA portable build into the owned copy's folder on the PC, run it with speech logging to a file inside that folder and no installation or settings change outside it, and stop it and delete its folder on sr-stop or when the copy stops. A companion sr-log --port prints the redacted speech lines. Tests: refuse any folder outside the owned copy, refuse a checksum mismatch, and confirm cleanup. Acceptance: after sr-start on a seeded Win32 copy, Tab to the composer Steer button and the log contains its name and tooltip text. Escape then Tab is logged without a trap. Nothing is installed or left on the PC after stop. Authority note: downloading and running third-party software on the PC needs the owner's approval; this proposal is not that approval."
}
</capability_evidence>

## Design and acceptance checks

Interface (all on a copy started with `dev-app.js start --windows`; refused for any other copy):

- `dev-app.js sr-start --port <p>`: in Windows' Node on the PC, fetches the pinned NVDA 2025.3.3 installer, refuses it unless its SHA-256 matches, makes a portable copy with `--create-portable-silent` in a run folder `<copy>\nvda\r<time>`, writes a small config (no update checks, no page read-out on load, eSpeak), brings the copy's window to the front, starts a recorder of which program is in front, then runs NVDA `--minimal --disable-addons` with its log at level 12 and waits for "NVDA initialized". TEMP and TMP point inside the run folder.
- `dev-app.js sr-focus --port <p>`: brings the copy's window to the front again.
- `dev-app.js sr-log --port <p> [--after <n>]`: prints speech lines only (time and text), and only those spoken while the copy's window was in front (it must also have been in front 250 ms earlier); the rest is counted as withheld. `C:\Users\<name>`, email addresses and token-like strings are blanked.
- `dev-app.js sr-stop --port <p>`: asks NVDA to quit (only when no other NVDA runs), stops what else runs from the folder, puts the system screen-reader flag back if the start changed it, deletes what NVDA heard first and then the folder. Files that a program still has loaded stay: if that is the copy's own window they go when the copy stops. Stopping or removing the copy does the same.

Files: `scripts/remote-checks/screen-reader.js` (new, runs in Windows' Node); `windows-copy.js` (sr-start, sr-focus, sr-log, sr-stop; `stop` and `remove` call it; `remove` now deletes everything it can and keeps its helper to retry); `remote-run.sh` (`devapp-sr`, Windows copies only); `dev-app.js` (the four actions, usage text); `docs/plans/livetest-campaign-runbook.md` and the capability-repair runbook; specs for each.

Safety rules, each with a test: copy folder must be `<home>\.aio-devapps\apps\<port>` and the nvda folder must not be a link; the copy must be running and have reported itself ready as owned (a stale record is refused); a checksum mismatch stops before anything is written or run; another NVDA already running on the PC is never touched (a second NVDA would make it quit), so start refuses and stop never asks NVDA to quit while another runs; stop never signals a program outside the folder; a failed or cancelled start removes everything it made; stop with nothing to stop succeeds; a start works beside helper files the copy's own window still holds, and refuses beside another program's.

Acceptance (runtime, on the PC): after `sr-start` on a seeded Win32 copy, Tab to the composer Steer button and `sr-log` contains its name and description; Escape then Tab is logged without a trap; after the copy stops no nvda folder, NVDA process or recorder remains. Met on 26 November 2026 (see the history file).

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Screen reader",
  "expectedResult": "A text log from a real Windows screen reader, taken on the Win32 copy, shows the announced name and description for each focused host and shows focus returning to normal after Escape."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-9a409379-a149-4a58-8f62-5d1095a17c52_plan_history_51be72f7c2245a4116b27e528c56e858733203310dacb2aa56ca38e05d91de9f_completed.md`.
