/**
 * Preload Script - Exposes safe IPC API to renderer
 *
 * This file composes domain-specific modules into the unified electronAPI.
 * Each domain module is a factory that receives (ipcRenderer, IPC_CHANNELS)
 * and returns the methods for that domain.
 *
 * NOTE: Electron's sandboxed preload cannot import from packages/ at runtime.
 * IPC_CHANNELS are generated into src/preload/generated/channels.ts by
 * `npm run generate:ipc` from the contracts package source of truth.
 */

import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS } from './generated/channels';

import { createInstanceDomain } from './domains/instance.preload';
import { createQuickAskDomain } from './domains/quick-ask.preload';
import { createFileDomain } from './domains/file.preload';
import { createSessionDomain } from './domains/session.preload';
import { createOrchestrationDomain } from './domains/orchestration.preload';
import { createWorkflowDomain } from './domains/workflow.preload';
import { createPromptHistoryDomain } from './domains/prompt-history.preload';
import { createPauseDomain } from './domains/pause.preload';
import { createGlobalPauseDomain } from './domains/global-pause.preload';
import { createLiveTestQuestionDomain } from './domains/live-test-question.preload';
import { createLiveTestBrowserDomain } from './domains/live-test-browser.preload';
import { createLiveTestPageZoomDomain } from './domains/live-test-page-zoom.preload';
import { createLiveTestBrowserChromeControlDomain } from './domains/live-test-browser-chrome-control.preload';
import { createLiveTestCodexStandInDomain } from './domains/live-test-codex-stand-in.preload';
import { createLiveTestNativeUiDomain } from './domains/live-test-native-ui.preload';
import { createLiveTestMultiVerifyDomain } from './domains/live-test-multi-verify.preload';
import { createLiveTestUsageHoldDomain } from './domains/live-test-usage-hold.preload';
import { createSessionWatcherDomain } from './domains/session-watcher.preload';
import { createSpareTimeDomain } from './domains/spare-time.preload';
import { createDiagnosticsDomain } from './domains/diagnostics.preload';
import { createMemoryDomain } from './domains/memory.preload';
import { createProviderDomain } from './domains/provider.preload';
import { createCopilotAccountDomain } from './domains/copilot-account.preload';
import { createProviderAccountDomain } from './domains/provider-account.preload';
import { createProviderKeyDomain } from './domains/provider-key.preload';
import { createInfrastructureDomain } from './domains/infrastructure.preload';
import { createCostHistoryRestoreDomain } from './domains/cost-history-restore.preload';
import { createCommunicationDomain } from './domains/communication.preload';
import { createLearningDomain } from './domains/learning.preload';
import { createWorkspaceDomain } from './domains/workspace.preload';
import { createAutomationDomain } from './domains/automation.preload';
import { createMailWatchDomain } from './domains/mail-watch.preload';
import { createVoiceDomain } from './domains/voice.preload';
import { createBrowserDomain } from './domains/browser.preload';
import { createDesktopDomain } from './domains/desktop.preload';
import { createConversationLedgerDomain } from './domains/conversation-ledger.preload';
import { createOperatorDomain } from './domains/operator.preload';
import { createChatDomain } from './domains/chat.preload';
import { createRuntimePluginDomain } from './domains/runtime-plugin.preload';
import { createRtkDomain } from './domains/rtk.preload';
import { createClaudeCostReconcileDomain } from './domains/claude-cost-reconcile.preload';
import { createRuntimeChangePreviewDomain } from './domains/runtime-change-preview.preload';
import { createLoopDomain } from './domains/loop.preload';
import { createPlanQueueDomain } from './domains/plan-queue.preload';
import { createMobileGatewayDomain } from './domains/mobile-gateway.preload';
import { createTerminalDomain } from './domains/terminal.preload';
import { createAuxiliaryLlmDomain } from './domains/auxiliary-llm.preload';
import { createDocReviewDomain } from './domains/doc-review.preload';
import { createNotificationDomain } from './domains/notification.preload';
import { createSinceLastLookedDomain } from './domains/since-last-looked.preload';
import { createContextEvidenceDomain } from './domains/context-evidence.preload';
import { createLocalAiGuardDomain } from './domains/local-ai-guard.preload';
import { createGovernedProposalDomain } from './domains/governed-proposal.preload';
import { createLearningScanDomain } from './domains/learning-scan.preload';
import { createCompareDomain } from './domains/compare.preload';
import { createWorkboardDomain } from './domains/workboard.preload';
import { createPermissionRulesDomain } from './domains/permission-rules.preload';
import { createPermissionRegistryDomain } from './domains/permission-registry.preload';
import type { IpcResponse } from './domains/types';
import { readIpcAuthToken } from './ipc-auth-token';

// --- Auth token shared across domains that need authenticated IPC calls ---
let ipcAuthToken: string | null = null;

const withAuth = (
  payload: Record<string, unknown> = {}
): Record<string, unknown> & { ipcAuthToken?: string } => ({
  ...payload,
  ipcAuthToken: ipcAuthToken || undefined
});

/**
 * Electron API exposed to renderer — composed from 10 domain modules.
 */
const electronAPI = {
  ...createInstanceDomain(ipcRenderer, IPC_CHANNELS, withAuth),
  ...createLiveTestQuestionDomain(ipcRenderer, IPC_CHANNELS, withAuth),
  ...createLiveTestBrowserDomain(ipcRenderer, IPC_CHANNELS, withAuth),
  ...createLiveTestPageZoomDomain(ipcRenderer, IPC_CHANNELS, withAuth),
  ...createLiveTestBrowserChromeControlDomain(ipcRenderer, IPC_CHANNELS, withAuth),
  ...createLiveTestCodexStandInDomain(ipcRenderer, IPC_CHANNELS, withAuth),
  ...createLiveTestNativeUiDomain(ipcRenderer, IPC_CHANNELS, withAuth),
  ...createLiveTestMultiVerifyDomain(ipcRenderer, IPC_CHANNELS, withAuth),
  ...createLiveTestUsageHoldDomain(ipcRenderer, IPC_CHANNELS, withAuth),
  ...createQuickAskDomain(ipcRenderer, IPC_CHANNELS),
  ...createFileDomain(ipcRenderer, IPC_CHANNELS),
  ...createSessionDomain(ipcRenderer, IPC_CHANNELS),
  ...createOrchestrationDomain(ipcRenderer, IPC_CHANNELS),
  ...createWorkflowDomain(ipcRenderer, IPC_CHANNELS),
  ...createPromptHistoryDomain(ipcRenderer, IPC_CHANNELS),
  ...createPauseDomain(ipcRenderer, IPC_CHANNELS),
  ...createGlobalPauseDomain(ipcRenderer, IPC_CHANNELS),
  ...createSessionWatcherDomain(ipcRenderer, IPC_CHANNELS),
  ...createSpareTimeDomain(ipcRenderer, IPC_CHANNELS),
  ...createDiagnosticsDomain(ipcRenderer, IPC_CHANNELS),
  ...createMemoryDomain(ipcRenderer, IPC_CHANNELS),
  ...createProviderDomain(ipcRenderer, IPC_CHANNELS, withAuth),
  ...createCopilotAccountDomain(ipcRenderer, IPC_CHANNELS, withAuth),
  ...createProviderAccountDomain(ipcRenderer, IPC_CHANNELS, withAuth),
  ...createProviderKeyDomain(ipcRenderer, IPC_CHANNELS, withAuth),
  ...createInfrastructureDomain(ipcRenderer, IPC_CHANNELS, withAuth),
  ...createCostHistoryRestoreDomain(ipcRenderer, IPC_CHANNELS),
  ...createCommunicationDomain(ipcRenderer, IPC_CHANNELS),
  ...createLearningDomain(ipcRenderer, IPC_CHANNELS),
  ...createWorkspaceDomain(ipcRenderer, IPC_CHANNELS),
  ...createAutomationDomain(ipcRenderer, IPC_CHANNELS),
  ...createMailWatchDomain(ipcRenderer, IPC_CHANNELS),
  ...createVoiceDomain(ipcRenderer, IPC_CHANNELS, withAuth),
  ...createBrowserDomain(ipcRenderer, IPC_CHANNELS),
  ...createDesktopDomain(ipcRenderer, IPC_CHANNELS),
  ...createConversationLedgerDomain(ipcRenderer, IPC_CHANNELS),
  ...createOperatorDomain(ipcRenderer, IPC_CHANNELS),
  ...createChatDomain(ipcRenderer, IPC_CHANNELS),
  ...createRuntimePluginDomain(ipcRenderer, IPC_CHANNELS),
  ...createRtkDomain(ipcRenderer, IPC_CHANNELS),
  ...createClaudeCostReconcileDomain(ipcRenderer, IPC_CHANNELS),
  ...createRuntimeChangePreviewDomain(ipcRenderer, IPC_CHANNELS),
  ...createLoopDomain(ipcRenderer, IPC_CHANNELS),
  ...createMobileGatewayDomain(ipcRenderer, IPC_CHANNELS),
  ...createTerminalDomain(ipcRenderer, IPC_CHANNELS),
  ...createAuxiliaryLlmDomain(ipcRenderer, IPC_CHANNELS),
  ...createDocReviewDomain(ipcRenderer, IPC_CHANNELS),
  ...createPlanQueueDomain(ipcRenderer, IPC_CHANNELS),
  ...createNotificationDomain(ipcRenderer, IPC_CHANNELS),
  ...createSinceLastLookedDomain(ipcRenderer, IPC_CHANNELS),
  ...createContextEvidenceDomain(ipcRenderer, IPC_CHANNELS),
  ...createLocalAiGuardDomain(ipcRenderer, IPC_CHANNELS),
  ...createGovernedProposalDomain(ipcRenderer, IPC_CHANNELS),
  ...createLearningScanDomain(ipcRenderer, IPC_CHANNELS),
  ...createCompareDomain(ipcRenderer, IPC_CHANNELS),
  ...createWorkboardDomain(ipcRenderer, IPC_CHANNELS),
  ...createPermissionRegistryDomain(ipcRenderer, IPC_CHANNELS),
  ...createPermissionRulesDomain(ipcRenderer, IPC_CHANNELS),

  /**
   * Get current platform
   */
  platform: process.platform,
};

// Capture ipcAuthToken when appReady resolves (set by infrastructure domain)
const origAppReady = electronAPI.appReady;
if (origAppReady) {
  electronAPI.appReady = (): Promise<IpcResponse> =>
    origAppReady().then((response) => {
      const ipcAuthTokenFromReady = readIpcAuthToken(response?.data);
      if (ipcAuthTokenFromReady) {
        ipcAuthToken = ipcAuthTokenFromReady;
      }
      return response;
    });
}

// Expose the API to the renderer process
contextBridge.exposeInMainWorld('electronAPI', electronAPI);

// Type declaration for TypeScript
export type ElectronAPI = typeof electronAPI;
