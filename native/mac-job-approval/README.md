# Harness Windows approvals

This is the same native Mac window for trial and production. It runs separately from Electron. It accepts no approval commands, URLs, automation messages or test credentials. The Mac connects directly to the Windows service, so it needs a reachable address on the trusted network. The Linux coordinator and the worker do not handle Mac decisions.

## Operator guide

1. Use only the verified, signed copy identified in the approved setup request. Open **Harness Windows approvals** yourself on a Mac running macOS 14 or newer with a Secure Enclave. Select **Trial** for the disposable computer. Production requires a separate pairing.
2. Enter the computer name or IPv4 address with its port, and the full certificate fingerprint from the Windows installer. Choose **Request pairing**. If macOS asks, allow local network access to reach this Windows computer. Compare the computer, environment and both fingerprints with the Windows setup window. Stop on any difference. Confirm on Windows, then select **Refresh** on the Mac. Pairing alone grants no job.
3. Read the entire proposal and cleanup. Handle any licence acceptance separately. Approve only the intended job. Check the action, computer and approval code in the system prompt against the window before verifying your identity. Cancel any unexpected prompt. **Decline job** refuses pending work. **Cancel job** requests a safe stop of approved work.
4. Refresh to check progress and final results, including after either computer restarts or a reply is lost. A failed refresh leaves the result unknown. Check the existing job before retrying. Windows checks validity at the time of use. If the Mac is unavailable, pending work must stay pending until expiry.
5. After checking cleanup, choose **Remove pairing** and confirm on the Mac. Check the removal on Windows before uninstalling. If the response was lost, refresh. If the Mac cannot remove the pairing, reopen the verified Windows installer as administrator and revoke the paired key there. Before removing the service, refresh on the Mac to confirm Windows is unpaired, then use **Discard Mac key**. Discarding a local key alone leaves the Windows record unresolved. Quit and remove only the app installed for this trial. Preserve existing installations and other pairings.

## Build and test

From the repository root on macOS with Xcode, run `native/mac-job-approval/build.sh check`. This runs synthetic protocol checks, compiles a host-architecture application and verifies its ad hoc signature and sandbox entitlements. It never launches the app, creates a pairing or signs a job. The check build has no provisioned app identity and must never be used for pairing.

For an authorised installer build, use the same script with `package` on a trusted build machine. Set APPROVAL_IDENTITY to the Developer ID Application signing identity, APPROVAL_TEAM to its Apple team ID and APPROVAL_PROFILE to an absolute path to a matching Developer ID provisioning profile for uk.co.communitytech.harness.windowsapprovals. Use a dedicated app identifier with no shared Keychain group. Keep signing material outside the checkout. The script emits a hardened, sandboxed app and zip under the ignored scratch directory. Use the normal authorised notarisation and stapling workflow before distribution. Verify the final signature, Gatekeeper assessment and final archive checksum before presenting it for installation. Packaging does not install or publish anything.

## What still requires a live check

- Verify signed-app Keychain access, certificate matching and refusal of a different certificate, redirects and pairing changes. Check that the Mac fingerprint changes if either key changes. Confirm that a missing, incorrect or revoked read key reveals no jobs.
- Check that every approval, refusal, cancellation and removal shows a fresh system prompt with the right action. Cancel a prompt and check that Windows received no decision. Confirm a real approval against the disposable service. Exercise keyboard access and long reviews.
- Verify that disconnects, stale state, changed scope, expiry and repeated requests fail safely at the service. Check that no trial key or request survives cleanup on either device.

The first review request asks only for computer and pairing details. Pairing sends the public signing key and a fresh 32-byte read key over the pinned connection. The Mac fingerprint is SHA-256 over the public key in DER format followed by the raw read key. Each subsequent review request supplies the read key in the X-Harness-Review header over the pinned connection. This key cannot sign decisions.

The Mac stores the read key, an opaque [Secure Enclave signing key](https://developer.apple.com/documentation/cryptokit/secureenclave/p256/signing/privatekey) representation and the pinned service identity in the app’s data-protection Keychain. Each environment gets a distinct item. The job signature covers the exact UTF-8 review, job, action and service pairing identifier. The system prompt code is the first 16 hexadecimal characters of the message digest. Only the complete signature is sent to Windows. The Windows service is responsible for enforcing the job scope, expiry, revocation and replay rules.
