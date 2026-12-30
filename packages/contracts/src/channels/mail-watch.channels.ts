export const MAIL_WATCH_CHANNELS = {
  // Commands (renderer -> main). Renderer only: no agent-reachable route calls any of these.
  MAIL_WATCH_OVERVIEW: 'mail-watch:overview',
  MAIL_WATCH_FAULTS: 'mail-watch:faults',
  MAIL_WATCH_RULE: 'mail-watch:rule',
  MAIL_WATCH_PREVIEW: 'mail-watch:preview',
  MAIL_WATCH_ACT: 'mail-watch:act',
  MAIL_WATCH_SESSION_WAITS: 'mail-watch:session-waits',
  // Event (main -> renderer): something above may have changed, so ask again. Carries nothing.
  MAIL_WATCH_CHANGED: 'mail-watch:changed',
} as const;
