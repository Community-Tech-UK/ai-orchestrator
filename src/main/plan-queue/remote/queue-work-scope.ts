import { readFileSync, statSync } from 'node:fs';
import type { PlanQueueStore } from '../plan-queue-store';
import type { PlanQueueHistoryStore } from '../plan-queue-history-store';
import { linesOutsideFences, planSteps } from '../plan-queue-plan-extract';
import type { PlanQueueItem, PlanQueueRun } from '../plan-queue.types';

export type QueueScope = 'portable' | 'link' | 'unclear' | 'protected' | 'pinned';

/** Read the declared work, never the document name, title or examples. Text can only narrow permission. */
export function declaredQueueScope(document: string, section?: number | null): QueueScope {
  let lines = linesOutsideFences(document.split(/\r?\n/));
  if (section != null) {
    const step = planSteps(document)?.find(candidate => candidate.number === section);
    if (!step) return 'unclear';
    lines = lines.slice(step.startLine, step.endLine);
  }
  const body = lines.filter(line => !/^\s*#/.test(line)).join('\n');
  const component = /\b(?:worker[- ](?:link|transport|pairing|update|connection|reconnect|recovery|startup|restart|service)|remote[- ](?:update|pairing|transport|link)|pairing (?:flow|protocol|service)|node connection)\b/i;
  const path = /\bsrc\/(?:main\/(?:remote-node\/|plan-queue\/remote\/)|worker-agent\/(?:worker-(?:agent|config|coordinator-addresses|supervisor)\.|index\.|service\/|discovery-client\.|coordinator-network-readiness\.|cli\/(?:pair|update-connection|install-agent|service-cli)|wait-for-pairing|(?:worker-)?(?:self-update|reconnect|pairing|transport|update|connection|recovery|rpc|extension-relay)[-./]))/i;
  const paths = body.replaceAll('\\', '/');
  if (path.test(paths)) return 'link';
  // An instruction can name the two ends of the link in either order. Keep file names
  // out of this test so an unfamiliar worker file still needs a declared scope.
  const prose = paths.replace(/\bsrc\/[^\s`]+/gi, '');
  const endpoint = /\b(?:workers?|coordinator|remote nodes?|paired computers?|test mac|windows pc)\b/i;
  const connection = /\b(?:(?:re-|un)?pair(?:ing|ed)?|(?:re|dis)?connect(?:ion|ivity|ing|ed|s)?|transport|handshake|websocket|link (?:between|to|from|with)|recovery|rediscovery|self[- ]update|update (?:process|mechanism))\b/i;
  const action = /\b(?:change|replace|repair|fix|modify|update|recover|implement|restart|reconnect|disconnect|connect|pair|re-pair|unpair|upgrade|break|disable|stop|restore|rebuild|rewrite|edit|reset|reinstall|migrate|rotate|remove|renew)\b/i;
  const service = /\b(?:restart|stop|disable|reinstall|upgrade|remove|update|replace)\s+(?:the\s+)?(?:(?:remote|windows|mac|paired)\s+)?worker(?:s| agent)?(?=\s*(?:$|[.,;:]|and\b|on\b|to\b|from\b))/i;
  for (const sentence of prose.split(/[.\n]/)) {
    if (service.test(sentence) || action.test(sentence) && (component.test(sentence)
      || endpoint.test(sentence) && connection.test(sentence))) return 'link';
  }
  if (endpoint.test(prose) && connection.test(prose)) return 'unclear';
  if (/\bsrc\/worker-agent\/[\w./-]*(?:pairing|reconnect|connection|transport|self-update|recovery)/i.test(paths)) return 'unclear';
  if (/\bsrc\/worker-agent\//i.test(paths) && /\b(?:reconnect|rediscovery|restart|recovery|pairing|transport)\b/i.test(body)) return 'unclear';
  if (component.test(body) || /\b(?:pairing|unpair|re-pairing|reconnect|transport)\b/i.test(prose)) return 'unclear';
  return 'portable';
}

export class QueueWorkScope {
  private readonly known = new Map<string, { version: string; scope: QueueScope }>();
  constructor(private readonly history: PlanQueueHistoryStore, private readonly store: PlanQueueStore,
    private readonly protectedOwner?: (run: PlanQueueRun) => boolean) {}

  forJob(item: PlanQueueItem, run: PlanQueueRun): QueueScope {
    if (this.protectedOwner?.(run) || run.kind === 'tickets' || run.config.linearRunSession || run.config.capabilityRepairLinearTeams?.length
      || (item.sourceKind && item.sourceKind !== 'markdown')) return 'protected';
    if (run.config.keepOnThisMac) return 'pinned';
    const repair = run.config.capabilityRepairId;
    if (repair) {
      const origins = this.store.capabilities.origins(repair);
      if (!origins.length) return 'unclear';
      for (const origin of origins) {
        const original = this.store.getItem(origin.itemId);
        const parent = original && this.store.getRun(original.runId);
        if (!original || !parent || parent.config.capabilityRepairId) return 'unclear';
        const inherited = this.forJob(original, parent);
        if (inherited !== 'portable') return inherited;
      }
    }
    const previous = this.known.get(item.id);
    if (previous?.scope === 'link' || (!previous && this.history.requiresLocalLink?.(item.id))) return 'link';
    let version: string;
    let scope: QueueScope;
    try {
      const stat = statSync(item.sourceRef);
      if (!stat.isFile() || stat.size > 2_000_000) return 'unclear';
      version = [item.sourceRef, item.section, stat.ino, stat.ctimeMs, stat.size].join('|');
      if (previous?.version === version) return previous.scope;
      scope = declaredQueueScope(readFileSync(item.sourceRef, 'utf8'), item.section);
    } catch { return 'unclear'; }
    if (scope === 'link') {
      // No expiry. Removing a checklist line during a fix must not remove a restriction.
      this.history.recordEvent({ itemId: item.id, runId: item.runId, fromState: item.state, toState: item.state,
        reason: 'requires-local-link', detailHead: 'This job changes the connection to another computer.', round: item.round, tokens: 0 });
    }
    if (this.known.size >= 1000) this.known.delete(this.known.keys().next().value!);
    this.known.set(item.id, { version, scope });
    return scope;
  }
}
