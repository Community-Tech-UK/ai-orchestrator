import type { MailEnvelope, MailFolderScope, MailPage, MailPosition, MailProvider } from '../../shared/types/mail-watch.types';

/** Reads headers from one approved folder. It decides nothing and stores nothing. */
export interface MailSource {
  /** One bounded page of changes after a saved position. */
  readPage(scope: MailFolderScope, position: MailPosition, signal: AbortSignal): Promise<MailPage>;
  /** The same message again, or null when it has left this folder. */
  readOne(scope: MailFolderScope, key: string, signal: AbortSignal): Promise<MailEnvelope | null>;
}

export type MailReaders = Partial<Record<MailProvider, MailSource>>;

/**
 * `position-lost`: the provider forgot our place. `permission-lost`: the sign-in, grant or connection no longer allows
 * it. Everything else is `temporary` and tried again.
 */
export type MailSourceErrorKind = 'temporary' | 'position-lost' | 'permission-lost' | 'folder-missing';

export class MailSourceError extends Error {
  /** `reason` is a fixed, content-free code: it is stored and shown. */
  constructor(readonly kind: MailSourceErrorKind, readonly reason: string,
    readonly options: { retryAfterMs?: number | null; identitiesChanged?: boolean } = {}) {
    super(`mail_source:${kind}:${reason}`);
  }
}
