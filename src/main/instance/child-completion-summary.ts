import { formatAllChildrenCompleted } from '../orchestration/all-children-completed-message';

/** The whole "all helpers finished" message, as the parent receives it, stays about this long; the rest are stored, not sent. */
export const ALL_CHILDREN_PROMPT_CHAR_CAP = 8_000;

const TRUNCATION_NOTE = ' … (cut short; the full result is stored)';

/** A helper's name can be any length the model chose; a result shown alone keeps at most this much of it. */
const NAME_CHAR_LIMIT = 200;

export interface CappedChildSummaries<T> {
  shown: T[];
  /** Results left out of the prompt because it was full; they stay in result storage. */
  moreStored: number;
}

interface CappableChildSummary {
  childId: string;
  name: string;
  summary: string;
  success: boolean;
  conclusions: string[];
}

interface Wave {
  othersStillRunning?: boolean;
}

/** Length of the exact message the parent would get for these results, with `moreStored` left out of it. */
const messageSize = (shown: readonly CappableChildSummary[], moreStored: number, wave: Wave): number =>
  formatAllChildrenCompleted(shown, {
    ...(wave.othersStillRunning ? { othersStillRunning: true } : {}),
    ...(moreStored > 0 ? { moreStored } : {}),
  }).length;

/**
 * Cuts the one result that is shown alone so the whole message fits in `cap`: a long name is cut to
 * `NAME_CHAR_LIMIT`, then the summary gets the room, then what is left goes to conclusions. Measured on the real
 * message, so wrapper, indentation and JSON escaping are all counted.
 */
function cutToFit<T extends CappableChildSummary>(original: T, moreStored: number, wave: Wave, cap: number): T {
  const entry: T =
    original.name.length > NAME_CHAR_LIMIT ? { ...original, name: original.name.slice(0, NAME_CHAR_LIMIT) + '…' } : original;
  const build = (budget: number): T => {
    let left = budget;
    const summary =
      entry.summary.length > left ? entry.summary.slice(0, Math.max(0, left)) + TRUNCATION_NOTE : entry.summary;
    left -= entry.summary.length;
    const conclusions: string[] = [];
    for (const conclusion of entry.conclusions) {
      if (left <= 0) break;
      conclusions.push(conclusion.length > left ? conclusion.slice(0, left) + TRUNCATION_NOTE : conclusion);
      left -= conclusion.length;
    }
    return { ...entry, summary, conclusions };
  };
  const bare = messageSize([{ ...entry, summary: TRUNCATION_NOTE, conclusions: [] }], moreStored, wave);
  let budget = Math.max(0, cap - bare);
  let candidate = build(budget);
  // JSON escaping can make text longer than its character count, so tighten until the whole message really fits.
  while (budget > 0 && messageSize([candidate], moreStored, wave) > cap) {
    budget = Math.max(0, budget - Math.max(1, messageSize([candidate], moreStored, wave) - cap));
    candidate = build(budget);
  }
  return candidate;
}

/**
 * Keeps results in order until the message is full. The first is always shown, cut short if it alone is over the cap.
 * The cap is on the whole message the parent receives, not just the result entries.
 */
export function capChildSummaries<T extends CappableChildSummary>(
  summaries: readonly T[],
  wave: Wave = {},
  cap = ALL_CHILDREN_PROMPT_CHAR_CAP,
): CappedChildSummaries<T> {
  let count = 0;
  while (count < summaries.length && messageSize(summaries.slice(0, count + 1), summaries.length - count - 1, wave) <= cap) {
    count += 1;
  }
  if (count === 0 && summaries.length > 0) {
    return { shown: [cutToFit(summaries[0], summaries.length - 1, wave, cap)], moreStored: summaries.length - 1 };
  }
  return { shown: summaries.slice(0, count), moreStored: summaries.length - count };
}
