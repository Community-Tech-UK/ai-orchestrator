/**
 * The stored time James last looked, and the lines added for him. Both live in `loop-mode.db`.
 *
 * Whether a line shows goes by when it was added, not by when the thing happened, so a line added after James looked
 * always shows.
 */

import type { SinceLastLookedStoredLine } from '../../shared/types/since-last-looked.types';
import type { SqliteDriver } from '../db/sqlite-driver';

/** With nothing stored yet, "since you last looked" means the last day. */
const FIRST_LOOK_MS = 24 * 3_600_000;
/** A line is deleted this long after it was added. */
const LINE_KEPT_MS = 14 * 24 * 3_600_000;
const LINES_SHOWN = 50;
const KEY_LIMIT = 200;
const TEXT_LIMIT = 200;
const ROUTE_LIMIT = 300;
const LINK_LABEL_LIMIT = 30;
const DEFAULT_LINK_LABEL = 'Open';

/** The line as it will be kept, or why it cannot be kept. Callers may be careless, so nothing about `line` is assumed. */
export function normaliseSinceLastLookedLine(line: unknown, now: number): { line: SinceLastLookedStoredLine } | { dropped: string } {
  if (typeof line !== 'object' || line === null) return { dropped: 'the line is not an object' };
  const input = line as Record<string, unknown>;
  const key = trimmed(input['key']);
  if (!key) return { dropped: 'key is empty' };
  if (key.length > KEY_LIMIT) return { dropped: `key is longer than ${KEY_LIMIT} characters` };
  const text = trimmed(input['text']).slice(0, TEXT_LIMIT);
  if (!text) return { dropped: 'text is empty' };
  const route = input['route'];
  if (route !== undefined) {
    if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//')) return { dropped: 'route must start with /' };
    if (route.length > ROUTE_LIMIT) return { dropped: `route is longer than ${ROUTE_LIMIT} characters` };
  }
  const given = input['at'];
  const at = typeof given === 'number' && Number.isFinite(given) && given <= now ? given : now;
  const linkLabel = route === undefined ? '' : trimmed(input['linkLabel']).slice(0, LINK_LABEL_LIMIT);
  return { line: { key, text, at, ...(route === undefined ? {} : { route }), ...(linkLabel ? { linkLabel } : {}) } };
}

function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export class SinceLastLookedStore {
  constructor(private readonly db: SqliteDriver) {}

  /** When James last looked. The first read stores a day ago, so later reads agree with it. */
  lookedAt(now: number): number {
    this.db.prepare('INSERT OR IGNORE INTO since_last_looked_state (id, looked_at) VALUES (1, ?)').run(now - FIRST_LOOK_MS);
    return this.db.prepare('SELECT looked_at FROM since_last_looked_state WHERE id = 1').get<{ looked_at: number }>()!.looked_at;
  }

  /** The time only moves forward: a slow page leaving cannot bring back what a later one cleared. */
  markLooked(at: number): void {
    this.db.prepare(`INSERT INTO since_last_looked_state (id, looked_at) VALUES (1, ?)
      ON CONFLICT(id) DO UPDATE SET looked_at = MAX(looked_at, excluded.looked_at)`).run(at);
  }

  /** `line` must have passed `normaliseSinceLastLookedLine`. */
  addLine(line: SinceLastLookedStoredLine, now: number): void {
    this.db.transaction(() => {
      this.db.prepare(`INSERT OR REPLACE INTO since_last_looked_lines (key, at, added_at, text, route, link_label)
        VALUES (?, ?, ?, ?, ?, ?)`).run(line.key, line.at, now, line.text, line.route ?? null, line.linkLabel ?? null);
      this.db.prepare('DELETE FROM since_last_looked_lines WHERE added_at < ?').run(now - LINE_KEPT_MS);
    })();
  }

  linesSince(since: number): SinceLastLookedStoredLine[] {
    return this.db.prepare(`SELECT key, at, text, route, link_label FROM since_last_looked_lines
      WHERE added_at > ? ORDER BY at DESC, added_at DESC LIMIT ?`)
      .all<LineRow>(since, LINES_SHOWN)
      .map(row => ({
        key: row.key,
        text: row.text,
        at: row.at,
        ...(row.route === null ? {} : { route: row.route, linkLabel: row.link_label ?? DEFAULT_LINK_LABEL }),
      }));
  }
}

interface LineRow {
  key: string; at: number; text: string; route: string | null; link_label: string | null;
}
