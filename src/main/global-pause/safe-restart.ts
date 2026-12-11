import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { GlobalPauseService } from './global-pause-service';
import { getLogger } from '../logging/logger';

const logger = getLogger('SafeRestart');

/** How long sessions get to stop and write their notes before Harness stops waiting for the notes. */
const DEFAULT_STOP_TIMEOUT_MS = 5 * 60_000;
/** After that, how long a session that will not stop gets before Harness gives up, resumes the work and refuses. */
const DEFAULT_GRACE_MS = 60_000;
/** A restart record older than this at boot belongs to a restart nobody is waiting for any more. */
const DEFAULT_FRESH_MS = 30 * 60_000;

const RecordSchema = z.object({ requesterId: z.string().min(1).max(200), requestedAt: z.number().finite() }).strict();
export type SafeRestartRecord = z.infer<typeof RecordSchema>;

/**
 * Who asked. A session (an agent, gated by the Settings switch) or James himself through a native menu or his own
 * command line, which needs no switch. The record keeps one string: the session id, or `owner:<via>`.
 */
export type SafeRestartRequester = { kind: 'session'; instanceId: string } | { kind: 'owner'; via: 'menu' | 'cli' };

const OWNER_REQUESTER_PREFIX = 'owner:';

export function safeRestartRequesterId(requester: SafeRestartRequester): string {
  return requester.kind === 'session' ? requester.instanceId : `${OWNER_REQUESTER_PREFIX}${requester.via}`;
}

/** An owner requester is not a session, so there is no session to wake with a note. */
export function isOwnerRequesterId(requesterId: string): boolean {
  return requesterId.startsWith(OWNER_REQUESTER_PREFIX);
}

export interface SafeRestartStore {
  read(): SafeRestartRecord | null;
  write(record: SafeRestartRecord): void;
  clear(): void;
}

/** One small file in the data folder: the record has to outlive the process it asked to restart. */
export function createFileSafeRestartStore(file: string): SafeRestartStore {
  return {
    read() {
      if (!existsSync(file)) return null;
      const parsed = RecordSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
      return parsed.success ? parsed.data : null;
    },
    write(record) {
      mkdirSync(dirname(file), { recursive: true });
      const temporary = `${file}.tmp`;
      writeFileSync(temporary, JSON.stringify(record), { mode: 0o600 });
      renameSync(temporary, file);
    },
    clear() { rmSync(file, { force: true }); },
  };
}

export interface SafeRestartDeps {
  pause: Pick<GlobalPauseService, 'getState' | 'pauseForRestart' | 'skipNotes' | 'abandonCollection' | 'resume' | 'addResumeNote'>;
  isEnabled(): boolean;
  store: SafeRestartStore;
  /** Quits Harness and starts it again. */
  relaunch(): void;
  now?(): number;
  stopTimeoutMs?: number;
  graceMs?: number;
  freshMs?: number;
}

export interface SafeRestartAccepted { accepted: true; message: string }

/**
 * Restarts Harness safely, using the same pause as the window's "Pause for restart": every session and queue run is
 * stopped and saved, Harness restarts, and everything is resumed. If something will not stop, nothing restarts and
 * the work is put back. An agent can ask when James has allowed it (the asking session is woken with a note either
 * way); James can always ask from the Harness or Dock menu.
 */
export class SafeRestartService {
  private running = false;

  constructor(private readonly deps: SafeRestartDeps) {}

  /**
   * Refuses at once for anything that is not safe to start; otherwise the pause carries on in the background.
   * `onRefused` hears why a restart that started was later called off (an agent is told by a wake-up note instead).
   */
  request(requester: SafeRestartRequester, onRefused?: (reason: string) => void): SafeRestartAccepted {
    const owner = requester.kind === 'owner';
    if (!owner && !this.deps.isEnabled()) {
      throw new Error('Safe restart is off. James can turn on "Let agents restart Harness when it is safe" in Settings, Advanced, Security.');
    }
    if (this.running) throw new Error('A restart is already under way.');
    const requesterId = safeRestartRequesterId(requester);
    const phase = this.deps.pause.getState().phase;
    if (owner && phase === 'ready') {
      // James paused already (for example from the Dock while the window was dead): it is safe now.
      this.deps.store.write({ requesterId, requestedAt: (this.deps.now ?? Date.now)() });
      this.running = true;
      logger.info('Safe restart requested while already paused; restarting', { requesterId });
      this.deps.relaunch();
      return { accepted: true, message: 'Harness is already paused, so it is restarting now. The paused work resumes when it is back.' };
    }
    if (phase !== 'none') {
      throw new Error(`Harness is already paused (${phase}), so a restart was not started. Resume or release that pause first.`);
    }
    this.deps.store.write({ requesterId, requestedAt: (this.deps.now ?? Date.now)() });
    this.running = true;
    logger.info('Safe restart requested', { requesterId });
    void this.run(requesterId, owner, onRefused).finally(() => { this.running = false; });
    return { accepted: true, message: owner
      ? 'Restart started. Every session and queue run is being paused; Harness restarts once that is done and resumes the work when it is back.'
      : 'Restart started. This session will be paused now and woken with a note once Harness is back.' };
  }

  private async run(requesterId: string, owner: boolean, onRefused?: (reason: string) => void): Promise<void> {
    const { pause } = this.deps;
    const stopTimeoutMs = this.deps.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
    const graceMs = this.deps.graceMs ?? DEFAULT_GRACE_MS;
    const slowNotes = setTimeout(() => pause.skipNotes(), stopTimeoutMs);
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    try {
      const stuck = new Promise<never>((_resolve, reject) => {
        giveUp = setTimeout(() => reject(new Error('A session did not stop in time.')), stopTimeoutMs + graceMs);
      });
      await Promise.race([pause.pauseForRestart({ withNotes: true }), stuck]);
      if (pause.getState().phase !== 'ready') throw new Error('Harness did not reach a safe point.');
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      logger.warn('Safe restart refused; resuming the work', { requesterId, reason });
      this.deps.store.clear();
      if (!owner) {
        pause.addResumeNote(requesterId, `You asked Harness to restart, but it did not: ${reason} Nothing was restarted and the work was resumed, so carry on.`);
      }
      // A session that would not stop leaves the collection hanging, and resume() would wait on it for ever.
      pause.abandonCollection();
      pause.resume().catch((resumeError: unknown) => logger.error('Resume after a refused restart failed', resumeError instanceof Error ? resumeError : undefined));
      onRefused?.(reason);
      return;
    } finally {
      clearTimeout(slowNotes);
      clearTimeout(giveUp);
    }
    logger.info('Safe restart: everything is paused, restarting', { requesterId });
    this.deps.relaunch();
  }

  /** At boot: if this restart was asked for (by an agent or James), resume everything and tell a session that asked. */
  async completeAfterRestart(): Promise<void> {
    let record: SafeRestartRecord | null = null;
    try { record = this.deps.store.read(); } catch (error) {
      logger.warn('The safe restart record could not be read; removing it', { error: error instanceof Error ? error.message : String(error) });
    }
    this.deps.store.clear();
    if (!record) return;
    const { pause } = this.deps;
    const phase = pause.getState().phase;
    if (((this.deps.now ?? Date.now)() - record.requestedAt) > (this.deps.freshMs ?? DEFAULT_FRESH_MS) || phase !== 'ready') {
      logger.warn('Safe restart record is stale or the pause is not ready; leaving the resume to James', { phase });
      return;
    }
    if (!isOwnerRequesterId(record.requesterId)) {
      pause.addResumeNote(record.requesterId, 'Harness restarted as you asked. Every session and queue run that was paused has been resumed; carry on.');
    }
    await pause.resume();
    logger.info('Safe restart finished', { requesterId: record.requesterId });
  }
}
