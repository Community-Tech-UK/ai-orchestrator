/**
 * JSON-RPC 2.0 message types for coordinator <-> worker node communication.
 */

// -- RPC Method Constants --

/** Methods sent FROM worker node TO coordinator */
export const NODE_TO_COORDINATOR = {
  CODEX_DEVICE_LOGIN_DELIVER: 'provider.codexDevice.deliver',
  CLAUDE_TOKEN_DELIVER: 'provider.claudeToken.deliver',
  REGISTER: 'node.register',
  HEARTBEAT: 'node.heartbeat',
  INSTANCE_OUTPUT: 'instance.output',
  INSTANCE_OUTPUT_BATCH: 'instance.outputBatch',
  INSTANCE_HEARTBEAT: 'instance.heartbeat',
  INSTANCE_COMPLETE: 'instance.complete',
  INSTANCE_STATE_CHANGE: 'instance.stateChange',
  INSTANCE_PERMISSION_REQUEST: 'instance.permissionRequest',
  INSTANCE_CONTEXT: 'instance.context',
  INSTANCE_TELEMETRY: 'instance.telemetry',
  FS_EVENT: 'fs.event',
  TERMINAL_OUTPUT: 'terminal.output',
  TERMINAL_EXIT: 'terminal.exit',
  // Remote browser CDP tunnel (Path 2): frames from the node's Chrome back to
  // the coordinator's puppeteer transport.
  BROWSER_CDP_MESSAGE: 'browser.cdp.message',
  BROWSER_CDP_CLOSED: 'browser.cdp.closed',
  // Remote browser extension relay (Path 3): a worker's Chrome extension
  // forwards native-host events to the coordinator over the node socket.
  BROWSER_EXT_ATTACH_TAB: 'browser.ext.attachTab',
  BROWSER_EXT_POLL_COMMAND: 'browser.ext.pollCommand',
  BROWSER_EXT_COMMAND_RESULT: 'browser.ext.commandResult',
  // Immediate ack that the extension RECEIVED a command (before executing it):
  // lets the coordinator distinguish a lost handoff from a slow execution.
  BROWSER_EXT_COMMAND_RECEIVED: 'browser.ext.commandReceived',
  // Native host announcing its extension port closed (Chrome quit / SW replaced).
  BROWSER_EXT_DISCONNECTED: 'browser.ext.disconnected',
  // A scheduled job's session on the node reporting its result (rpc-automation-result.ts).
  AUTOMATION_RESULT: 'automation.result',
} as const;

/** Methods sent FROM coordinator TO worker node */
export const COORDINATOR_TO_NODE = {
  CLAUDE_TOKEN_HAND_IN: 'provider.claudeToken.handIn',
  CLAUDE_TOKEN_DROP: 'provider.claudeToken.drop',
  CLAUDE_TOKEN_MINT_START: 'provider.claudeToken.mintStart',
  CLAUDE_TOKEN_MINT_READ: 'provider.claudeToken.mintRead',
  CLAUDE_TOKEN_MINT_CODE: 'provider.claudeToken.mintCode',
  CLAUDE_TOKEN_MINT_CANCEL: 'provider.claudeToken.mintCancel',
  PROVIDER_KEY_HAND_IN: 'provider.key.handIn',
  PROVIDER_KEY_DROP: 'provider.key.drop',
  CODEX_DEVICE_LOGIN_START: 'provider.codexDevice.start',
  CODEX_DEVICE_LOGIN_READ: 'provider.codexDevice.read',
  CODEX_DEVICE_LOGIN_CANCEL: 'provider.codexDevice.cancel',
  CODEX_DEVICE_LOGIN_HANDOFF: 'provider.codexDevice.handoff',
  INSTANCE_SPAWN: 'instance.spawn',
  INSTANCE_SEND_INPUT: 'instance.sendInput',
  INSTANCE_SEND_RAW: 'instance.sendRaw',
  INSTANCE_CHANGE_MODEL: 'instance.changeModel',
  INSTANCE_SAMPLE_STALL_PROCESS: 'instance.sampleStallProcess',
  INSTANCE_TERMINATE: 'instance.terminate',
  INSTANCE_INTERRUPT: 'instance.interrupt',
  INSTANCE_HIBERNATE: 'instance.hibernate',
  INSTANCE_WAKE: 'instance.wake',
  LOCAL_MODEL_SESSION_START: 'localModel.session.start',
  LOCAL_MODEL_SESSION_SEND_INPUT: 'localModel.session.sendInput',
  LOCAL_MODEL_SESSION_TERMINATE: 'localModel.session.terminate',
  LOCAL_MODEL_SESSION_INTERRUPT: 'localModel.session.interrupt',
  TERMINAL_CREATE: 'terminal.create',
  TERMINAL_INPUT: 'terminal.input',
  TERMINAL_RESIZE: 'terminal.resize',
  TERMINAL_KILL: 'terminal.kill',
  NODE_PING: 'node.ping',
  NODE_KEEP_AWAKE: 'node.keepAwake',
  WINDOWS_JOB: 'windows.job',
  NODE_EXEC: 'node.exec',
  // WS15 stream durability: replay request after reconnect + cursor acks.
  STREAM_RESUME: 'node.streamResume',
  STREAM_ACK: 'node.streamAck',
  // Notification: the coordinator's current reachable URLs, sent after each
  // registration so a worker survives the host's LAN IP changing.
  COORDINATOR_ADDRESSES: 'node.coordinatorAddresses',
  FS_READ_DIRECTORY: 'fs.readDirectory',
  FS_STAT: 'fs.stat',
  FS_SEARCH: 'fs.search',
  FS_WATCH: 'fs.watch',
  FS_UNWATCH: 'fs.unwatch',
  FS_READ_FILE: 'fs.readFile',
  FS_WRITE_FILE: 'fs.writeFile',
  FS_READ_FILE_CHUNK: 'fs.readFileChunk',
  FS_WRITE_FILE_CHUNK: 'fs.writeFileChunk',
  SYNC_SCAN_DIRECTORY: 'sync.scanDirectory',
  SYNC_GET_BLOCK_SIGNATURES: 'sync.getBlockSignatures',
  SYNC_COMPUTE_DELTA: 'sync.computeDelta',
  SYNC_APPLY_DELTA: 'sync.applyDelta',
  SYNC_DELETE_FILE: 'sync.deleteFile',
  PROVIDER_DIAGNOSE: 'provider.diagnose',
  SERVICE_STATUS: 'service.status',
  SERVICE_RESTART: 'service.restart',
  SERVICE_STOP: 'service.stop',
  SERVICE_UNINSTALL: 'service.uninstall',
  CONFIG_UPDATE: 'config.update',
  // Remote browser CDP tunnel (Path 2): the coordinator's gateway drives the
  // node's Chrome by tunneling CDP frames over this connection.
  BROWSER_CDP_OPEN: 'browser.cdp.open',
  BROWSER_CDP_SEND: 'browser.cdp.send',
  BROWSER_CDP_CLOSE: 'browser.cdp.close',
  // Stop the worker's managed Chrome (frees the automation profile dir lock so a
  // guided headful login can open it). Config stays enabled; Chrome relaunches
  // lazily on the next browser-enabled spawn.
  BROWSER_STOP_MANAGED: 'browser.stopManaged',
  BROWSER_EXTENSION_RECOVER: 'browser.extension.recover',
  // Leased install of a branch's extension build into the folder Chrome loads, for tests.
  BROWSER_EXTENSION_TEST_INSTALL: 'browser.extension.testInstall',
  // Open a URL in a new, unshared tab of a disposable worker's test-owned browser and report what the extension recorded.
  BROWSER_TEST_BROWSER_PROBE: 'browser.testBrowser.unsharedTabProbe',
  // Close a page or stop the extension's service worker in a disposable worker's own test browser (live-test probes).
  BROWSER_TEST_BROWSER_CONTROL: 'browser.testBrowser.control',
  AUXILIARY_MODEL_LIST: 'auxiliaryModel.list',
  AUXILIARY_MODEL_GENERATE: 'auxiliaryModel.generate',
  AUDIO_TRANSCRIBE: 'audio.transcribe',
  LOCAL_AI_HEALTH_CHECK: 'localAi.health.check',
  LOCAL_AI_HEALTH_DIAGNOSE: 'localAi.health.diagnose',
  LOCAL_AI_HEALTH_REPAIR: 'localAi.health.repair',
  // Plan Queue jobs on this node (capability `queueJobs: 1`); see src/shared/types/queue-job.types.ts.
  QUEUE_READ_ONLY: 'queue.readOnly',
  QUEUE_HAVE: 'queue.have',
  QUEUE_RECEIVE: 'queue.receive',
  QUEUE_PREPARE: 'queue.prepare',
  QUEUE_COLLECT: 'queue.collect',
  QUEUE_FETCH_PACK: 'queue.fetchPack',
  QUEUE_READ_REPORT: 'queue.readReport',
  QUEUE_DELETE_LEFT_OUT: 'queue.deleteLeftOut',
  QUEUE_REMOVE: 'queue.remove',
  QUEUE_PROJECT_CHECK: 'queue.projectCheck',
  QUEUE_INTERNET: 'queue.internet',
} as const;

export type RpcScope = 'instance' | 'service';

// -- JSON-RPC 2.0 Message Types --

export interface RpcRequest {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params?: unknown;
  token?: string;
  scope?: RpcScope;
}

export interface RpcResponse {
  jsonrpc: '2.0';
  id: string | number;
  result?: unknown;
  error?: RpcError;
}

export interface RpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
  token?: string;
  scope?: RpcScope;
}

export interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

/** Response sent to worker after successful enrollment */
export interface EnrollmentResult {
  nodeId: string;
  token: string;
  recoveryToken?: string;
  /**
   * The coordinator puts a node's idle sessions to sleep when that node's
   * worker process restarts, so the next message resumes them. Only then may
   * the worker restart for an update while idle sessions are open. Absent
   * from older coordinators, whose idle sessions would silently break.
   */
  sleepsIdleSessionsOnWorkerRestart?: boolean;
}

// -- Standard JSON-RPC Error Codes --

export const RPC_ERROR_CODES = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  UNAUTHORIZED: -32000,
  NODE_NOT_FOUND: -32001,
  INSTANCE_NOT_FOUND: -32002,
  SPAWN_FAILED: -32003,
  FILESYSTEM_ERROR: -32004,
  INPUT_REQUIRED_NOT_PENDING: -32005,
  MODEL_CHANGE_REJECTED: -32006,
  MODEL_CHANGE_FAILED_AFTER_TEARDOWN: -32007,
} as const;

// -- Helpers --

export function createRpcRequest(
  id: string | number,
  method: string,
  params?: unknown,
  token?: string,
  scope?: RpcScope
): RpcRequest {
  return { jsonrpc: '2.0', id, method, params, token, scope };
}

export function createRpcResponse(
  id: string | number,
  result: unknown
): RpcResponse {
  return { jsonrpc: '2.0', id, result };
}

export function createRpcError(
  id: string | number,
  code: number,
  message: string,
  data?: unknown
): RpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message, data } };
}

export function createRpcNotification(
  method: string,
  params?: unknown,
  token?: string,
  scope?: RpcScope
): RpcNotification {
  return { jsonrpc: '2.0', method, params, token, scope };
}

export function isRpcRequest(msg: unknown): msg is RpcRequest {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    (msg as RpcRequest).jsonrpc === '2.0' &&
    'id' in msg &&
    'method' in msg
  );
}

export function isRpcResponse(msg: unknown): msg is RpcResponse {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    (msg as RpcResponse).jsonrpc === '2.0' &&
    'id' in msg &&
    !('method' in msg)
  );
}

export function isRpcNotification(msg: unknown): msg is RpcNotification {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    (msg as RpcNotification).jsonrpc === '2.0' &&
    'method' in msg &&
    !('id' in msg)
  );
}
