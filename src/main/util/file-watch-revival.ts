import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getLogger } from '../logging/logger';
import { computeBackoff } from './backoff';

const logger = getLogger('FileWatchRevival');

const CHECK_INTERVAL_MS = 60_000;
/** A healthy service answers in well under a second; a struggling one can take several. */
const ANSWER_WAIT_MS = 10_000;
const RETRY_BACKOFF = { baseMs: CHECK_INTERVAL_MS, factor: 2, maxMs: 15 * 60_000, jitterRatio: 0 };

export interface FileWatchRevivalOptions {
  platform?: NodeJS.Platform;
  directory?: string;
  /** Opens a folder watch. Tests inject a stand-in to act as a service that stops answering. */
  watchDirectory?: (directory: string, onChange: (filename: string | null) => void) => { close(): void };
}

/**
 * Brings this process's folder watches back after macOS restarts its file-change service (fseventsd).
 *
 * After such a restart existing watches stay open, report no error and never fire again. libuv keeps one shared
 * connection for all folder watches in a process and rebuilds it whenever a watch is opened, so reopening a single watch
 * revives the rest. This class owns that watch: it touches a file once a minute and reopens the watch when no change
 * comes back. Every process that watches folders needs its own.
 */
export class FileWatchRevival {
  private static instance: FileWatchRevival | null = null;

  private readonly platform: NodeJS.Platform;
  private readonly directory: string;
  private readonly watchDirectory: NonNullable<FileWatchRevivalOptions['watchDirectory']>;
  private readonly filename = `check-${process.pid}`;
  private readonly listeners = new Set<() => void>();
  private watcher: { close(): void } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private answered = false;
  private misses = 0;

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
  }

  start(): void {
    if (this.platform !== 'darwin' || this.running) return;
    this.running = true;
    this.openWatch();
    this.schedule(() => this.check(), CHECK_INTERVAL_MS);
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.closeWatch();
    fs.rmSync(path.join(this.directory, this.filename), { force: true });
  }

  /** Called once watches work again. Changes made while they were quiet are lost, so re-read whatever they cover. */
  onRevived(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private check(): void {
    this.answered = false;
    try {
      fs.writeFileSync(path.join(this.directory, this.filename), String(Date.now()));
    } catch (error) {
      // The temporary folder was cleared; reopening the watch below makes it again.
      logger.debug('Could not write the watch check file', { error: String(error) });
    }
    this.schedule(() => this.settle(), ANSWER_WAIT_MS);
  }

  private settle(): void {
    if (this.answered) {
      const wasSilent = this.misses > 0;
      this.misses = 0;
      if (wasSilent) {
        logger.info('Folder watches are working again');
        for (const listener of this.listeners) listener();
      }
      this.schedule(() => this.check(), CHECK_INTERVAL_MS);
      return;
    }
    this.misses += 1;
    logger.warn('Folder watches went quiet; reopening them', { misses: this.misses });
    this.closeWatch();
    this.openWatch();
    // Look again straight away the first time, so a normal service restart is over in seconds.
    this.schedule(() => this.check(), this.misses === 1 ? 1_000 : computeBackoff(this.misses - 2, RETRY_BACKOFF));
  }

  private openWatch(): void {
    try {
      fs.mkdirSync(this.directory, { recursive: true });
      this.watcher = this.watchDirectory(this.directory, (filename) => {
        if (filename === null || filename === this.filename) this.answered = true;
      });
    } catch (error) {
      logger.warn('Could not open the watch check', { error: String(error) });
    }
  }

  private closeWatch(): void {
    this.watcher?.close();
    this.watcher = null;
  }

  private schedule(run: () => void, delayMs: number): void {
    this.timer = setTimeout(run, delayMs);
    this.timer.unref();
  }
}

export function getFileWatchRevival(): FileWatchRevival {
  return FileWatchRevival.getInstance();
}

function watchDirectory(directory: string, onChange: (filename: string | null) => void): { close(): void } {
  const watcher = fs.watch(directory, { persistent: false }, (_event, filename) => onChange(filename));
  watcher.on('error', (error) => logger.warn('Watch check error', { error: String(error) }));
  return watcher;
}
