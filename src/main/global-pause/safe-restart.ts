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
 * Lets an agent restart Harness without James's hands, using the same pause as the window's "Pause for restart":
 * every session and queue run is stopped and saved, Harness restarts, and everything is resumed. If something will
 * not stop, nothing restarts and the work is put back. The asking session is woken with a note either way.
 */
export class SafeRestartService {
  private running = false;

  constructor(private readonly deps: SafeRestartDeps) {}

  /** Refuses at once for anything that is not safe to start; otherwise the pause carries on in the background. */
  request(requesterId: string): SafeRestartAccepted {
    if (!this.deps.isEnabled()) {
      throw new Error('Safe restart is off. James can turn on "Let agents restart Harness when it is safe" in Settings, Advanced, Security.');
    }
    if (this.running) throw new Error('A restart is already under way.');
    const phase = this.deps.pause.getState().phase;
    if (phase !== 'none') {
      throw new Error(`Harness is already paused (${phase}), so a restart was not started. Resume or release that pause first.`);
    }
    this.deps.store.write({ requesterId, requestedAt: (this.deps.now ?? Date.now)() });
    this.running = true;
    logger.info('Safe restart requested', { requesterId });
    void this.run(requesterId).finally(() => { this.running = false; });
    return { accepted: true, message: 'Restart started. This session will be paused now and woken with a note once Harness is back.' };
  }

  private async run(requesterId: string): Promise<void> {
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
      pause.addResumeNote(requesterId, `You asked Harness to restart, but it did not: ${reason} Nothing was restarted and the work was resumed, so carry on.`);
      // A session that would not stop leaves the collection hanging, and resume() would wait on it for ever.
      pause.abandonCollection();
      pause.resume().catch((resumeError: unknown) => logger.error('Resume after a refused restart failed', resumeError instanceof Error ? resumeError : undefined));
      return;
    } finally {
      clearTimeout(slowNotes);
      clearTimeout(giveUp);
    }
    logger.info('Safe restart: everything is paused, restarting', { requesterId });
    this.deps.relaunch();
  }

  /** At boot: if this restart was asked for by an agent, resume everything and tell the session that asked. */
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
    pause.addResumeNote(record.requesterId, 'Harness restarted as you asked. Every session and queue run that was paused has been resumed; carry on.');
    await pause.resume();
    logger.info('Safe restart finished', { requesterId: record.requesterId });
  }
}
