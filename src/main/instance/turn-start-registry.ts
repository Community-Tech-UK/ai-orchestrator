import type { InstanceSendInputOptions } from './instance-input-cancellation';

/**
 * What started each session's current turn, kept only until that turn's
 * completion identity is captured so its cost rows can say whether a person,
 * another session or one of Harness's own features started it. Only the two
 * paths that note a start are labelled: `InstanceCommunication.sendInput` and a
 * session's create-time first prompt. A turn started any other way is booked
 * with no label, never with the label of the turn before it: taking the label at
 * completion removes it, and each direct send that can follow an unfinished turn
 * (the overflow retry, the recovery and nudge sends after a respawn, history
 * replays, agent-mode and runtime-change notices) removes any leftover first.
 * Nothing is saved: a restart drops a label, which costs only that turn's label.
 */
const starts = new Map<string, string>();

/**
 * The label for a turn started by a send, first match wins: the Harness
 * feature that wrote the text, another session's message, a bare carry-on, a
 * queued message, otherwise a person. `person` is therefore returned only when
 * `isAutomaticInstanceInput(options)` is false.
 */
export function turnStartLabel(options?: InstanceSendInputOptions): string {
  if (options?.internalSource) return options.internalSource;
  if (options?.crossSessionSourceId) return 'other-session';
  if (options?.autoContinuation) return 'carry-on';
  if (options?.automatedInput) return 'queued';
  return 'person';
}

export function noteTurnStart(instanceId: string, label: string): void {
  starts.set(instanceId, label);
}

export function peekTurnStart(instanceId: string): string | undefined {
  return starts.get(instanceId);
}

/** Returns the label and removes it, so the next turn cannot inherit it. */
export function takeTurnStart(instanceId: string): string | undefined {
  const label = starts.get(instanceId);
  starts.delete(instanceId);
  return label;
}

export function removeTurnStart(instanceId: string): void {
  starts.delete(instanceId);
}

export function _resetForTesting(): void {
  starts.clear();
}
