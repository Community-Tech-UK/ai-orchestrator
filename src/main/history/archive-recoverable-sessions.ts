import { attachSessionOwnership, restoredOwnership } from '../instance/session-ownership';
import { createInstance } from '../../shared/types/instance.types';
import type { Instance, OutputMessage } from '../../shared/types/instance.types';
import { buildVerifiedRecoveryBuffer } from '../instance/lifecycle/continuity-revival';
import { normalizeRecoveryNodePlacement } from '../session/session-recovery-node-placement';
import { normalizeRecoveryExecutionLocation } from '../session/session-recovery-execution-location';
import { automationMetadataFromProvenance } from '../session/continuity-automation-provenance';
import { SET_ASIDE_FOLDER_METADATA } from '../../shared/utils/plan-queue-set-aside-agent';
import { linearRunSessionMark } from '../../shared/utils/linear-run-session';
import { mailTriageMark } from '../mail-watch/mail-triage-tools';
import { MOBILE_PROFILE_METADATA_KEY } from '../../shared/utils/mobile-profile-stamp';
import type { ArchiveInstanceOptions, ArchiveInstanceOutcome } from './should-archive-instance';
import type {
  ResolvedRecoveryCandidate,
  SessionRecoveryCandidateService,
} from '../session/session-recovery-candidate-service';

export interface ArchiveRecoverableSessionsDeps {
  candidates: Pick<SessionRecoveryCandidateService, 'listTopLevelCandidates' | 'resolveCandidate'>;
  canArchive: (instance: Instance) => boolean;
  archiveInstance: (instance: Instance, options: ArchiveInstanceOptions) => Promise<ArchiveInstanceOutcome>;
  recordToolOutcome: (instanceId: string, message: OutputMessage) => void;
  clearToolOutcomes: (instanceId: string) => void;
}

export interface ArchiveRecoverableSessionsResult {
  archived: number;
  /** History already holds this runtime, covers it, or the user deleted it. */
  declined: number;
  skipped: number;
  failed: Array<{ instanceId: string; error: string }>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface PreparedArchive {
  instance: Instance;
  toolOutcomes: OutputMessage[];
  /** The transcript already holds the verified History copy it would replace. */
  mergesHistory: boolean;
}

/**
 * Build the History archive input for an autosave that never reached History.
 * Returns null when there is nothing History could own: no app thread id, or no
 * messages once History and the autosave are reconciled.
 */
export function buildArchiveInstanceFromRecovery(
  resolved: ResolvedRecoveryCandidate,
): PreparedArchive | null {
  const state = resolved.continuityState;
  // A worker may have been adopted since the metadata was read.
  if (state.parentId !== null) return null;
  const historyThreadId = state.historyThreadId?.trim() || resolved.candidate.historyThreadId?.trim();
  if (!historyThreadId) return null;

  const { initialOutputBuffer, toolOutcomes } = buildVerifiedRecoveryBuffer(resolved);
  if (initialOutputBuffer.length === 0) return null;

  const sessionId = state.sessionId?.trim() || undefined;
  const modelId = state.modelId?.trim() || undefined;
  const executionLocation = normalizeRecoveryExecutionLocation(state.executionLocation);
  // History derives its hidden, automation, Sort out and phone-app member flags from metadata.
  const metadata = {
    ...(state.mobileProfileId ? { [MOBILE_PROFILE_METADATA_KEY]: state.mobileProfileId } : {}),
    ...(state.hideFromProjectRail === true ? { hideFromProjectRail: true } : {}),
    ...automationMetadataFromProvenance(state.automation),
    ...(state.planQueueSetAsideFolder ? { [SET_ASIDE_FOLDER_METADATA]: state.planQueueSetAsideFolder } : {}),
    ...linearRunSessionMark(state.linearRunSession === true),
    ...mailTriageMark(state.mailTriage === true),
  };
  const instance = createInstance({
    displayName: state.displayName,
    isRenamed: state.isRenamed,
    workingDirectory: state.workingDirectory,
    additionalDirectories: state.additionalDirectories,
    provider: state.provider ?? resolved.candidate.provider,
    modelOverride: modelId,
    agentId: state.agentId,
    historyThreadId,
    sessionId,
    copilotAccountProfileId: state.copilotAccountProfileId,
    watcherMuted: state.watcherMuted,
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
  });
  // Keep the original runtime id: History records it as the source, and the
  // archive folds in any output that runtime spilled to disk before it died.
  instance.id = state.instanceId;
  attachSessionOwnership(instance, restoredOwnership(state.sessionOwnership));
  instance.executionLocation = executionLocation ?? { type: 'local' };
  instance.nodePlacement = normalizeRecoveryNodePlacement(state.nodePlacement);
  instance.status = state.throwawayAttentionStatus ?? 'idle';
  instance.outputBuffer = initialOutputBuffer;
  instance.createdAt = initialOutputBuffer.reduce(
    (earliest, message) => Math.min(earliest, message.timestamp),
    resolved.candidate.lastActivityAt,
  );
  instance.lastActivity = resolved.candidate.lastActivityAt;
  instance.currentModel = modelId;
  instance.copilotRoutingSource = state.copilotRoutingSource;
  instance.accountProfileId = state.accountProfileId;
  instance.accountRoutingSource = state.accountRoutingSource;
  return { instance, toolOutcomes, mergesHistory: resolved.historyConversation !== null };
}

/**
 * Copy autosaved top-level sessions that are missing from History into it,
 * without starting any provider process. Candidates whose parent is unknown
 * (records written before parent identity was persisted) are left for the user
 * to recover by hand: they may be sub-agents, which History never holds.
 *
 * Every candidate is resolved before anything is archived, because each archive
 * invalidates the candidate cache and a resolve after that would rediscover
 * from disk.
 */
export async function archiveRecoverableSessionsToHistory(
  deps: ArchiveRecoverableSessionsDeps,
): Promise<ArchiveRecoverableSessionsResult> {
  const result: ArchiveRecoverableSessionsResult = { archived: 0, declined: 0, skipped: 0, failed: [] };
  const prepared: PreparedArchive[] = [];
  for (const candidate of await deps.candidates.listTopLevelCandidates()) {
    try {
      const archive = buildArchiveInstanceFromRecovery(
        await deps.candidates.resolveCandidate(candidate.recoveryKey),
      );
      if (archive) prepared.push(archive);
      else result.skipped++;
    } catch (error) {
      result.failed.push({ instanceId: candidate.sourceInstanceId, error: errorMessage(error) });
    }
  }

  for (const { instance, toolOutcomes, mergesHistory } of prepared) {
    // Resolving the batch can take time. Check ownership again before
    // touching either the live tool outcomes or History.
    if (!deps.canArchive(instance)) {
      result.skipped++;
      continue;
    }
    try {
      for (const outcome of toolOutcomes) deps.recordToolOutcome(instance.id, outcome);
      // History skips a runtime it already archived. Newer work from that same
      // runtime is only re-archived when the transcript was built on the
      // verified History copy as read at resolve time, so it adds to that copy.
      const outcome = await deps.archiveInstance(instance, { fromAutosave: true, allowSameInstanceRearchive: mergesHistory });
      if (outcome === 'archived') result.archived++;
      else result.declined++;
    } catch (error) {
      result.failed.push({ instanceId: instance.id, error: errorMessage(error) });
    } finally {
      // archiveInstance clears these itself, except when it skips the write.
      deps.clearToolOutcomes(instance.id);
    }
  }
  return result;
}
