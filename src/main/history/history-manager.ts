/**
 * History Manager - Manages conversation history persistence
 *
 * Archives terminated instances to disk for later restoration.
 * Uses a JSON index file and gzipped JSON for conversation data.
 *
 * KEY DESIGN DECISIONS:
 * - archiveInstance() serializes by stable logical identity so concurrent runtime generations
 *   cannot overwrite a richer archive for the same history thread.
 * - saveIndex() uses a proper serializing queue (not just a single-promise mutex)
 *   to handle 3+ concurrent callers safely.
 * - On startup, orphaned .gz files (saved but not indexed) are recovered into the index.
 */

import { INTERRUPT_RESTARTED_NOTICE } from '../../shared/copy/interrupt-copy';
import { app } from 'electron';
import { clearToolOutcomes } from '../learning/tool-outcome-store';
import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';
import { promisify } from 'util';
import { getLogger } from '../logging/logger';
import type { Instance, OutputMessage } from '../../shared/types/instance.types';
import { inferConversationHistoryProvider, type ConversationHistoryEntry, type ConversationData,
  type HistoryIndex, type HistoryLoadOptions, type ConversationEndStatus,
  type HistorySearchSource } from '../../shared/types/history.types';
import { getTranscriptSnippetService } from './transcript-snippet-service';
import {
  findClaudeJsonlFiles,
  getDefaultClaudeProjectsDir,
  parseClaudeJsonlTranscriptDetailed,
  type ImportedTranscript,
} from './native-claude-importer';
import { createNativeClaudeArchiveRepairPlan } from './native-claude-archive-repair';
import { recoverFalseMissingOpeningPromptRepair } from './native-claude-false-repair-recovery';
import { projectMemoryKeysEqual } from '../memory/project-memory-key';
import { memberProfileIdOf } from '../../shared/utils/mobile-profile-stamp';
import { setAsideFolderOf } from '../../shared/utils/plan-queue-set-aside-agent';
import { isLinearRunSession } from '../../shared/utils/linear-run-session';
import { isMailTriageSession, mailTriageMark } from '../mail-watch/mail-triage-tools';
import { archivedAtOnClose, archiveHistoryEntry, unarchiveHistoryEntry } from './history-archive-state';
import { ownershipForRestart } from '../instance/session-ownership';
import { getCompleteInstanceMessages } from './complete-instance-messages';
import { isSessionNotFoundText } from '../cli/adapters/resume-error-classifier';
import { getSessionRecoveryCandidateServiceIfInitialized, type HistoryRecoverySuppressionQuery,
  type RecoveryHistoryIdentity } from '../session/session-recovery-candidate-service';
import { resolveHistoryRecoveryCoverage } from './history-recovery-coverage';
import { normalizeRecoveryNodePlacement } from '../session/session-recovery-node-placement';
import { repairArchivedMessageIdentity } from './archived-message-repair';
import { memoizeConversationLoads, mergePreviouslyArchivedMessages } from './archive-message-merge';
import { createArchiveInstanceSummary, getArchiveHistoryIdentity, redactArchiveIdentifier, shouldArchiveInstance,
  type ArchiveHistoryCoverage, type ArchiveInstanceOptions, type ArchiveInstanceOutcome } from './should-archive-instance';
import { getArchiveSerializationKey, KeyedSerialTaskQueue } from './history-archive-serialization';
import { isSameHistoryEntryForIdentityBackfill } from './history-identity-backfill';
import { isRecoverySuppressedByHistory, tombstoneDeletedHistoryEntry } from './history-recovery-suppression';
import { isProjectRailHiddenSession } from '../../shared/utils/project-rail-hidden-session';
import { isThrowawayChat } from '../../shared/utils/throwaway-chat';
import { getInitializedChatService } from '../chats/chat-service-instance';

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const logger = getLogger('HistoryManager');

const HISTORY_INDEX_VERSION = 1;
const MAX_PREVIEW_LENGTH = 150;
const MAX_HISTORY_ENTRIES = 2000; // Keep last 2000 conversations (raised from 1000 to fit native Claude transcript imports)
/** How long to leave an entry alone after its AI title generation came back empty. */
const AI_TITLE_FAILURE_COOLDOWN_MS = 60 * 60_000;
const MAX_TRACKED_AI_TITLE_FAILURES = 500;
const RESTORE_FALLBACK_NOTICE_MESSAGE = /^Previous .+ CLI session could not be restored natively\./;
const HISTORY_BACKED_SOURCES = new Set<HistorySearchSource>([
  'history-transcript',
  'archived_session',
]);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function includesHistoryBackedSource(source: HistorySearchSource | HistorySearchSource[]): boolean {
  const sources = Array.isArray(source) ? source : [source];
  return sources.some(item => HISTORY_BACKED_SOURCES.has(item));
}

function bestSnippetScore(entry: ConversationHistoryEntry, query: string): number {
  let best = 0;
  for (const snippet of entry.snippets ?? []) {
    if (snippet.excerpt.toLowerCase().includes(query)) {
      best = Math.max(best, snippet.score);
    }
  }
  return best;
}

export class HistoryManager {
  private storageDir: string;
  private indexPath: string;
  private index: HistoryIndex;

  // Serializing queue for index saves — properly handles 3+ concurrent callers
  private saveQueue: Promise<void> = Promise.resolve();
  private archiveQueue = new KeyedSerialTaskQueue();

  /**
   * Serialize each entry's archive, updates, identity repairs and startup
   * backfill so a stale read cannot overwrite newer messages. Orphan recovery
   * handles unindexed files separately. Native import repairs remain outside
   * this queue. Waiting for the full import would risk the 8s quit deadline.
   */
  private conversationWrites = new KeyedSerialTaskQueue();

  // Entries currently having an AI title generated, to dedupe concurrent backfills
  private aiTitleInFlight = new Set<string>();

  /**
   * Entries whose AI title generation returned nothing, with the time it failed.
   *
   * Without this, `backfillMissingAiTitles` re-attempts the same entries on
   * every history-list refresh forever. When the local model is unreachable that
   * is a hot loop against a dead route: 280 abandoned attempts in a single hour
   * on 2026-09-07, each one costing a routing decision and a ledger row. Entries
   * are retried once the cooldown lapses, so a model coming back online still
   * gets picked up.
   */
  private aiTitleFailures = new Map<string, number>();

  private historyThreadIdBackfillPending = false;

  /** Resolves once startup recovery + native transcript import have run. */
  readonly startupTasks: Promise<void>;

  constructor() {
    this.storageDir = path.join(app.getPath('userData'), 'conversation-history');
    this.indexPath = path.join(this.storageDir, 'index.json');
    this.index = this.loadIndex();

    // Recover orphaned .gz files, then import any native Claude transcripts
    // that aren't already in the index. Run sequentially to avoid index races.
    // Auto-import is skipped under Vitest so unrelated test fixtures don't
    // race with the user's real `~/.claude/projects/` on disk; tests that
    // exercise the importer call it explicitly via `importNativeClaudeTranscripts`.
    const skipAutoImport = process.env['VITEST'] === 'true';
    this.startupTasks = this.persistBackfilledHistoryThreadIds()
      .then(() => this.recoverOrphans())
      .then(() => (skipAutoImport ? undefined : this.importNativeClaudeTranscripts()))
      .catch((err) => {
        logger.error('History startup tasks failed', err instanceof Error ? err : undefined);
      });
  }

  /**
   * Archive an instance to history when it terminates.
   *
   * Serializes by logical thread so coverage is re-evaluated after any archive
   * from a sibling runtime generation has committed.
   */
  async archiveInstance(instance: Instance, status: ConversationEndStatus = 'completed',
    options: ArchiveInstanceOptions = {}): Promise<ArchiveInstanceOutcome> {
    return this.archiveQueue.run(getArchiveSerializationKey(instance), async () => {
      // Re-check only after acquiring the logical-thread turn: a concurrent
      // generation may have committed while this call was queued.
      if (!options.allowSameInstanceRearchive && this.index.entries.some(e => e.originalInstanceId === instance.id)) {
        logger.info('Skipping archive - already archived', {
          instanceId: redactArchiveIdentifier(instance.id),
        });
        return 'already-archived';
      }

      const messages = await this.getCompleteArchiveMessages(instance);
      clearToolOutcomes(instance.id); // LT-196: folded in above; done with them.
      const threadKey = this.getInstanceThreadKey(instance);
      const previousEntries = this.index.entries.filter(
        (existingEntry) => this.getEntryThreadKey(existingEntry) === threadKey
      );

      // One read of each previous archive serves both coverage and the merge.
      const loadPrevious = memoizeConversationLoads((entryId) => this.loadPersistedConversationForCoverage(entryId));
      const summary = createArchiveInstanceSummary({ ...instance, outputBuffer: messages });
      const identity = getArchiveHistoryIdentity(summary);
      const coverage: ArchiveHistoryCoverage | undefined = identity
        ? (await resolveHistoryRecoveryCoverage(previousEntries, [identity], loadPrevious)).get(identity.recoveryKey)
        : undefined;

      const decision = shouldArchiveInstance(summary, coverage);
      if (!decision.shouldArchive) {
        logger.info('Skipping archive - already covered by history', decision.logData);
        return 'covered';
      }

      const entryId = previousEntries[0]?.id ?? crypto.randomUUID();
      const createdAt = previousEntries.reduce(
        (earliest, existingEntry) => Math.min(earliest, existingEntry.createdAt),
        instance.createdAt
      );

      // A crash revival's trimmed transcript must not replace the fuller archive.
      const archived = await mergePreviouslyArchivedMessages(instance, messages, previousEntries, loadPrevious);
      const userMessages = archived.filter(m => m.type === 'user');
      const firstUserMessage = userMessages[0]?.content || '';
      const lastUserMessage = userMessages[userMessages.length - 1]?.content || firstUserMessage;

      // When a restore-fallback instance runs locally because the remote node was
      // unavailable, preserve the original remote entry's placement metadata so
      // future restores still target the correct worker node and working directory.
      const previousRemoteEntry = previousEntries.find(
        (e) => e.executionLocation?.type === 'remote'
      );
      const isLocalFallbackOverRemote =
        previousRemoteEntry && instance.executionLocation?.type !== 'remote';
      const executionLocation = isLocalFallbackOverRemote
        ? previousRemoteEntry.executionLocation
        : instance.executionLocation;
      const workingDirectory = isLocalFallbackOverRemote
        ? previousRemoteEntry.workingDirectory
        : instance.workingDirectory;

      if (isLocalFallbackOverRemote) {
        logger.info('Preserving remote placement metadata from previous entry', {
          instanceId: instance.id,
          preservedNodeId: previousRemoteEntry.executionLocation?.type === 'remote'
            ? previousRemoteEntry.executionLocation.nodeId : undefined,
          preservedWorkingDir: previousRemoteEntry.workingDirectory,
        });
      }

      // Create history entry
      const unresolvedNativeResumeFailedAt = this.inferUnresolvedNativeResumeFailure(messages);
      const nativeResumeFailedAt = unresolvedNativeResumeFailedAt ?? undefined;
      const sessionId = this.resolveArchivedSessionId(
        instance,
        messages,
        previousEntries,
        unresolvedNativeResumeFailedAt
      );
      const snippets = getTranscriptSnippetService().extractAtArchiveTime({ messages: archived });
      const archivedAt = archivedAtOnClose(workingDirectory, this.storageDir, instance);
      const entry: ConversationHistoryEntry = {
        id: entryId,
        displayName: instance.displayName,
        isRenamed: instance.isRenamed,
        // Keep the cheap-AI title so closed threads stay AI-named in the rail.
        // Fall back to a prior entry's title when re-archiving a restored thread
        // whose live instance never re-ran auto-titling.
        aiTitle: instance.aiTitle ?? previousEntries.find((e) => e.aiTitle)?.aiTitle,
        createdAt,
        endedAt: archivedAt ?? Date.now(),
        archivedAt,
        // A later manual archive must not hide a check that needed attention at close.
        throwawayChat: archivedAt !== undefined && isThrowawayChat(instance.metadata),
        historyThreadId: instance.historyThreadId,
        workingDirectory,
        additionalDirectories: (isLocalFallbackOverRemote ? previousRemoteEntry.additionalDirectories : instance.additionalDirectories)?.slice(),
        nodePlacement: normalizeRecoveryNodePlacement(isLocalFallbackOverRemote ? previousRemoteEntry.nodePlacement : instance.nodePlacement),
        messageCount: archived.length,
        firstUserMessage: this.truncatePreview(firstUserMessage),
        lastUserMessage: this.truncatePreview(lastUserMessage),
        status,
        originalInstanceId: instance.id,
        sessionOwnership: options.fromAutosave && !instance.sessionOriginId ? undefined : ownershipForRestart(instance),
        parentId: instance.parentId,
        sessionId,
        nativeResumeFailedAt,
        provider: instance.provider,
        currentModel: instance.currentModel,
        runtimeSummary: instance.runtimeSummary ?? previousEntries.find((e) => e.runtimeSummary)?.runtimeSummary,
        // WS9: keep the per-instance browser tool surface across archive → restore (carried across re-archival like runtimeSummary).
        browserToolsMode: instance.browserToolsMode ?? previousEntries.find((e) => e.browserToolsMode)?.browserToolsMode,
        hardened: instance.hardened ?? previousEntries.find((e) => e.hardened)?.hardened,
        // Copilot account provenance. Carried across re-archival like
        // runtimeSummary so a restored-then-re-archived thread keeps the
        // account it was created under — restoring it under a different
        // GitHub identity would be a cross-account leak, not a convenience.
        copilotAccountProfileId:
          instance.copilotAccountProfileId
          ?? previousEntries.find((e) => e.copilotAccountProfileId)?.copilotAccountProfileId,
        copilotRoutingSource:
          instance.copilotRoutingSource
          ?? previousEntries.find((e) => e.copilotRoutingSource)?.copilotRoutingSource,
        // Account-pool profile: the latest the conversation ran on.
        accountProfileId: instance.accountProfileId ?? previousEntries.find((e) => e.accountProfileId)?.accountProfileId,
        accountRoutingSource: instance.accountRoutingSource ?? previousEntries.find((e) => e.accountRoutingSource)?.accountRoutingSource,
        executionLocation,
        mobileProfileId: memberProfileIdOf(instance.metadata) ?? previousEntries.find((e) => e.mobileProfileId)?.mobileProfileId,
        planQueueSetAsideFolder: setAsideFolderOf(instance.metadata) ?? previousEntries.find((e) => e.planQueueSetAsideFolder)?.planQueueSetAsideFolder,
        ...(isLinearRunSession(instance.metadata) || previousEntries.some((e) => e.linearRunSession) ? { linearRunSession: true } : {}),
        ...mailTriageMark(isMailTriageSession(instance.metadata) || previousEntries.some((e) => e.mailTriage)),
        // The live instance is the truth, not a previous entry: a restored session the user switched back on must archive as on.
        ...(instance.watcherMuted ? { watcherMuted: true } : {}),
        snippets,
        // Net line-change summary for the completed session, shown as the
        // +add/-del badge on the history rail. Falls back to a previous entry's
        // summary when re-archiving a restored thread whose live instance no
        // longer carries diff stats.
        changeSummary: this.resolveChangeSummary(instance, previousEntries),
        // Preserve automation provenance across the live → archived boundary (and
        // across re-archival of a restored thread, whose live instance no longer
        // carries the original automation metadata).
        isAutomation:
          Boolean(instance.metadata?.['automationId'])
          || previousEntries.some((e) => e.isAutomation)
          || undefined,
        // Hide an archived automation thread only when the runner positively
        // recorded a clean finish. Every other ending — failed, cancelled,
        // killed mid-run by terminateAll() on app quit — leaves the thread
        // visible, which is the direction that fails safe: a hidden health
        // check that quietly stopped working must never disappear.
        //
        // Deliberately NOT carried over from previousEntries, unlike
        // `isAutomation` above. Re-archiving happens when a thread was restored
        // and worked in again; inheriting the old hidden flag there would
        // re-hide a session the operator had deliberately opened, including one
        // that has since failed in front of them.
        isHiddenAutomation:
          (instance.metadata?.['automationHidden'] === true
            && instance.metadata?.['automationRunSucceeded'] === true
            && instance.metadata?.['automationRevealed'] !== true) // operator took it over
          || undefined,
        hideFromProjectRail:
          isProjectRailHiddenSession(instance.metadata)
          || this.sideChatHistoryThreads().has(instance.historyThreadId)
          || previousEntries.some((e) => e.hideFromProjectRail)
          || undefined,
      };

      // Create conversation data
      const conversationData: ConversationData = {
        entry,
        messages: archived,
      };

      const suppressed = () => options.fromAutosave && this.isRecoverySuppressed({
        provider: instance.provider, historyThreadId: instance.historyThreadId,
        sessionId: instance.sessionId, lastActivityAt: instance.lastActivity,
      });
      if (suppressed()) return 'suppressed';
      await this.conversationWrites.run(entry.id, () => this.saveConversation(entry.id, conversationData));
      // A delete or clear can finish during the write. Leaving an unindexed
      // file would bring it back through orphan recovery on the next launch.
      if (suppressed()) {
        await fs.promises.rm(this.getConversationPath(entry.id), { force: true });
        return 'suppressed';
      }

      // Update index (synchronous — safe since JS is single-threaded)
      this.index.entries = [
        entry,
        ...this.index.entries.filter(
          (existingEntry) => this.getEntryThreadKey(existingEntry) !== threadKey
        ),
      ];
      this.index.lastUpdated = Date.now();

      for (const previousEntry of previousEntries) {
        if (previousEntry.id === entry.id) {
          continue;
        }

        try {
          await fs.promises.unlink(this.getConversationPath(previousEntry.id));
        } catch {
          /* intentionally ignored: duplicate conversation files may already be absent */
        }
      }

      // Enforce max entries limit
      await this.enforceLimit();

      // Save index to disk
      await this.saveIndex();

      logger.info('Archived instance', {
        instanceId: instance.id,
        entryId: entry.id,
        messageCount: entry.messageCount,
        replacedEntries: previousEntries.length,
      });
      getSessionRecoveryCandidateServiceIfInitialized()?.invalidate();
      return 'archived';
    });
  }

  /**
   * Get all history entries (metadata only)
   */
  getEntries(options?: HistoryLoadOptions): ConversationHistoryEntry[] {
    const entries = this.filterEntries(options);

    if (options?.page) {
      const pageSize = clamp(Math.floor(options.page.pageSize), 1, 100);
      const pageNumber = Math.max(1, Math.floor(options.page.pageNumber));
      const start = (pageNumber - 1) * pageSize;
      return entries.slice(start, start + pageSize);
    }

    if (options?.limit && options.limit > 0) {
      return entries.slice(0, options.limit);
    }

    return entries;
  }

  countEntries(options?: HistoryLoadOptions): number {
    return this.filterEntries(options).length;
  }

  isRecoverySuppressed(query: HistoryRecoverySuppressionQuery): boolean {
    return isRecoverySuppressedByHistory(this.index, query);
  }

  /** A discarded sidechat can have old autosaves even when it was never archived. */
  async recordDeletedThread(historyThreadId: string, sessionId: string | null): Promise<void> {
    await this.startupTasks;
    const now = Date.now();
    tombstoneDeletedHistoryEntry(this.index, { historyThreadId, sessionId: sessionId ?? '' }, now);
    this.index.lastUpdated = now;
    await this.saveIndex();
    getSessionRecoveryCandidateServiceIfInitialized()?.invalidate();
  }

  async getRecoveryCoverage(identities: readonly RecoveryHistoryIdentity[]) {
    await this.startupTasks; return resolveHistoryRecoveryCoverage(this.index.entries, identities, (entryId) => this.loadPersistedConversationForCoverage(entryId));
  }
  /**
   * Load full conversation data for an entry
   */
  async loadConversation(entryId: string): Promise<ConversationData | null> {
    const conversation = await this.loadPersistedConversationForCoverage(entryId);
    if (!conversation) return null;

    const indexedEntry = this.index.entries.find((entry) => entry.id === entryId);
    const canonicalId = indexedEntry?.historyThreadId?.trim();
    if (
      canonicalId
      && indexedEntry
      && isSameHistoryEntryForIdentityBackfill(indexedEntry, conversation.entry)
      && this.requiresHistoryThreadIdBackfill(conversation.entry)
      && conversation.entry.historyThreadId?.trim() !== canonicalId
    ) {
      // Route the self-heal through the queue rather than saving the snapshot
      // read above: a writer committing in between would otherwise be reverted
      // by this now-stale copy, losing whatever it had just archived. The read
      // path itself stays lock-free — only the rare healing write takes a turn.
      //
      // Return what the heal actually wrote, not the earlier snapshot: the
      // re-read inside the turn is the only view that includes a writer that
      // landed between the two reads, and callers like the restore coordinator
      // build a transcript straight from these messages.
      const healed = await this.updateConversation(entryId, (stored) => {
        stored.historyThreadId = canonicalId;
      });
      if (healed) return healed;
      conversation.entry.historyThreadId = canonicalId;
    }
    return conversation;
  }

  /** Read persisted data for coverage evidence; only message ids/times are repaired. */
  private async loadPersistedConversationForCoverage(
    entryId: string,
  ): Promise<ConversationData | null> {
    const conversationPath = this.getConversationPath(entryId);

    if (!fs.existsSync(conversationPath)) {
      logger.error('Conversation file not found', undefined, { entryId });
      return null;
    }

    try {
      const compressed = await fs.promises.readFile(conversationPath);
      const conversation = JSON.parse((await gunzip(compressed)).toString()) as ConversationData;
      repairArchivedMessageIdentity(conversation);
      return conversation;
    } catch (error) {
      logger.error('Failed to load conversation', error instanceof Error ? error : undefined, { entryId });
      return null;
    }
  }

  private async getCompleteArchiveMessages(instance: Instance): Promise<OutputMessage[]> {
    return getCompleteInstanceMessages(instance);
  }

  /**
   * Delete a history entry
   */
  async deleteEntry(entryId: string): Promise<boolean> {
    const entry = this.index.entries.find(e => e.id === entryId);
    if (!entry) return false;
    const sideChats = getInitializedChatService()?.sideChats;
    const remove = () => this.deleteEntryAndSideChats(entryId);
    return sideChats ? sideChats.withParentsDeleting([
      { kind: 'session', historyThreadId: this.getEntryThreadKey(entry), originNodeId: null },
    ], remove) : remove();
  }

  private async deleteEntryAndSideChats(entryId: string): Promise<boolean> {
    const entry = this.index.entries.find(e => e.id === entryId);
    if (!entry) return false;
    await getInitializedChatService()?.sideChats.deleteForParent({
      kind: 'session', historyThreadId: this.getEntryThreadKey(entry), originNodeId: null,
    });
    // Deleting a child also removes its hidden history, changing this array.
    const index = this.index.entries.findIndex(e => e.id === entryId);
    if (index === -1) return false;

    // Keep the native importer and autosave recovery from resurrecting it.
    tombstoneDeletedHistoryEntry(this.index, this.index.entries[index], Date.now());

    // Remove from index
    this.index.entries.splice(index, 1);
    this.index.lastUpdated = Date.now();
    await this.saveIndex();

    // Delete conversation file
    const conversationPath = this.getConversationPath(entryId);
    try {
      await fs.promises.unlink(conversationPath);
    } catch {
      /* intentionally ignored: file may not exist if it was never written */
    }

    logger.info('Deleted history entry', { entryId });
    return true;
  }

  /**
   * Archive a history entry from the primary project rail without deleting it.
   */
  async archiveEntry(entryId: string): Promise<boolean> {
    return archiveHistoryEntry({ index: this.index, updateConversation: this.updateConversation.bind(this), saveIndex: this.saveIndex.bind(this) }, entryId);
  }

  async unarchiveEntry(entryId: string): Promise<boolean> {
    return unarchiveHistoryEntry({ index: this.index, updateConversation: this.updateConversation.bind(this), saveIndex: this.saveIndex.bind(this) }, entryId);
  }

  /**
   * Mark an archived native session handle as failed so future restores skip
   * doomed native resume attempts and go straight to transcript-backed fallback.
   */
  async markNativeResumeFailed(entryId: string, failedAt = Date.now()): Promise<boolean> {
    const entry = this.index.entries.find((item) => item.id === entryId);
    if (!entry) {
      return false;
    }

    entry.nativeResumeFailedAt = failedAt;
    this.index.lastUpdated = Date.now();

    await this.updateConversation(entryId, (stored) => {
      stored.nativeResumeFailedAt = failedAt;
    });

    await this.saveIndex();

    logger.info('Marked history entry native resume as failed', { entryId, failedAt });
    return true;
  }

  /**
   * Persist a cheap-AI title for a closed thread so the rail shows an AI-chosen
   * name instead of the raw first message. No-op when the entry is missing, was
   * user-renamed, or already has an AI title (so we never clobber a better one).
   */
  async setEntryAiTitle(entryId: string, aiTitle: string): Promise<boolean> {
    const trimmed = aiTitle.trim();
    if (!trimmed) {
      return false;
    }

    const entry = this.index.entries.find((item) => item.id === entryId);
    if (!entry || entry.isRenamed || entry.aiTitle) {
      return false;
    }

    entry.aiTitle = trimmed;
    this.index.lastUpdated = Date.now();

    await this.updateConversation(entryId, (stored) => {
      stored.aiTitle = trimmed;
    });

    await this.saveIndex();

    logger.info('Set history entry AI title', { entryId, aiTitle: trimmed });
    return true;
  }

  private aiTitleRecentlyFailed(entryId: string, now: number): boolean {
    const failedAt = this.aiTitleFailures.get(entryId);
    if (failedAt === undefined) return false;
    if (now - failedAt < AI_TITLE_FAILURE_COOLDOWN_MS) return true;
    this.aiTitleFailures.delete(entryId);
    return false;
  }

  private recordAiTitleFailure(entryId: string): void {
    // Bounded: a large history with a dead local model would otherwise grow this
    // map by one entry per thread. Oldest-first eviction keeps recent failures,
    // which are the ones worth suppressing.
    if (this.aiTitleFailures.size >= MAX_TRACKED_AI_TITLE_FAILURES) {
      const oldest = this.aiTitleFailures.keys().next();
      if (!oldest.done) this.aiTitleFailures.delete(oldest.value);
    }
    this.aiTitleFailures.set(entryId, Date.now());
  }

  /**
   * Best-effort backfill of local-AI titles for the given (already-listed)
   * entries that lack one — used so older threads pick up an AI-chosen rail
   * name the next time history loads. Bounded in count and concurrency so
   * listing history never floods the local model, and deduped against in-flight
   * work.
   *
   * Fire-and-forget: callers should not depend on the result. `generate` is
   * injected so this module stays free of a dependency on the title layer;
   * the IPC caller skips wiring the real generator under Vitest.
   */
  async backfillMissingAiTitles(
    entries: ConversationHistoryEntry[],
    generate: (text: string, entryId: string) => Promise<string | null>,
    options: { maxPerCall?: number; concurrency?: number } = {}
  ): Promise<void> {
    const maxPerCall = options.maxPerCall ?? 10;
    const concurrency = Math.max(1, options.concurrency ?? 2);

    const now = Date.now();
    const sideChatThreads = this.sideChatHistoryThreads();
    const pending = entries
      .filter(
        (entry) =>
          !entry.isRenamed &&
          !entry.aiTitle &&
          !sideChatThreads.has(entry.historyThreadId ?? '') &&
          !this.aiTitleInFlight.has(entry.id) &&
          !this.aiTitleRecentlyFailed(entry.id, now) &&
          (entry.firstUserMessage ?? '').trim().length >= 10
      )
      .slice(0, maxPerCall);

    if (pending.length === 0) {
      return;
    }

    for (const entry of pending) {
      this.aiTitleInFlight.add(entry.id);
    }

    const queue = [...pending];
    const worker = async (): Promise<void> => {
      for (;;) {
        const entry = queue.shift();
        if (!entry) {
          return;
        }
        try {
          const title = await generate(entry.firstUserMessage, entry.id);
          if (title) {
            this.aiTitleFailures.delete(entry.id);
            await this.setEntryAiTitle(entry.id, title);
          } else {
            // No title and no throw: generation is unavailable (no local model,
            // escalation not permitted, or output rejected). Back off rather
            // than asking again on the next list refresh.
            this.recordAiTitleFailure(entry.id);
          }
        } catch (error) {
          this.recordAiTitleFailure(entry.id);
          logger.warn('AI title backfill failed for entry', {
            entryId: entry.id,
            error: error instanceof Error ? error.message : String(error),
          });
        } finally {
          this.aiTitleInFlight.delete(entry.id);
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, pending.length) }, () => worker())
    );
  }

  /** Clear all history after startup writers have settled. */
  async clearAll(): Promise<void> {
    await this.startupTasks;
    await this.createSafetyBackup('clearAll');
    const sideChats = getInitializedChatService()?.sideChats;
    const clear = () => this.clearHistoryAndSideChats();
    return sideChats ? sideChats.withParentsDeleting(this.index.entries.map((entry) => ({
      kind: 'session', historyThreadId: this.getEntryThreadKey(entry), originNodeId: null,
    })), clear) : clear();
  }

  private async clearHistoryAndSideChats(): Promise<void> {
    const entriesToClear = this.index.entries.slice();
    for (const entry of entriesToClear) {
      await getInitializedChatService()?.sideChats.deleteForParent({
        kind: 'session', historyThreadId: this.getEntryThreadKey(entry), originNodeId: null,
      });
    }

    // Suppress older autosaves before the first unlink, including any in flight.
    this.index.recoverySuppressedThrough = Date.now();
    for (const entry of this.index.entries) {
      const conversationPath = this.getConversationPath(entry.id);
      try {
        await fs.promises.unlink(conversationPath);
      } catch {
        /* intentionally ignored: file may already be absent during clearAll */
      }
    }

    // Reset index; autosaves from before the clear must not refill it.
    const clearedAt = Date.now();
    this.index = { version: HISTORY_INDEX_VERSION, lastUpdated: clearedAt, entries: [], recoverySuppressedThrough: clearedAt };
    await this.saveIndex();

    logger.info('Cleared all history entries');
  }

  /**
   * Get the number of history entries
   */
  getCount(): number {
    return this.index.entries.length;
  }

  /**
   * Get the storage directory path
   */
  getStoragePath(): string {
    return this.storageDir;
  }

  // ============================================
  // Private Methods
  // ============================================

  private loadIndex(): HistoryIndex {
    this.ensureStorageDir();

    // Clean up any leftover temp file from a previous failed save
    const tempPath = `${this.indexPath}.tmp`;
    if (fs.existsSync(tempPath)) {
      try {
        fs.unlinkSync(tempPath);
        logger.info('Cleaned up leftover index temp file');
      } catch {
        /* intentionally ignored: temp file cleanup is best-effort */
      }
    }

    // Conversation temp files carry a random name (see saveConversation), so
    // nothing else can find them: a crash between the write and the rename
    // leaks one per attempt. Swept here, in the constructor, because at this
    // point no save in this process has started and none can be in flight.
    for (const stale of this.listStorageDirSafely()) {
      if (!stale.endsWith('.tmp')) continue;
      try {
        fs.unlinkSync(path.join(this.storageDir, stale));
      } catch {
        /* intentionally ignored: per-file, so one failure cannot end the sweep */
      }
    }

    if (fs.existsSync(this.indexPath)) {
      try {
        const data = fs.readFileSync(this.indexPath, 'utf-8');
        let index = JSON.parse(data) as HistoryIndex;

        // Migrate if needed
        if (index.version !== HISTORY_INDEX_VERSION) {
          index = this.migrateIndex(index);
        }

        this.backfillIndexHistoryThreadIds(index.entries);

        // Deduplicate entries by stable thread identity (clean up legacy duplicates)
        const seen = new Set<string>();
        const deduped: ConversationHistoryEntry[] = [];
        for (const entry of index.entries) {
          const threadKey = this.getEntryThreadKey(entry);
          if (!seen.has(threadKey)) {
            seen.add(threadKey);
            deduped.push(entry);
          }
        }
        if (deduped.length !== index.entries.length) {
          logger.info('Deduplicated history index', {
            before: index.entries.length,
            after: deduped.length,
          });
          index.entries = deduped;
        }

        this.backfillAutomationFlags(index.entries);

        return index;
      } catch (error) {
        logger.error('Failed to load index, creating new one', error instanceof Error ? error : undefined);
      }
    }

    return {
      version: HISTORY_INDEX_VERSION,
      lastUpdated: Date.now(),
      entries: [],
    };
  }

  private filterEntries(options?: HistoryLoadOptions): ConversationHistoryEntry[] {
    const sideChatThreads = this.sideChatHistoryThreads();
    let entries = this.index.entries.map((entry) => entry.historyThreadId && sideChatThreads.has(entry.historyThreadId)
      ? { ...entry, hideFromProjectRail: true } : entry);

    if (options?.source && !includesHistoryBackedSource(options.source)) {
      return [];
    }

    if (options?.searchQuery) {
      const query = options.searchQuery.toLowerCase();
      entries = entries.filter(e =>
        e.displayName.toLowerCase().includes(query) ||
        e.firstUserMessage.toLowerCase().includes(query) ||
        e.lastUserMessage.toLowerCase().includes(query) ||
        e.workingDirectory.toLowerCase().includes(query)
      );
    }

    const projectScope = options?.projectScope ?? (options?.workingDirectory ? 'current' : 'all');
    if (projectScope === 'current' && options?.workingDirectory) {
      entries = entries.filter(e => projectMemoryKeysEqual(e.workingDirectory, options.workingDirectory));
    } else if (projectScope === 'none') {
      entries = entries.filter(e => !e.workingDirectory);
    }

    if (options?.timeRange) {
      const { from, to } = options.timeRange;
      if (from !== undefined) {
        entries = entries.filter(e => e.endedAt >= from);
      }
      if (to !== undefined) {
        entries = entries.filter(e => e.endedAt <= to);
      }
    }

    if (options?.snippetQuery) {
      const query = options.snippetQuery.toLowerCase();
      entries = entries
        .filter(e => (e.snippets ?? []).some(snippet =>
          snippet.excerpt.toLowerCase().includes(query)
        ))
        .sort((a, b) => bestSnippetScore(b, query) - bestSnippetScore(a, query));
    }

    return entries;
  }

  /** Legacy sidechat runtimes predate the metadata flag; durable ownership still identifies them. */
  private sideChatHistoryThreads(): Set<string> {
    return new Set(getInitializedChatService()?.listChats({ includeArchived: true })
      .filter((chat) => chat.sideChatParentKey).map((chat) => chat.ledgerThreadId));
  }

  /**
   * Recover orphaned .gz files that were saved but never indexed.
   * This happens when saveConversation succeeds but saveIndex fails.
   */
  /**
   * Run one entry's read-mutate-write cycle with no other writer interleaving.
   * A no-op when the conversation file is missing; the index still carries the
   * change, which is the same behaviour these callers had before.
   *
   * Reads with the raw loader, never `loadConversation`: that one self-heals by
   * calling back into here, and `KeyedSerialTaskQueue` is not reentrant, so the
   * nested turn would wait on its own predecessor forever.
   */
  private async updateConversation(
    entryId: string,
    mutate: (stored: ConversationHistoryEntry) => void
  ): Promise<ConversationData | null> {
    return this.conversationWrites.run(entryId, async () => {
      const conversation = await this.loadPersistedConversationForCoverage(entryId);
      if (!conversation) return null;
      mutate(conversation.entry);
      await this.saveConversation(entryId, conversation);
      return conversation;
    });
  }

  private listStorageDirSafely(): string[] {
    try {
      return fs.readdirSync(this.storageDir);
    } catch {
      return [];
    }
  }

  private async recoverOrphans(): Promise<void> {
    const files = await fs.promises.readdir(this.storageDir);
    const gzFiles = files.filter(f => f.endsWith('.json.gz'));

    let recovered = 0;
    for (const file of gzFiles) {
      const entryId = file.replace('.json.gz', '');
      // Check current index state (not a stale snapshot) to avoid race
      // with concurrent archiveInstance() calls that modify the index.
      if (this.index.entries.some(e => e.id === entryId)) {
        continue; // Already in index
      }

      // Check file has content
      const filePath = path.join(this.storageDir, file);
      const stat = await fs.promises.stat(filePath);
      if (stat.size === 0) {
        // Remove empty orphaned files
        try {
          await fs.promises.unlink(filePath);
          logger.info('Deleted empty orphaned file', { file });
        } catch {
          /* intentionally ignored: orphaned file cleanup is best-effort */
        }
        continue;
      }

      // Try to read the conversation data and extract the entry metadata
      try {
        const compressed = await fs.promises.readFile(filePath);
        const data = await gunzip(compressed);
        const conversationData = JSON.parse(data.toString()) as ConversationData;

        if (conversationData.entry) {
          if (this.requiresHistoryThreadIdBackfill(conversationData.entry)) {
            conversationData.entry.historyThreadId = crypto.randomUUID();
            await this.saveConversation(entryId, conversationData);
          }
          // Check it's not a duplicate by stable thread identity
          const isDuplicate = this.index.entries.some(
            e => this.getEntryThreadKey(e) === this.getEntryThreadKey(conversationData.entry)
          );
          if (!isDuplicate) {
            this.index.entries.push(conversationData.entry);
            recovered++;
            logger.info('Recovered orphaned history entry', {
              entryId,
              displayName: conversationData.entry.displayName,
              messageCount: conversationData.entry.messageCount,
            });
          } else {
            // Already have this instance in the index — delete the orphan
            await fs.promises.unlink(filePath);
            logger.info('Deleted duplicate orphaned file', { file });
          }
        }
      } catch (error) {
        logger.warn('Could not recover orphaned file', {
          file,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (recovered > 0) {
      // Sort by endedAt descending
      this.index.entries.sort((a, b) => b.endedAt - a.endedAt);
      this.index.lastUpdated = Date.now();
      await this.enforceLimit();
      await this.saveIndex();
      logger.info('Orphan recovery complete', { recovered });
    }
  }

  /**
   * Import native Claude Code transcripts (`~/.claude/projects/<cwd>/<sessionId>.jsonl`)
   * that aren't already represented in the index. This recovers history that
   * predates the orchestrator archive (or was evicted by the old 100-entry cap).
   *
   * Runs once on startup after `recoverOrphans`. Subsequent runs are cheap because
   * known sessionIds are skipped before parsing.
   */
  private async importNativeClaudeTranscripts(
    projectsDir: string = getDefaultClaudeProjectsDir()
  ): Promise<void> {
    const files = await findClaudeJsonlFiles(projectsDir);
    if (files.length === 0) {
      return;
    }

    const tombstonedSessionIds = new Set(
      (this.index.deletedSessionIds ?? []).map((s) => s.trim()).filter(Boolean)
    );

    const parsedTranscripts: ImportedTranscript[] = [];
    const legacyRepairSessionIds = new Set<string>();
    const nonMainSessionIds = new Set<string>();
    let imported = 0;
    let repaired = 0;
    let skipped = 0;
    let collapsed = 0;
    let removedNonMain = 0;
    let removedSuperseded = 0;
    let failed = 0;

    for (const filePath of files) {
      const stem = path.basename(filePath, '.jsonl');
      if (tombstonedSessionIds.has(stem)) {
        skipped++;
        continue;
      }

      const existingAppEntry = this.index.entries.find((entry) =>
        entry.sessionId.trim() === stem
        && inferConversationHistoryProvider(entry) === 'claude'
        && !this.isNativeClaudeImportedEntry(entry)
      );

      try {
        const result = await parseClaudeJsonlTranscriptDetailed(filePath, {
          allowNonMainEntrypoint: Boolean(existingAppEntry),
          preserveToolMessages: Boolean(existingAppEntry),
        });
        const parsed = result.transcript;
        if (!parsed) {
          if (
            result.skipReason === 'non-main-entrypoint'
            && result.sessionId
            && !tombstonedSessionIds.has(result.sessionId)
          ) {
            nonMainSessionIds.add(result.sessionId);
          }
          skipped++;
          continue;
        }
        if (tombstonedSessionIds.has(parsed.sessionId)) {
          skipped++;
          continue;
        }

        if (existingAppEntry && parsed.sessionId === existingAppEntry.sessionId.trim()) {
          legacyRepairSessionIds.add(parsed.sessionId);
        }

        parsedTranscripts.push(parsed);
      } catch (error) {
        failed++;
        logger.error(
          'Failed to import native Claude transcript',
          error instanceof Error ? error : undefined,
          { filePath }
        );
      }
    }

    if (nonMainSessionIds.size > 0) {
      removedNonMain = await this.removeNativeImportEntriesBySessionIds(nonMainSessionIds);
    }

    const supersededSessionIds = this.findSupersededNativeTranscriptSessionIds(parsedTranscripts);
    if (supersededSessionIds.size > 0) {
      removedSuperseded = await this.removeNativeImportEntriesBySessionIds(supersededSessionIds);
    }

    const knownSessionIds = new Set<string>();
    for (const entry of this.index.entries) {
      const sid = entry.sessionId?.trim();
      if (sid) knownSessionIds.add(sid);
    }

    for (const parsed of parsedTranscripts) {
      if (supersededSessionIds.has(parsed.sessionId)) {
        collapsed++;
        continue;
      }
      const existingEntry = this.index.entries.find(
        (entry) => entry.sessionId.trim() === parsed.sessionId
          && inferConversationHistoryProvider(entry) === 'claude'
          && !this.isNativeClaudeImportedEntry(entry)
      );
      if (
        existingEntry
        && legacyRepairSessionIds.has(parsed.sessionId)
        && await this.repairArchiveFromNativeTranscript(existingEntry, parsed)
      ) {
        repaired++;
        continue;
      }
      if (knownSessionIds.has(parsed.sessionId)) {
        skipped++;
        continue;
      }

      try {
        const entry = this.buildImportedEntry(parsed);
        const conversationData: ConversationData = {
          entry,
          messages: parsed.messages,
        };

        await this.saveConversation(entry.id, conversationData);
        this.index.entries.push(entry);
        knownSessionIds.add(parsed.sessionId);
        imported++;
      } catch (error) {
        failed++;
        logger.error(
          'Failed to import native Claude transcript',
          error instanceof Error ? error : undefined,
          { sessionId: parsed.sessionId }
        );
      }
    }

    if (imported > 0 || repaired > 0 || removedNonMain > 0 || removedSuperseded > 0) {
      this.index.entries.sort((a, b) => b.endedAt - a.endedAt);
      this.index.lastUpdated = Date.now();
      if (imported > 0) {
        await this.enforceLimit();
      }
      await this.saveIndex();
    }

    logger.info('Native Claude transcript import complete', {
      imported,
      repaired,
      skipped,
      collapsed,
      removedNonMain,
      removedSuperseded,
      failed,
      total: files.length,
    });
  }

  private async repairArchiveFromNativeTranscript(
    entry: ConversationHistoryEntry,
    parsed: ImportedTranscript,
  ): Promise<boolean> {
    const conversation = await this.loadConversation(entry.id);
    if (!conversation) {
      return false;
    }

    if (await recoverFalseMissingOpeningPromptRepair({ entry, conversation, parsed,
      conversationPath: this.getConversationPath(entry.id),
      saveConversation: (data) => this.saveConversation(entry.id, data),
      truncatePreview: (text) => this.truncatePreview(text) })) return true;

    const repairPlan = createNativeClaudeArchiveRepairPlan(
      parsed.messages,
      conversation.messages,
      parsed.firstUserMessage,
    );
    if (!repairPlan) {
      return false;
    }

    const { backupLabel, repairedMessages, repairKind } = repairPlan;
    const conversationPath = this.getConversationPath(entry.id);
    const backupPath = `${conversationPath}.${backupLabel}-backup`;
    if (!fs.existsSync(backupPath)) {
      await fs.promises.copyFile(conversationPath, backupPath);
    }

    const repairedEntry: ConversationHistoryEntry = {
      ...entry,
      createdAt: Math.min(entry.createdAt, parsed.createdAt),
      endedAt: Math.max(entry.endedAt, parsed.endedAt),
      workingDirectory: parsed.workingDirectory || entry.workingDirectory,
      messageCount: repairedMessages.length,
      firstUserMessage: this.truncatePreview(parsed.firstUserMessage),
      lastUserMessage: this.truncatePreview(parsed.lastUserMessage),
      snippets: getTranscriptSnippetService().extractAtArchiveTime({ messages: repairedMessages }),
    };

    await this.saveConversation(entry.id, {
      entry: repairedEntry,
      messages: repairedMessages,
    });
    Object.assign(entry, repairedEntry);

    logger.info('Repaired Claude history from native transcript', {
      entryId: entry.id,
      sessionId: parsed.sessionId,
      previousMessageCount: conversation.messages.length,
      repairedMessageCount: repairedMessages.length,
      repairKind,
      backupPath,
    });
    return true;
  }

  private findSupersededNativeTranscriptSessionIds(
    transcripts: ImportedTranscript[]
  ): Set<string> {
    const supersededSessionIds = new Set<string>();
    const groups = new Map<string, ImportedTranscript[]>();

    for (const transcript of transcripts) {
      const firstMessage = transcript.messages[0];
      if (!firstMessage?.id.trim()) {
        continue;
      }

      const groupKey = `${transcript.workingDirectory}\0${firstMessage.id}`;
      const group = groups.get(groupKey) ?? [];
      group.push(transcript);
      groups.set(groupKey, group);
    }

    for (const group of groups.values()) {
      const candidates = [...group].sort((left, right) =>
        this.compareNativeTranscriptCoverageCandidates(left, right)
      );
      const retained: ImportedTranscript[] = [];

      for (const candidate of candidates) {
        if (
          retained.some((existing) =>
            this.nativeTranscriptContains(existing, candidate)
          )
        ) {
          supersededSessionIds.add(candidate.sessionId);
          continue;
        }

        retained.push(candidate);
      }
    }

    return supersededSessionIds;
  }

  private compareNativeTranscriptCoverageCandidates(
    left: ImportedTranscript,
    right: ImportedTranscript
  ): number {
    const messageCountDelta = right.messages.length - left.messages.length;
    if (messageCountDelta !== 0) {
      return messageCountDelta;
    }

    const endedAtDelta = right.endedAt - left.endedAt;
    if (endedAtDelta !== 0) {
      return endedAtDelta;
    }

    const createdAtDelta = left.createdAt - right.createdAt;
    if (createdAtDelta !== 0) {
      return createdAtDelta;
    }

    return left.sessionId.localeCompare(right.sessionId);
  }

  private nativeTranscriptContains(
    candidate: ImportedTranscript,
    possiblePrefix: ImportedTranscript
  ): boolean {
    if (candidate.sessionId === possiblePrefix.sessionId) {
      return false;
    }
    if (candidate.messages.length < possiblePrefix.messages.length) {
      return false;
    }

    for (let index = 0; index < possiblePrefix.messages.length; index += 1) {
      const candidateMessage = candidate.messages[index];
      const prefixMessage = possiblePrefix.messages[index];
      if (
        candidateMessage?.id !== prefixMessage?.id ||
        candidateMessage?.type !== prefixMessage?.type ||
        candidateMessage?.content !== prefixMessage?.content
      ) {
        return false;
      }
    }

    return true;
  }

  private async removeNativeImportEntriesBySessionIds(
    sessionIds: ReadonlySet<string>
  ): Promise<number> {
    if (sessionIds.size === 0) {
      return 0;
    }

    const removedEntryIds: string[] = [];
    this.index.entries = this.index.entries.filter((entry) => {
      const sessionId = entry.sessionId.trim();
      if (!sessionIds.has(sessionId)) {
        return true;
      }
      if (!this.isNativeClaudeImportedEntry(entry)) {
        return true;
      }

      removedEntryIds.push(entry.id);
      return false;
    });

    for (const entryId of removedEntryIds) {
      try {
        await fs.promises.unlink(this.getConversationPath(entryId));
      } catch {
        /* intentionally ignored: superseded native import data may already be absent */
      }
    }

    return removedEntryIds.length;
  }

  private isNativeClaudeImportedEntry(
    entry: Pick<
      ConversationHistoryEntry,
      'id' | 'importSource' | 'originalInstanceId' | 'provider' | 'sessionId'
    >
  ): boolean {
    const sessionId = entry.sessionId.trim();
    return (
      entry.importSource === 'native-claude'
      || entry.originalInstanceId === `imported-${sessionId}`
      || (entry.id === sessionId && entry.provider === 'claude' && entry.originalInstanceId.startsWith('imported-'))
    );
  }

  private buildImportedEntry(parsed: ImportedTranscript): ConversationHistoryEntry {
    const projectName = parsed.workingDirectory
      ? path.basename(parsed.workingDirectory) || parsed.workingDirectory
      : 'unknown';
    const summary = parsed.firstUserMessage.replace(/\s+/g, ' ').trim().slice(0, 60)
      || 'Imported session';

    return {
      id: parsed.sessionId,
      displayName: `[${projectName}] ${summary}`,
      createdAt: parsed.createdAt,
      endedAt: parsed.endedAt,
      historyThreadId: crypto.randomUUID(),
      workingDirectory: parsed.workingDirectory,
      messageCount: parsed.messages.length,
      firstUserMessage: this.truncatePreview(parsed.firstUserMessage),
      lastUserMessage: this.truncatePreview(parsed.lastUserMessage),
      status: 'completed',
      originalInstanceId: `imported-${parsed.sessionId}`,
      parentId: null,
      sessionId: parsed.sessionId,
      provider: 'claude',
      importSource: 'native-claude',
    };
  }

  private migrateIndex(oldIndex: HistoryIndex): HistoryIndex {
    // For now, just update version - add migrations here as needed
    logger.info('Migrating index', { from: oldIndex.version, to: HISTORY_INDEX_VERSION });
    this.backfillAutomationFlags(oldIndex.entries);
    return {
      ...oldIndex,
      version: HISTORY_INDEX_VERSION,
    };
  }

  /**
   * One-time, idempotent backfill of `isAutomation` for legacy history entries
   * archived before automation provenance was tracked. Those threads were
   * archived with an `"Automation: <name>"` displayName, so a prefix match
   * recovers them. Mutates `entries` in place (persisted on the next index
   * save); re-runs harmlessly on each launch until then. Threads whose
   * displayName was later AI-retitled can't be recovered — no metadata existed.
   */
  private backfillAutomationFlags(entries: ConversationHistoryEntry[]): void {
    let changed = 0;
    for (const entry of entries) {
      if (entry.isAutomation === undefined && entry.displayName?.startsWith('Automation: ')) {
        entry.isAutomation = true;
        changed++;
      }
    }
    if (changed > 0) {
      logger.info('Backfilled automation flags for legacy history entries', { count: changed });
    }
  }

  /**
   * Derive the archived thread's change summary (net added/deleted lines) from
   * the live instance's diff stats. When re-archiving a restored thread whose
   * live instance no longer carries diff stats, preserve a previous entry's
   * summary rather than dropping the badge. Returns `null` when there is no
   * meaningful change to report.
   */
  private resolveChangeSummary(
    instance: Instance,
    previousEntries: ConversationHistoryEntry[]
  ): ConversationHistoryEntry['changeSummary'] {
    const stats = instance.diffStats;
    if (stats && (stats.totalAdded > 0 || stats.totalDeleted > 0)) {
      return { additions: stats.totalAdded, deletions: stats.totalDeleted };
    }

    const previous = previousEntries.find(
      (e) => e.changeSummary && (e.changeSummary.additions > 0 || e.changeSummary.deletions > 0)
    )?.changeSummary;
    return previous ?? null;
  }

  /**
   * Save the index to disk using a serializing queue.
   *
   * All callers chain onto the same queue, so even with 3+ concurrent callers
   * they execute one at a time. This avoids the bug where the old single-promise
   * mutex allowed concurrent writes when 3+ callers resolved simultaneously.
   */
  private async saveIndex(): Promise<void> {
    // Chain onto the queue — each save waits for ALL previous saves to complete
    const previousQueue = this.saveQueue;
    let resolve: () => void;
    this.saveQueue = new Promise<void>((res) => {
      resolve = res;
    });

    try {
      await previousQueue;
      await this.doSaveIndex();
      resolve!();
    } catch (error) {
      // The caller receives the failure; the ordering tail must release so a
      // later explicit retry can reach disk instead of inheriting rejection.
      resolve!();
      throw error;
    }
  }

  /**
   * Write the index to disk.
   * Uses temp file + rename for atomicity, with fallback to direct write.
   */
  private async doSaveIndex(): Promise<void> {
    // Defensive deduplication: remove any entries with duplicate thread keys
    // that may have crept in due to the recoverOrphans/archiveInstance race.
    const seen = new Set<string>();
    const before = this.index.entries.length;
    this.index.entries = this.index.entries.filter((entry) => {
      const key = this.getEntryThreadKey(entry);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (this.index.entries.length !== before) {
      logger.info('Deduplicated entries at save time', {
        before,
        after: this.index.entries.length,
      });
    }

    const data = JSON.stringify(this.index, null, 2);
    const tempPath = `${this.indexPath}.tmp`;

    try {
      await fs.promises.writeFile(tempPath, data);

      // Verify the temp file was written correctly (not 0 bytes)
      const stat = await fs.promises.stat(tempPath);
      if (stat.size === 0 && data.length > 0) {
        throw new Error('Temp file written as 0 bytes — aborting rename to protect index');
      }

      await fs.promises.rename(tempPath, this.indexPath);
    } catch (error) {
      // Atomic save failed — fall back to direct write
      logger.warn('Atomic save failed, falling back to direct write', {
        error: error instanceof Error ? error.message : String(error),
      });

      // Clean up temp file
      try {
        await fs.promises.unlink(tempPath);
      } catch {
        /* intentionally ignored: temp file may not exist if write never started */
      }

      // Direct write as fallback
      await fs.promises.writeFile(this.indexPath, data);
    }
  }

  /**
   * Persist a conversation, replacing the stored file atomically.
   *
   * Callers do save one entry concurrently (the startup historyThreadId
   * backfill vs. archiveEntry), and `writeFile` opens with `O_TRUNC`: the
   * second save emptied the file between the first save's write and its size
   * check, so the first threw "written as 0 bytes" despite a fine payload (CI
   * shard 1, run 34112463720), and readers could gunzip a half-written file.
   * A per-write temp name means the size check verifies that writer's own
   * bytes, and `rename` is atomic, so readers see one whole conversation.
   */
  private async saveConversation(entryId: string, data: ConversationData): Promise<void> {
    const conversationPath = this.getConversationPath(entryId);
    const compressed = await gzip(JSON.stringify(data));
    // Must not end in `.json.gz`: recoverOrphans and createSafetyBackup scan
    // storageDir for that suffix and would treat a temp file as an entry.
    const tempPath = `${conversationPath}.${crypto.randomUUID()}.tmp`;

    try {
      await fs.promises.writeFile(tempPath, compressed);
      // Verify the payload landed before it replaces the good copy in place.
      const stat = await fs.promises.stat(tempPath);
      if (stat.size === 0) {
        throw new Error(`Conversation file written as 0 bytes for ${entryId}`);
      }
      await fs.promises.rename(tempPath, conversationPath);
    } catch (error) {
      await fs.promises.unlink(tempPath).catch(() => {
        /* temp file may not exist if the write never started */
      });
      throw error;
    }
  }

  private getConversationPath(entryId: string): string {
    return path.join(this.storageDir, `${entryId}.json.gz`);
  }

  private inferUnresolvedNativeResumeFailure(messages: OutputMessage[]): number | null {
    let failureIndex = -1;

    for (let index = 0; index < messages.length; index += 1) {
      if (this.isNativeResumeFailureMessage(messages[index])) {
        failureIndex = index;
      }
    }

    if (failureIndex === -1) {
      return null;
    }

    const resumedAfterFailure = messages
      .slice(failureIndex + 1)
      .some((message) => this.isSuccessfulConversationOutput(message));

    if (resumedAfterFailure) {
      return null;
    }

    return messages[failureIndex]?.timestamp ?? Date.now();
  }

  private isNativeResumeFailureMessage(message: OutputMessage): boolean {
    const content = message.content.trim();
    if (!content) {
      return false;
    }

    if (this.isRestoreFallbackNoticeMessage(message)) {
      return true;
    }

    if (message.type === 'error' && isSessionNotFoundText(content)) {
      return true;
    }

    if (message.type !== 'system') {
      return false;
    }

    // New notices say so in `metadata.resumeFailed`; the exact wordings keep older archives working.
    return (
      message.metadata?.['resumeFailed'] === true
      || content === 'Session restarted automatically (resume failed)'
      || content === 'Interrupted — session restarted (resume failed)'
      || content === INTERRUPT_RESTARTED_NOTICE
    );
  }

  private isSuccessfulConversationOutput(message: OutputMessage): boolean {
    return (
      message.type === 'assistant'
      || message.type === 'tool_use'
      || message.type === 'tool_result'
    );
  }

  private resolveArchivedSessionId(
    instance: Pick<Instance, 'sessionId'>,
    messages: OutputMessage[],
    previousEntries: ConversationHistoryEntry[],
    unresolvedNativeResumeFailedAt: number | null
  ): string {
    if (unresolvedNativeResumeFailedAt === null) {
      return instance.sessionId;
    }

    return (
      this.getOriginalSessionIdFromRestoreNotice(messages)
      || previousEntries.find((entry) => entry.nativeResumeFailedAt && entry.sessionId.trim())?.sessionId
      || instance.sessionId
    );
  }

  private getOriginalSessionIdFromRestoreNotice(messages: OutputMessage[]): string | undefined {
    for (const message of messages) {
      if (!this.isRestoreFallbackNoticeMessage(message)) {
        continue;
      }

      const originalSessionId = message.metadata?.['originalSessionId'];
      if (typeof originalSessionId === 'string' && originalSessionId.trim()) {
        return originalSessionId.trim();
      }
    }

    return undefined;
  }

  private isRestoreFallbackNoticeMessage(message: OutputMessage): boolean {
    const kind = message.metadata?.['systemMessageKind'];
    return (
      message.type === 'system'
      && (
        message.metadata?.['isRestoreNotice'] === true
        || kind === 'restore-fallback'
        || RESTORE_FALLBACK_NOTICE_MESSAGE.test(message.content.trim())
      )
    );
  }

  private getEntryThreadKey(
    entry: Pick<ConversationHistoryEntry, 'id' | 'historyThreadId'>
  ): string {
    const historyThreadId = entry.historyThreadId?.trim();
    if (historyThreadId) {
      return historyThreadId;
    }
    throw new Error(`History entry ${entry.id} is missing an app-owned historyThreadId`);
  }

  private getInstanceThreadKey(
    instance: Pick<Instance, 'historyThreadId' | 'id'>
  ): string {
    const historyThreadId = instance.historyThreadId.trim();
    if (historyThreadId) {
      return historyThreadId;
    }
    throw new Error(`Instance ${instance.id} is missing an app-owned historyThreadId`);
  }

  private backfillIndexHistoryThreadIds(entries: ConversationHistoryEntry[]): void {
    for (const entry of entries) {
      if (this.requiresHistoryThreadIdBackfill(entry)) {
        entry.historyThreadId = crypto.randomUUID();
        this.historyThreadIdBackfillPending = true;
      }
    }
  }

  private requiresHistoryThreadIdBackfill(
    entry: Pick<ConversationHistoryEntry, 'historyThreadId' | 'sessionId'>,
  ): boolean {
    const historyThreadId = entry.historyThreadId?.trim();
    if (!historyThreadId) return true;
    const providerSessionId = entry.sessionId?.trim();
    return Boolean(providerSessionId && historyThreadId === providerSessionId);
  }

  private async persistBackfilledHistoryThreadIds(): Promise<void> {
    if (!this.historyThreadIdBackfillPending) return;
    for (const entry of this.index.entries) {
      const conversationPath = this.getConversationPath(entry.id);
      if (!fs.existsSync(conversationPath)) continue;
      try {
        // Read and write inside one turn: an archive landing between them would
        // otherwise be overwritten by this pre-archive copy of the file.
        await this.conversationWrites.run(entry.id, async () => {
          const compressed = await fs.promises.readFile(conversationPath);
          const data = JSON.parse((await gunzip(compressed)).toString()) as ConversationData;
          if (
            isSameHistoryEntryForIdentityBackfill(entry, data.entry)
            && this.requiresHistoryThreadIdBackfill(data.entry)
            && data.entry.historyThreadId?.trim() !== entry.historyThreadId
          ) {
            data.entry.historyThreadId = entry.historyThreadId;
            await this.saveConversation(entry.id, data);
          }
        });
      } catch (error) {
        logger.warn('Could not persist legacy history identity', {
          entryId: entry.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    await this.saveIndex();
    this.historyThreadIdBackfillPending = false;
  }

  private async createSafetyBackup(reason: 'clearAll'): Promise<string | null> {
    const files = await fs.promises.readdir(this.storageDir).catch(() => []);
    const hasConversationFiles = files.some(file => file.endsWith('.json.gz'));

    if (!hasConversationFiles && this.index.entries.length === 0) {
      return null;
    }

    const backupDir = path.join(
      path.dirname(this.storageDir),
      `${path.basename(this.storageDir)}.bak-${this.formatBackupTimestamp(Date.now())}`
    );

    await fs.promises.cp(this.storageDir, backupDir, {
      recursive: true,
      errorOnExist: true,
      force: false,
    });

    logger.info('Created history safety backup', {
      reason,
      backupDir,
      entryCount: this.index.entries.length,
    });

    return backupDir;
  }

  private ensureStorageDir(): void {
    if (!fs.existsSync(this.storageDir)) {
      fs.mkdirSync(this.storageDir, { recursive: true });
    }
  }

  private formatBackupTimestamp(timestamp: number): string {
    const date = new Date(timestamp);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');
    const milliseconds = String(date.getMilliseconds()).padStart(3, '0');
    return `${year}${month}${day}-${hours}${minutes}${seconds}-${milliseconds}`;
  }

  private truncatePreview(text: string): string {
    if (!text) return '';

    // Remove newlines and extra whitespace
    const cleaned = text.replace(/\s+/g, ' ').trim();

    if (cleaned.length <= MAX_PREVIEW_LENGTH) {
      return cleaned;
    }

    return cleaned.slice(0, MAX_PREVIEW_LENGTH - 3) + '...';
  }

  private async enforceLimit(): Promise<void> {
    while (this.index.entries.length > MAX_HISTORY_ENTRIES) {
      const oldest = this.index.entries.pop();
      if (oldest) {
        const conversationPath = this.getConversationPath(oldest.id);
        try {
          await fs.promises.unlink(conversationPath);
        } catch {
          /* intentionally ignored: old conversation file may not exist during limit enforcement */
        }
      }
    }
  }

  /**
   * Reset for testing
   */
  static _resetForTesting(): void {
    historyManager = null;
  }
}

// Singleton instance
let historyManager: HistoryManager | null = null;

export function getHistoryManager(): HistoryManager {
  if (!historyManager) {
    historyManager = new HistoryManager();
  }
  return historyManager;
}
