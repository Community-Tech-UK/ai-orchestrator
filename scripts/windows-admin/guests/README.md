# Disposable Windows Server guests

This backend is for the isolated Harness rehearsal. Live Windows behaviour still needs an authorised check. Do not use it to prepare a personal agent, handle real records, activate Windows or create an administrator account.

## Trusted inputs

The installer must protect the scripts, each job directory, and both source files so only SYSTEM and administrators can write or replace them. Provision a genuine Microsoft English x64 Windows Server 2025 Standard Evaluation ISO with Server Core at index 1. Verify its SHA-256 separately against the publisher before provisioning. The service must pin both hashes before accepting a proposal. The ISO will be read by the host's image deployment tools. An agent-selected image or package cannot establish trust by reporting its own hash.

Build the harmless package from the repository root as an ordinary user after installing the repository dependencies. Supply the official Windows x64 Node 24 executable and its independently verified lowercase SHA-256. Use a new output file in ignored scratch storage.

```sh
node scripts/windows-admin/guests/fixture.cjs "$NODE_EXE" "$NODE_SHA256" _scratch/package.zip
```

Record the printed archive hash in the approved release record. The builder includes only node.exe, app.js and dependency.js. It neither runs Node for Windows nor downloads dependencies. Each guest checks the archive digest, extracts by exact name, then checks each file against the approved archive. The startup task runs as Local Service with read and execute access to the package. The health check independently checks files, permissions, task, listener, owner and a fresh loopback challenge.

## Deployment and recovery

The protected service runs Job.ps1 using 64-bit Windows PowerShell 5.1 with Hyper-V, Storage, DISM and PowerShell Direct available. No adapter or shared drive is required. The operator must personally accept Microsoft's terms before authorising unattended setup. The service supplies the protected licence decision.

The host attaches the ISO to each guest, applies the [Microsoft Windows image](https://learn.microsoft.com/en-us/windows-hardware/manufacture/desktop/capture-and-apply-windows-using-a-single-wim?view=windows-11) only to a newly created blank virtual disk and detaches the ISO before first boot. A temporary admin-only answer file on that virtual disk configures the guest's built-in Administrator. Only the service identity can decrypt the separate host credential record. The service uses [PowerShell Direct](https://learn.microsoft.com/en-us/windows-server/virtualization/hyper-v/powershell-direct) to inspect the guest after startup and remove the answer file. The host never mounts a booted guest's filesystem.

Setup records the first boot, requests one guest restart and waits for a later boot before installation. A retry checks the recorded guest ID, disk ID and configuration. A lost reply after installation rechecks the published directory and scheduled task. A half-applied Windows image or incomplete identity receipt stops the job. Cleanup powers off disposable guests and removes only the recorded machines and disks. Small ownership records stay with the protected job receipts. Expiry blocks further mutations, including cleanup. If removal is unconfirmed, compare Hyper-V inventory, disk identifiers and any remaining mounts with those receipts under administrator supervision. Preserve uncertain resources. Obtain new authority before any manual recovery.

## Offline checks

From the repository root, run these as an ordinary user.

```sh
node --test scripts/windows-admin/guests/fixture.test.cjs
pwsh -NoProfile -NonInteractive -File scripts/windows-admin/guests/checks/Offline.ps1
```

The latter parses the installed scripts and tests ownership, refusals and retries with in-memory substitutes. Neither check boots Windows, exercises service permissions or proves real installation or cleanup.
