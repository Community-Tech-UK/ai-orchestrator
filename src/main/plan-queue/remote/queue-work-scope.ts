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
  // Match the relevant directory at any depth. Plans can omit the project, src or main prefix.
  const path = /\b(?:remote-node\/|plan-queue\/remote\/|remote\/queue-|worker-agent\/(?:worker-(?:agent|config|coordinator-addresses|supervisor)\.|index\.|service\/|discovery-client\.|coordinator-network-readiness\.|cli\/(?:pair|update-connection|install-agent|service-cli)|wait-for-pairing|(?:worker-)?(?:self-update|reconnect|pairing|transport|update|connection|recovery|rpc|extension-relay)[-./]))/i;
  const paths = body.replaceAll('\\', '/');
  const moduleName = /\b(?:plan-queue-remote-|queue-job-(?:link|remote)|connection-disconnect-|worker-node-connection)(?:\*|[\w.-]*\.ts\b)/i;
  if (path.test(paths) || moduleName.test(paths)) return 'link';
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
  // Keep cross-line instructions together, including a worker named in one paragraph
  // and a repair in another. Exclude only references clearly about a different service.
  if (endpoint.test(prose) && connection.test(prose)) {
    for (const line of prose.split('\n')) {
      const labels = /\bLinear connection\b/i.test(line) && !endpoint.test(line)
        ? line.replace(/`(?:save|check|test) the connection`/gi, '') : line;
      const otherWork = labels.replace(/\b(?:mail|linear)[ -]connection\b/gi, '');
      // Preserving a model selection across a restart does not recover a computer.
      const modelChoice = /\b(?:queueWorkerChoices|model selection|model choice)\b/i.test(line);
      if (connection.test(modelChoice
        ? otherWork.replace(/\brestart recovery(?=[^.]*\b(?:keep|preserve|retain) (?:the |its )?(?:choice|selection|model)\b)/gi, '')
        : otherWork)) return 'unclear';
    }
  }
  if (/\bworker-agent\//i.test(paths) && (connection.test(body) || /\brestart\b/i.test(body)
    || /\bworker-agent\/[\w./-]*(?:pairing|reconnect|connection|transport|self-update|recovery)/i.test(paths))) return 'unclear';
  if (component.test(body) || /\b(?:pairing|unpair|re-pairing|reconnect|transport)\b/i.test(prose)) return 'unclear';
  return 'portable';
}

export class QueueWorkScope {
  private readonly known = new Map<string, { version: string; scope: QueueScope }>();
  constructor(private readonly history: PlanQueueHistoryStore, private readonly store: PlanQueueStore,
    private readonly protectedOwner?: (run: PlanQueueRun) => boolean) {}

  forJob(item: PlanQueueItem, run: PlanQueueRun): QueueScope {
    if (this.protectedOwner?.(run) || run.kind === 'tickets' || run.config.linearRunSession || run.config.capabilityRepairLinearTeams?.length
      || (item.sourceKind && item.sourceKind !== 'markdown' && item.sourceKind !== 'goal')) return 'protected';
    // A goal's jobs stay on this Mac; its rounds need no ticket permissions, so it is kept here like a pinned run.
    if (run.config.keepOnThisMac || item.sourceKind === 'goal') return 'pinned';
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
