import type { SessionKind } from '../../../shared/types/session-kind.types';
import type { CodexTrialArm } from './codex/codex-thread-policy';
import type { TrialKeySource } from '../../../shared/utils/machine-session';
import type { CodexReasoningEffort } from './codex/app-server-types';

type CodexApprovalMode = 'suggest' | 'auto-edit' | 'full-auto';
type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';

/** Codex CLI and app-server configuration shared by every adapter layer. */
export interface CodexCliConfig {
  /** Explicit metadata only; no environment or config object is serialized. */
  instanceId?: string;
  jobId?: string;
  /** Injectable receipt file for isolated runtimes and tests. */
  usageLogFile?: string;
  /** Worker-owned sink for the validated final numeric projection, instead of a local Electron file. */
  onEphemeralUsage?: (receipt: import('../../../shared/types/codex-ephemeral-usage.types').CodexEphemeralUsage) => void;
  sessionKind?: SessionKind;
  trialKey?: string;
  trialKeySource?: TrialKeySource;
  /** Set by the queue for a plan over about 100 KB: such a thread skips the 272K machine-work window cap. */
  planQueueLargeDocument?: boolean;
  /**
   * Context window in effect for this thread. App-server threads record the window of the config Codex accepted;
   * exec fallback records the `model_context_window` override the process was spawned with (Codex clamps it to
   * the model maximum). Not a user-configured preference.
   */
  effectiveContextWindow?: number;
  trialArm?: CodexTrialArm;
  /** Helper-agent level the controller resolved for this remote spawn; a worker with no settings store applies it. */
  helperLevel?: 'off' | 'economy' | 'full';
  /** Remote worker only: the controller resolved that this checker omits the skills catalog. */
  omitSkillCatalog?: boolean;
  /** Plan-queue role (`planQueueRole`), so the policy can tell a checker from a worker. */
  queueRole?: string;
  /** Set once a thread starts or resumes with the skills catalog switched off. */
  skillCatalogOmitted?: boolean;
  additionalWritableDirs?: string[];
  approvalMode?: CodexApprovalMode;
  /**
   * Account-pool profile home whose `auth.json` the per-instance temp
   * `CODEX_HOME` links instead of `~/.codex/auth.json`.
   */
  authSourceDir?: string;
  /** `-c key=value` overrides added to every app-server and exec invocation. */
  configOverrides?: readonly string[];
  /** A session working on a Linear ticket: Linear servers are left out of the configuration Harness writes. */
  dropLinearServers?: boolean;
  /** Variables removed from the child env after the ambient merge. */
  envRemove?: readonly string[];
  browserGatewayInstanceId?: string;
  contextCostGovernorEnabled?: boolean;
  env?: Record<string, string>;
  ephemeral?: boolean;
  fastMode?: boolean;
  /** Harness instance identity for trial outcomes; sessionId is the native Codex resume target. */
  harnessInstanceId?: string;
  mcpServersConfigToml?: string;
  model?: string;
  outputSchema?: Record<string, unknown>;
  outputSchemaPath?: string;
  reasoningEffort?: CodexReasoningEffort;
  resume?: boolean;
  rtkEnabled?: boolean;
  sandboxMode?: CodexSandboxMode;
  sessionId?: string;
  systemPrompt?: string;
  timeout?: number;
  workingDir?: string;
}
