# Saved-login sign-in fixes: review history

Plan: [2026-11-17-saved-login-sign-in-fixes_plan_completed.md](2026-11-17-saved-login-sign-in-fixes_plan_completed.md).

Round 1 FAIL, 7 findings, all fixed: origin-bound spec harness lacked `rememberSecretValueCheck`; first read after release returned the protected placeholder (release now runs before the pre-dispatch taint snapshot); page errors on released sites unchecked; only exact values matched (URL, form and JSON forms added); the setting could pre-approve after James denied a failed pre-approval; a failed pre-approval capped his later duration at 8 hours; plan wording on deep reads.

Round 2 FAIL, 4 findings, all fixed: a third request could still be pre-approved after a Deny (`afterDenial` flag); no re-release after an extension worker restart (separate `complete` and `allKnown`); site storage not checked by the release probe; navigate, open_tab and inventory tab payloads not checked (check added in `buildTabPayloadLocked` and for every command result).

Round 3 FAIL, 2 findings, fixed: the setting could answer once a denied request's 30-minute window ended; oversized results passed unchecked (now count as a match). Also added `target_secret_protected`, settings section text and an ordering test.

Round 4 FAIL, 2 findings, fixed: a denial could be got round by changing purposes or computer (`hasDeniedCredentialAccess` by task, item and site); form encoding of `!'()~` missed (`URLSearchParams` form added).

Round 5 PASS. Non-blocking note 2 (a slow "before" reading could still refuse the submit click) fixed afterwards: a reading that runs out of time now lets the click run unverified, with a test.

Delta review of that fix FAIL, 2 findings, fixed: a skipped check was reported as a plain success (now `browser_effect_observation_unverified`), and a stuck reading usually surfaces as a command-store timeout rather than the deadline error (now any failed "before" reading on a shared tab, except an origin refusal, lets the click run unverified).

18 Nov 2026 (after James committed `90c7dda64` and installed it). Live on ct-test-mac: approval passed (A); fill and submit passed; automatic release failed, because a local network tab the extension cannot read was swept into the lock at write time. Fixed in extension 0.2.56 (such a tab keeps its own mark; reviews PASS after one FAIL round that added the forgotten-values and Harness-recovery fixes). The recovery plan's owner added round-7 interplay edits on top (reviewed with it). Brief updated 11:03 with three items: the click result read as a failure (now `succeeded` / `browser_click_sent_page_protected`, read-back skipped on a locked page), the windows-pc extension (self-updated to 0.2.55 at 11:10), and failed or agent-cancelled denials blocking pre-approval (now ignored; review PASS). Live on windows-pc: the 17 Nov tab unlocked through `browser.recover_secret_observation`; approval from standing permission, fill and submit passed; automatic release failed the same way as ct-test-mac (29 tabs swept in), awaiting 0.2.56. 29 earlier Google-lock tabs could not be recovered from Harness (`tab_isolation_unavailable`).

18 Nov 2026, 23:44-23:48, after James pushed `4b4a440ce` and rebuilt (both computers on extension 0.2.56): full flow passed on windows-pc and ct-test-mac with standing permissions, no recovery prompt: fill, submit (`browser_click_sent_page_protected`), automatic release once the dashboard loaded (about 5 s on windows-pc, about 20 s on ct-test-mac), sign-out.

