# Windows setup jobs in Harness

Development only. No installed build is approved for use. This rehearsal creates and deletes two isolated Windows Server 2025 Standard Evaluation Core guests on one Windows worker. It checks a harmless Node application under Local Service. Both guests and their disks are disposable. The existing HarnessMonitor setup cannot run this job.

## Before setup

Use the [trial runbook](../../docs/plans/livetest-campaign-runbook.md) and the [development plan](../../docs/plans/2027-01-02-windows-jobs_plan.md). Only use windows-pc. Check the isolated development copy's build receipt against the checkout worker receipt. The Windows worker runs as its ordinary user. The provider stand-in supplies no authority. Never use the installed registration or existing guests.

Setup and removal need a separate approval in the development chat. Include the two build checksums and identities, disposable worker receipt, staging locations, approved file checksums, ports, service, permissions and recovery. Do not proceed without the verified [Mac application](../../native/mac-job-approval/README.md), Windows installer, [guest package and genuine evaluation media](guests/README.md). An operator must independently verify the Microsoft image and personally accept the terms. Use an authorised file transfer root for staging with upload_to_node and get_node_file_info or an independently verified local source. A worker-reported hash alone cannot establish publisher trust.

## After setup approval

1. James opens the verified WindowsJobs.exe himself and consents using his existing Windows administrator account. Select the exact disposable worker identifier, verified ISO and reviewed package. Compare the checksums against the approved record. The installer copies them into a restricted folder in Program Files. No pasted commands or new administrator login are required.
2. The trial service HarnessWindowsJobs-trial starts automatically as Local System. It uses loopback port 49632 for restricted job requests and HTTPS port 49633 for the Mac. Production uses a separate build, folder, identity and ports 49634 and 49635. The installer makes no firewall changes. A blocked Mac connection leaves jobs pending. Do not grant wider network access. Neither setup nor a routine job restarts the host.
3. James opens Harness Windows approvals and follows the [pairing guide](../../native/mac-job-approval/README.md). Check both fingerprints and the environment. Reopen Windows setup if interrupted. A partial copy can be discarded after confirmation. An existing service at another path must be left alone. Check the Mac's paired status and the worker's readiness. Verify the worker still has ordinary rights.
4. Enable Administrator actions in the isolated Harness settings. Have the authorised client call windows_job with the exact worker id, environment trial and operation readiness. Then propose one fresh job id with the two verified SHA-256 values, a whole-second UTC expiry within 24 hours, 4096 to 8192 MiB memory and 64 to 100 GiB disk per machine. The service generates unique names. Review the names, limits, tasks, restarts, risks and deletion on the paired Mac. Confirm only the displayed work using macOS user verification. A chat answer cannot approve it.
5. Check status on the original conversation. Verify reads the recorded checks. Confirm the second guest passed again after the first stopped. Cancellation waits for a safe step and cleanup. The service keeps receipts after deleting temporary copies. Lost replies do not justify a fresh job.

## Exact instruction for another project

> In the original Harness conversation, discover windows_job. Use list_remote_nodes to confirm the original worker id. Call windows_job with that node, the original environment and job id, and operation status. If paused and still authorised, use resume with those same fields. Poll status and read verify. Report both health checks, what changed, and cleanup. Stop on refusal, uncertain ownership or expiry. Never submit another installation.

A different conversation cannot assume that authority. Restore the original conversation if Harness restarted. If the first proposal lost its reply, check status. Only a `notFound` result from the original service means it has no record of that job. Check the worker, environment and job id before resending the identical initial proposal with the same id and expiry. If work was previously confirmed, stop and reconcile the records. A refusal or unavailable service does not justify another installation.

## Recovery and removal

Keep the service installed until the guest and disk inventory is accounted for. A lost reply, unreadable inventory or uncertain ownership is never proof of absence. Preserve unexpected items. If the permission expired or pairing was revoked mid-job, do not continue under that permission. Obtain separate authority for manual recovery and compare guest and disk identities, mounts, file copies and protected receipts. Reopen Windows setup to request the read-only recovery check after removal. A blocked cleanup must never be reported as success.

After checking both machines are gone, remove the pairing on the Mac and refresh. Open the original verified installer on Windows and confirm removal of this test service and its private copies and receipts. Verify absence of the service, its folder, listeners, trust, guest resources and staged test files. Remove the Mac trial component only if added for this test. Stop the disposable worker with worker-stop before stop on the same development port. Verify no registration remains. Do not remove pre-existing software, disks, media or credentials.

## Developer verification

Run these from the repository root. The Windows build targets x64. The default is trial. Production packaging and distribution require separate authorisation.

```sh
dotnet run --project scripts/windows-admin/checks
dotnet publish scripts/windows-admin/service -c Release -o _scratch/windows-jobs-trial
native/mac-job-approval/build.sh check
node --test scripts/windows-admin/guests/fixture.test.cjs
```

Follow the guest guide for offline PowerShell checks. These builds and synthetic tests cannot confirm interactive consent, installability, live inventory, genuine Mac verification, guest behaviour or cleanup.
