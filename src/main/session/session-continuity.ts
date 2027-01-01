/**
 * Session Continuity Manager
 *
 * Provides seamless session resumption capabilities:
 * - Auto-save session state at configurable intervals
 * - Quick resume from last session state
 * - Session snapshots for point-in-time restoration
 * - Cross-session context preservation
 * - Conversation transcript storage
 */

import * as fs from 'fs';
import * as path from 'path';
import { EventEmitter } from 'events';
import { registerCleanup } from '../util/cleanup-registry';
import { normalizeOpenCodeAdditionalDirectories } from '../../shared/utils/opencode-additional-directories';
import type { Instance } from '../../shared/types/instance.types';
import { getSettingsManager } from '../core/config/settings-manager';
import { getLogger } from '../logging/logger';
import { errorDiagnostic } from '../logging/source-diagnostics';
import { SnapshotIndex } from './snapshot-index';
import { SessionContinuityLookupIndex } from './session-continuity-lookup-index';
import { TerminationGateManager, type SessionTerminationGate, type TerminationGateResult } from './termination-gate-manager';
import { SnapshotManager } from './snapshot-manager';
import { cleanupContinuityOrphanedTmpFiles, quarantineFile, repairFile, validateTranscript } from './session-repair';
import { getSessionMutex } from './session-mutex';
import { measureAsync } from '../util/slow-operations';
import { getResumeHintManager } from './resume-hint';
import { getLastStopSnapshotIfInitialized } from './last-stop-snapshot';
import type { RecoverableSessionSelectionInput } from './recoverable-session-selection';
import { getSafeStorage } from './safe-storage-accessor';
import { stringifyContinuityEnvelope } from './continuity-payload-envelope';
import { boundSessionStateForPersistence, assertSessionStatePayloadSize } from './session-state-size-limit';
import { getProjectStoragePaths } from '../storage/project-storage-paths';
import { SessionAutoSaveCoordinator } from './autosave-coordinator';
import { getSessionPersistenceQueue } from './session-persistence-queue';
import { captureResumeCursorForState } from './resume-cursor-capture';
import {
  CURRENT_SESSION_SCHEMA_VERSION,
  findLastIndexById,
  getStateLookupKeys,
  migrateSessionState,
  normalizeConversationEntryForPersistence, cloneConversationEntryPatch,
  normalizeLookupIdentifier,
  normalizeStateForContinuity,
  shouldRewriteNormalizedState,
  updateContinuityCaptureIdentity,
} from './session-continuity-state';
import { instanceToContinuityState } from './session-continuity-instance-state';
import { takeStoppedHelpersFromState } from './stopped-helper-resume-notice';
import type {
  ContinuityConfig,
  ConversationEntry,
  ResumeCursor,
  ResumeOptions,
  SessionSnapshot,
  SessionState,
  StoppedHelper,
} from './session-continuity.types';
import type { ContinuityRecoveryMetadata } from './session-recovery-candidate-service';
import {
  buildBoundContinuityRecoveryMetadata,
  ContinuityWriteEpochs,
  getLastConversationTimestamp,
  writeContinuityPayloadSyncAtomic,
} from './continuity-recovery-metadata';
import {
  buildRuntimeRecoverableSessionList,
  discardContinuityTracking,
  listRecoveryMetadata,
} from './continuity-recovery-runtime';
import {
  createSessionContinuityPersistenceOperations,
  type SessionContinuityPersistenceOperations,
} from './session-continuity-persistence-operations';
export type {
  ContinuityConfig,
  ConversationEntry,
  PendingTask,
  ResumeCursor,
  ResumeOptions,
  SessionSnapshot,
  SessionState,
} from './session-continuity.types';

const logger = getLogger('SessionContinuity');

const DEFAULT_RESUME_AUTOSAVE_GRACE_MS = 60_000;

/** Barrier writes retry only while a concurrent writer keeps fencing their epoch; real IO failures still throw. */
const PROVIDER_TURN_BARRIER_MAX_ATTEMPTS = 3;
const MAX_STOPPED_HELPERS = 50;

/**
 * Pre-termination validation gate result.
 * Inspired by codex-plugin-cc's stop-review-gate-hook pattern.
 */
// Re-exported from termination-gate-manager.ts for backward compatibility.
export type { TerminationGateResult, SessionTerminationGate } from './termination-gate-manager';

/** D12: Maximum time to wait for async init before operating in degraded mode. */
const INIT_TIMEOUT_MS = 30_000;

const DEFAULT_CONFIG: ContinuityConfig = {
  autoSaveEnabled: true,
  autoSaveIntervalMs: 60000, // 1 minute
  maxSnapshots: 50,
  maxTotalSnapshots: 500,
  snapshotRetentionDays: 30,
  compressOldSnapshots: true,
  resumeOnStartup: true,
  preserveToolResults: true,
  maxConversationEntries: 1000,
  maxLoadedStateFiles: 250,
  encryptOnDisk: false,
  persistSessionContent: true,
  redactToolOutputs: false
};

/**
 * Session Continuity Manager
 */
// Minimal slice of InstanceManager that captureResumeCursor needs. Avoids a
// hard import of InstanceManager (circular at module-load time).
interface InstanceManagerForContinuity {
  getAdapter(instanceId: string): unknown;
  /** Optional to preserve pre-v2 test/runtime injection compatibility. */
  getInstance?(instanceId: string): Pick<Instance, 'status'> & Partial<Pick<Instance, 'provider' | 'accountProfileId' | 'copilotAccountProfileId'>> | undefined;
}

/** Identity fields written through to the persisted session state. */
interface SessionIdentityWriteThrough {
  sessionId?: string;
  resumeCursor?: ResumeCursor | null;
  nativeResumeFailedAt?: number | null;
}

export class SessionContinuityManager extends EventEmitter {
  private continuityDir: string;
  private stateDir: string;
  private recoveryMetadataDir: string;
  private snapshotDir: string;
  private quarantineDir: string;
  private config: ContinuityConfig;
  private sessionStates = new Map<string, SessionState>();
  private dirty = new Set<string>();
  private incompleteTranscriptIds = new Set<string>();
  private dehydratedStateIds = new Set<string>();
  private stateActivityTimestamps = new Map<string, number>();
  private stateRecoveryMetadata = new Map<string, { messageCount: number; hasAssistantOutput: boolean }>();
  /** In-flight stopped-helper persistence per instance, so a take can wait out a late write. */
  private stoppedHelperWrites = new Map<string, Promise<void>>();
  private readyPromise: Promise<void>;
  private readonly finalSaves = new Set<Promise<void>>();
  /** Actual initialization settlement; recovery discovery must not use the startup timeout race. */
  private initializationPromise: Promise<void>;
  /** D12: true when initAsync did not complete within INIT_TIMEOUT_MS. */
  private initDegraded = false;
  private readonly autoSave: SessionAutoSaveCoordinator;
  private readonly persistenceEpochs = new ContinuityWriteEpochs();
  private snapshotIndex: SnapshotIndex;
  private readonly lookupIndex: SessionContinuityLookupIndex;
  /** Extracted termination gate orchestration. */
  readonly gateManager: TerminationGateManager;
  /** Extracted snapshot persistence and retention. */
  readonly snapshots: SnapshotManager;
  private instanceManager: InstanceManagerForContinuity | null = null;
  private readonly storagePaths = getProjectStoragePaths();
  private readonly persistenceOperations: SessionContinuityPersistenceOperations;

  constructor(config: Partial<ContinuityConfig> = {}, persistenceOperations: Partial<SessionContinuityPersistenceOperations> = {}) {
    super();
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.persistenceOperations = createSessionContinuityPersistenceOperations(
      persistenceOperations,
    );

    this.continuityDir = this.storagePaths.getGlobalDomainRoot('session-continuity');
    this.stateDir = path.join(this.continuityDir, 'states');
    this.recoveryMetadataDir = path.join(this.continuityDir, 'recovery-metadata');
    this.snapshotDir = path.join(this.continuityDir, 'snapshots');
    this.quarantineDir = path.join(this.continuityDir, 'quarantine');
    this.lookupIndex = new SessionContinuityLookupIndex({ stateDir: this.stateDir, metadataDir: this.recoveryMetadataDir,
      indexPath: path.join(this.continuityDir, 'lookup-index.json'), readState: (file) => this.readPayload<SessionState>(file) });

    this.snapshotIndex = new SnapshotIndex();
    this.gateManager = new TerminationGateManager();
    // Forward gate events up to the continuity manager's event bus
    this.gateManager.on('gate:blocked', (data) => this.emit('gate:blocked', data));
    this.snapshots = new SnapshotManager(
      this.snapshotDir,
      this.snapshotIndex,
      {
        writePayload: (filePath, data) => this.writePayload(filePath, data),
        readPayload: <T>(filePath: string) => this.readPayload<T>(filePath),
        migrateSessionState: (raw) => migrateSessionState(raw) as unknown as Record<string, unknown>,
      },
      {
        maxSnapshots: this.config.maxSnapshots,
        maxTotalSnapshots: this.config.maxTotalSnapshots,
        snapshotRetentionDays: this.config.snapshotRetentionDays,
      },
    );
    // Forward snapshot events
    this.snapshots.on('snapshot:created', (snapshot) => this.emit('snapshot:created', snapshot));
    this.autoSave = new SessionAutoSaveCoordinator({
      getDirtyIds: () => this.dirty,
      hasDirty: (instanceId) => this.dirty.has(instanceId),
      isLocked: (instanceId) => getSessionMutex().isLocked(instanceId),
      saveState: (instanceId) => this.queueStateSaveAsync(instanceId),
      onSaveError: (instanceId, error) => {
        logger.error('Auto-save failed', error instanceof Error ? error : undefined, { instanceId });
      },
    });
    // D12: race initAsync against a hard deadline so a hung filesystem never
    // prevents the app from starting.  Clear the timeout if init wins the race
    // so the timer doesn't fire spuriously and set initDegraded after completion.
    let initTimeoutId: ReturnType<typeof setTimeout> | undefined;
    const clearInitTimeout = (): void => {
      if (initTimeoutId !== undefined) {
        clearTimeout(initTimeoutId);
        initTimeoutId = undefined;
      }
    };
    this.initializationPromise = this.initAsync().then(
      // Handle the rejection explicitly rather than via .finally(): when the
      // timeout wins the race this branch may still settle later, and a .finally
      // would re-throw an init failure as an unhandled rejection — precisely in
      // the hung/broken-filesystem scenario this deadline exists to survive.
      () => clearInitTimeout(),
      (error) => {
        clearInitTimeout();
        this.initDegraded = true;
        logger.error(
          'Session continuity init failed — operating in degraded mode',
          error instanceof Error ? error : undefined,
        );
      },
    );
    this.readyPromise = Promise.race([
      this.initializationPromise,
      new Promise<void>((resolve) => {
        initTimeoutId = setTimeout(() => {
          initTimeoutId = undefined;
          logger.warn('Session continuity init timed out — operating in degraded mode', {
            timeoutMs: INIT_TIMEOUT_MS,
          });
          this.initDegraded = true;
          resolve();
        }, INIT_TIMEOUT_MS);
        if (typeof initTimeoutId.unref === 'function') initTimeoutId.unref();
      }),
    ]);
    registerCleanup(() => this.shutdown());
  }

  /** D12: Returns true if the init deadline fired before the filesystem finished loading. */
  isInitDegraded(): boolean {
    return this.initDegraded;
  }

  /** Recovery enumeration waits for the real initialization settlement, not the app-start deadline. */
  async waitForRecoveryDiscoveryReady(): Promise<void> { await this.initializationPromise; }

  /**
   * Async initialization — runs in the background after construction.
   */
  private async initAsync(): Promise<void> {
    await this.ensureDirectories();

    // Layer 3: Clean up orphaned tmp files before loading states
    const tmpCleanup = await cleanupContinuityOrphanedTmpFiles({ stateDir: this.stateDir,
      snapshotDir: this.snapshotDir, recoveryMetadataDir: this.recoveryMetadataDir });
    if (tmpCleanup.states.recovered.length || tmpCleanup.snapshots.recovered.length) {
      logger.info('Recovered orphaned tmp files on startup', {
        states: tmpCleanup.states.recovered.length,
        snapshots: tmpCleanup.snapshots.recovered.length,
      });
    }

    await this.loadActiveStates();
    await this.buildSnapshotIndex();
    await this.pruneOnStartup();
    this.startGlobalAutoSave();
    this.lookupIndex.start();
    this.initDegraded = false;
  }

  /**
   * Ensure required directories exist
   */
  private async ensureDirectories(): Promise<void> {
    for (const dir of [this.continuityDir, this.stateDir, this.recoveryMetadataDir, this.snapshotDir, this.quarantineDir]) {
      await fs.promises.mkdir(dir, { recursive: true });
    }
  }

  private getStateActivityTimestamp(state: SessionState): number {
    return Math.max(
      this.stateActivityTimestamps.get(state.instanceId) ?? 0,
      state.lastWriteTimestamp ?? 0,
      getLastConversationTimestamp(state),
    );
  }

  private dehydrateLoadedState(state: SessionState): SessionState {
    const normalized = normalizeStateForContinuity(state, this.config.redactToolOutputs);
    this.stateActivityTimestamps.set(
      normalized.instanceId,
      Math.max(normalized.lastWriteTimestamp ?? 0, getLastConversationTimestamp(normalized)),
    );
    this.stateRecoveryMetadata.set(normalized.instanceId, {
      messageCount: normalized.conversationHistory.length,
      hasAssistantOutput: normalized.conversationHistory.some((entry) => entry.role === 'assistant'),
    });
    return {
      ...normalized,
      conversationHistoryComplete: false, // Proof requires the material discarded from this in-memory stub.
      conversationHistory: [],
    };
  }

  private async hydrateTrackedState(instanceId: string, state: SessionState): Promise<SessionState> {
    if (!this.dehydratedStateIds.has(instanceId)) {
      return state;
    }

    const loaded = await this.loadStateFromDiskByIdentifier(instanceId);
    if (!loaded) throw new Error('Session continuity transcript is unavailable; recovery was not started.');

    const normalized = normalizeStateForContinuity(loaded, this.config.redactToolOutputs);
    if (this.incompleteTranscriptIds?.has(instanceId)) { normalized.conversationHistoryOriginKnown = false; normalized.conversationHistoryComplete = false; }

    this.sessionStates.delete(instanceId);
    this.sessionStates.set(normalized.instanceId, normalized);
    this.dehydratedStateIds.delete(instanceId);
    this.dehydratedStateIds.delete(normalized.instanceId);
    this.stateActivityTimestamps.delete(instanceId);
    this.stateActivityTimestamps.delete(normalized.instanceId);
    this.stateRecoveryMetadata.delete(instanceId);
    this.stateRecoveryMetadata.delete(normalized.instanceId);
    return normalized;
  }

  private findTrackedStateByIdentifier(identifier: string): {
    instanceId: string;
    state: SessionState;
  } | null {
    const normalized = normalizeLookupIdentifier(identifier);
    if (!normalized) {
      return null;
    }

    const exact = this.sessionStates.get(normalized);
    if (exact) {
      return {
        instanceId: normalized,
        state: exact,
      };
    }

    for (const [instanceId, state] of this.sessionStates.entries()) {
      if (getStateLookupKeys(state).includes(normalized)) {
        return { instanceId, state };
      }
    }

    return null;
  }

  private async loadStateFromDiskByIdentifier(identifier: string): Promise<SessionState | null> {
    const normalized = normalizeLookupIdentifier(identifier);
    if (!normalized) {
      return null;
    }

    try {
      const state = await this.lookupIndex.find(normalized);
      return state ? normalizeStateForContinuity(state, this.config.redactToolOutputs) : null;
    } catch (error) {
      logger.error('Failed to scan session state directory for identifier lookup', error instanceof Error ? error : undefined, {
        stateDir: this.stateDir,
        identifier: normalized,
      });
      return null;
    }
  }

  private async selectStateFilesForStartup(files: string[]): Promise<string[]> {
    const stateFiles = files.filter((file) => file.endsWith('.json'));
    const maxLoadedStateFiles = Math.floor(this.config.maxLoadedStateFiles);
    if (
      !Number.isFinite(maxLoadedStateFiles)
      || maxLoadedStateFiles <= 0
      || stateFiles.length <= maxLoadedStateFiles
    ) {
      return stateFiles;
    }

    const metas = await Promise.all(
      stateFiles.map(async (file) => {
        try {
          const stat = await fs.promises.stat(path.join(this.stateDir, file));
          return { file, mtimeMs: stat.mtimeMs };
        } catch {
          return { file, mtimeMs: 0 };
        }
      }),
    );

    metas.sort((left, right) => {
      const byMtime = right.mtimeMs - left.mtimeMs;
      return byMtime !== 0 ? byMtime : left.file.localeCompare(right.file);
    });

    logger.info('Session state startup load capped', {
      total: stateFiles.length,
      loaded: maxLoadedStateFiles,
      skipped: stateFiles.length - maxLoadedStateFiles,
    });

    return metas.slice(0, maxLoadedStateFiles).map((meta) => meta.file);
  }

  /**
   * Load active session states from disk
   */
  private async loadActiveStates(): Promise<void> {
    let files: string[];
    try {
      files = await fs.promises.readdir(this.stateDir);
    } catch (error) {
      logger.error('Failed to read session state directory', error instanceof Error ? error : undefined, {
        stateDir: this.stateDir,
      });
      return;
    }
    const stateFiles = await this.selectStateFilesForStartup(files);
    let loaded = 0;
    let failed = 0;
    let recoveryMetadataWriteFailures = 0;
    for (const file of stateFiles) {
      const filePath = path.join(this.stateDir, file);
      const data = await this.readPayload<SessionState>(filePath);
      if (data) {
        let normalized: SessionState;
        try { normalized = normalizeStateForContinuity(data, this.config.redactToolOutputs); }
        catch {
          failed++; logger.warn('Skipped session state with invalid settings', { file }); continue;
        }
        if (shouldRewriteNormalizedState(data, normalized)) {
          await this.writePayload(filePath, normalized);
          try {
            const stateStat = await this.persistenceOperations.statStateFile(filePath);
            await this.writePayload(path.join(this.recoveryMetadataDir, file),
              buildBoundContinuityRecoveryMetadata(normalized, stateStat));
          } catch {
            recoveryMetadataWriteFailures++;
          }
          logger.info('Normalized legacy session state file', {
            file,
            instanceId: normalized.instanceId,
            originalEntries: data.conversationHistory.length,
            normalizedEntries: normalized.conversationHistory.length,
          });
        }
        this.sessionStates.set(normalized.instanceId, this.dehydrateLoadedState(normalized));
        this.dehydratedStateIds.add(normalized.instanceId);
        loaded++;
        // Diagnostic: warn if last write was very recent (possible crash during save)
        if (normalized.lastWriteTimestamp && Date.now() - normalized.lastWriteTimestamp < 5000) {
          logger.warn('Session state has very recent write timestamp — possible crash during save', {
            instanceId: normalized.instanceId,
            lastWriteSource: normalized.lastWriteSource,
            ageMs: Date.now() - normalized.lastWriteTimestamp,
          });
        }
      } else {
        failed++;
        logger.warn('Skipped unloadable session state file', { file, filePath });
      }
    }
    if (recoveryMetadataWriteFailures > 0) logger.warn('Failed to update recovery metadata after state normalization', { failed: recoveryMetadataWriteFailures });
    if (loaded > 0 || failed > 0) {
      logger.info('Session states loaded', { loaded, failed, total: loaded + failed });
    }
  }

  /**
   * Build the in-memory snapshot index from disk
   */
  private async buildSnapshotIndex(): Promise<void> {
    try {
      const files = await fs.promises.readdir(this.snapshotDir);
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        const filePath = path.join(this.snapshotDir, file);
        try {
          const data = await this.readPayload<SessionSnapshot>(filePath);
          if (data) {
            this.snapshotIndex.add({
              id: data.id,
              instanceId: data.instanceId || data.state.instanceId,
              sessionId: data.sessionId,
              historyThreadId: data.historyThreadId || data.state.historyThreadId,
              timestamp: data.timestamp,
              messageCount: data.metadata.messageCount,
              schemaVersion: data.schemaVersion ?? CURRENT_SESSION_SCHEMA_VERSION,
              // LT-136: carry the real name/description/trigger through the
              // startup rebuild too, not just the in-process create path.
              name: data.name,
              description: data.description,
              trigger: data.metadata.trigger,
            });
          }
        } catch (error) {
          logger.warn('Failed to index snapshot file', { file, error: error instanceof Error ? error.message : String(error) });
        }
      }
    } catch (error) {
      logger.error('Failed to build snapshot index', error instanceof Error ? error : undefined);
    }
  }

  /**
   * Start the global auto-save timer
   */
  private startGlobalAutoSave(): void {
    this.autoSave.start(this.config);
  }

  /**
   * Start tracking a session for continuity
   */
  async startTracking(instance: Instance): Promise<void> {
    await this.readyPromise;
    if (this.sessionStates.has(instance.id) && !this.dehydratedStateIds.has(instance.id)) return;
    const state = this.instanceToState(instance);
    if (this.incompleteTranscriptIds?.has(instance.id)) state.conversationHistoryOriginKnown = false;
    this.sessionStates.set(instance.id, state);
    this.stateActivityTimestamps.set(instance.id, Math.max(instance.lastActivity, getLastConversationTimestamp(state)));
    this.dirty.add(instance.id);
    try {
      this.emit('tracking:started', { instanceId: instance.id });
      this.appendSessionEvent(instance.id, 'tracking_started', {
        workingDirectory: state.workingDirectory,
        provider: state.provider ?? 'unknown',
      });
    } catch (error) {
      await this.discardTracking(instance.id);
      throw error;
    }
  }
  /** Roll back private recovery tracking without save, archive, gates, or lifecycle events. */
  async discardTracking(instanceId: string): Promise<void> {
    await this.readyPromise;
    this.autoSave.clearPendingAutoSaveTimer(instanceId);
    await discardContinuityTracking(instanceId, [this.sessionStates, this.dehydratedStateIds, this.stateActivityTimestamps, this.stateRecoveryMetadata, this.dirty, this.incompleteTranscriptIds],
    [this.stateDir, this.recoveryMetadataDir]);
    this.lookupIndex.remove(instanceId);
  }

  /**
   * Register a pre-termination validation gate.
   *
   * Gates are evaluated (in order) when `stopTracking()` is called.
   * If any gate returns `{ pass: false }`, a `'gate:blocked'` event is emitted
   * but termination proceeds (gates are advisory — we never hang shutdown).
   *
   * Wire multi-verification, debate, or code-review as gates to get
   * visibility into whether changes pass quality checks before teardown.
   */
  registerTerminationGate(gate: SessionTerminationGate): void {
    this.gateManager.registerGate(gate);
  }

  unregisterTerminationGate(name: string): void {
    this.gateManager.unregisterGate(name);
  }

  private async runTerminationGates(state: SessionState): Promise<TerminationGateResult[]> {
    return this.gateManager.runGates(state);
  }

  /** Removal and the dashboard refresh can both run before the final save finishes. */
  async waitForFinalSaves(): Promise<void> {
    await Promise.allSettled(this.finalSaves);
  }

  stopTracking(instanceId: string, archive = false): Promise<void> {
    const stop = this.finishTracking(instanceId, archive);
    if (archive) {
      this.finalSaves.add(stop);
      void stop.finally(() => this.finalSaves.delete(stop)).catch((error: unknown) => {
        logger.warn('Failed to finish session tracking', { instanceId, ...errorDiagnostic(error) });
      });
    }
    return stop;
  }

  private async finishTracking(instanceId: string, archive: boolean): Promise<void> {
    await this.readyPromise;
    this.autoSave.clearPendingAutoSaveTimer(instanceId);

    // Run termination gates before teardown
    const trackedState = this.sessionStates.get(instanceId);
    const state = trackedState ? await this.hydrateTrackedState(instanceId, trackedState) : undefined;
    if (state && this.gateManager.hasGates) {
      const gateResults = await this.runTerminationGates(state);
      const blocked = gateResults.filter((r) => !r.pass);
      if (blocked.length > 0) {
        this.emit('gate:summary', {
          instanceId,
          totalGates: gateResults.length,
          blocked: blocked.length,
          reasons: blocked.map((r) => r.reason).filter(Boolean),
        });
      }
    }

    // Final save before stopping
    if (this.dirty.has(instanceId)) {
      await this.saveStateAsync(instanceId);
    }

    if (state) {
      this.appendSessionEvent(instanceId, 'tracking_stopped', {
        archived: archive,
      });
    }

    if (!archive) {
      // Remove state file
      const stateFile = path.join(this.stateDir, `${instanceId}.json`);
      try {
        await fs.promises.access(stateFile);
        await fs.promises.unlink(stateFile);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      await fs.promises.unlink(path.join(this.recoveryMetadataDir, `${instanceId}.json`)).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
      this.lookupIndex.remove(instanceId);
      this.sessionStates.delete(instanceId);
      this.dehydratedStateIds.delete(instanceId);
      this.stateActivityTimestamps.delete(instanceId);
      this.stateRecoveryMetadata.delete(instanceId);
      this.incompleteTranscriptIds?.delete(instanceId);
    }

    this.emit('tracking:stopped', { instanceId, archived: archive });
  }

  /**
   * Terminate all instances belonging to a logical session.
   *
   * Inspired by codex-plugin-cc's session lifecycle hook which tags every job
   * with a sessionId and cleans up only matching jobs on session end.
   *
   * @param sessionId  The logical session identifier (e.g. CLI session or Codex thread group)
   * @param options    Control archival and parallelism
   * @returns The instance IDs that were stopped
   */
  async terminateSession(
    sessionId: string,
    options: { archive?: boolean } = {},
  ): Promise<string[]> {
    await this.readyPromise;
    const { archive = true } = options;

    // Find all instances belonging to this session
    const instanceIds: string[] = [];
    for (const [instanceId, state] of this.sessionStates.entries()) {
      if (state.sessionId === sessionId) {
        instanceIds.push(instanceId);
      }
    }

    if (instanceIds.length === 0) {
      logger.debug('No instances found for session', { sessionId });
      return [];
    }

    logger.info('Terminating session', {
      sessionId,
      instanceCount: instanceIds.length,
      archive,
    });

    // Stop tracking in parallel — gates run for each instance
    const results = await Promise.allSettled(
      instanceIds.map((id) => this.stopTracking(id, archive)),
    );

    // Log any failures (but don't block — fail-open)
    for (let i = 0; i < results.length; i++) {
      const result = results[i];
      if (result.status === 'rejected') {
        logger.warn('Failed to stop tracking instance during session termination', {
          instanceId: instanceIds[i],
          sessionId,
          error: result.reason instanceof Error ? result.reason.message : String(result.reason),
        });
      }
    }

    this.emit('session:terminated', {
      sessionId,
      instanceIds,
      failedCount: results.filter((r) => r.status === 'rejected').length,
    });

    return instanceIds;
  }

  /**
   * Update session state (call after each significant change)
   */
  async updateState(instanceId: string, updates: Partial<SessionState>): Promise<void> {
    await this.readyPromise;
    const trackedState = this.sessionStates.get(instanceId);
    if (!trackedState) return;
    const state = await this.hydrateTrackedState(instanceId, trackedState);

    const normalizedUpdates: Partial<SessionState> = { ...updates };
    delete normalizedUpdates.sessionOwnership;
    if ('additionalDirectories' in updates || updates.provider !== undefined) {
      normalizedUpdates.additionalDirectories = normalizeOpenCodeAdditionalDirectories('additionalDirectories' in updates ? updates.additionalDirectories : state.additionalDirectories, updates.provider ?? state.provider);
    }
    const nextSessionId = normalizeLookupIdentifier(normalizedUpdates.sessionId);
    if (normalizedUpdates.sessionId !== undefined) {
      normalizedUpdates.sessionId = nextSessionId ?? undefined;
      const currentSessionId = normalizeLookupIdentifier(state.sessionId);
      if (
        nextSessionId
        && nextSessionId !== currentSessionId
        && normalizedUpdates.nativeResumeFailedAt === undefined
      ) {
        state.nativeResumeFailedAt = null;
      }
    }

    if (normalizedUpdates.historyThreadId !== undefined) {
      normalizedUpdates.historyThreadId =
        normalizeLookupIdentifier(normalizedUpdates.historyThreadId) ?? undefined;
    }

    if ('conversationHistory' in updates || ['provider', 'accountProfileId', 'copilotAccountProfileId'].some((key) => key in updates && updates[key as keyof SessionState] !== state[key as keyof SessionState])) this.markConversationIncomplete(instanceId);
    if ('conversationHistoryComplete' in normalizedUpdates) normalizedUpdates.conversationHistoryComplete = state.conversationHistoryComplete === true && normalizedUpdates.conversationHistoryComplete === true;
    if ('conversationHistoryOriginKnown' in normalizedUpdates) normalizedUpdates.conversationHistoryOriginKnown = state.conversationHistoryOriginKnown === true && normalizedUpdates.conversationHistoryOriginKnown === true;
    Object.assign(state, normalizedUpdates);
    this.dirty.add(instanceId);
    this.appendSessionEvent(instanceId, 'state_updated', normalizedUpdates as Record<string, unknown>);

    this.emit('state:updated', { instanceId, updates: normalizedUpdates });
    // A crash before the next autosave must not change History ownership or hide a request for help.
    if (normalizedUpdates.parentId !== undefined || 'throwawayAttentionStatus' in normalizedUpdates
      || (normalizedUpdates.automation && 'throwaway' in normalizedUpdates.automation)) {
      await this.saveStateAsync(instanceId);
    }
  }

  /** Content loss is permanent for this capture; a shorter retained tail cannot prove completeness. */
  markConversationIncomplete(instanceId: string): void {
    (this.incompleteTranscriptIds ??= new Set<string>()).add(instanceId); this.persistenceEpochs?.advance(instanceId);
    const state = this.sessionStates.get(instanceId);
    if (state) { state.conversationHistoryOriginKnown = false; state.conversationHistoryComplete = false; this.dirty.add(instanceId); }
  }
  captureConversationCheckpoint(instanceId: string): number { return this.persistenceEpochs.capture(instanceId); }
  /** Must succeed durably before any provider prompt can advance the native transcript. */
  async prepareForProviderTurn(instanceId: string): Promise<void> {
    await this.readyPromise;
    const tracked = this.sessionStates.get(instanceId);
    if (!tracked) return;
    const state = await this.hydrateTrackedState(instanceId, tracked);
    if (updateContinuityCaptureIdentity(state, this.instanceManager?.getInstance?.(instanceId))) this.markConversationIncomplete(instanceId);
    this.persistenceEpochs.advance(instanceId);
    for (let attempt = 0; ; attempt++) {
      const latest = this.sessionStates.get(instanceId);
      if (!latest) throw new Error('Unable to save incomplete transcript barrier; provider input was not sent.');
      latest.conversationHistoryTurnStarted = true; latest.conversationHistoryComplete = false;
      this.dirty.add(instanceId);
      const epoch = this.persistenceEpochs.capture(instanceId);
      if (await this.persistState(instanceId, epoch)) return;
      // A stale epoch means a concurrent writer fenced this attempt out and the
      // newer write supersedes it, so retry the barrier against the fresh epoch.
      // A current epoch means the write itself failed; retrying cannot help.
      if (this.persistenceEpochs.isCurrent(instanceId, epoch) || attempt + 1 >= PROVIDER_TURN_BARRIER_MAX_ATTEMPTS) {
        throw new Error('Unable to save incomplete transcript barrier; provider input was not sent.');
      }
    }
  }

  /** Called by the ordered continuity queue after the turn's content tasks have drained. */
  async checkpointCompleteConversation(instanceId: string, epoch: number): Promise<void> {
    await this.readyPromise;
    if (!this.persistenceEpochs.isCurrent(instanceId, epoch)) return;
    const tracked = this.sessionStates.get(instanceId);
    if (!tracked) return;
    const state = await this.hydrateTrackedState(instanceId, tracked);
    if (!this.persistenceEpochs.isCurrent(instanceId, epoch)) return;
    state.conversationHistoryComplete = this.config.persistSessionContent && state.conversationHistoryOriginKnown === true && !this.incompleteTranscriptIds?.has(instanceId);
    this.dirty.add(instanceId);
    if (!await this.persistState(instanceId, epoch) && this.persistenceEpochs.isCurrent(instanceId, epoch)) {
      const current = this.sessionStates.get(instanceId);
      if (current) current.conversationHistoryComplete = false;
      this.dirty.add(instanceId);
      throw new Error('Unable to save settled transcript checkpoint.');
    }
  }

  handleSystemSuspend(): void {
    logger.info('Session auto-save timer noted system suspend', {
      dirtyCount: this.dirty.size,
      pendingTimers: this.autoSave.pendingCount,
    });
  }

  handleSystemResume(graceMs = DEFAULT_RESUME_AUTOSAVE_GRACE_MS): void {
    const normalizedGraceMs = Math.max(0, graceMs);
    const deferredUntil = this.autoSave.defer(normalizedGraceMs);

    logger.info('Session auto-save deferred after system resume', {
      graceMs: normalizedGraceMs,
      deferredUntil,
      dirtyCount: this.dirty.size,
      pendingTimers: this.autoSave.pendingCount,
    });
  }

  /**
   * Add a conversation entry. Returns whether it was stored — false when
   * content persistence is off, the instance is untracked, or redaction drops it.
   */
  async addConversationEntry(instanceId: string, entry: ConversationEntry): Promise<boolean> {
    await this.readyPromise;
    if (!this.config.persistSessionContent) { this.markConversationIncomplete(instanceId); return false; }
    const trackedState = this.sessionStates.get(instanceId);
    if (!trackedState) return false;
    const state = await this.hydrateTrackedState(instanceId, trackedState);

    // This runs for every user/assistant/tool_use/tool_result message, so it
    // appends and trims in place. The stored history was normalized by the
    // previous call, so the only possible duplicate id is the one being
    // appended — re-normalizing the whole array (an object spread per entry
    // plus a rebuilt Map) would be pure waste on a hot path.
    const normalizedEntry = normalizeConversationEntryForPersistence(
      entry,
      this.config.redactToolOutputs,
    );
    if (!normalizedEntry) { this.markConversationIncomplete(instanceId); return false; }
    state.conversationHistoryComplete = false;
    const history = state.conversationHistory;
    const duplicateIndex = normalizedEntry.id
      ? findLastIndexById(history, normalizedEntry.id)
      : -1;
    if (duplicateIndex >= 0) {
      history[duplicateIndex] = normalizedEntry;
    } else {
      history.push(normalizedEntry);
    }

    this.stateActivityTimestamps.set(instanceId, entry.timestamp);
    this.appendSessionEvent(instanceId, 'conversation_entry', {
      role: entry.role,
      timestamp: entry.timestamp,
    });

    // Bound the persisted record. This is local bookkeeping only — it does not
    // touch the provider's context, so it is deliberately silent: it emits no
    // display marker and no compaction event. The previous implementation ran a
    // context-pressure policy here and rendered a "Context compacted" card,
    // which read as a provider compaction it never performed.
    const maxEntries = Math.max(1, this.config.maxConversationEntries);
    if (history.length > maxEntries) {
      // splice, not slice: at steady state this runs on every message, and
      // slice would allocate a fresh `maxEntries`-length array each time.
      history.splice(0, history.length - maxEntries);
      this.markConversationIncomplete(instanceId);
    }

    this.stateRecoveryMetadata.delete(instanceId);

    this.dirty.add(instanceId);
    return true;
  }

  /**
   * Persist helper agents that stopped with the session so a resume can report
   * and continue them. Scalar metadata only: unlike conversation content it is
   * persisted regardless of `persistSessionContent`. Merges by `toolUseId`
   * (newer entries win) and keeps the newest {@link MAX_STOPPED_HELPERS}. The
   * save completes before returning, so it lands before any later shutdown
   * write. Never throws — an unrecorded helper must not abort a stop.
   *
   * This and {@link takeStoppedHelpers} write with `persistState`, never the
   * save queue: restart and runtime changes call both while holding the
   * non-reentrant session lock, which a queued save would wait on.
   */
  async persistStoppedHelpers(instanceId: string, helpers: StoppedHelper[]): Promise<boolean> {
    if (helpers.length === 0) return false;
    const write = this.writeStoppedHelpers(instanceId, helpers);
    const settled = write.then(() => undefined, () => undefined);
    this.stoppedHelperWrites.set(instanceId, settled);
    try {
      return await write;
    } finally {
      if (this.stoppedHelperWrites.get(instanceId) === settled) this.stoppedHelperWrites.delete(instanceId);
    }
  }

  private async writeStoppedHelpers(instanceId: string, helpers: StoppedHelper[]): Promise<boolean> {
    try {
      await this.readyPromise;
      const trackedState = this.sessionStates.get(instanceId);
      if (!trackedState) return false;
      const state = await this.hydrateTrackedState(instanceId, trackedState);
      const merged = new Map<string, StoppedHelper>();
      for (const helper of state.stoppedHelpers ?? []) merged.set(helper.toolUseId, helper);
      for (const helper of helpers) merged.set(helper.toolUseId, helper);
      state.stoppedHelpers = [...merged.values()]
        .sort((a, b) => a.lastActivityAt - b.lastActivityAt)
        .slice(-MAX_STOPPED_HELPERS);
      this.dirty.add(instanceId);
      await this.persistState(instanceId);
      return true;
    } catch (error) {
      logger.warn('Could not persist stopped helper agents', { instanceId, ...errorDiagnostic(error) });
      return false;
    }
  }

  /**
   * One-shot take of the stopped-helper list for the resume about to deliver
   * the carry-on notice. Waits out any in-flight persistence first (an
   * unexpected-exit stop can still be hydrating), clears the stored list as it
   * takes it, and returns it. Null when nothing is stored, so no caller
   * announces an empty list and no second take repeats the notice. Never
   * throws; once taken the helpers are returned even if the clear cannot be
   * saved, so the notice is never lost with its list.
   */
  async takeStoppedHelpers(instanceId: string): Promise<StoppedHelper[] | null> {
    let helpers: StoppedHelper[];
    try {
      await this.stoppedHelperWrites.get(instanceId);
      await this.readyPromise;
      const trackedState = this.sessionStates.get(instanceId);
      if (!trackedState) return null;
      const state = await this.hydrateTrackedState(instanceId, trackedState);
      helpers = takeStoppedHelpersFromState(state);
    } catch (error) {
      logger.warn('Could not read stopped helper agents', { instanceId, ...errorDiagnostic(error) });
      return null;
    }
    if (helpers.length === 0) return null;
    this.dirty.add(instanceId);
    try {
      await this.persistState(instanceId);
    } catch (error) {
      logger.warn('Could not save the stopped-helper take', { instanceId, ...errorDiagnostic(error) });
    }
    return helpers;
  }

  /**
   * Patch a stored entry. When it is missing and `fallback` is given, the
   * fallback is added instead — unless it is older than the oldest retained
   * entry, in which case history already trimmed it and it stays gone.
   * Returns whether an entry was patched or added.
   */
  async patchConversationEntry(
    instanceId: string,
    entryId: string,
    patch: Partial<Omit<ConversationEntry, 'id'>>,
    fallback?: ConversationEntry,
  ): Promise<boolean> {
    await this.readyPromise;
    if (!this.config.persistSessionContent) { this.markConversationIncomplete(instanceId); return false; }
    const trackedState = this.sessionStates.get(instanceId);
    if (!trackedState) return false;
    const state = await this.hydrateTrackedState(instanceId, trackedState);
    const entry = state.conversationHistory.find((candidate) => candidate.id === entryId);
    if (!entry) {
      const oldest = state.conversationHistory[0];
      if (!fallback || (oldest && fallback.timestamp < oldest.timestamp)) return false;
      return this.addConversationEntry(instanceId, fallback);
    }
    Object.assign(entry, cloneConversationEntryPatch(entry, patch));
    state.conversationHistoryComplete = false;
    this.stateRecoveryMetadata.delete(instanceId);
    this.dirty.add(instanceId);
    return true;
  }

  /**
   * Create a named snapshot
   */
  async createSnapshot(
    instanceId: string,
    name?: string,
    description?: string,
    trigger: 'auto' | 'manual' | 'checkpoint' = 'manual',
  ): Promise<SessionSnapshot | null> {
    await this.readyPromise;
    const trackedState = this.sessionStates.get(instanceId);
    if (!trackedState) return null;
    const state = await this.hydrateTrackedState(instanceId, trackedState);
    const snapshot = await this.snapshots.createSnapshot(
      state, instanceId, name, description, trigger,
      (v) => normalizeLookupIdentifier(v),
    );
    if (snapshot) {
      this.appendSessionEvent(instanceId, 'snapshot_created', {
        snapshotId: snapshot.id,
        trigger,
      });
    }
    return snapshot;
  }

  /**
   * List available snapshots for a session — synchronous, uses index.
   */
  listSnapshots(identifier?: string): SessionSnapshot[] {
    return this.snapshots.listSnapshots(identifier);
  }

  /**
   * Get resumable sessions (sessions with saved state)
   */
  async getResumableSessions(): Promise<SessionState[]> {
    await this.readyPromise;
    return Array.from(this.sessionStates.values()).sort(
      (a, b) => this.getStateActivityTimestamp(b) - this.getStateActivityTimestamp(a)
    );
  }

  /**
   * Resume a session from saved state
   */
  async resumeSession(
    identifier: string,
    options: ResumeOptions = {}
  ): Promise<SessionState | null> {
    await this.readyPromise;
    let state: SessionState | null = null;

    // Load from specific snapshot if specified
    if (options.fromSnapshot) {
      const snapshot = await this.loadSnapshot(options.fromSnapshot);
      if (snapshot) {
        state = snapshot.state;
      }
    } else {
      // Load from current state
      const tracked = this.findTrackedStateByIdentifier(identifier);
      state = tracked ? await this.hydrateTrackedState(tracked.instanceId, tracked.state) : null;

      if (!state) {
        const loaded = await this.loadStateFromDiskByIdentifier(identifier);
        if (loaded) {
          state = loaded;
          this.sessionStates.set(loaded.instanceId, loaded);
        }
      }
    }

    if (!state) return null;

    // Layer 2: Validate transcript integrity
    if (state.conversationHistory.length > 0) {
      const repairResult = validateTranscript(state.conversationHistory);
      if (repairResult.status === 'repaired') {
        state.conversationHistory = repairResult.entries;
        this.markConversationIncomplete(state.instanceId);
        // Persist the repair, or it is redone on every resume. A snapshot's
        // state is not the tracked record, so only the tracked one is saved.
        if (this.sessionStates.get(state.instanceId) === state) {
          this.stateRecoveryMetadata.delete(state.instanceId);
          this.dirty.add(state.instanceId);
        }
        logger.info('Transcript repaired during resume', {
          identifier,
          repairs: repairResult.repairs,
        });
      }
    }

    // Apply resume options
    const resumedState = normalizeStateForContinuity(state, this.config.redactToolOutputs);

    if (options.restoreMessages === false) {
      resumedState.conversationHistory = [];
      resumedState.conversationHistoryComplete = false;
      resumedState.conversationHistoryOriginKnown = false;
    }

    if (options.restoreContext === false) {
      resumedState.contextUsage = { used: 0, total: state.contextUsage.total };
    }

    if (options.restoreTasks === false) {
      resumedState.pendingTasks = [];
    }

    if (options.restoreEnvironment === false) {
      resumedState.environmentVariables = {};
    }

    // If persisted cursor exists and is fresh (< 7 days), use it for native resume
    const CURSOR_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
    if (state.resumeCursor
        && state.resumeCursor.capturedAt > Date.now() - CURSOR_MAX_AGE_MS) {
      // Pass cursor threadId as the sessionId for the adapter
      resumedState.sessionId = state.resumeCursor.threadId;
      logger.info('Using persisted resume cursor', {
        threadId: state.resumeCursor.threadId,
        scanSource: state.resumeCursor.scanSource,
        age: Date.now() - state.resumeCursor.capturedAt,
      });
    }

    this.emit('session:resumed', { identifier, state: resumedState, options });
    return resumedState;
  }

  async markNativeResumeFailed(identifier: string, failedAt = Date.now()): Promise<boolean> {
    await this.readyPromise;
    const tracked = this.findTrackedStateByIdentifier(identifier);
    if (!tracked) {
      const loaded = await this.loadStateFromDiskByIdentifier(identifier);
      if (!loaded) {
        return false;
      }
      this.sessionStates.set(loaded.instanceId, loaded);
      loaded.nativeResumeFailedAt = failedAt;
      this.dirty.add(loaded.instanceId);
      await this.saveStateAsync(loaded.instanceId);
      return true;
    }

    const state = await this.hydrateTrackedState(tracked.instanceId, tracked.state);
    state.nativeResumeFailedAt = failedAt;
    this.dirty.add(tracked.instanceId);
    await this.saveStateAsync(tracked.instanceId);
    return true;
  }

  /**
   * Immediately persist provider identity fields to disk, bypassing the 60s autosave window.
   *
   * Call when a new sessionId or resumeCursor is confirmed so that a crash within the autosave
   * grace period cannot replay a stale session ID back to the provider (closes B4/C1).
   */
  async writeThroughIdentity(
    instanceId: string,
    identity: SessionIdentityWriteThrough,
  ): Promise<void> {
    if (!(await this.applyIdentityWriteThrough(instanceId, identity))) return;
    await this.saveStateAsync(instanceId);
  }

  /**
   * Identity write-through for callers that ALREADY hold the per-instance
   * session lock. Lock-holding lifecycle ops (respawn fresh-fallback,
   * YOLO/model/agent-mode toggles) must use this: {@link writeThroughIdentity}
   * acquires the (non-reentrant) lock inside saveStateAsync, so a holder
   * calling it self-deadlocks until the 120s timeout — surfacing as
   * "CLI not ready for input" and a dead session. This writes under the
   * lock the caller already owns.
   */
  async writeThroughIdentityLocked(
    instanceId: string,
    identity: SessionIdentityWriteThrough,
  ): Promise<void> {
    if (!(await this.applyIdentityWriteThrough(instanceId, identity))) return;
    await this.saveStateLocked(instanceId);
  }

  /**
   * Apply the identity fields to the tracked state and mark it dirty. Returns
   * false when there is no tracked state for the instance (nothing to write).
   * Shared by the acquiring and lock-held write-through paths.
   */
  private async applyIdentityWriteThrough(
    instanceId: string,
    identity: SessionIdentityWriteThrough,
  ): Promise<boolean> {
    await this.readyPromise;
    const trackedState = this.sessionStates.get(instanceId);
    if (!trackedState) return false;
    const state = await this.hydrateTrackedState(instanceId, trackedState);

    if (state.resumeCursor && (identity.sessionId !== undefined && identity.sessionId !== state.resumeCursor.threadId
      || 'resumeCursor' in identity && identity.resumeCursor?.threadId !== state.resumeCursor.threadId)) this.markConversationIncomplete(instanceId);
    if (identity.sessionId !== undefined) {
      const normalized = normalizeLookupIdentifier(identity.sessionId);
      state.sessionId = normalized ?? undefined;
    }
    if ('resumeCursor' in identity) {
      state.resumeCursor = identity.resumeCursor;
    }
    if (identity.nativeResumeFailedAt !== undefined) {
      state.nativeResumeFailedAt = identity.nativeResumeFailedAt;
    }

    this.dirty.add(instanceId);
    this.appendSessionEvent(instanceId, 'identity_write_through', identity as Record<string, unknown>);
    return true;
  }

  /**
   * Append a turn lifecycle event to the session event log (turn journal, §4.C).
   * Fire-and-forget: called by SessionTurnSupervisor; must not block the main path.
   */
  logTurnEvent(instanceId: string, type: string, payload: Record<string, unknown>): void {
    this.appendSessionEvent(instanceId, `turn_${type}`, payload);
  }

  /**
   * Get transcript for a session
   */
  async getTranscript(
    instanceId: string,
    format: 'json' | 'markdown' | 'text' = 'markdown'
  ): Promise<string> {
    await this.readyPromise;
    const trackedState = this.sessionStates.get(instanceId);
    if (!trackedState) return '';
    const state = await this.hydrateTrackedState(instanceId, trackedState);

    switch (format) {
      case 'json':
        return JSON.stringify(state.conversationHistory, null, 2);

      case 'markdown':
        return state.conversationHistory
          .map((entry) => {
            const roleLabel = entry.internalInput
              ? '*Harness (automated)*'
              : entry.role === 'user'
                ? '**User**'
                : entry.role === 'assistant'
                  ? '**Assistant**'
                  : entry.role === 'system'
                    ? '*System*'
                    : '*Tool*';
            const timestamp = new Date(entry.timestamp).toLocaleString();
            let content = `### ${roleLabel} (${timestamp})\n\n${entry.content}`;

            if (entry.thinking) {
              content += `\n\n<details>\n<summary>Thinking</summary>\n\n${entry.thinking}\n\n</details>`;
            }

            if (entry.toolUse) {
              content += `\n\n**Tool:** ${entry.toolUse.toolName}\n\`\`\`json\n${JSON.stringify(entry.toolUse.input, null, 2)}\n\`\`\``;
              if (entry.toolUse.output) {
                content += `\n\n**Output:**\n\`\`\`\n${entry.toolUse.output}\n\`\`\``;
              }
            }

            return content;
          })
          .join('\n\n---\n\n');

      case 'text':
      default:
        return state.conversationHistory
          .map((entry) => {
            const role = entry.role.toUpperCase();
            const time = new Date(entry.timestamp).toLocaleString();
            return `[${time}] ${role}:\n${entry.content}`;
          })
          .join('\n\n');
    }
  }

  /**
   * Export session for external storage/sharing
   */
  async exportSession(
    instanceId: string
  ): Promise<{ state: SessionState; snapshots: SessionSnapshot[] } | null> {
    await this.readyPromise;
    const trackedState = this.sessionStates.get(instanceId);
    if (!trackedState) return null;
    const state = await this.hydrateTrackedState(instanceId, trackedState);

    let stateClone: SessionState;
    try {
      stateClone = structuredClone(state);
    } catch {
      stateClone = JSON.parse(JSON.stringify(state)) as SessionState;
    }

    const snapshots = this.listSnapshots(instanceId);

    return {
      state: stateClone,
      snapshots
    };
  }

  /**
   * Import a session from exported data
   */
  async importSession(
    data: { state: SessionState; snapshots?: SessionSnapshot[] },
    newInstanceId?: string
  ): Promise<string> {
    await this.readyPromise;
    const instanceId = newInstanceId || data.state.instanceId;
    const state = normalizeStateForContinuity({ ...data.state, instanceId, sessionOwnership: undefined, conversationHistoryOriginKnown: false, conversationHistoryComplete: false }, this.config.redactToolOutputs);

    this.sessionStates.set(instanceId, state);
    await this.saveStateAsync(instanceId);

    // Import snapshots if provided
    if (data.snapshots) {
      for (const snapshot of data.snapshots) {
        const updatedSnapshot: SessionSnapshot = {
          ...snapshot,
          state: { ...snapshot.state, sessionOwnership: undefined, conversationHistoryOriginKnown: false, conversationHistoryComplete: false },
          instanceId,
          historyThreadId: snapshot.historyThreadId || state.historyThreadId,
          sessionId: snapshot.sessionId || state.sessionId,
        };
        const snapshotFile = path.join(this.snapshotDir, `${snapshot.id}.json`);
        await this.writePayload(snapshotFile, updatedSnapshot);
        this.snapshotIndex.add({
          id: updatedSnapshot.id,
          instanceId: updatedSnapshot.instanceId,
          sessionId: updatedSnapshot.sessionId,
          historyThreadId: updatedSnapshot.historyThreadId,
          timestamp: updatedSnapshot.timestamp,
          messageCount: updatedSnapshot.metadata.messageCount,
          schemaVersion: updatedSnapshot.schemaVersion ?? CURRENT_SESSION_SCHEMA_VERSION,
          // LT-136: carry the real name/description/trigger for imported
          // snapshots too, matching the create and rebuild paths.
          name: updatedSnapshot.name,
          description: updatedSnapshot.description,
          trigger: updatedSnapshot.metadata.trigger,
        });
      }
    }

    this.emit('session:imported', { instanceId });
    return instanceId;
  }

  /** Capture durable state through the shared pure projection. */
  private instanceToState(instance: Instance): SessionState {
    return instanceToContinuityState(instance, this.config);
  }

  /**
   * Async save with atomic write (tmp → fsync → rename → fsync parent)
   */
  private queueStateSaveAsync(instanceId: string): Promise<void> {
    const epoch = this.persistenceEpochs.capture(instanceId);
    return getSessionPersistenceQueue().enqueueSaveAndWait(
      instanceId,
      () => this.saveStateAsync(instanceId, epoch),
      (error) => {
        logger.error('Queued session save failed', error instanceof Error ? error : undefined, { instanceId });
      },
    );
  }

  private async saveStateAsync(instanceId: string, epoch = this.persistenceEpochs.capture(instanceId)): Promise<void> {
    if (!this.sessionStates.has(instanceId)) return;

    const release = await this.persistenceOperations.acquireSaveLock(instanceId, 'auto-save');
    try {
      await this.saveStateLocked(instanceId, epoch);
    } finally {
      release();
    }
  }

  /**
   * Write the tracked session state to disk WITHOUT acquiring the session
   * mutex. The caller MUST already hold the per-instance session lock. This is
   * the lock-free core shared by {@link saveStateAsync} (which acquires first)
   * and {@link writeThroughIdentityLocked} (invoked by operations that already
   * hold the lock). Keeping a single core avoids drift between the two paths.
   */
  private async saveStateLocked(instanceId: string, epoch = this.persistenceEpochs.capture(instanceId)): Promise<boolean> {
    // Cheap misuse guard: a *Locked write with no holder means a caller skipped
    // the lock (would reintroduce torn-cursor races). isLocked can't tell which
    // op holds it, but `false` is unambiguous misuse.
    if (!getSessionMutex().isLocked(instanceId)) {
      logger.warn('saveStateLocked invoked without the session lock held', { instanceId });
    }

    return this.persistState(instanceId, epoch);
  }

  /** Atomic file locking plus epoch checks also fence prompt barriers against older saves. */
  private async persistState(instanceId: string, epoch = this.persistenceEpochs.capture(instanceId)): Promise<boolean> {
    const trackedState = this.sessionStates.get(instanceId);
    if (!trackedState) return false;
    const state = await this.hydrateTrackedState(instanceId, trackedState);
    if (!this.persistenceEpochs.isCurrent(instanceId, epoch)) return false;

    try {
      // Capture resume cursor from adapter if available
      this.captureResumeCursor(instanceId, state); epoch = this.persistenceEpochs.capture(instanceId);
      state.lastWriteTimestamp = Date.now();
      state.lastWriteSource = 'auto-save';

      const stateFile = path.join(this.stateDir, `${instanceId}.json`);
      const normalizedState = boundSessionStateForPersistence(normalizeStateForContinuity(state, this.config.redactToolOutputs));
      this.sessionStates.set(instanceId, normalizedState);
      const isCurrent = (): boolean => this.persistenceEpochs.isCurrent(instanceId, epoch);
      const stateCommitted = await measureAsync('session.save', () =>
        this.persistenceOperations.writePayloadAtomic(
          stateFile, assertSessionStatePayloadSize(this.serializePayload(normalizedState)), isCurrent,
        ));
      if (!stateCommitted || !isCurrent()) return false;
      await this.lookupIndex.upsert(normalizedState);
      const stateStat = await this.persistenceOperations.statStateFile(stateFile);
      if (!isCurrent()) return false;
      const metadataCommitted = await this.persistenceOperations.writePayloadAtomic(
        path.join(this.recoveryMetadataDir, `${instanceId}.json`),
        this.serializePayload(buildBoundContinuityRecoveryMetadata(normalizedState, stateStat)),
        isCurrent,
      );
      if (!metadataCommitted || !isCurrent()) return false;
      this.dirty.delete(instanceId);
      this.appendSessionEvent(instanceId, 'state_saved', {
        source: state.lastWriteSource ?? 'unknown',
        timestamp: state.lastWriteTimestamp ?? Date.now(),
      });
      this.emit('state:saved', { instanceId });
      return true;
    } catch (error) {
      logger.error('Failed to save session state', error instanceof Error ? error : undefined, { instanceId });
      this.emit('state:save-error', { instanceId, error });
      return false;
    }
  }

  /**
   * Load a specific snapshot from disk
   */
  private async loadSnapshot(snapshotId: string): Promise<SessionSnapshot | null> {
    return this.snapshots.loadSnapshot(snapshotId);
  }

  /**
   * Atomic async write: tmp → fsync → rename → fsync parent dir
   */
  private async writePayload(filePath: string, data: unknown): Promise<void> {
    await this.persistenceOperations.writePayloadAtomic(filePath, this.serializePayload(data));
  }

  /**
   * Async read payload
   */
  private async readPayload<T>(filePath: string): Promise<T | null> {
    let raw: string;
    try {
      raw = await fs.promises.readFile(filePath, 'utf-8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        logger.debug('Continuity file not found', { path: filePath });
      } else {
        logger.error('Failed to read continuity file', error instanceof Error ? error : undefined, {
          path: filePath,
          errorCode: code,
        });
      }
      return null;
    }

    const result = this.deserializePayload<T>(raw, filePath);
    if (result) return result;

    // Specific case: the envelope is structurally valid but decryption failed.
    // This happens after reinstall / keychain rotation when safeStorage can
    // no longer decrypt data written by a previous install (e.g. because of
    // the `use-mock-keychain` switch or Keychain permission changes).
    // repairFile() can't detect this — the file parses as valid JSON with
    // a well-formed { encrypted: true, data: "<base64>" } envelope — so it
    // would otherwise stay in states/ and re-throw the same decrypt error on
    // every subsequent startup. Quarantine it so future startups stay clean.
    try {
      const parsedEnvelope = JSON.parse(raw) as Record<string, unknown>;
      if (
        parsedEnvelope &&
        typeof parsedEnvelope === 'object' &&
        parsedEnvelope['encrypted'] === true &&
        typeof parsedEnvelope['data'] === 'string'
      ) {
        try {
          const quarantinedPath = quarantineFile(filePath, this.quarantineDir);
          logger.warn(
            'Quarantined undecryptable session state file (likely post-reinstall safeStorage key change)',
            { original: filePath, dest: quarantinedPath },
          );
        } catch (quarantineError) {
          logger.error(
            'Failed to quarantine undecryptable session state file',
            quarantineError instanceof Error ? quarantineError : undefined,
            { path: filePath },
          );
        }
        return null;
      }
    } catch {
      // raw isn't parseable as JSON — fall through to normal repair pathway
    }

    // Deserialization failed — attempt repair (Layer 1).
    // If the repair rewrites the file, re-read it once; otherwise treat it as unrecoverable.
    try {
      const repair = repairFile(filePath, this.quarantineDir);
      if (repair.status === 'repaired') {
        logger.info('File repaired during load', { path: filePath, repairs: repair.repairs });
        const reRaw = await fs.promises.readFile(filePath, 'utf-8');
        return this.deserializePayload<T>(reRaw, filePath);
      }

      logger.warn('Session file unrecoverable', { path: filePath, status: repair.status });
    } catch (repairError) {
      logger.error('File repair itself failed', repairError instanceof Error ? repairError : undefined, {
        path: filePath,
      });
    }

    return null;
  }

  private serializePayload(data: unknown): string {
    const json = JSON.stringify(data);
    if (this.config.encryptOnDisk) {
      // Lazy access to avoid triggering Keychain usage on startup.
      // See safe-storage-accessor.ts for the why behind the indirection.
      const safeStorage = getSafeStorage();
      if (safeStorage.isEncryptionAvailable()) {
        const encrypted = safeStorage.encryptString(json).toString('base64');
        return stringifyContinuityEnvelope(true, encrypted);
      }
    }
    // Never JSON.stringify the envelope directly: `json` can be long enough to
    // abort the process (see continuity-payload-envelope.ts).
    return stringifyContinuityEnvelope(false, json);
  }

  private deserializePayload<T>(raw: string, filePath?: string): T | null {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch (error) {
      logger.error('Session file contains invalid JSON', error instanceof Error ? error : undefined, {
        filePath,
        rawLength: raw.length,
      });
      return null;
    }

    try {
      if (
        parsed &&
        typeof parsed === 'object' &&
        'encrypted' in parsed &&
        'data' in parsed
      ) {
        if (
          parsed['encrypted'] === true &&
          typeof parsed['data'] === 'string'
        ) {
          // Lazy access to avoid triggering Keychain usage on startup.
          // See safe-storage-accessor.ts for the why behind the indirection.
          const safeStorage = getSafeStorage();
          const decrypted = safeStorage.decryptString(
            Buffer.from(parsed['data'], 'base64')
          );
          return JSON.parse(decrypted) as T;
        }
        if (
          parsed['encrypted'] === false &&
          typeof parsed['data'] === 'string'
        ) {
          return JSON.parse(parsed['data']) as T;
        }
      }

      // Fallback to legacy plain JSON
      return parsed as unknown as T;
    } catch (error) {
      logger.error('Failed to decrypt/parse session payload', error instanceof Error ? error : undefined, {
        filePath,
        encrypted: parsed['encrypted'],
        dataType: typeof parsed['data'],
      });
      return null;
    }
  }

  /**
   * Cleanup old snapshots — single-pass using index.
   *
   * Three pruning strategies (in order):
   *   1. Age-based: Remove snapshots older than snapshotRetentionDays
   *   2. Per-session: Cap each session at maxSnapshots (default 50)
   *   3. Global cap: Keep total snapshot count under maxTotalSnapshots (default 500)
   *
   * Inspired by the codex-plugin-cc state pruning pattern (MAX_JOBS = 50).
   */
  private async cleanupSnapshots(instanceId: string): Promise<void> {
    return this.snapshots.cleanupSnapshots(instanceId);
  }

  private async pruneOnStartup(): Promise<void> {
    return this.snapshots.pruneOnStartup();
  }

  /**
   * Get continuity statistics
   */
  async getStats(): Promise<{
    activeSessions: number;
    totalSnapshots: number;
    diskUsageBytes: number;
    oldestSession: number | null;
    newestSession: number | null;
  }> {
    await this.readyPromise;
    let diskUsageBytes = 0;
    let oldestSession: number | null = null;
    let newestSession: number | null = null;

    // Calculate disk usage
    for (const dir of [this.stateDir, this.snapshotDir]) {
      try {
        const files = await fs.promises.readdir(dir);
        for (const file of files) {
          try {
            const stat = await fs.promises.stat(path.join(dir, file));
            diskUsageBytes += stat.size;
          } catch {
            // File may have been deleted between readdir and stat
          }
        }
      } catch (error) {
        logger.warn('Failed to calculate disk usage for session directory', { dir, error: error instanceof Error ? error.message : String(error) });
      }
    }

    // Find oldest and newest sessions
    for (const state of this.sessionStates.values()) {
      const firstTimestamp = state.conversationHistory[0]?.timestamp;
      const lastTimestamp =
        state.conversationHistory[state.conversationHistory.length - 1]
          ?.timestamp;

      if (!firstTimestamp) {
        const activityTimestamp = this.getStateActivityTimestamp(state);
        if (activityTimestamp) {
          if (oldestSession === null || activityTimestamp < oldestSession) {
            oldestSession = activityTimestamp;
          }
          if (newestSession === null || activityTimestamp > newestSession) {
            newestSession = activityTimestamp;
          }
        }
      } else {
        if (oldestSession === null || firstTimestamp < oldestSession) {
          oldestSession = firstTimestamp;
        }
      }

      if (lastTimestamp) {
        if (newestSession === null || lastTimestamp > newestSession) {
          newestSession = lastTimestamp;
        }
      }
    }

    return {
      activeSessions: this.sessionStates.size,
      totalSnapshots: this.snapshotIndex.size,
      diskUsageBytes,
      oldestSession,
      newestSession
    };
  }

  /**
   * Configure the manager
   */
  configure(config: Partial<ContinuityConfig>): void {
    this.config = { ...this.config, ...config };
    this.snapshots.updateRetentionConfig({
      maxSnapshots: this.config.maxSnapshots,
      maxTotalSnapshots: this.config.maxTotalSnapshots,
      snapshotRetentionDays: this.config.snapshotRetentionDays,
    });

    // Update global auto-save timer if interval or enabled flag changed
    if (
      config.autoSaveIntervalMs !== undefined ||
      config.autoSaveEnabled !== undefined
    ) {
      this.autoSave.reconfigure(this.config);
    }
  }

  /**
   * Cleanup and shutdown — synchronous best-effort save (Electron requirement)
   */
  shutdown(): void {
    this.autoSave.stop();
    void this.lookupIndex.close();

    // Flush any buffered event-log entries (fire-and-forget; Electron is quitting).
    void getSessionPersistenceQueue().shutdown({ drain: false });

    // Best-effort synchronous save of all dirty states
    for (const instanceId of this.dirty) {
      const state = this.sessionStates.get(instanceId);
      if (!state) continue;
      try {
        const stateFile = path.join(this.stateDir, `${instanceId}.json`);
        const boundedState = boundSessionStateForPersistence(state);
        this.sessionStates.set(instanceId, boundedState);
        const serialized = assertSessionStatePayloadSize(this.serializePayload(boundedState));
        writeContinuityPayloadSyncAtomic(stateFile, serialized);
        this.persistenceEpochs.advance(instanceId);
        writeContinuityPayloadSyncAtomic(
          path.join(this.recoveryMetadataDir, `${instanceId}.json`),
          this.serializePayload(buildBoundContinuityRecoveryMetadata(boundedState, fs.statSync(stateFile))),
        );
      } catch (error) {
        logger.error('Failed to save session state during shutdown', error instanceof Error ? error : undefined, { instanceId });
      }
    }

    // Persist resume hint for quick restart on next launch
    try {
      const states = [...this.sessionStates.values()];
      const mostRecent = states.sort((a, b) => (b.lastWriteTimestamp ?? 0) - (a.lastWriteTimestamp ?? 0))[0];
      if (mostRecent) {
        getResumeHintManager().saveHint({
          sessionId: mostRecent.sessionId ?? mostRecent.instanceId,
          instanceId: mostRecent.instanceId,
          displayName: mostRecent.displayName,
          timestamp: Date.now(),
          workingDirectory: mostRecent.workingDirectory,
          instanceCount: this.sessionStates.size,
          provider: mostRecent.provider ?? 'claude',
          model: mostRecent.modelId,
        });
      }
    } catch {
      // Best effort — never block shutdown
    }

    // Persist multi-session last-stop snapshot (C5 / §3.6) — atomic write so
    // a crash mid-write leaves the previous snapshot intact.
    try {
      const snapshotMgr = getLastStopSnapshotIfInitialized();
      if (snapshotMgr) {
        snapshotMgr.saveSnapshot(this.buildRecoverableSessionList());
      }
    } catch {
      // Best effort — never block shutdown
    }
  }

  /**
   * Return the current in-memory session state for a specific instance.
   * Used by lifecycle handlers that need the resume cursor without going through
   * disk I/O (e.g. to pass configFingerprint + resumeCursor to planSessionRecovery).
   * Returns null when the instance is not tracked.
   */
  getRetentionContext(): { stateDir: string; metadataDir: string; dirtyIds: Set<string> } {
    return { stateDir: this.stateDir, metadataDir: this.recoveryMetadataDir, dirtyIds: new Set(this.dirty) };
  }
  getTrackedInstanceIds(): Set<string> { return new Set(this.sessionStates.keys()); }
  forgetRetainedSession(instanceId: string): void {
    this.persistenceEpochs.advance(instanceId);
    this.autoSave.clearPendingAutoSaveTimer(instanceId);
    for (const cache of [this.sessionStates, this.dehydratedStateIds, this.stateActivityTimestamps, this.stateRecoveryMetadata, this.dirty, this.incompleteTranscriptIds]) cache.delete(instanceId);
  }

  getSessionState(instanceId: string): SessionState | null {
    return this.sessionStates.get(instanceId) ?? null;
  }
  async listContinuityRecoveryMetadata(modifiedSince: number, preferredInstanceIds: readonly string[] = []): Promise<ContinuityRecoveryMetadata[]> {
    await this.readyPromise;
    return listRecoveryMetadata({
      stateDir: this.stateDir, metadataDir: this.recoveryMetadataDir, modifiedSince, preferredInstanceIds,
      normalizeState: (state) => normalizeStateForContinuity(state, this.config.redactToolOutputs),
      warnSkipped: (skipped) => logger.warn('Skipped corrupt continuity recovery metadata records', { skipped }),
    });
  }
  async loadRecoveryState(sourceInstanceId: string): Promise<SessionState | null> {
    await this.readyPromise;
    const tracked = this.findTrackedStateByIdentifier(sourceInstanceId);
    if (tracked) return this.hydrateTrackedState(tracked.instanceId, tracked.state);
    return this.loadStateFromDiskByIdentifier(sourceInstanceId);
  }
  buildRecoverableSessionList(): RecoverableSessionSelectionInput[] {
    return buildRuntimeRecoverableSessionList({
      states: [...this.sessionStates.values()], dehydratedIds: this.dehydratedStateIds,
      metadata: this.stateRecoveryMetadata, getActivity: (state) => this.getStateActivityTimestamp(state),
      getInstance: (instanceId) => this.instanceManager?.getInstance?.(instanceId),
    });
  }

  /**
   * Inject the InstanceManager. Called from main process startup so that
   * captureResumeCursor() can reach the adapter without a global lookup.
   */
  setInstanceManager(im: InstanceManagerForContinuity): void {
    this.instanceManager = im;
  }

  /** Capture the adapter's resume cursor into the persisted session state. */
  private captureResumeCursor(instanceId: string, state: SessionState): void {
    if (!this.instanceManager) return; // Not wired yet — best effort only
    const previousThreadId = state.resumeCursor?.threadId;
    try {
      captureResumeCursorForState({
        adapter: this.instanceManager.getAdapter(instanceId),
        instanceId, state,
        warn: (message, metadata) => logger.warn(message, metadata),
      });
      if (previousThreadId && state.resumeCursor?.threadId !== previousThreadId) this.markConversationIncomplete(instanceId);
    } catch {
      // Best effort — don't let cursor capture fail the save
    }
  }

  private appendSessionEvent(
    instanceId: string,
    type: string,
    payload: Record<string, unknown>,
  ): void {
    const state = this.sessionStates.get(instanceId);
    if (!state) return;

    const logPath = this.storagePaths.getSessionEventLogPath(state.workingDirectory, instanceId);
    const line = JSON.stringify({ type, instanceId, timestamp: Date.now(), payload });
    getSessionPersistenceQueue().enqueueEvent(logPath, line);
  }
}

// Singleton instance
let continuityManagerInstance: SessionContinuityManager | null = null;

export function getSessionContinuityManager(): SessionContinuityManager {
  if (!continuityManagerInstance) {
    const settings = getSettingsManager();
    continuityManagerInstance = new SessionContinuityManager({
      persistSessionContent: settings.get('persistSessionContent')
    });
  }
  return continuityManagerInstance;
}

export function getSessionContinuityManagerIfInitialized(): SessionContinuityManager | null {
  return continuityManagerInstance;
}
