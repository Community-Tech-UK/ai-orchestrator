import { createHmac, randomBytes } from 'node:crypto';
import type { SqliteDriver } from '../db/sqlite-driver';
import { MailRefusal } from './mail-refusal';

/** Encrypts before anything is saved. The app uses the operating system's secure storage, which refuses when unavailable. */
export interface MailWatchCipher {
  encrypt(plain: string): string;
  decrypt(stored: string): string;
}

const UNREADABLE = 'Harness can\'t read what it saved about email on this computer, so no email is being handed over. Restart Harness. If that doesn\'t help, remove every folder here, then add the folders and their rules again.';

/** Seals rules, reading positions and message handles, and turns identities into fingerprints that can't be read back. */
export class MailWatchVault {
  private key: Buffer | null = null;

  constructor(private readonly db: SqliteDriver, private readonly cipher: MailWatchCipher) {}

  seal(value: unknown): string {
    return this.encrypt(JSON.stringify(value));
  }

  open<T>(sealed: string): T {
    try {
      return JSON.parse(this.cipher.decrypt(sealed)) as T;
    } catch (cause) {
      throw new MailRefusal(UNREADABLE, { cause });
    }
  }

  fingerprint(kind: string, ...parts: string[]): string {
    return createHmac('sha256', this.fingerprintKey()).update(JSON.stringify([kind, ...parts])).digest('hex').slice(0, 40);
  }

  /** What James must do before anything saved here can be used again. Null when nothing is wrong. */
  problem(): string | null {
    try {
      this.key ??= this.savedKey();
      return null;
    } catch (error) {
      if (error instanceof MailRefusal) return error.message;
      throw error;
    }
  }

  /** James reads this one when he adds a folder or a rule. */
  private encrypt(plain: string): string {
    try {
      return this.cipher.encrypt(plain);
    } catch (cause) {
      throw new MailRefusal('This computer\'s secure storage is locked or missing, so Harness can\'t save anything about email. Nothing was changed.', { cause });
    }
  }

  private fingerprintKey(): Buffer {
    this.key ??= this.savedKey() ?? this.newKey();
    return this.key;
  }

  /** Null when there is none, or when it can't be read any more and no folder read here depends on it. */
  private savedKey(): Buffer | null {
    const saved = this.db.prepare(`SELECT value_enc FROM mail_watch_keys WHERE name = 'fingerprint'`).get<{ value_enc: string }>();
    if (!saved) return null;
    try {
      return Buffer.from(this.cipher.decrypt(saved.value_enc), 'base64');
    } catch (cause) {
      if (!this.db.prepare('SELECT 1 AS found FROM mail_sources WHERE remote_ref IS NULL').get()) return null;
      throw new MailRefusal(UNREADABLE, { cause });
    }
  }

  private newKey(): Buffer {
    const key = randomBytes(32);
    this.db.prepare(`INSERT INTO mail_watch_keys (name, value_enc) VALUES ('fingerprint', ?) ON CONFLICT(name) DO UPDATE SET value_enc = excluded.value_enc`)
      .run(this.encrypt(key.toString('base64')));
    return key;
  }
}
