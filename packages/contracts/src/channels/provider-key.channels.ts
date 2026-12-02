/**
 * IPC channels for the long-lived keys Copilot and Cursor take instead of a sign-in.
 *
 * The one place a pasted key crosses into the app. `provider-key:save` carries the key from Settings to the main
 * process and nothing carries it back: the status reply is only whether a key is saved and when. The main handler
 * never logs the payload or repeats it in an error.
 */
export const PROVIDER_KEY_CHANNELS = {
  /** Renderer → main: check and save a pasted key for one tool and account. Returns a result, never the key. */
  PROVIDER_KEY_SAVE: 'provider-key:save',
  /** Renderer → main: whether a key is saved for one tool and account, and when. */
  PROVIDER_KEY_STATUS: 'provider-key:status',
} as const;
