/**
 * IPC channel definitions — single source of truth.
 *
 * All domain-grouped channel objects are merged into IPC_CHANNELS,
 * which is type-identical to the object previously defined in
 * src/shared/types/ipc.types.ts.
 */

import { INSTANCE_CHANNELS } from './instance.channels';
import { FILE_CHANNELS } from './file.channels';
import { SESSION_CHANNELS } from './session.channels';
import { ORCHESTRATION_CHANNELS } from './orchestration.channels';
import { MEMORY_CHANNELS } from './memory.channels';
import { PROVIDER_CHANNELS } from './provider.channels';
import { INFRASTRUCTURE_CHANNELS } from './infrastructure.channels';
import { COMMUNICATION_CHANNELS } from './communication.channels';
import { LEARNING_CHANNELS } from './learning.channels';
import { WORKSPACE_CHANNELS } from './workspace.channels';
import { AUTOMATION_CHANNELS } from './automation.channels';
import { PAUSE_CHANNELS } from './pause.channels';
import { GLOBAL_PAUSE_CHANNELS } from './global-pause.channels';
import { WORKFLOW_CHANNELS } from './workflow.channels';
import { DIAGNOSTICS_CHANNELS } from './diagnostics.channels';
import { VOICE_CHANNELS } from './voice.channels';
import { BROWSER_CHANNELS } from './browser.channels';
import { DESKTOP_CHANNELS } from './desktop.channels';
import { CONVERSATION_LEDGER_CHANNELS } from './conversation-ledger.channels';
import { OPERATOR_CHANNELS } from './operator.channels';
import { CHAT_CHANNELS } from './chat.channels';
import { RUNTIME_PLUGIN_CHANNELS } from './runtime-plugin.channels';
import { RTK_CHANNELS } from './rtk.channels';
import { LOOP_CHANNELS } from './loop.channels';
import { MOBILE_GATEWAY_CHANNELS } from './mobile-gateway.channels';
import { TERMINAL_CHANNELS } from './terminal.channels';
import { AUXILIARY_LLM_CHANNELS } from './auxiliary-llm.channels';
import { CAMPAIGN_CHANNELS } from './campaign.channels';
import { DOC_REVIEW_CHANNELS } from './doc-review.channels';
import { PLAN_QUEUE_CHANNELS } from './plan-queue.channels';
import { NOTIFICATION_CHANNELS } from './notification.channels';
import { CONTEXT_EVIDENCE_CHANNELS } from './context-evidence.channels';
import { LOCAL_AI_GUARD_CHANNELS } from './local-ai-guard.channels';
import { WORKBOARD_CHANNELS } from './workboard.channels';
import { PERMISSION_REGISTRY_CHANNELS } from './permission-registry.channels';
import { SECRET_CHANNELS } from './secret.channels';
import { COPILOT_ACCOUNT_CHANNELS } from './copilot-account.channels';
import { PROVIDER_ACCOUNT_CHANNELS } from './provider-account.channels';
import { PROVIDER_KEY_CHANNELS } from './provider-key.channels';
import { CLAUDE_COST_RECONCILE_CHANNELS } from './claude-cost-reconcile.channels';
import { RUNTIME_CHANGE_PREVIEW_CHANNELS } from './runtime-change-preview.channels';
import { MAIL_WATCH_CHANNELS } from './mail-watch.channels';
import { SESSION_WATCHER_CHANNELS } from './session-watcher.channels';
import { SPARE_TIME_CHANNELS } from './spare-time.channels';
import { SINCE_LAST_LOOKED_CHANNELS } from './since-last-looked.channels';

export {
  INSTANCE_CHANNELS,
  FILE_CHANNELS,
  SESSION_CHANNELS,
  ORCHESTRATION_CHANNELS,
  MEMORY_CHANNELS,
  PROVIDER_CHANNELS,
  INFRASTRUCTURE_CHANNELS,
  COMMUNICATION_CHANNELS,
  LEARNING_CHANNELS,
  WORKSPACE_CHANNELS,
  AUTOMATION_CHANNELS,
  PAUSE_CHANNELS,
  GLOBAL_PAUSE_CHANNELS,
  WORKFLOW_CHANNELS,
  DIAGNOSTICS_CHANNELS,
  VOICE_CHANNELS,
  BROWSER_CHANNELS,
  DESKTOP_CHANNELS,
  CONVERSATION_LEDGER_CHANNELS,
  OPERATOR_CHANNELS,
  CHAT_CHANNELS,
  RUNTIME_PLUGIN_CHANNELS,
  RTK_CHANNELS,
  LOOP_CHANNELS,
  MOBILE_GATEWAY_CHANNELS,
  TERMINAL_CHANNELS,
  AUXILIARY_LLM_CHANNELS,
  CAMPAIGN_CHANNELS,
  DOC_REVIEW_CHANNELS,
  PLAN_QUEUE_CHANNELS,
  NOTIFICATION_CHANNELS,
  CONTEXT_EVIDENCE_CHANNELS,
  LOCAL_AI_GUARD_CHANNELS,
  WORKBOARD_CHANNELS,
  PERMISSION_REGISTRY_CHANNELS,
  SECRET_CHANNELS,
  COPILOT_ACCOUNT_CHANNELS,
  PROVIDER_ACCOUNT_CHANNELS,
  PROVIDER_KEY_CHANNELS,
  CLAUDE_COST_RECONCILE_CHANNELS,
  RUNTIME_CHANGE_PREVIEW_CHANNELS,
  SESSION_WATCHER_CHANNELS,
  MAIL_WATCH_CHANNELS,
  SPARE_TIME_CHANNELS,
  SINCE_LAST_LOOKED_CHANNELS,
};

/**
 * Combined IPC_CHANNELS — drop-in replacement for the object previously
 * defined in src/shared/types/ipc.types.ts.
 */
export const IPC_CHANNELS = {
  ...INSTANCE_CHANNELS,
  ...FILE_CHANNELS,
  ...SESSION_CHANNELS,
  ...ORCHESTRATION_CHANNELS,
  ...MEMORY_CHANNELS,
  ...PROVIDER_CHANNELS,
  ...INFRASTRUCTURE_CHANNELS,
  ...COMMUNICATION_CHANNELS,
  ...LEARNING_CHANNELS,
  ...WORKSPACE_CHANNELS,
  ...AUTOMATION_CHANNELS,
  ...PAUSE_CHANNELS,
  ...GLOBAL_PAUSE_CHANNELS,
  ...WORKFLOW_CHANNELS,
  ...DIAGNOSTICS_CHANNELS,
  ...VOICE_CHANNELS,
  ...BROWSER_CHANNELS,
  ...DESKTOP_CHANNELS,
  ...CONVERSATION_LEDGER_CHANNELS,
  ...OPERATOR_CHANNELS,
  ...CHAT_CHANNELS,
  ...RUNTIME_PLUGIN_CHANNELS,
  ...RTK_CHANNELS,
  ...LOOP_CHANNELS,
  ...MOBILE_GATEWAY_CHANNELS,
  ...TERMINAL_CHANNELS,
  ...AUXILIARY_LLM_CHANNELS,
  ...CAMPAIGN_CHANNELS,
  ...DOC_REVIEW_CHANNELS,
  ...PLAN_QUEUE_CHANNELS,
  ...NOTIFICATION_CHANNELS,
  ...CONTEXT_EVIDENCE_CHANNELS,
  ...LOCAL_AI_GUARD_CHANNELS,
  ...WORKBOARD_CHANNELS,
  ...PERMISSION_REGISTRY_CHANNELS,
  ...SECRET_CHANNELS,
  ...COPILOT_ACCOUNT_CHANNELS,
  ...PROVIDER_ACCOUNT_CHANNELS,
  ...PROVIDER_KEY_CHANNELS,
  ...CLAUDE_COST_RECONCILE_CHANNELS,
  ...RUNTIME_CHANGE_PREVIEW_CHANNELS,
  ...SESSION_WATCHER_CHANNELS,
  ...MAIL_WATCH_CHANNELS,
  ...SPARE_TIME_CHANNELS,
  ...SINCE_LAST_LOOKED_CHANNELS,
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];
