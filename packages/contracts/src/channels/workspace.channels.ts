/**
 * IPC channels for workspace operations: VCS/Git, worktrees,
 * TODO management, LSP, multi-edit, bash validation, MCP servers,
 * codebase indexing, repo jobs, and task management.
 */
export const WORKSPACE_CHANNELS = {
  // VCS operations (Git)
  VCS_IS_REPO: 'vcs:is-repo',
  VCS_GET_STATUS: 'vcs:get-status',
  VCS_GET_BRANCHES: 'vcs:get-branches',
  VCS_GET_COMMITS: 'vcs:get-commits',
  VCS_GET_DIFF: 'vcs:get-diff',
  VCS_GET_FILE_HISTORY: 'vcs:get-file-history',
  VCS_GET_FILE_AT_COMMIT: 'vcs:get-file-at-commit',
  VCS_GET_BLAME: 'vcs:get-blame',
  VCS_FIND_REPOS: 'vcs:find-repos',
  VCS_WATCH_REPOS: 'vcs:watch-repos',
  VCS_STATUS_CHANGED: 'vcs:status-changed',
  VCS_WATCHING_CHANGED: 'vcs:watching-changed',
  VCS_STAGE_FILES: 'vcs:stage-files',
  VCS_UNSTAGE_FILES: 'vcs:unstage-files',
  // Phase 2d items 8–11
  VCS_DISCARD_FILES: 'vcs:discard-files',
  VCS_COMMIT: 'vcs:commit',
  VCS_FETCH: 'vcs:fetch',
  VCS_PULL: 'vcs:pull',
  VCS_PUSH: 'vcs:push',
  VCS_CHECKOUT_BRANCH: 'vcs:checkout-branch',
  /**
   * WS-B1 phase 1 — push a branch and open a GitHub pull request via `gh`.
   * Never automatic: gated by per-project opt-in + the never-delegable
   * `external_publish` approval, both enforced in `PrCreationService`.
   */
  VCS_CREATE_PULL_REQUEST: 'vcs:create-pull-request',
  /** Progress / status updates for long-running fetch / pull / push ops. */
  VCS_OPERATION_PROGRESS: 'vcs:operation-progress',
  /** Cancel an in-flight long-running operation by its opId. */
  VCS_OPERATION_CANCEL: 'vcs:operation-cancel',
  /**
   * Which files changed while one turn ran, from a snapshot of the folder taken
   * when the turn began and another when it settled (see TurnFileBaselineService).
   */
  VCS_TURN_FILE_CHANGES: 'vcs:turn-file-changes',

  // Git Worktree operations
  WORKTREE_CREATE: 'worktree:create',
  WORKTREE_LIST: 'worktree:list',
  WORKTREE_GET_STATUS: 'worktree:get-status',
  WORKTREE_LEFTOVERS_LIST: 'worktree:leftovers-list',
  WORKTREE_LEFTOVERS_PREVIEW: 'worktree:leftovers-preview',
  WORKTREE_LEFTOVERS_REMOVE: 'worktree:leftovers-remove',
  WORKTREE_COMPLETE: 'worktree:complete',
  WORKTREE_PREVIEW_MERGE: 'worktree:preview-merge',
  WORKTREE_MERGE: 'worktree:merge',
  WORKTREE_CLEANUP: 'worktree:cleanup',
  WORKTREE_ABANDON: 'worktree:abandon',
  WORKTREE_GET_SESSION: 'worktree:get-session',
  WORKTREE_LIST_SESSIONS: 'worktree:list-sessions',
  WORKTREE_DETECT_CONFLICTS: 'worktree:detect-conflicts',
  WORKTREE_SYNC: 'worktree:sync',
  WORKTREE_SESSION_CREATED: 'worktree:session-created',
  WORKTREE_SESSION_COMPLETED: 'worktree:session-completed',
  WORKTREE_CONFLICT_DETECTED: 'worktree:conflict-detected',

  // TODO operations
  TODO_GET_LIST: 'todo:get-list',
  TODO_CREATE: 'todo:create',
  TODO_UPDATE: 'todo:update',
  TODO_DELETE: 'todo:delete',
  TODO_WRITE_ALL: 'todo:write-all',
  TODO_CLEAR: 'todo:clear',
  TODO_GET_CURRENT: 'todo:get-current',
  TODO_LIST_CHANGED: 'todo:list-changed',

  // LSP operations
  LSP_GET_AVAILABLE_SERVERS: 'lsp:get-available-servers',
  LSP_GET_STATUS: 'lsp:get-status',
  LSP_GO_TO_DEFINITION: 'lsp:go-to-definition',
  LSP_FIND_REFERENCES: 'lsp:find-references',
  LSP_HOVER: 'lsp:hover',
  LSP_DOCUMENT_SYMBOLS: 'lsp:document-symbols',
  LSP_WORKSPACE_SYMBOLS: 'lsp:workspace-symbols',
  LSP_DIAGNOSTICS: 'lsp:diagnostics',
  LSP_IS_AVAILABLE: 'lsp:is-available',
  LSP_SHUTDOWN: 'lsp:shutdown',

  // Multi-Edit operations
  MULTIEDIT_PREVIEW: 'multiedit:preview',
  MULTIEDIT_APPLY: 'multiedit:apply',

  // Bash validation operations
  BASH_VALIDATE: 'bash:validate',

  // MCP operations
  MCP_GET_STATE: 'mcp:get-state',
  MCP_GET_SERVERS: 'mcp:get-servers',
  MCP_SET_SERVER_ENABLED: 'mcp:set-server-enabled',
  MCP_ADD_SERVER: 'mcp:add-server',
  MCP_REMOVE_SERVER: 'mcp:remove-server',
  MCP_CONNECT: 'mcp:connect',
  MCP_DISCONNECT: 'mcp:disconnect',
  MCP_RESTART: 'mcp:restart',
  MCP_GET_TOOLS: 'mcp:get-tools',
  MCP_GET_RESOURCES: 'mcp:get-resources',
  MCP_GET_PROMPTS: 'mcp:get-prompts',
  MCP_CALL_TOOL: 'mcp:call-tool',
  MCP_READ_RESOURCE: 'mcp:read-resource',
  MCP_GET_PROMPT: 'mcp:get-prompt',
  MCP_GET_PRESETS: 'mcp:get-presets',
  MCP_GET_BROWSER_AUTOMATION_HEALTH: 'mcp:get-browser-automation-health',
  MCP_STATE_CHANGED: 'mcp:state-changed',
  MCP_SERVER_STATUS_CHANGED: 'mcp:server-status-changed',
  MCP_GET_MULTI_PROVIDER_STATE: 'mcp:get-multi-provider-state',
  MCP_REFRESH_MULTI_PROVIDER_STATE: 'mcp:refresh-multi-provider-state',
  MCP_MULTI_PROVIDER_STATE_CHANGED: 'mcp:multi-provider-state-changed',
  MCP_ORCHESTRATOR_UPSERT: 'mcp:orchestrator:upsert',
  MCP_ORCHESTRATOR_DELETE: 'mcp:orchestrator:delete',
  MCP_ORCHESTRATOR_SET_INJECTION_TARGETS: 'mcp:orchestrator:set-injection-targets',
  MCP_CONNECTOR_AUTH: 'mcp:connector:auth',
  MCP_CONNECTOR_ADD_MICROSOFT365: 'mcp:connector:add-microsoft365',
  MCP_CONNECTOR_SET_WRITABLE: 'mcp:connector:set-writable',
  MCP_CONNECTOR_FORGET_ALWAYS_ALLOWED: 'mcp:connector:forget-always-allowed',
  MCP_PROVIDER_USER_UPSERT: 'mcp:provider:user:upsert',
  MCP_PROVIDER_USER_DELETE: 'mcp:provider:user:delete',
  MCP_PROVIDER_OPEN_SCOPE_FILE: 'mcp:provider:open-scope-file',
  MCP_WORKSPACE_CONNECTOR_LIST: 'mcp:workspace-connector:list',
  MCP_WORKSPACE_CONNECTOR_UPSERT: 'mcp:workspace-connector:upsert',
  MCP_WORKSPACE_CONNECTOR_DELETE: 'mcp:workspace-connector:delete',

  // Codebase Indexing operations
  CODEBASE_INDEX_STORE: 'codebase:index:store',
  CODEBASE_INDEX_FILE: 'codebase:index:file',
  CODEBASE_INDEX_CANCEL: 'codebase:index:cancel',
  CODEBASE_INDEX_STATUS: 'codebase:index:status',
  CODEBASE_INDEX_STATS: 'codebase:index:stats',
  CODEBASE_LEGACY_CLEAR: 'codebase:legacy:clear',
  CODEBASE_INDEX_PROGRESS: 'codebase:index:progress',
  CODEBASE_SEARCH: 'codebase:search',
  CODEBASE_SEARCH_SYMBOLS: 'codebase:search:symbols',
  CODEBASE_WATCHER_START: 'codebase:watcher:start',
  CODEBASE_WATCHER_STOP: 'codebase:watcher:stop',
  CODEBASE_WATCHER_STATUS: 'codebase:watcher:status',
  CODEBASE_WATCHER_CHANGES: 'codebase:watcher:changes',
  // Codebase auto-index coordinator
  CODEBASE_AUTO_STATUS_GET: 'codebase:auto:status:get',
  CODEBASE_AUTO_STATUS_CHANGED: 'codebase:auto:status:changed',
  // Unified workspace hint — renderer tells the main process which workspace
  // is the user's current focus. The handler fans the hint out to every
  // coordinator that subscribes to "workspace is present" events:
  //   - CodememPrewarmCoordinator (fast AST/LSP warm-up)
  //   - CodebaseIndexingAutoCoordinator (heavier embedding pipeline)
  //   - ProjectKnowledgeAutoMirrorCoordinator (RLM mirror of codemem snapshot)
  // Replaces the per-subsystem `CODEBASE_AUTO_HINT` + `CODEMEM_PREWARM_HINT`
  // channels — see docs/plans/2026-05-26-project-code-index-bridge-auto-mirror.md
  // for the consolidation rationale.
  WORKSPACE_HINT_ACTIVE: 'workspace:hint-active',

  // Background repo jobs
  REPO_JOB_SUBMIT: 'repo-job:submit',
  REPO_JOB_LIST: 'repo-job:list',
  REPO_JOB_GET: 'repo-job:get',
  REPO_JOB_CANCEL: 'repo-job:cancel',
  REPO_JOB_RERUN: 'repo-job:rerun',
  REPO_JOB_GET_STATS: 'repo-job:get-stats',
  REPO_JOB_CHANGED: 'repo-job:changed',

  // Task management (subagent spawning)
  TASK_GET_STATUS: 'task:get-status',
  TASK_GET_HISTORY: 'task:get-history',
  TASK_GET_BY_PARENT: 'task:get-by-parent',
  TASK_GET_BY_CHILD: 'task:get-by-child',
  TASK_CANCEL: 'task:cancel',
  TASK_GET_QUEUE: 'task:get-queue',
  TASK_GET_PREFLIGHT: 'task:get-preflight',
  TASK_COMPLETE: 'task:complete',
  TASK_PROGRESS: 'task:progress',
  TASK_ERROR: 'task:error',
} as const;
