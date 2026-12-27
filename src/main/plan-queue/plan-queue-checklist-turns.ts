/** Which computer each running checklist uses, and whether a computer has room for one more. */

/** Where a checklist runs. `default` leaves it to the scripts, which may use this Mac. `full`: only other checklists are in the way. */
export type CheckPlacement = { kind: 'default' } | { kind: 'here' } | { kind: 'there'; nodeName: string } | { kind: 'wait'; reason: string; full?: boolean };

/**
 * Full checklists at once on one computer, at every workload level. The Windows PC's own record from 19 to 27 December
 * 2026: three at once took 15 minutes each instead of 9, about 1.8 times the work an hour, and failed no more often.
 * Four was never measured. The test Mac took 25 minutes alone and 34 with another, so a Mac takes one.
 */
const AT_ONCE = { here: 1, linux: 3, darwin: 1 } as const;
/** How long the queue leaves a computer alone after it had no place for a checklist, or broke off one. */
export const COMPUTER_REST_MS = { 'no-place': 2 * 60_000, fault: 5 * 60_000 } as const;

export interface ChecklistComputer { nodeName: string | null; platform: 'linux' | 'darwin'; slots: number }

/** What choosing a computer asks of the turns. */
export type CheckRoom = Pick<ChecklistTurns, 'hasRoom'> & Partial<Pick<ChecklistTurns, 'isResting'>>;

/** Held in memory, so a restart starts with none. A checklist whose computer the queue doesn't choose counts as here. */
export class ChecklistTurns {
  private readonly turns = new Map<string, CheckPlacement>();
  /** The latest start of each job's checks. An earlier one can still be ending, and must not give back this one's turn. */
  private readonly starts = new Map<string, symbol>();
  private readonly restingUntil = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  get size(): number { return this.turns.size; }
  has(itemId: string): boolean { return this.turns.has(itemId); }
  placement(itemId: string): CheckPlacement | undefined { return this.turns.get(itemId); }
  isElsewhere(itemId: string): boolean { return this.turns.get(itemId)?.kind === 'there'; }

  /** A job's checks begin, with a turn unless there is no checklist to run. Anything an earlier start still held goes. */
  start(itemId: string, placement?: CheckPlacement): symbol {
    const start = Symbol(itemId);
    this.starts.set(itemId, start);
    if (placement) this.turns.set(itemId, placement); else this.turns.delete(itemId);
    return start;
  }
  /** The computer changed between two parts of one checklist. */
  take(itemId: string, placement: CheckPlacement): void { this.turns.set(itemId, placement); }
  /** True when this start still had its turn. */
  release(itemId: string, start: symbol): boolean { return this.starts.get(itemId) === start && this.turns.delete(itemId); }
  /** True when no later start has replaced this one. */
  end(itemId: string, start: symbol): boolean { this.release(itemId, start); return this.starts.get(itemId) === start && this.starts.delete(itemId); }

  /** Room for this job's checklist, leaving out a turn it already has. No computer means this Mac. */
  hasRoom(itemId: string, computer?: ChecklistComputer): boolean {
    const name = computer?.nodeName ?? null;
    if (name !== null && this.isResting(name)) return false;
    const limit = computer ? Math.min(AT_ONCE[computer.platform], computer.slots) : AT_ONCE.here;
    let running = 0;
    for (const [id, turn] of this.turns) if (id !== itemId && (turn.kind === 'there' ? turn.nodeName : null) === name) running += 1;
    return running < limit;
  }

  isResting(nodeName: string): boolean { return (this.restingUntil.get(nodeName) ?? 0) > this.now(); }

  /** The computer this job was sent to had no free place or could not be used: try the others first for a while. */
  restComputerOf(itemId: string, cause: keyof typeof COMPUTER_REST_MS): void {
    const turn = this.turns.get(itemId);
    if (turn?.kind === 'there') this.restingUntil.set(turn.nodeName, this.now() + COMPUTER_REST_MS[cause]);
  }
}
