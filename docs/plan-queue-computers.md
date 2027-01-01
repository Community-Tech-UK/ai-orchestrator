# Choosing computers for Plan Queue

With the 80% option off, the queue still prefers the quieter eligible computer for new plan jobs. While waiting for updated readings, it spreads new starts by the share of job places already taken. The saved order breaks ties. A reserved job keeps its place while its folder is prepared if the computer remains eligible.

With this option off, a job that keeps a copy on another computer goes back to that computer for its next remote turn. An idle Windows PC can therefore be available for new work while an existing job resumes on the test Mac.

For a fresh plan job, the queue can use a different approved account already signed in on that computer only when exactly one worker choice remains. With the 80% option on, Harness can narrow a ranked list to one worker before checking accounts. The job's account restrictions, usage limits and never-use and use-last rules still apply. An existing conversation keeps its account.

Leave the 80% option off during rollout until both computers have received real jobs and returned their work and comparable runs confirm the queue can finish at least as much work. A passing project check or test run alone cannot confirm this.

## In the test copy

1. Open **Settings → Phone & remote → Other computers → Computers**. Check the Windows PC and test Mac separately. “Tests on, Plan Queue jobs off” means that computer may run tests but cannot take a whole job.
2. Check that each computer has a current worker and a signed-in account allowed for this work. Turn on **Plan Queue jobs** for the two intended computers. Start with one job at a time on each. Use **Check** for the project and wait for it to pass.
3. Under This Mac, check that the hint names the right two computers. Select **Use this Mac once both other computers reach 80%**. Leave the shared backup switch alone. Test commands keep their own permissions.
4. Try one non-sensitive job. Check the computer named on the job, its check results and the review. Confirm that its changes came back and the copy was cleaned up before trying more jobs.

## What a wait means

- **Processor use** measures all work on each computer. The quieter eligible computer below 80% gets the next job. Both must reach at least 80% twice in a row before ordinary work can start on this Mac. A single lower reading stops new ordinary starts here. Jobs already running continue.
- **No free place** can mean a job limit, a session limit or a test limit. These limits are separate. A saved folder awaiting review normally leaves a worker place free. Check the counts in Computers before considering a higher limit.
- **Waiting for verification** can mean that commands still need to run or that a reviewer needs a free place. Connection repairs stay here. If Harness cannot establish where a job may run, it waits until the restriction is clear.
- **Waiting for setup** can mean a paused computer, an old worker, a missing sign-in, an unverified project revision or a missing processor reading. Check the named computer. A test machine needs an explicit link to its paired computer before the queue can send a check there.
- **Waiting for a handover** means Harness cannot yet confirm that the old worker stopped and its changes are safe. Keep both copies. Restore the connection and check the returned work before resuming. Do not delete the remote folder to free a place.

For jobs saved by older versions, Harness can ask the previous computer to compare its copy with the saved work here. A running session, a different file or an outstanding plan edit keeps the place reserved. The comparison leaves both folders alone.

Where a run allows shared checks, compatible jobs returning from a pause can share a checklist again. Each job still needs room for its own folder and gets a separate review. A job that needs a decision or is waiting for usage to reset stays out of the group.

With the 80% option on, checks get a turn before new ordinary jobs open folders. If checks are waiting and none can run, Harness can still work on connection repairs and jobs already using a place. A large change that needs a reviewer to inspect other files waits for permission to review it here. Choosing a computer in the queue history means Harness intends to use it. A session start or a confirmed result shows that work ran there.

Pinned work, protected tickets, connection repairs and local merge conflicts stay on this Mac. The trial supports small read-only reviews using Claude and one live check that counts fixtures in an empty test copy. Other live checks still need the controls on this Mac.

**With the 80% option off, the queue already allows parallel reviews.** The review limits below apply only when the option is on.

With the option on, independent plan reviews can run on this Mac before the other computers reach 80%. The remote reviewer can only use Claude. When Claude wrote a plan job, another tool such as Codex can review it here if this Mac has room. Workload levels 1 to 3 allow one such review at a time, level 4 allows up to three and level 5 allows up to four across all runs. Pause, Hold, folder limits and local load checks still apply. Triage waits for local reviews to finish.

With the option on or off, each computer has its own limit on full checklists: three on the Windows PC, one on a test Mac and one on this Mac. A lower places setting on the Computers page wins. A test machine is matched to a paired computer by name; if that computer has been paired more than once, the pairing that is connected counts. Harness picks the computer before a checklist starts, and a checklist that finds no free place waits without using its time limit. The Windows PC can run the full Harness test suite. The few tests that need a Mac then run on a test Mac, or on this Mac if no test Mac can take them. Other projects' checks run on this Mac, except Lantern HQ's. With the option off, those go to a test Mac that takes test runs. They run here when it can't take them, or wait if this Mac is switched off for checks. Their browser tests don't give the same results on the Windows PC. Because the test Mac is the only test computer they can use, they start before any Harness check that is waiting; a check already running there finishes first.

To end the trial, hold new work, let known workers finish and clear the 80% option in the test copy. Restore its previous job settings. Keep any copy with an unresolved handover.
