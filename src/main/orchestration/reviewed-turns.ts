import type { TurnFileChanges } from '../instance/session-diff-tracker';
import type { ReviewDispatchRequest } from './cross-model-review.types';

interface Progress {
  /** The last turn checked for something to review. */
  lookedAt: number;
  /** Turns up to this one start no review of their own any more. */
  started: number;
  /** Turns up to this one need no second opinion any more. */
  covered: number;
}

type ChangesSince = (seq: number) => TurnFileChanges;

export interface DueReview {
  seq: number;
  /** This turn's files first, then those of earlier turns no reviewer has seen. */
  files: string[];
  /** Everything the agent's tools named in the turns that changed them. It decides who may review; reviewers don't see it. */
  namedPaths: string[];
}

const ownFiles = (turn: TurnFileChanges): string[] => [...turn.changedPaths, ...turn.editedPaths];
const allFiles = (turn: TurnFileChanges): string[] => [...turn.outsideCodePaths, ...ownFiles(turn)];

/**
 * Which of each chat's turns have had their second opinion. A message sent as a turn ends, or while its review runs,
 * leaves that turn's edits unreviewed; they go with the chat's next review (LT-1565). Only their paths are kept, never
 * their replies: an earlier reply may quote code that this turn's reviewers are not allowed to see.
 */
export class ReviewedTurns {
  private readonly chats = new Map<string, Progress>();

  isNew(instanceId: string, seq: number): boolean {
    return seq > this.progress(instanceId).lookedAt;
  }

  /** What to review now the chat is idle. Edits whose review was cancelled wait for the next one, and start none. */
  due(instanceId: string, changesSince: ChangesSince): DueReview | undefined {
    const progress = this.progress(instanceId);
    const unreviewed = changesSince(progress.covered);
    const { seq, namedPaths } = unreviewed;
    if (!ownFiles(unreviewed).length) {
      this.cover(instanceId, seq);
      return undefined;
    }
    if (!ownFiles(changesSince(progress.started)).length) {
      this.chats.set(instanceId, { ...progress, lookedAt: seq });
      return undefined;
    }
    return { seq, namedPaths, files: [...new Set([changesSince(seq - 1), unreviewed].flatMap(allFiles))] };
  }

  /** Returns how to undo it, for a review that was overtaken before it started. */
  start(instanceId: string, seq: number): () => void {
    const { started: before, covered } = this.progress(instanceId);
    this.chats.set(instanceId, { lookedAt: seq, started: seq, covered });
    return () => {
      const now = this.chats.get(instanceId);
      if (now?.started === seq && now.covered < seq) this.chats.set(instanceId, { ...now, started: before });
    };
  }

  /** A review asked for by hand may leave out some of the waiting files; then they go on waiting. */
  finish({ instanceId, turnSeq, trigger, changedFiles = [] }: ReviewDispatchRequest, changesSince: ChangesSince): void {
    if (turnSeq === undefined) return;
    const listed = new Set(changedFiles);
    const waiting = changesSince(this.progress(instanceId).covered);
    // A sleeping chat has no turns to compare with.
    if (trigger === 'automatic' || (waiting.seq >= turnSeq && allFiles(waiting).every(file => listed.has(file)))) {
      this.cover(instanceId, turnSeq);
    }
  }

  cover(instanceId: string, seq: number): void {
    const { lookedAt, started, covered } = this.progress(instanceId);
    if (seq > covered) this.chats.set(instanceId, { lookedAt: Math.max(lookedAt, seq), started: Math.max(started, seq), covered: seq });
  }

  delete(instanceId: string): void { this.chats.delete(instanceId); }

  clear(): void { this.chats.clear(); }

  private progress(instanceId: string): Progress {
    return this.chats.get(instanceId) ?? { lookedAt: 0, started: 0, covered: 0 };
  }
}
