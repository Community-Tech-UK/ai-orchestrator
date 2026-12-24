/**
 * The "Since you last looked" page: what main builds from its records, and the lines other parts of Harness add to it.
 */

import type { PlanQueueItemDto } from '@contracts/schemas/plan-queue';
import type { NeedsYouKind } from '../attention/needs-you';
import type { AwayRunCard } from './away-recap-summary';

/** One thing Harness did, shown under "Other things Harness did". Add one with `addSinceLastLookedLine`. */
export interface SinceLastLookedLine {
  /** 1 to 200 characters, stable per subject (`learning:2026-12-21`). A later line with the same key replaces it. */
  key: string;
  /** One plain sentence, cut to 200 characters. */
  text: string;
  /** When it happened, in milliseconds. Left out or in the future, the time it was added. It only orders the lines. */
  at?: number;
  /** An in-app path the line's link opens: starts with `/`, at most 300 characters. Left out, there is no link. */
  route?: string;
  /** The link's words, cut to 30 characters; `Open` when left out. Ignored without a `route`. */
  linkLabel?: string;
}

/** A line as it is kept and read back: its time is always known. */
export interface SinceLastLookedStoredLine extends SinceLastLookedLine {
  at: number;
}

export interface SinceLastLookedFinishedJob {
  /** When the job landed. */
  at: number;
  workspaceCwd: string;
  item: PlanQueueItemDto;
}

export interface SinceLastLookedSummary {
  /** When James last looked: everything here is newer. */
  since: number;
  now: number;
  /** Jobs landed since then, newest first. `total` counts every one; `jobs` holds at most 30 of them. */
  finished: { total: number; jobs: SinceLastLookedFinishedJob[] };
  lines: SinceLastLookedStoredLine[];
  /** Loop runs that ended since then. */
  loops: AwayRunCard[];
}

/**
 * One entry of the window's Needs you list, as it is sent to main. The lengths allowed are in
 * `SinceLastLookedNeedsYouPayloadSchema`.
 */
export interface NeedsYouMirrorEntry {
  key: string;
  source: string;
  kind: NeedsYouKind;
  title: string;
  detail?: string;
  instanceId?: string;
  /** The sessions a `sidechat` entry stands for. */
  sessionIds?: string[];
  since: number;
}
