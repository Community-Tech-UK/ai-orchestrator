import type { ConversationData } from '../../shared/types/history.types';
import type { InstanceProvider } from '../../shared/types/instance.types';
import type { SessionRecoveryCandidate } from '../../shared/types/session-recovery.types';
import type { LastStopSnapshot } from './last-stop-snapshot';
import type { SessionState } from './session-continuity.types';
import { isRetiredGeminiProviderId } from '../../shared/utils/retired-gemini-provider';
import { globalPauseHoldsAutomaticInput } from '../global-pause/global-pause-service';

export const RECOVERY_FALLBACK_WINDOW_MS = 7 * 24 * 60 * 60 * 1_000;
export const RECOVERY_COVERAGE_SKEW_MS = 5_000;
export const MAX_SESSION_RECOVERY_CANDIDATES = 50;

export interface ContinuityStateFileGeneration {
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
}

export interface ContinuityRecoveryMetadata {
  recoveryKey: string;
  sourceInstanceId: string;
  historyThreadId?: string;
  sessionId?: string;
  /** See `SessionState.parentId`: null = top-level, string = child, absent = unknown. */
  parentId?: string | null;
  /** See `SessionState.hideFromProjectRail`. */
  hideFromProjectRail?: boolean;
  provider: InstanceProvider;
  modelId?: string;
  displayName?: string;
  workingDirectory?: string;
  lastActivityAt: number;
  modifiedAt: number;
  messageCount: number;
  hasUserPrompt: boolean;
  keepThrowawayVisible?: boolean;
  hasAssistantOutput: boolean;
  nativeResumeAvailable: boolean;
  stateFileGeneration?: ContinuityStateFileGeneration;
}

export interface RecoveryHistoryIdentity {
  recoveryKey: string;
  provider: InstanceProvider;
  historyThreadId?: string;
  sessionId?: string;
}

export interface HistoryRecoveryCoverage {
  recoveryKey: string;
  historyEntryId: string;
  provider?: InstanceProvider;
  historyThreadId?: string;
  sessionId?: string;
  coveredThrough: number;
  messageCount: number;
}

export interface ResolvedRecoveryCandidate {
  candidate: SessionRecoveryCandidate;
  continuityState: SessionState;
  historyConversation: ConversationData | null;
}

export interface SessionRecoveryCandidateDependencies {
  getSnapshot(): LastStopSnapshot | null;
  waitForContinuityReady(): Promise<void>;
  listContinuityMetadata(
    modifiedSince: number,
    preferredInstanceIds: readonly string[],
  ): Promise<ContinuityRecoveryMetadata[]>;
  loadContinuityState(sourceInstanceId: string): Promise<SessionState | null>;
  waitForHistoryReady(): Promise<void>;
  getHistoryCoverage(
    identities: readonly RecoveryHistoryIdentity[],
  ): Promise<ReadonlyMap<string, HistoryRecoveryCoverage>>;
  loadHistoryConversation(entryId: string): Promise<ConversationData | null>;
  /** True when the user deleted this thread from History or cleared History after it. */
  isSuppressedByHistory(record: HistoryRecoverySuppressionQuery): boolean;
  getLiveRecoveryKeys(): ReadonlySet<string>;
  now(): number;
}

export interface HistoryRecoverySuppressionQuery {
  provider: InstanceProvider;
  historyThreadId?: string;
  sessionId?: string;
  lastActivityAt: number;
}

interface CandidateRecord {
  candidate: SessionRecoveryCandidate;
  sessionId?: string;
  historyEntryId?: string;
  shutdownLive: boolean;
  /** The autosave positively records a top-level session (not a legacy record). */
  topLevel: boolean;
  /** Internal session: archived to History hidden, never offered to the user. */
  hidden: boolean;
}

export function getRecoveryIdentityKeys(identity: {
  recoveryKey?: string;
  provider: InstanceProvider;
  historyThreadId?: string;
  sessionId?: string;
  sourceInstanceId?: string;
}): string[] {
  const keys = new Set<string>();
  const recoveryKey = typeof identity.recoveryKey === 'string'
    ? identity.recoveryKey.trim()
    : '';
  const historyThreadId = typeof identity.historyThreadId === 'string'
    ? identity.historyThreadId.trim()
    : '';
  const sessionId = typeof identity.sessionId === 'string'
    ? identity.sessionId.trim()
    : '';
  const sourceInstanceId = typeof identity.sourceInstanceId === 'string'
    ? identity.sourceInstanceId.trim()
    : '';
  if (recoveryKey) keys.add(recoveryKey);
  if (historyThreadId) {
    keys.add(`history:${identity.provider}:${historyThreadId}`);
  }
  if (sessionId) {
    keys.add(`session:${identity.provider}:${sessionId}`);
  }
  if (sourceInstanceId) {
    keys.add(`instance:${sourceInstanceId}`);
  }
  return Array.from(keys);
}

function compareMetadata(
  left: ContinuityRecoveryMetadata,
  right: ContinuityRecoveryMetadata,
): number {
  const byActivity = right.lastActivityAt - left.lastActivityAt;
  if (byActivity !== 0) return byActivity;
  const byKey = left.recoveryKey.localeCompare(right.recoveryKey);
  if (byKey !== 0) return byKey;
  return left.sourceInstanceId.localeCompare(right.sourceInstanceId);
}

function compareCandidateRecords(left: CandidateRecord, right: CandidateRecord): number {
  const byActivity = right.candidate.lastActivityAt - left.candidate.lastActivityAt;
  if (byActivity !== 0) return byActivity;
  const byKey = left.candidate.recoveryKey.localeCompare(right.candidate.recoveryKey);
  if (byKey !== 0) return byKey;
  return left.candidate.sourceInstanceId.localeCompare(right.candidate.sourceInstanceId);
}

export class SessionRecoveryCandidateService {
  private cachedRecords: CandidateRecord[] | null = null;
  private discoveryEpoch = 0;
  private pendingArchive: (() => Promise<void>) | null = null;
  private runningArchive: Promise<void> | null = null;

  constructor(private readonly deps: SessionRecoveryCandidateDependencies) {}

  /** Coalesce closes until the next recovery check, avoiding a disk scan per worker. */
  archiveBeforeNextList(archive: () => Promise<void>): void {
    this.pendingArchive = archive;
  }

  isAvailable(
    identity: HistoryRecoverySuppressionQuery & { sourceInstanceId: string; recoveryKey?: string },
    liveKeys = this.deps.getLiveRecoveryKeys(),
  ): boolean {
    return !getRecoveryIdentityKeys(identity).some(key => liveKeys.has(key))
      && !this.deps.isSuppressedByHistory(identity);
  }

  /** What the user is offered to recover. Internal sessions are never listed. */
  async listCandidates(): Promise<SessionRecoveryCandidate[]> {
    // A second close can invalidate discovery while the first batch is being
    // saved. Share one wait budget across all batches for this listing.
    const deadline = Date.now() + SESSION_RECOVERY_STARTUP_ARCHIVE_WAIT_MS;
    let records: CandidateRecord[];
    do {
      if (this.pendingArchive && !this.runningArchive) {
        const archive = this.pendingArchive;
        this.pendingArchive = null;
        this.runningArchive = archive().finally(() => { this.runningArchive = null; });
      }
      if (this.runningArchive) await waitForArchive(this.runningArchive, deadline - Date.now());
      records = await this.getCandidateRecords();
    } while ((this.pendingArchive || this.runningArchive) && Date.now() < deadline);
    if (!records.length) return [];
    const liveKeys = this.deps.getLiveRecoveryKeys();
    return records.filter((record) => !record.hidden
      && this.isAvailable({ ...record.candidate, sessionId: record.sessionId }, liveKeys)
      && ![record.candidate.sourceInstanceId, record.candidate.historyThreadId]
        .some((identity) => identity && globalPauseHoldsAutomaticInput(identity)))
      .map((record) => record.candidate);
  }

  /**
   * Candidates known to be top-level sessions, which is what History holds.
   * Includes internal sessions, so they reach History (hidden) instead of being lost.
   */
  async listTopLevelCandidates(): Promise<SessionRecoveryCandidate[]> {
    const records = await this.getCandidateRecords();
    return records.filter((record) => record.topLevel).map((record) => record.candidate);
  }

  async resolveCandidate(recoveryKey: string): Promise<ResolvedRecoveryCandidate> {
    const record = (await this.getCandidateRecords())
      .find((item) => item.candidate.recoveryKey === recoveryKey);
    if (!record) {
      throw new Error('Recovery candidate is unavailable');
    }

    const continuityState = await this.deps.loadContinuityState(
      record.candidate.sourceInstanceId,
    );
    if (!continuityState) {
      this.invalidate();
      throw new Error('Recovery source is unavailable');
    }

    const historyConversation = record.historyEntryId
      ? await this.deps.loadHistoryConversation(record.historyEntryId)
      : null;

    // A cached listing isn't authority to restore a worker that has since
    // been adopted, or a conversation the user has reopened or deleted.
    if (typeof continuityState.parentId === 'string' || !this.isAvailable({
      ...record.candidate,
      provider: continuityState.provider ?? record.candidate.provider,
      historyThreadId: continuityState.historyThreadId ?? record.candidate.historyThreadId,
      sessionId: continuityState.sessionId ?? record.sessionId,
    })) {
      this.cachedRecords = this.cachedRecords?.filter(item => item !== record) ?? null;
      throw new Error('Recovery candidate is unavailable');
    }

    return { candidate: record.candidate, continuityState, historyConversation };
  }

  invalidate(): void {
    this.discoveryEpoch++;
    this.cachedRecords = null;
  }

  private async getCandidateRecords(): Promise<CandidateRecord[]> {
    if (this.cachedRecords) return this.cachedRecords;
    const discoveryEpoch = this.discoveryEpoch;
    await this.deps.waitForContinuityReady();
    if (this.cachedRecords) return this.cachedRecords;
    if (discoveryEpoch !== this.discoveryEpoch) return this.getCandidateRecords();

    const snapshot = this.deps.getSnapshot();
    const snapshotWrittenAt = snapshot?.writtenAt ?? 0;
    const metadata = await this.deps.listContinuityMetadata(
      this.deps.now() - RECOVERY_FALLBACK_WINDOW_MS,
      snapshot?.sessions.map((session) => session.instanceId) ?? [],
    );
    const byKey = new Map<string, ContinuityRecoveryMetadata>();
    for (const record of metadata.sort(compareMetadata)) {
      if (!byKey.has(record.recoveryKey)) byKey.set(record.recoveryKey, record);
    }

    const shutdownLiveKeys = new Set<string>();
    for (const session of snapshot?.sessions ?? []) {
      if (session.isLive) shutdownLiveKeys.add(session.recoveryKey);
      const fromSnapshot: ContinuityRecoveryMetadata = {
        recoveryKey: session.recoveryKey,
        sourceInstanceId: session.instanceId,
        historyThreadId: session.historyThreadId,
        sessionId: session.sessionId,
        provider: (session.provider ?? 'claude') as InstanceProvider,
        modelId: session.modelId,
        displayName: session.displayName,
        workingDirectory: session.workingDirectory,
        lastActivityAt: session.lastActivityAt,
        modifiedAt: snapshotWrittenAt,
        messageCount: session.messageCount,
        hasUserPrompt: session.messageCount > 0 && !session.hasAssistantOutput,
        hasAssistantOutput: session.hasAssistantOutput,
        nativeResumeAvailable: Boolean(session.sessionId || session.resumeCursor),
      };
      const existing = byKey.get(session.recoveryKey);
      if (!existing || compareMetadata(fromSnapshot, existing) < 0) {
        // The snapshot carries neither parent identity nor the internal-session
        // flag; keep what the autosave knew.
        byKey.set(session.recoveryKey, {
          ...fromSnapshot,
          ...(existing?.parentId !== undefined ? { parentId: existing.parentId } : {}),
          ...(existing?.hideFromProjectRail === true ? { hideFromProjectRail: true } : {}),
        });
      }
    }

    const liveKeys = this.deps.getLiveRecoveryKeys();
    const eligible = Array.from(byKey.values()).filter((record) =>
      !isRetiredGeminiProviderId(record.provider)
      // Children are never archived to History by design, so their absence
      // from it is not a loss.
      && typeof record.parentId !== 'string'
      && record.messageCount > 0
      && (record.hasUserPrompt || record.hasAssistantOutput || record.keepThrowawayVisible)
      && this.isAvailable(record, liveKeys))
      .sort(compareMetadata);
    const visible = eligible.filter((record) => record.hideFromProjectRail !== true);
    const coverageRecords = [
      ...visible.filter((record) => shutdownLiveKeys.has(record.recoveryKey)),
      ...visible.filter((record) => !shutdownLiveKeys.has(record.recoveryKey))
        .slice(0, MAX_SESSION_RECOVERY_CANDIDATES),
      // Bounded on their own, so a burst of internal sessions can never crowd
      // the user's own sessions out of the list.
      ...eligible.filter((record) => record.hideFromProjectRail === true)
        .slice(0, MAX_SESSION_RECOVERY_CANDIDATES),
    ];
    const identities = coverageRecords.map((record) => ({
      recoveryKey: record.recoveryKey,
      provider: record.provider,
      historyThreadId: record.historyThreadId,
      sessionId: record.sessionId,
    }));
    await this.deps.waitForHistoryReady();
    const coverage = await this.deps.getHistoryCoverage(identities);

    const candidates: CandidateRecord[] = [];
    for (const record of coverageRecords) {
      const history = coverage.get(record.recoveryKey);
      const isNewer = history
        ? record.lastActivityAt > history.coveredThrough + RECOVERY_COVERAGE_SKEW_MS
        : false;
      if (history && !isNewer) continue;

      const reason = history
        ? 'newer-than-history' as const
        : record.hasAssistantOutput
          ? 'unarchived' as const
          : 'draft-only' as const;
      const recoveredMessageCount = history
        ? Math.max(1, record.messageCount - history.messageCount)
        : record.messageCount;
      candidates.push({
        candidate: {
          recoveryKey: record.recoveryKey,
          sourceInstanceId: record.sourceInstanceId,
          historyThreadId: record.historyThreadId,
          provider: record.provider,
          modelId: record.modelId,
          displayName: record.displayName,
          workingDirectory: record.workingDirectory,
          lastActivityAt: record.lastActivityAt,
          historyCoveredThrough: history?.coveredThrough,
          recoveredMessageCount,
          reason,
          nativeResumeAvailable: record.nativeResumeAvailable,
        },
        sessionId: record.sessionId,
        historyEntryId: history?.historyEntryId,
        shutdownLive: shutdownLiveKeys.has(record.recoveryKey),
        topLevel: record.parentId === null,
        hidden: record.hideFromProjectRail === true,
      });
    }

    candidates.sort(compareCandidateRecords);
    const shutdownLive = candidates.filter((record) => record.shutdownLive && !record.hidden);
    const ordinary = candidates.filter((record) => !record.shutdownLive && !record.hidden);
    const hidden = candidates.filter((record) => record.hidden);
    if (discoveryEpoch !== this.discoveryEpoch) return this.getCandidateRecords();
    this.cachedRecords = [
      ...shutdownLive,
      ...ordinary.slice(0, MAX_SESSION_RECOVERY_CANDIDATES),
      ...hidden,
    ].sort(compareCandidateRecords);
    return this.cachedRecords;
  }
}

let candidateServiceInstance: SessionRecoveryCandidateService | null = null;

export function initializeSessionRecoveryCandidateService(
  deps: SessionRecoveryCandidateDependencies,
): SessionRecoveryCandidateService {
  candidateServiceInstance = new SessionRecoveryCandidateService(deps);
  return candidateServiceInstance;
}

export function getSessionRecoveryCandidateServiceIfInitialized(): SessionRecoveryCandidateService | null {
  return candidateServiceInstance;
}

let startupArchive: Promise<void> = Promise.resolve();

/**
 * Register the startup pass that copies autosaves into History. Listing waits
 * for it so the renderer never shows candidates that are about to be saved.
 */
export function setSessionRecoveryStartupArchive(task: Promise<unknown>): void {
  startupArchive = task.then(() => undefined, () => undefined);
}

/**
 * Bounded so a stuck archive degrades to the old behaviour (the banner lists
 * candidates) instead of hanging the recovery list forever.
 */
export const SESSION_RECOVERY_STARTUP_ARCHIVE_WAIT_MS = 30_000;

export function waitForSessionRecoveryStartupArchive(
  timeoutMs = SESSION_RECOVERY_STARTUP_ARCHIVE_WAIT_MS,
): Promise<void> {
  return waitForArchive(startupArchive, timeoutMs);
}

function waitForArchive(archive: Promise<void>, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    const finish = (): void => {
      clearTimeout(timer);
      resolve();
    };
    void archive.then(finish, finish);
  });
}

export function _resetSessionRecoveryCandidateServiceForTesting(): void {
  candidateServiceInstance = null;
  startupArchive = Promise.resolve();
}

interface InstanceLifecycleEvents {
  on(event: 'instance:created' | 'instance:removed', listener: () => void): unknown;
  removeListener(event: 'instance:created' | 'instance:removed', listener: () => void): unknown;
}

export function wireSessionRecoveryCandidateInvalidation(
  service: SessionRecoveryCandidateService,
  lifecycle: InstanceLifecycleEvents,
): () => void {
  const invalidate = (): void => service.invalidate();
  lifecycle.on('instance:created', invalidate);
  lifecycle.on('instance:removed', invalidate);
  return () => {
    lifecycle.removeListener('instance:created', invalidate);
    lifecycle.removeListener('instance:removed', invalidate);
  };
}
