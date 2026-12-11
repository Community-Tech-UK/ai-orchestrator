/**
 * A disposable "restart orphan" for the Plan Queue live-test child tools, in a live-test copy of Harness only.
 *
 * `LivetestChildService.reapOrphans()` ends a live child whose owner is gone or ended, at the next `start`. No running
 * app can show that: a child is ended with its owner (plan-queue-bootstrap.ts), and a restart keeps no session alive,
 * it only files the autosaves into History. So the one state the reaper exists for, a live child whose owner id names
 * nothing, could not be made. This module makes exactly that state, as a stand-in, so the real `start` can be seen
 * ending it.
 *
 * Bounds:
 * - The handlers that reach this exist only in a live-test copy, and every method refuses without the copy's profile folder.
 * - The child is a provider-free stand-in (an OpenCode question stand-in in a folder this module makes inside the copy's
 *   caller folder), never a real provider session. It carries this module's own mark, and only a session with that mark
 *   is ever listed, ended or cleared here: a real child, a caller or a production session is never touched.
 * - Its owner mark names a fresh `retired-owner-<uuid>` id. A record naming an id that any session has is refused, so a
 *   tampered record cannot attach a child to a live owner.
 * - The only thing kept across a restart is the identity record (`orphans.json`, validated on every read); the restart
 *   itself ends the stand-in, and `restore` makes it again. At most `ORPHAN_LIMIT` at once.
 * - `clear` ends the marked children and deletes only the plain folders it made, then the record.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import { z } from 'zod';
import type { InstanceStatus } from '@contracts/types/instance-events';
import { claimLiveTestQuestionFolder, MAX_LIVE_TEST_QUESTION_SESSIONS, releaseLiveTestQuestionFolder } from '../cli/adapters/live-test-question-fixtures';
import { getLogger } from '../logging/logger';
import { CALLER_FOLDER, removePlainFolderInside, type ChildCallerDeps } from './plan-queue-livetest-child-call';
import { LIVETEST_CHILD_OWNER_KEY } from './plan-queue-livetest-child';

const logger = getLogger('PlanQueueLivetestChildOrphan');

export const ORPHAN_LIMIT = 2;
/** The mark on a stand-in child this module made. */
export const ORPHAN_FIXTURE_MARK = 'livetestChildOrphanFixture';
const RECORD_FILE = 'orphans.json';
const FOLDER_PREFIX = 'orphan-';
const ORPHAN_FOLDER = /^orphan-[A-Za-z0-9]{6}$/;
const ENDED: ReadonlySet<InstanceStatus> = new Set<InstanceStatus>(['terminated', 'failed', 'error', 'cancelled', 'superseded']);

/** Added by the preload bridge; sender trust remains the authority boundary. */
export const ChildOrphanSchema = z.object({
  action: z.enum(['make', 'restore', 'status', 'clear']),
  ipcAuthToken: z.string().optional(),
}).strict();
export type ChildOrphanAction = z.infer<typeof ChildOrphanSchema>['action'];

const RecordSchema = z.object({
  ownerId: z.string().regex(/^retired-owner-[a-f0-9-]{36}$/),
  folder: z.string().regex(ORPHAN_FOLDER),
}).strict();
const RecordsSchema = z.array(RecordSchema).max(ORPHAN_LIMIT);
type OrphanRecord = z.infer<typeof RecordSchema>;

export type ChildOrphanDeps = Pick<ChildCallerDeps, 'dataPath' | 'instances'>;

/** `removed` is a stand-in this process made that is no longer a session at all: ending a session deletes it, so it can never read `terminated`. */
export interface OrphanChildSummary { childId: string; ownerId: string; status: string; ownerPresent: boolean }
export interface ChildOrphanResult {
  action: ChildOrphanAction;
  /** How many identity records are stored, or null when the file is unreadable (`clear` removes it). */
  records: number | null;
  children: OrphanChildSummary[];
  restored?: number;
  cleared?: number;
}

export class LivetestChildOrphans {
  /** Stand-ins made by this process (owner id to child id), so a stand-in the next `start` ended is reported rather than silently missing. */
  private readonly made = new Map<string, string>();

  constructor(private readonly deps: ChildOrphanDeps) {}

  private base(): string {
    const dataPath = this.deps.dataPath();
    if (!dataPath) throw new Error('Live-test restart orphans can only be made in a live-test copy of Harness. This is not one.');
    return join(dataPath, CALLER_FOLDER);
  }

  async run(action: ChildOrphanAction): Promise<ChildOrphanResult> {
    this.base();
    switch (action) {
      case 'make': return this.make();
      case 'restore': return this.restore();
      case 'status': return this.status();
      case 'clear': return this.clear();
    }
  }

  /** Every session this module made, live or ended. */
  private marked() {
    return this.deps.instances.getAllInstances().filter(instance => instance.metadata?.[ORPHAN_FIXTURE_MARK] === true);
  }

  private liveMarked() {
    return this.marked().filter(instance => !ENDED.has(instance.status));
  }

  private status(extra: { restored?: number; cleared?: number } = {}, action: ChildOrphanAction = 'status'): ChildOrphanResult {
    const marked = this.marked();
    const children = marked.map((instance): OrphanChildSummary => {
      const ownerId = String(instance.metadata?.[LIVETEST_CHILD_OWNER_KEY] ?? '');
      return { childId: instance.id, ownerId, status: instance.status, ownerPresent: this.deps.instances.getInstance(ownerId) !== undefined };
    });
    const present = new Set(marked.map(instance => instance.id));
    for (const [ownerId, childId] of this.made) {
      if (!present.has(childId)) children.push({ childId, ownerId, status: 'removed', ownerPresent: this.deps.instances.getInstance(ownerId) !== undefined });
    }
    let records: number | null = null;
    try { records = this.readRecords().length; } catch { /* reported as null; clear removes the file */ }
    return { action, records, children, ...extra };
  }

  private async make(): Promise<ChildOrphanResult> {
    const records = this.readRecords();
    if (records.length >= ORPHAN_LIMIT || this.liveMarked().length >= ORPHAN_LIMIT) {
      throw new Error(`This copy already has ${ORPHAN_LIMIT} restart orphans. Clear them first.`);
    }
    const base = this.base();
    mkdirSync(base, { recursive: true, mode: 0o700 });
    const folder = mkdtempSync(join(base, FOLDER_PREFIX));
    const record: OrphanRecord = { ownerId: `retired-owner-${randomUUID()}`, folder: basename(folder) };
    try {
      await this.spawn(record);
      this.writeRecords([...records, record]);
    } catch (error) {
      await this.endMarkedIn(folder);
      this.discard(folder);
      throw error;
    }
    return this.status({}, 'make');
  }

  /** After a restart of the copy: the stand-in of every record with no live child is made again. */
  private async restore(): Promise<ChildOrphanResult> {
    const records = this.readRecords();
    const live = new Set(this.liveMarked().map(instance => instance.metadata?.[LIVETEST_CHILD_OWNER_KEY]));
    let restored = 0;
    for (const record of records) {
      if (live.has(record.ownerId)) continue;
      this.ensurePlainFolder(join(this.base(), record.folder));
      await this.spawn(record);
      restored += 1;
    }
    return this.status({ restored }, 'restore');
  }

  private async clear(): Promise<ChildOrphanResult> {
    const base = this.base();
    let cleared = 0;
    for (const instance of this.liveMarked()) {
      await this.deps.instances.terminateInstance(instance.id, true);
      cleared += 1;
    }
    this.made.clear();
    // By what is on disk, not by the record: a malformed record must still be clearable.
    const folders = existsSync(base) ? readdirSync(base).filter(name => ORPHAN_FOLDER.test(name)) : [];
    for (const name of folders) this.discard(join(base, name));
    rmSync(join(base, RECORD_FILE), { force: true });
    logger.info('Live-test restart orphans cleared', { cleared });
    return this.status({ cleared }, 'clear');
  }

  /** Makes the marked stand-in child of one record, whose owner must be gone. */
  private async spawn(record: OrphanRecord): Promise<void> {
    if (this.deps.instances.getInstance(record.ownerId)) {
      throw new Error(`Owner ${record.ownerId} is a live session, so no restart orphan can be made for it.`);
    }
    const folder = join(this.base(), record.folder);
    if (!claimLiveTestQuestionFolder(folder)) {
      throw new Error(`At most ${MAX_LIVE_TEST_QUESTION_SESSIONS} stand-in sessions may exist at once in this copy. Remove one first.`);
    }
    try {
      const child = await this.deps.instances.createInstance({
        workingDirectory: folder,
        provider: 'opencode',
        yoloMode: false,
        displayName: 'Live-test restart orphan (stand-in child)',
        metadata: { [LIVETEST_CHILD_OWNER_KEY]: record.ownerId, [ORPHAN_FIXTURE_MARK]: true, spendPurpose: 'plan-queue' },
      });
      this.made.set(record.ownerId, child.id);
      logger.info('Live-test restart orphan made', { childId: child.id, ownerId: record.ownerId });
    } catch (error) {
      releaseLiveTestQuestionFolder(folder);
      throw error;
    }
  }

  /** The record's folder is made again when a restart or a clear took it, and refused when something else stands there. */
  private ensurePlainFolder(folder: string): void {
    if (existsSync(folder)) {
      const stat = lstatSync(folder);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`The folder ${folder} is not a plain folder, so no restart orphan was made in it.`);
      return;
    }
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  }

  private async endMarkedIn(folder: string): Promise<void> {
    for (const instance of this.liveMarked().filter(candidate => candidate.workingDirectory === folder)) {
      await this.deps.instances.terminateInstance(instance.id, true).catch(() => undefined);
    }
  }

  private discard(folder: string): void {
    releaseLiveTestQuestionFolder(folder);
    removePlainFolderInside(this.base(), folder);
  }

  /** Whatever is on disk is validated; a malformed or oversized record is refused, never repaired. */
  private readRecords(): OrphanRecord[] {
    const file = join(this.base(), RECORD_FILE);
    if (!existsSync(file)) return [];
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(file, 'utf8')); } catch { throw new Error('The restart orphan record is not valid JSON. Clear it first.'); }
    const records = RecordsSchema.safeParse(parsed);
    if (!records.success) throw new Error('The restart orphan record is malformed, so nothing was made from it. Clear it first.');
    return records.data;
  }

  private writeRecords(records: readonly OrphanRecord[]): void {
    const file = join(this.base(), RECORD_FILE);
    const temp = `${file}.tmp`;
    writeFileSync(temp, JSON.stringify(records), { mode: 0o600 });
    renameSync(temp, file);
  }
}
