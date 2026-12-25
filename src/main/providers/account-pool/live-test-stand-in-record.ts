/**
 * Live-test copy only: the IDs of the stand-in accounts the live-test control itself made, kept in the copy's own profile
 * folder. The ID mark (`live-test-stand-in-accounts.ts`) says an account is a stand-in, so the real CLI is never run for it;
 * it cannot say who made the account, because a whole-list settings write can save any ID. This record can: only the
 * control writes it, so the control changes or removes an account only when its ID is here and in the pool.
 *
 * A missing record means the control made nothing; a record that is not a plain file of this user's, or does not hold a
 * list of stand-in IDs, throws rather than being read as empty or followed through a link. Only the control's own
 * actions read it, and a lost record only takes accounts out of its reach: what may run is the ID mark's rule alone.
 */
import { randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isLiveTestStandInAccountId } from './live-test-stand-in-accounts';

export const LIVE_TEST_STAND_IN_RECORD_FILE = 'live-test-stand-in-accounts.json';
const DAMAGED = 'The record of the stand-in accounts this control made is damaged, so it acts on none of them.';

export interface LiveTestStandInRecord {
  load(): string[];
  save(ids: readonly string[]): void;
}

export function liveTestStandInRecordIn(dataPath: string): LiveTestStandInRecord {
  const file = join(dataPath, LIVE_TEST_STAND_IN_RECORD_FILE);
  return {
    load() {
      let stat: ReturnType<typeof lstatSync>;
      try {
        stat = lstatSync(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
      // One name only, this user's and not writable by others, as the stand-in itself must be. Windows has no such mode bits.
      const othersMayWrite = process.platform !== 'win32' && (stat.mode & 0o022) !== 0;
      if (!stat.isFile() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid()) || othersMayWrite) {
        throw new Error(DAMAGED);
      }
      let ids: unknown;
      try {
        ids = JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        throw new Error(DAMAGED);
      }
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string' && isLiveTestStandInAccountId(id))) {
        throw new Error(DAMAGED);
      }
      return ids as string[];
    },
    save(ids) {
      // A new, never-existing name (`wx` will not open a link or an existing file), then a rename that replaces the name.
      const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
      writeFileSync(temp, `${JSON.stringify(ids)}\n`, { flag: 'wx', mode: 0o600 });
      try {
        renameSync(temp, file);
      } catch (error) {
        rmSync(temp, { force: true });
        throw error;
      }
    },
  };
}
