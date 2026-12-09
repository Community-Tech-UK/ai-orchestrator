/**
 * Types for scripts/token-leak-count.mjs (consumed by its fixture spec; the
 * script itself is plain ESM JavaScript).
 */

export declare const MODES: readonly ['repeat-reads', 'skill-list', 'first-request', 'tool-output'];
export type Mode = (typeof MODES)[number];

export declare const RULES: {
  minVersion: [number, number, number];
  minReadCalls: number;
  materialPercent: number;
  defaultReadLimit: number;
  charsPerToken: number;
  minWarmFirstTurns: number;
  firstRequestPercent: number;
  warmPeerWindowMs: number;
  noCacheReadsPercent: number;
  compressionGain: number;
};

export type VerdictValue = 'build-nothing' | 'follow-up-plan' | 'not-enough-data' | 'cannot-tell';
export interface Verdict {
  value: VerdictValue;
  reason: string;
}

export type TranscriptEvent =
  | { k: 'req'; w: boolean; v?: unknown; input: number }
  | { k: 'use'; w: boolean; v?: unknown; id: string; name: string; file: string | null; offset: number | null; limit: number | null }
  | { k: 'res'; w: boolean; id: string; chars: number; err: boolean }
  | { k: 'cmp'; w: boolean }
  | { k: 'att'; w: boolean; type: string; chars: number };

export interface TranscriptCoverage {
  lines: number;
  unparsable: number;
  synthetic: number;
  noTimestamp: number;
  outsideWindow: number;
}

export interface Options {
  mode: Mode | null;
  userData: string;
  sinceArg: string | null;
  untilArg: string | null;
  sinceMs: number;
  untilMs: number;
  projects: string | null;
  costDir: string;
  json: boolean;
}

export interface Report {
  mode: Mode;
  coverage: string[];
  counts: string[];
  verdict: Verdict;
  data: unknown;
}

export declare function parseVersion(value: unknown): [number, number, number] | null;
export declare function versionStatus(value: unknown): 'none' | 'unreadable' | 'old' | 'ok';

export declare function readTranscriptEvents(
  path: string,
  window: { sinceMs: number; untilMs: number },
): Promise<{ events: TranscriptEvent[]; coverage: TranscriptCoverage }>;
export declare function laterRequestCounts(
  events: TranscriptEvent[],
  isCounted: (event: TranscriptEvent) => boolean,
): number[];

export declare function repeatReadsVerdict(counts: {
  readCalls: number;
  repeatTokens: number;
  inputTokens: number;
  versionsSeen?: boolean;
}): Verdict;
export interface FirstRequestGroup {
  name: string;
  warm: number;
  miss: number;
  unknown: number;
}
export declare function classifyFirstRequestGroup(
  group: Pick<FirstRequestGroup, 'warm' | 'miss' | 'unknown'>,
): 'too-few' | 'problem' | 'no-problem' | 'cannot-tell';
export declare function firstRequestVerdict(groups: FirstRequestGroup[]): Verdict;

export interface UsableCostRow {
  ts: number;
  sessionId: string;
  provider: string;
  kind: string;
  model: string;
  cacheRead: number;
  inputPlusWrite: number;
  cacheWrite: number;
}
export declare function usableCostRows(rows: Record<string, unknown>[]): {
  usable: UsableCostRow[];
  excluded: { notInstanceTurn: number; estimated: number; noCacheReadNumber: number; noSessionOrTime: number };
};
export declare function analyseFirstRequests(
  rows: UsableCostRow[],
  window: { sinceMs: number; untilMs: number },
  firstRequestOf?: (sessionId: string) => Promise<{ at: number | null; cacheRead: number; model: string | null } | null>,
): Promise<{
  sessions: number;
  beforeStart: number;
  afterEnd: number;
  firstTurns: number;
  noWarmPeer: number;
  skippedProviders: string[];
  skippedProviderTurns: number;
  groups: Array<FirstRequestGroup & {
    firstTurns: number;
    hit: number;
    certainMiss: number;
    certainMissWritten: number;
    transcriptRead: number;
    modelDiffers: number;
  }>;
  transcriptFirstRequests: number;
  modelDiffers: number;
}>;

export declare function parseArgs(argv: string[], env?: Record<string, string | undefined>): Options;
export declare function argumentError(opts: Options): string | null;
export declare function runMode(opts: Options): Promise<Report>;
export declare function formatReport(report: Report, opts: Pick<Options, 'sinceMs' | 'untilMs'>): string;
