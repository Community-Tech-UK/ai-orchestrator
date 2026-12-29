import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getLogger } from '../logging/logger';

const logger = getLogger('FileWatchRevival');

const CHECK_INTERVAL_MS = 60_000;
/** A healthy service answers in well under a second; a struggling one can take several. */
const ANSWER_WAIT_MS = 10_000;
const RECHECK_AFTER_REOPEN_MS = 1_000;
/** A struggling service answers some checks and not others, so without a restart one answer proves nothing. */
const ANSWERS_TO_TRUST_AGAIN = 5;

export interface FileWatchRevivalOptions {
  platform?: NodeJS.Platform;
  directory?: string;
  /** Opens a folder watch. Tests inject a stand-in to act as a service that stops answering. */
  watchDirectory?: (directory: string, onChange: (filename: string | null) => void) => void;
  /** The file-change service's process number, null while it is not running, or undefined when that is unknown. */
  readServicePid?: () => Promise<string | null | undefined>;
}

/**
 * Notices when this process's folder watches stop reporting changes, and brings them back after macOS restarts its
 * file-change service (fseventsd).
 *
 * After such a restart existing watches stay open, report no error and never fire again. libuv keeps one shared
 * connection for all folder watches in a process and rebuilds it whenever a watch is opened, so opening a single watch
 * revives the rest. This class touches a file once a minute and listens for it. When nothing comes back it opens another
 * watch, but only if the service is a new process: a slow one is not helped by it and has enough to do. If another watch
 * was opened first, the check is answered, but changes made in between were still lost, so that is reported as a quiet
 * spell too. Every process that watches folders needs its own.
 *
 * These watches are never closed: they last as long as the process. Opening only asks for the rebuild, but closing waits
 * for it, which can freeze the caller for seconds while the service is struggling.
 */
export class FileWatchRevival {
  private static instance: FileWatchRevival | null = null;

  private readonly platform: NodeJS.Platform;
  private readonly directory: string;
  private readonly watchDirectory: NonNullable<FileWatchRevivalOptions['watchDirectory']>;
  private readonly readServicePid: NonNullable<FileWatchRevivalOptions['readServicePid']>;
  private readonly filename = `check-${process.pid}`;
  private readonly quietListeners = new Set<() => void>();
  private readonly revivedListeners = new Set<() => void>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private answered = false;
  private quiet = false;
  private answersNeeded = 0;
  /** The service process the newest watch was opened with, or undefined when no watch has opened or that is unknown. */
  private servicePid: string | null | undefined;

  static getInstance(): FileWatchRevival {
    this.instance ??= new FileWatchRevival();
    return this.instance;
  }

  static _resetForTesting(): void {
    this.instance?.stop();
    this.instance = null;
  }

  constructor(options: FileWatchRevivalOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.directory = options.directory ?? path.join(os.tmpdir(), 'harness-watch-check');
    this.watchDirectory = options.watchDirectory ?? watchDirectory;
    this.readServicePid = options.readServicePid ?? readServicePid;
  }

  start(): void {
    if (this.platform !== 'darwin' || this.running) return;
    this.running = true;
    void this.openFirstWatch();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.quiet = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    fs.rmSync(path.join(this.directory, this.filename), { force: true });
  }

  /** Called when this process's folder watches stop reporting changes. */
  onQuiet(listener: () => void): () => void {
    this.quietListeners.add(listener);
    return () => { this.quietListeners.delete(listener); };
  }

  /** Called once watches work again. Changes made while they were quiet are lost, so re-read whatever they cover. */
  onRevived(listener: () => void): () => void {
    this.revivedListeners.add(listener);
    return () => { this.revivedListeners.delete(listener); };
  }

  private async openFirstWatch(): Promise<void> {
    // Read before opening: a restart in between then shows up as a new process, and the watch is opened again.
    const pid = await this.readServicePid();
    if (!this.running) return;
    if (this.openWatch()) this.servicePid = pid;
    this.schedule(() => { void this.check(); }, CHECK_INTERVAL_MS);
  }

  private async check(): Promise<void> {
    // Read before the file is written: an answer then came from this service process or a later one, never an earlier one.
    const pid = await this.readServicePid();
    if (!this.running) return;
    this.answered = false;
    try {
      fs.mkdirSync(this.directory, { recursive: true });
      fs.writeFileSync(path.join(this.directory, this.filename), String(Date.now()));
    } catch (error) {
      // Nothing was written, so silence would say nothing about the watches.
      logger.warn('Could not write the watch check file', { error: String(error) });
      this.schedule(() => { void this.check(); }, CHECK_INTERVAL_MS);
      return;
    }
    this.schedule(() => { void this.settle(pid); }, ANSWER_WAIT_MS);
  }

  private async settle(pidAtCheck: string | null | undefined): Promise<void> {
    if (this.answered) {
      // If the service was unknown until now, it may have restarted unseen, so that counts as a restart too.
      if (pidAtCheck && pidAtCheck !== this.servicePid) {
        this.reportQuiet();
        this.answersNeeded = 1;
      }
      if (pidAtCheck) this.servicePid = pidAtCheck;
      if (this.quiet) this.countAnswer();
      this.schedule(() => { void this.check(); }, CHECK_INTERVAL_MS);
      return;
    }
    this.reportQuiet();
    this.answersNeeded = ANSWERS_TO_TRUST_AGAIN;

    const pid = await this.readServicePid();
    if (!this.running) return;
    if (pid === undefined || pid === this.servicePid) {
      this.schedule(() => { void this.check(); }, CHECK_INTERVAL_MS);
      return;
    }
    logger.info('The file-change service restarted; reopening folder watches');
    if (!this.openWatch()) {
      this.schedule(() => { void this.check(); }, CHECK_INTERVAL_MS);
      return;
    }
    this.servicePid = pid;
    this.answersNeeded = 1;
    this.schedule(() => { void this.check(); }, RECHECK_AFTER_REOPEN_MS);
  }

  private reportQuiet(): void {
    if (this.quiet) return;
    this.quiet = true;
    logger.warn('Folder watches went quiet');
    for (const listener of this.quietListeners) listener();
  }

  private countAnswer(): void {
    this.answersNeeded -= 1;
    if (this.answersNeeded > 0) return;
    this.quiet = false;
    logger.info('Folder watches are working again');
    for (const listener of this.revivedListeners) listener();
  }

  private openWatch(): boolean {
    try {
      fs.mkdirSync(this.directory, { recursive: true });
      this.watchDirectory(this.directory, (filename) => {
        if (filename === null || filename === this.filename) this.answered = true;
      });
      return true;
    } catch (error) {
      logger.warn('Could not open the watch check', { error: String(error) });
      return false;
    }
  }

  private schedule(run: () => void, delayMs: number): void {
    this.timer = setTimeout(run, delayMs);
    this.timer.unref();
  }
}

export function getFileWatchRevival(): FileWatchRevival {
  return FileWatchRevival.getInstance();
}

function watchDirectory(directory: string, onChange: (filename: string | null) => void): void {
  const watcher = fs.watch(directory, { persistent: false }, (_event, filename) => onChange(filename));
  watcher.on('error', (error) => logger.warn('Watch check error', { error: String(error) }));
}

function readServicePid(): Promise<string | null | undefined> {
  return new Promise((resolve) => {
    try {
      execFile('/usr/bin/pgrep', ['-x', 'fseventsd'], { timeout: 5_000 }, (error, stdout) => {
        if (!error) resolve(stdout.trim());
        else resolve(error.code === 1 ? null : undefined);
      });
    } catch (error) {
      // Some launch errors are thrown instead, such as EBADF in a process with thousands of files open.
      logger.warn('Could not look up the file-change service', { error: String(error) });
      resolve(undefined);
    }
  });
}
