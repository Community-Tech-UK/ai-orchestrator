/**
 * One place that says "the Spare time list or an account's status may have changed". The service and the confirm calls
 * announce here; the page's IPC handler listens and tells the window. It is kept apart from the service because the
 * handlers are registered at start-up, before the service exists, and the service is made again if it is restarted.
 * Nothing travels with the announcement: the page asks again.
 */
type Listener = () => void;

const listeners = new Set<Listener>();

export function onSpareTimeChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function announceSpareTimeChanged(): void {
  for (const listener of Array.from(listeners)) listener();
}

export function _resetSpareTimeChangesForTesting(): void {
  listeners.clear();
}
