/** How a connector sign-in ended when it did not sign in. */
export type ConnectorSignInFailure = 'timed-out' | 'cancelled' | 'declined' | 'needs-james' | 'failed';

/** A sign-in that ended without signing in. The message is plain text for James or the agent, never a secret. */
export class ConnectorSignInError extends Error {
  constructor(message: string, readonly outcome: ConnectorSignInFailure) {
    super(message);
    this.name = 'ConnectorSignInError';
  }
}

/** What a session sees when it calls a connector whose sign-in has lapsed. */
export function connectorSignInRequiredMessage(name: string): string {
  return `The ${name} connector is signed out. Call connector_sign_in to sign it in again; if that needs James, it will say so.`;
}
