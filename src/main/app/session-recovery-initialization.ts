import { app } from 'electron';
import type { InstanceManager } from '../instance/instance-manager';
import { getHistoryManager } from '../history/history-manager';
import { archiveRecoverableSessionsToHistory } from '../history/archive-recoverable-sessions';
import {
  historyThreadIdFromLastStopSession,
  ingestMissingLastStopSessionsIntoHistory,
  providerFromLastStopSession,
} from '../history/ingest-missing-last-stop-history';
import { clearToolOutcomes, recordToolOutcome } from '../learning/tool-outcome-store';
import { getOutputStorageManager } from '../memory/output-storage';
import { getLogger } from '../logging/logger';
import { initLastStopSnapshot } from '../session/last-stop-snapshot';
import {
  initializeSessionRecoveryCandidateService,
  setSessionRecoveryStartupArchive,
  wireSessionRecoveryCandidateInvalidation,
  type SessionRecoveryCandidateService,
} from '../session/session-recovery-candidate-service';
import type { SessionContinuityManager } from '../session/session-continuity';
import { getChatServiceIfInitialized } from '../chats/chat-service';

const logger = getLogger('SessionRecoveryInitialization');

export async function initializeSessionRecoveryRuntime(
  continuity: SessionContinuityManager,
  instanceManager: InstanceManager,
): Promise<void> {
  const lastStop = initLastStopSnapshot(`${app.getPath('userData')}/session-continuity`);
  // Ownership survives clearing stale runtime links on startup. It also covers
  // sidechats created before their runtime metadata carried the hidden flag.
  const sideChatThreads = new Set(getChatServiceIfInitialized()?.listChats({ includeArchived: true })
    .filter(chat => chat.sideChatParentKey).map(chat => chat.ledgerThreadId));
  const sessions = (lastStop.getSnapshot()?.sessions ?? [])
    .filter(session => !session.historyThreadId || !sideChatThreads.has(session.historyThreadId));
  const recoveryCandidates = initializeSessionRecoveryCandidateService({
    getSnapshot: () => {
      const snapshot = lastStop.getSnapshot();
      return snapshot ? { ...snapshot, sessions: snapshot.sessions
        .filter(session => !session.historyThreadId || !sideChatThreads.has(session.historyThreadId)) } : null;
    },
    waitForContinuityReady: () => continuity.waitForRecoveryDiscoveryReady(),
    listContinuityMetadata: async (modifiedSince, preferredInstanceIds) =>
      (await continuity.listContinuityRecoveryMetadata(modifiedSince, preferredInstanceIds))
        .filter(record => !record.historyThreadId || !sideChatThreads.has(record.historyThreadId)),
    loadContinuityState: (sourceInstanceId) => continuity.loadRecoveryState(sourceInstanceId),
    waitForHistoryReady: () => getHistoryManager().startupTasks,
    getHistoryCoverage: (identities) => getHistoryManager().getRecoveryCoverage(identities),
    loadHistoryConversation: (entryId) => getHistoryManager().loadConversation(entryId),
    isSuppressedByHistory: (record) => getHistoryManager().isRecoverySuppressed(record),
    getLiveRecoveryKeys: () => instanceManager.getLiveRecoveryKeys(),
    now: () => Date.now(),
  });
  wireSessionRecoveryCandidateInvalidation(recoveryCandidates, instanceManager);
  const lastStopIngest = ingestMissingLastStopHistory(sessions, continuity);
  // Registered before the first await so no renderer listing can start ahead of it.
  const startupArchive = lastStopIngest.then(() => archiveAutosavesToHistory(recoveryCandidates, instanceManager, 'startup'));
  setSessionRecoveryStartupArchive(startupArchive);
  // A later dashboard visit can discover a session that closed after startup.
  // Give it the same automatic recovery before asking for manual review.
  instanceManager.on('instance:removed', () => {
    recoveryCandidates.archiveBeforeNextList(async () => {
      await startupArchive;
      await continuity.waitForFinalSaves();
      // A listing during shutdown may have cached the pre-save metadata.
      recoveryCandidates.invalidate();
      await archiveAutosavesToHistory(recoveryCandidates, instanceManager, 'refresh');
    });
  });
  await lastStopIngest;
  void startupArchive
    .then(() => recoveryCandidates.listCandidates())
    .catch((error) => {
      logger.warn('Session recovery candidate discovery failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
}

/**
 * Autosaves of top-level sessions that never reached History are copied into
 * it, so nothing is lost and no provider process is started. Only what this
 * cannot safely handle is left in the recovery banner.
 */
async function archiveAutosavesToHistory(
  recoveryCandidates: SessionRecoveryCandidateService,
  instanceManager: InstanceManager,
  trigger: 'startup' | 'refresh',
): Promise<void> {
  try {
    const result = await archiveRecoverableSessionsToHistory({
      candidates: recoveryCandidates,
      canArchive: (instance) => !instanceManager.getInstance(instance.id) && recoveryCandidates.isAvailable({
        provider: instance.provider, historyThreadId: instance.historyThreadId,
        sessionId: instance.sessionId, sourceInstanceId: instance.id, lastActivityAt: instance.lastActivity,
      }),
      archiveInstance: (instance, options) => getHistoryManager().archiveInstance(instance, 'completed', options),
      recordToolOutcome,
      clearToolOutcomes,
    });
    if (result.archived > 0 || result.declined > 0 || result.failed.length > 0) {
      logger.info(trigger === 'startup' ? 'Startup autosave archive finished' : 'Autosave archive finished on refresh', {
        archived: result.archived,
        declined: result.declined,
        skipped: result.skipped,
        failed: result.failed.length,
      });
    }
    for (const failure of result.failed) {
      logger.warn('Autosaved session could not be archived to history', failure);
    }
  } catch (error) {
    logger.warn('Autosave history archive failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function ingestMissingLastStopHistory(
  sessions: Parameters<typeof ingestMissingLastStopSessionsIntoHistory>[0]['sessions'],
  continuity: Pick<SessionContinuityManager, 'loadRecoveryState'>,
): Promise<void> {
  try {
    await getHistoryManager().startupTasks;
    const historyThreads = new Set(
      getHistoryManager().getEntries()
        .map((entry) => entry.historyThreadId?.trim())
        .filter((threadId): threadId is string => Boolean(threadId)),
    );
    const result = await ingestMissingLastStopSessionsIntoHistory({
      sessions,
      hasHistoryThread: (threadId) => historyThreads.has(threadId),
      shouldIngest: async (session) => {
        if (getHistoryManager().isRecoverySuppressed({
          provider: providerFromLastStopSession(session),
          historyThreadId: historyThreadIdFromLastStopSession(session) ?? undefined,
          sessionId: session.sessionId,
          lastActivityAt: session.lastActivityAt,
        })) return false;
        // Children (sub-agents, Plan Queue workers) are never archived on close
        // either. An unreadable state only means the parent is unknown.
        const state = await continuity.loadRecoveryState(session.instanceId).catch(() => null);
        if (typeof state?.parentId === 'string') return false;
        // This path files a bare entry. The autosave archive that runs next keeps internal sessions hidden, and
        // automation runs, phone-app members' sessions and sessions an email started labelled. Without its label, a
        // session an email started would open again without its reading limit.
        if (state?.hideFromProjectRail === true || state?.automation || state?.mobileProfileId || state?.mailTriage) return false;
        const messages = await getOutputStorageManager().loadMessages(session.instanceId);
        return messages.some((message) => message.type === 'user' || message.type === 'assistant');
      },
      archiveInstance: (instance) => getHistoryManager().archiveInstance(instance, 'completed'),
    });
    if (result.ingested.length > 0 || result.failed.length > 0) {
      logger.info('Ingested unarchived last-stop sessions into history', {
        ingested: result.ingested.length,
        skipped: result.skipped.length,
        failed: result.failed.length,
      });
    }
  } catch (error) {
    logger.warn('Last-stop history ingest failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
