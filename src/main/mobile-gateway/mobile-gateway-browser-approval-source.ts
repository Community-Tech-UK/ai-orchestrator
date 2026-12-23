import * as os from 'node:os';
import type { BrowserGatewayResult } from '@contracts/types/browser';
import {
  browserApprovalFailureText,
  credentialAccessErrorText,
} from '../../shared/browser-approvals/browser-approvals-banner.rules';
import { getBrowserGatewayService } from '../browser-gateway/browser-gateway-service';
import type { InstanceManager } from '../instance/instance-manager';
import { approveBrowserRequest, denyBrowserRequest } from '../ipc/handlers/browser-gateway-handlers';
import { getRemoteNodeRosterService } from '../remote-node/remote-node-roster-service';
import { presentPhoneBrowserApproval, type GatewayBrowserApprovalSource } from './mobile-gateway-browser-approval-handlers';
import { MobileRouteError } from './mobile-gateway-http-utils';

const formatTime = (timestamp: number): string =>
  new Date(timestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function requireApplied(result: BrowserGatewayResult<unknown>, failureText: (reason: string) => string): void {
  if (result.decision === 'allowed' && result.outcome === 'succeeded') return;
  throw new MobileRouteError(failureText(result.reason ?? ''), 409);
}

/** The real Browser Gateway, answered through the same calls as the desktop's Allow and Deny buttons. */
export function createLiveBrowserApprovalSource(
  instanceManager: () => InstanceManager | undefined,
): GatewayBrowserApprovalSource {
  const service = getBrowserGatewayService();
  return {
    async listPending() {
      const result = await service.listApprovalRequests({ status: 'pending' });
      if (result.decision !== 'allowed' || !result.data) return [];
      return result.data.map((request) => presentPhoneBrowserApproval(request, {
        node: (nodeId) => getRemoteNodeRosterService().get(nodeId),
        localName: os.hostname().replace(/\.local$/, ''),
        formatTime,
      }));
    },
    async approve(payload) {
      const result = await approveBrowserRequest(service, payload, instanceManager());
      requireApplied(result, payload.credentialAccess ? credentialAccessErrorText : browserApprovalFailureText);
    },
    async deny(requestId, reason) {
      const result = await denyBrowserRequest(service, { requestId, ...(reason ? { reason } : {}) }, instanceManager());
      requireApplied(result, browserApprovalFailureText);
    },
  };
}
