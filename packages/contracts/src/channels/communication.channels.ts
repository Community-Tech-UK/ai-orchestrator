/**
 * IPC channels for channel management,
 * reaction engine, remote observer, remote nodes, and remote filesystem.
 */
export const COMMUNICATION_CHANNELS = {

  // Channel management (request/response)
  CHANNEL_CONNECT: 'channel:connect',
  CHANNEL_DISCONNECT: 'channel:disconnect',
  CHANNEL_GET_STATUS: 'channel:get-status',
  CHANNEL_GET_MESSAGES: 'channel:get-messages',
  CHANNEL_SEND_MESSAGE: 'channel:send-message',
  CHANNEL_PAIR_SENDER: 'channel:pair-sender',
  CHANNEL_SET_ACCESS_POLICY: 'channel:set-access-policy',
  CHANNEL_GET_ACCESS_POLICY: 'channel:get-access-policy',

  // Channel push events (main -> renderer)
  CHANNEL_STATUS_CHANGED: 'channel:status-changed',
  CHANNEL_MESSAGE_RECEIVED: 'channel:message-received',
  CHANNEL_RESPONSE_SENT: 'channel:response-sent',
  CHANNEL_ERROR: 'channel:error',

  // Reaction Engine
  REACTION_GET_CONFIG: 'reaction:get-config',
  REACTION_UPDATE_CONFIG: 'reaction:update-config',
  REACTION_TRACK_INSTANCE: 'reaction:track-instance',
  REACTION_UNTRACK_INSTANCE: 'reaction:untrack-instance',
  REACTION_GET_TRACKED: 'reaction:get-tracked',
  REACTION_GET_STATE: 'reaction:get-state',
  REACTION_SET_ARMED: 'reaction:set-armed',
  REACTION_SET_AUTO_MERGE: 'reaction:set-auto-merge',
  REACTION_EVENT: 'reaction:event',
  REACTION_ESCALATED: 'reaction:escalated',

  // Remote observer / read-only access
  REMOTE_OBSERVER_GET_STATUS: 'remote-observer:get-status',
  REMOTE_OBSERVER_START: 'remote-observer:start',
  REMOTE_OBSERVER_STOP: 'remote-observer:stop',
  REMOTE_OBSERVER_ROTATE_TOKEN: 'remote-observer:rotate-token',

  // Remote nodes
  REMOTE_NODE_LIST: 'remote-node:list',
  REMOTE_NODE_GET: 'remote-node:get',
  REMOTE_NODE_START_SERVER: 'remote-node:start-server',
  REMOTE_NODE_STOP_SERVER: 'remote-node:stop-server',
  REMOTE_NODE_EVENT: 'remote-node:event',
  REMOTE_NODE_NODES_CHANGED: 'remote-node:nodes-changed',
  REMOTE_NODE_REGENERATE_TOKEN: 'remote-node:regenerate-token',
  REMOTE_NODE_SET_TOKEN: 'remote-node:set-token',
  REMOTE_NODE_ISSUE_PAIRING: 'remote-node:issue-pairing',
  REMOTE_NODE_LIST_PAIRINGS: 'remote-node:list-pairings',
  REMOTE_NODE_REVOKE_PAIRING: 'remote-node:revoke-pairing',
  REMOTE_NODE_REVOKE: 'remote-node:revoke',
  REMOTE_NODE_RESET_CONNECTION: 'remote-node:reset-connection',
  REMOTE_NODE_GET_SERVER_STATUS: 'remote-node:get-server-status',
  COMPUTERS_GET_TEST_MACHINE: 'computers:get-test-machine',
  COMPUTERS_CHANGE_TEST_MACHINE: 'computers:change-test-machine',
  COMPUTERS_GET_QUEUE_JOBS: 'computers:get-queue-jobs',
  COMPUTERS_CHANGE_QUEUE_JOBS: 'computers:change-queue-jobs',
  COMPUTERS_CHECK_QUEUE_PROJECT: 'computers:check-queue-project',
  COMPUTERS_SET_USE_THIS_MAC: 'computers:set-use-this-mac',
  LIVE_TEST_TEST_MAC: 'live-test:test-mac',
  /** Live-test app only: hold a Claude usage snapshot (for example one model's weekly window spent) in the copy. */
  LIVE_TEST_QUOTA_SNAPSHOT: 'live-test:quota-snapshot',
  /** Live-test app only: a stand-in Linear (private team, statuses, invented tickets) the copy's Linear code can connect to. */
  LIVE_TEST_LINEAR_STAND_IN: 'live-test:linear-stand-in',
  /** Live-test app only: make and give figures to stand-in pooled Claude accounts the copy owns. */
  LIVE_TEST_POOLED_ACCOUNT: 'live-test:pooled-account',
  REMOTE_NODE_REPAIR_DIAGNOSE: 'remote-node:repair:diagnose',
  REMOTE_NODE_REPAIR_COMMAND: 'remote-node:repair:command',
  REMOTE_NODE_PROVIDER_DIAGNOSE: 'remote-node:provider:diagnose',
  REMOTE_NODE_SERVICE_STATUS: 'remote-node:service:status',
  REMOTE_NODE_SERVICE_RESTART: 'remote-node:service:restart',
  REMOTE_NODE_SERVICE_STOP: 'remote-node:service:stop',
  REMOTE_NODE_SERVICE_UNINSTALL: 'remote-node:service:uninstall',
  REMOTE_NODE_UPDATE_BROWSER_AUTOMATION: 'remote-node:update-browser-automation',
  REMOTE_NODE_UPDATE_ANDROID_AUTOMATION: 'remote-node:update-android-automation',
  REMOTE_NODE_RUN_BROWSER_LOGIN: 'remote-node:run-browser-login',
  PAIR_BOTH_COORDINATOR_START: 'pair-both:coordinator:start',
  PAIR_BOTH_COORDINATOR_STOP: 'pair-both:coordinator:stop',
  PAIR_BOTH_COORDINATOR_APPROVE: 'pair-both:coordinator:approve',
  PAIR_BOTH_COORDINATOR_REJECT: 'pair-both:coordinator:reject',
  PAIR_BOTH_COORDINATOR_STATE: 'pair-both:coordinator:state',
  PAIR_BOTH_WORKER_DISCOVER: 'pair-both:worker:discover',
  PAIR_BOTH_WORKER_CONNECT: 'pair-both:worker:connect',
  PAIR_BOTH_WORKER_CONFIRM_CODE: 'pair-both:worker:confirm-code',
  PAIR_BOTH_WORKER_WAIT_RESULT: 'pair-both:worker:wait-result',
  PAIR_BOTH_WORKER_APPLY_MANUAL: 'pair-both:worker:apply-manual',
  PAIR_BOTH_WORKER_RUN_MODE: 'pair-both:worker:run-mode',
  PAIR_BOTH_WORKER_STOP: 'pair-both:worker:stop',
  PAIR_BOTH_WORKER_UNPAIR: 'pair-both:worker:unpair',
  PAIR_BOTH_WORKER_STATUS: 'pair-both:worker:status',

  // Remote Filesystem operations
  REMOTE_FS_READ_DIR: 'remote-fs:read-dir',
  REMOTE_FS_STAT: 'remote-fs:stat',
  REMOTE_FS_SEARCH: 'remote-fs:search',
  REMOTE_FS_WATCH: 'remote-fs:watch',
  REMOTE_FS_UNWATCH: 'remote-fs:unwatch',
  REMOTE_FS_EVENT: 'remote-fs:event',

  // File transfer (coordinator <-> remote node)
  REMOTE_FS_COPY_TO_REMOTE: 'remote-fs:copy-to-remote',
  REMOTE_FS_COPY_FROM_REMOTE: 'remote-fs:copy-from-remote',
  REMOTE_FS_READ_FILE: 'remote-fs:read-file',
  REMOTE_FS_WRITE_FILE: 'remote-fs:write-file',

  // Directory sync (rsync-style)
  REMOTE_FS_SYNC_START: 'remote-fs:sync-start',
  REMOTE_FS_SYNC_PROGRESS: 'remote-fs:sync-progress',
  REMOTE_FS_SYNC_CANCEL: 'remote-fs:sync-cancel',
  REMOTE_FS_SYNC_DIFF: 'remote-fs:sync-diff',
} as const;
