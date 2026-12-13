/**
 * Connector sign-ins and adds started by sessions go in the existing audit log (the Browser Gateway's), as provider
 * sign-ins do (provider-sign-in-audit.ts): who started it, when, which connector, which browser computer, and how it
 * ended. The entry is built from closed fields only. Names are cut to plain text and nothing a provider, a page or a
 * tool returned is passed in, so no code, token or key can reach it.
 */

import type { BrowserAuditEntryInput } from '../browser-gateway/browser-audit-store';
import type { ConnectorAuditEvent } from './connector-agent-sign-in';
import { getLogger } from '../logging/logger';

const logger = getLogger('ConnectorAudit');

function plain(text: string): string {
  return text.replace(/[\p{Cc}"`]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 64) || 'unnamed';
}

export function connectorAuditEntry(event: ConnectorAuditEvent): BrowserAuditEntryInput {
  const verb = event.action === 'add' ? 'add' : 'sign-in';
  const where = event.computer ? ` on ${plain(event.computer)}` : '';
  const started = new Date(event.startedAt).toISOString();
  return {
    instanceId: event.instanceId,
    provider: 'connector',
    action: `connector_${event.action}`,
    toolName: `connector.${event.action}`,
    actionClass: 'credential',
    decision: event.result === 'refused' ? 'denied' : 'allowed',
    outcome: event.result === 'signed-in' || event.result === 'added' ? 'succeeded' : event.result === 'refused' ? 'not_run' : 'failed',
    summary: `Connector ${plain(event.connector)} ${verb}${where}, started by session ${plain(event.instanceId)} at ${started}: ${event.result}.`,
    redactionApplied: false,
    autonomous: true,
  };
}

/** Writes one entry. A failed write is logged, never thrown: the sign-in itself has already happened. */
export function recordConnectorAudit(event: ConnectorAuditEvent): void {
  void import('../browser-gateway/browser-audit-store').then(({ getBrowserAuditStore }) => {
    getBrowserAuditStore().record(connectorAuditEntry(event));
  }).catch((error: unknown) => {
    logger.warn('Could not write the connector audit entry', { action: event.action, result: event.result, error: error instanceof Error ? error.message : String(error) });
  });
}
