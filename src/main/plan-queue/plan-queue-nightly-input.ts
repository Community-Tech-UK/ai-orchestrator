/** What the nightly selection reads from the queue's records and the root checkout (`plan-queue-nightly-selection.ts` holds the rules). */
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import type { PlanQueueStore } from './plan-queue-store';
import { NIGHTLY_FILE_RESULT, NIGHTLY_FILE_START } from './plan-queue-nightly-events';
import { recordedRefs, type WorkCandidate } from './plan-queue-work-source';
import { leaveOutOfNightly, type NightlySelection } from './plan-queue-nightly-selection';

/** Where the remediation register is, in the root checkout. */
export const REGISTER_RELATIVE = 'docs/plans/livetest-remediation-register.md';
const EVENTS_READ = 1000;

async function readIfPresent(file: string): Promise<string> {
  try { return await readFile(file, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

/** Splits the discovered live-check files for a run that has an end time. Everything is read from the root checkout's copies. */
export async function selectNightlyFiles<T extends Pick<WorkCandidate, 'ref' | 'recordedAs'>>(
  store: Pick<PlanQueueStore, 'latestAttempts' | 'getRun' | 'history'>,
  repoRoot: string,
  documents: readonly T[],
  now: number,
): Promise<NightlySelection<T>> {
  const recorded = new Map(documents.map(document => [document.ref, recordedRefs(document)]));
  const latestJob = (ref: string) => store.latestAttempts(recorded.get(ref) ?? [ref], 1)[0];
  return leaveOutOfNightly({
    documents,
    now,
    registerText: await readIfPresent(path.join(repoRoot, REGISTER_RELATIVE)),
    readText: ref => readFile(ref, 'utf8'),
    latestAttempt: ref => {
      const job = latestJob(ref);
      if (!job) return null;
      return {
        // A run resumed after its end time no longer has one (configForReopen); its job's start row still shows it was nightly.
        hadWindow: store.getRun(job.runId)?.config.scheduledWindow !== undefined
          || store.history.listEvents(job.id, EVENTS_READ).some(event => event.reason === NIGHTLY_FILE_START),
        parkReason: job.state === 'parked' ? job.parkReason : null,
        parkedAt: job.state === 'parked' ? store.history.lastParkedAt(job.id) : null,
      };
    },
    latestResult: ref => {
      const job = latestJob(ref);
      const event = job ? store.history.listEvents(job.id, EVENTS_READ).find(candidate => candidate.reason === NIGHTLY_FILE_RESULT) : undefined;
      return event?.detailHead ? { text: event.detailHead, at: event.at } : null;
    },
  });
}
