import type { InterruptOrigin } from '@contracts/types/instance-events';

const PERSON_STOPS: ReadonlySet<InterruptOrigin> = new Set<InterruptOrigin>(['renderer-ipc', 'queued-send', 'mobile-gateway', 'channel-command', 'thin-client']);

/** A person ended the turn: they pressed Stop, or sent a steering message in the window. A restart or a usage limit is not that. */
export function isPersonStop(origin: InterruptOrigin): boolean {
  return PERSON_STOPS.has(origin);
}
