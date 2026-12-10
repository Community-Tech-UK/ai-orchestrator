/**
 * Thrown when a session is tied to one computer (a phone member's own, or one named by a caller) and that computer
 * is off or not connected. The message is the technical reason, kept under Details; `plainSentence` is what the
 * person reads.
 */
export class ForcedWorkerUnavailableError extends Error {
  readonly code = 'forced-worker-unavailable';
  readonly plainSentence =
    'The computer this session has to run on is off or not connected to Harness. Switch it on, wait for it to connect, then try again.';

  constructor(message: string) {
    super(message);
    this.name = 'ForcedWorkerUnavailableError';
  }
}

export function isForcedWorkerUnavailableError(error: unknown): error is ForcedWorkerUnavailableError {
  return error instanceof ForcedWorkerUnavailableError;
}
