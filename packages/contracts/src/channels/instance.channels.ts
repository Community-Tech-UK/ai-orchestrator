/**
 * IPC channels for instance lifecycle: creation, I/O, hibernation, and context compaction.
 */
export const INSTANCE_CHANNELS = {
  // Instance management
  INSTANCE_CREATE: 'instance:create',
  INSTANCE_CREATE_WITH_MESSAGE: 'instance:create-with-message',
  INSTANCE_TERMINATE: 'instance:terminate',
  INSTANCE_TERMINATE_ALL: 'instance:terminate-all',
  INSTANCE_RESTART: 'instance:restart',
  INSTANCE_RESTART_FRESH: 'instance:restart-fresh',
  INSTANCE_RENAME: 'instance:rename',
  INSTANCE_CHANGE_AGENT_MODE: 'instance:change-agent-mode',
  INSTANCE_TOGGLE_YOLO_MODE: 'instance:toggle-yolo-mode',
  /** Trusted renderer → main: set or clear live-session Computer Use autonomy. */
  INSTANCE_SET_COMPUTER_USE_MODE: 'instance:set-computer-use-mode',
  /** Main → renderer: yolo mode changed, or a change was queued/cancelled while busy. */
  INSTANCE_YOLO_TOGGLED: 'instance:yolo-toggled',
  INSTANCE_TOGGLE_FAST_MODE: 'instance:toggle-fast-mode',
  /** Main → renderer: fast mode changed (user toggle or provider auto-revert). */
  INSTANCE_FAST_TOGGLED: 'instance:fast-toggled',
  INSTANCE_CHANGE_MODEL: 'instance:change-model',
  INSTANCE_SEND_INPUT: 'instance:send-input',
  INSTANCE_QUICK_ASK: 'instance:quick-ask',
  INSTANCE_STEER_INPUT: 'instance:steer-input',
  INSTANCE_INTERRUPT: 'instance:interrupt',
  /** Resume a session parked on a provider limit immediately (skip the wait). */
  INSTANCE_PROVIDER_LIMIT_RESUME_NOW: 'instance:provider-limit-resume-now',
  /** Cancel a provider-limit park so the session won't auto-resume. */
  INSTANCE_PROVIDER_LIMIT_CANCEL: 'instance:provider-limit-cancel',
  INSTANCE_FAILOVER_NOW: 'instance:failover-now',
  /** Re-probe provider auth for a signed-out session and resume if it is back. */
  INSTANCE_AUTH_REPAIR_RETRY: 'instance:auth-repair-retry',
  /** Dismiss the signed-out banner and stop watching for a sign-in. */
  INSTANCE_AUTH_REPAIR_CANCEL: 'instance:auth-repair-cancel',
  INSTANCE_HARDENED_ALLOW_PATH: 'instance:hardened-allow-path',
  INSTANCE_STATE_UPDATE: 'instance:state-update',
  INSTANCE_BATCH_UPDATE: 'instance:batch-update',
  INSTANCE_CREATED: 'instance:created',
  INSTANCE_REMOVED: 'instance:removed',
  INSTANCE_SUBAGENT_USAGE: 'instance:subagent-usage',
  INSTANCE_INPUT_CONTEXT_DELIVERED: 'instance:input-context-delivered',
  INSTANCE_LIST: 'instance:list',
  INSTANCE_LOAD_OLDER_MESSAGES: 'instance:load-older-messages',
  INSTANCE_GET_PROMPT_INDEX: 'instance:get-prompt-index',

  // Hibernation lifecycle
  INSTANCE_HIBERNATE: 'instance:hibernate',
  INSTANCE_HIBERNATED: 'instance:hibernated',
  INSTANCE_WAKE: 'instance:wake',
  INSTANCE_WAKING: 'instance:waking',
  INSTANCE_TRANSCRIPT_CHUNK: 'instance:transcript-chunk',

  // Context compaction
  INSTANCE_COMPACT: 'instance:compact',
  /** WS-B7: read-only manual-compaction preview (affected range, boundary, mode). */
  INSTANCE_COMPACTION_PREVIEW: 'instance:compaction-preview',
  /** WS-B7: boundary-aware manual compaction apply (checkpoint + "keep latest N exchanges"). */
  INSTANCE_COMPACTION_APPLY: 'instance:compaction-apply',
  INSTANCE_RECOVER_COMPACTION_CONTEXT: 'instance:recover-compaction-context',
  INSTANCE_COMPACT_STATUS: 'instance:compact-status',
  CONTEXT_WARNING: 'context:warning',

  // Input required events (CLI permission prompts, etc.)
  INPUT_REQUIRED: 'instance:input-required',
  INPUT_REQUIRED_RESPOND: 'instance:input-required-respond',
  /** Main → renderer: a pending input request was settled without the user (timeout, auto-approve, turn cancelled, CLI exit). */
  INPUT_REQUIRED_RESOLVED: 'instance:input-required-resolved',

  /** Live-test app only: start or remove a disposable session that raises a real question card. */
  LIVE_TEST_QUESTION_SESSION_CREATE: 'instance:live-test-question-session-create',
  LIVE_TEST_QUESTION_SESSION_REMOVE: 'instance:live-test-question-session-remove',
  /** Live-test copy only: a stand-in queue worker/checker/triage session that can call the live-test child tools. */
  LIVE_TEST_CHILD_CALLER_CREATE: 'instance:live-test-child-caller-create',
  /** Live-test copy only: run one live-test child tool as a caller made by the create channel. */
  LIVE_TEST_CHILD_CALL: 'instance:live-test-child-call',
  /** Live-test copy only: end a caller made by the create channel, with its children. */
  LIVE_TEST_CHILD_CALLER_REMOVE: 'instance:live-test-child-caller-remove',
  /** Live-test copy only: make, restore after a restart, read or clear a stand-in child whose owner is gone. */
  LIVE_TEST_CHILD_ORPHAN: 'instance:live-test-child-orphan',
  /** Live-test app only: set, read or reset the main window's real page zoom. */
  LIVE_TEST_PAGE_ZOOM: 'instance:live-test-page-zoom',
  /** Live-test app only: close a fixture tab inside, or stop the extension's service worker of, a disposable worker's test browser. */
  LIVE_TEST_BROWSER_CHROME_CONTROL: 'instance:live-test-browser-chrome-control',
  /** Live-test app only: start, read or remove a disposable Codex session on a loopback stand-in provider. */
  LIVE_TEST_CODEX_STAND_IN: 'instance:live-test-codex-stand-in',
  /** Live-test app only: list and click the app and Dock menus, answer open message boxes, change the main window's state. */
  LIVE_TEST_NATIVE_UI: 'instance:live-test-native-ui',

  // Queue persistence (Pause on VPN feature)
  INSTANCE_QUEUE_SAVE: 'instance:queue-save',
  INSTANCE_QUEUE_LOAD_ALL: 'instance:queue-load-all',
  INSTANCE_QUEUE_INITIAL_PROMPT: 'instance:queue-initial-prompt',

  // Cross-session messaging (user-initiated sends from the renderer)
  /** Trusted renderer → main: deliver a text message into another live instance. */
  INSTANCE_SEND_CROSS_SESSION_MESSAGE: 'instance:send-cross-session-message',
  /** List instances currently addressable for cross-session messaging, with rejection reasons. */
  INSTANCE_LIST_MESSAGEABLE_SESSIONS: 'instance:list-messageable-sessions',
  /** Toggle whether this instance accepts incoming cross-session messages. */
  INSTANCE_TOGGLE_ALLOW_INCOMING_SESSION_MESSAGES: 'instance:toggle-allow-incoming-session-messages',
} as const;
