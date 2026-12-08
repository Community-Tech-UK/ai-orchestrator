/**
 * A cost label for one turn Harness started in a session that is not its own
 * kind of work. A Plan Queue notice or run summary starts a turn in the chat
 * that owns the run; that chat's rows would otherwise read as ordinary chat
 * spend (`resolveSpendPurpose` reads only the session). The sender passes the
 * label as the `turnCostTag` send option, and the input commits it when it
 * reaches the provider: every committed input sets or clears the session's
 * label, so a turn that exits or is replaced before its completion cannot
 * pass its label to the next one. The cost recorder reads the label for every
 * row of the turn; the turn's completion or the process's exit clears it.
 * Nothing is saved: a restart drops a label, which only costs that turn's label.
 */
export interface TurnCostTag {
  purpose: string;
  internalSource: string;
}

const tags = new Map<string, TurnCostTag>();

/** Called when an input commits to the provider: the new turn carries this label, or none. */
export function setTurnCostTag(instanceId: string, tag: TurnCostTag | undefined): void {
  if (tag) tags.set(instanceId, tag);
  else tags.delete(instanceId);
}

export function peekTurnCostTag(instanceId: string): TurnCostTag | undefined {
  return tags.get(instanceId);
}

export function clearTurnCostTag(instanceId: string): void {
  tags.delete(instanceId);
}

export function _resetTurnCostTagsForTesting(): void {
  tags.clear();
}
