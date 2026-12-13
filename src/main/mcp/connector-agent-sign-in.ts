/**
 * Connector sign-ins that agent sessions start (`connector_sign_in`). Each runs the same `ConnectorAuthService.signIn`
 * as the Connectors page, with the browser part on a browser computer (connector-browser-sign-in.ts). The session that
 * started one is the only one that can read or cancel it; there is one at a time per connector, it ends on its own
 * after a time limit, and every end goes in the audit log without any code or token.
 *
 * Held in memory only: a restart ends every sign-in, and the waiting callback with it.
 */

import { randomUUID } from 'node:crypto';
import type { OrchestratorMcpServer } from '../../shared/types/mcp-orchestrator.types';
import type { ConnectorAuthService, ConnectorSignInOptions } from './connector-auth-service';
import type { ConnectorSignInTab } from './connector-browser-sign-in';
import { ConnectorSignInError, type ConnectorSignInFailure } from './connector-sign-in-errors';

export type ConnectorSignInState = 'waiting-for-browser' | 'signed-in' | ConnectorSignInFailure;

export interface ConnectorSignInView {
  handle: string;
  connector: string;
  state: ConnectorSignInState;
  /** Where the sign-in page is open, while it is. */
  computer?: string;
  profileId?: string;
  targetId?: string;
  /** What to do next, or why it ended. Plain text; never a code or token. */
  message: string;
  expiresAt: number;
}

/** One finished sign-in or add, for the audit log. Closed fields only. */
export interface ConnectorAuditEvent {
  action: 'sign_in' | 'add';
  instanceId: string;
  connector: string;
  computer?: string;
  result: ConnectorSignInState | 'added' | 'refused';
  startedAt: number;
}

export interface ConnectorSignInDeps {
  auth: Pick<ConnectorAuthService, 'signIn' | 'isSigningIn'>;
  /** Builds the browser-computer opener for one sign-in. */
  openBrowser(input: {
    instanceId: string;
    connectorName: string;
    signal: AbortSignal;
    onOpened(tab: ConnectorSignInTab): void;
  }): NonNullable<ConnectorSignInOptions['openBrowser']>;
  audit(event: ConnectorAuditEvent): void;
  /** Called when a sign-in ends, so the Connectors page shows the new state. */
  onChanged?(): void;
  now?(): number;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10 * 60_000;
/** Finished sign-ins stay readable this long. */
const KEEP_FINISHED_MS = 60 * 60_000;
const MAX_KEPT = 100;

interface Operation {
  owner: string;
  record: OrchestratorMcpServer;
  view: ConnectorSignInView;
  startedAt: number;
  finishedAt?: number;
  controller: AbortController;
  /** Set by `cancel` so the outcome says why it stopped. */
  stopReason?: { state: 'cancelled' } | { state: 'needs-james'; reason: string };
}

export class ConnectorSignInOperations {
  private readonly operations = new Map<string, Operation>();
  private readonly now: () => number;

  constructor(private readonly deps: ConnectorSignInDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** Starts browser sign-in for an OAuth connector the caller may use. Returns at once; follow it with `read`. */
  start(instanceId: string, record: OrchestratorMcpServer): ConnectorSignInView {
    this.forgetOld();
    if (this.deps.auth.isSigningIn(record.id)) {
      const mine = [...this.operations.entries()].find(([, op]) => op.record.id === record.id && op.owner === instanceId && !op.finishedAt);
      throw new Error(mine
        ? `A sign-in for ${record.name} is already running (handle ${mine[0]}). Follow it with connector_sign_in_status.`
        : `${record.name} is already being signed in, by James or another session. Check connector_status in a few minutes.`);
    }
    const handle = randomUUID();
    const startedAt = this.now();
    const timeoutMs = this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    const op: Operation = {
      owner: instanceId,
      record,
      startedAt,
      controller,
      view: {
        handle,
        connector: record.name,
        state: 'waiting-for-browser',
        message: 'Opening the sign-in page on a browser computer.',
        expiresAt: startedAt + timeoutMs,
      },
    };
    this.operations.set(handle, op);
    const opener = this.deps.openBrowser({
      instanceId,
      connectorName: record.name,
      signal: controller.signal,
      onOpened: (tab) => {
        op.view = {
          ...op.view,
          computer: tab.computer,
          profileId: tab.profileId,
          targetId: tab.targetId,
          message: `The sign-in page is open on ${tab.computer}. Finish signing in there with the browser tools `
            + '(fill_credential for a saved login). Every click, key press or typed entry on this tab needs James to approve '
            + 'it; retry with the approval\'s requestId once he has. In a run with nobody watching, do not wait for one: cancel '
            + 'with needsJames. Harness finishes on its own when the provider sends the page back.',
        };
      },
    });
    void this.deps.auth
      .signIn(record.id, { openBrowser: opener, signal: controller.signal, timeoutMs })
      .then(
        () => this.finish(op, 'signed-in', `${record.name} is signed in. Its tools work again without a restart.`),
        (error: unknown) => this.finish(op, ...this.describeFailure(op, error)),
      );
    return { ...op.view };
  }

  read(instanceId: string, handle: string): ConnectorSignInView {
    return { ...this.owned(instanceId, handle).view };
  }

  /** Stops a running sign-in. `needsJames` records that a person has to finish it, and why. */
  cancel(instanceId: string, handle: string, needsJames?: string): ConnectorSignInView {
    const op = this.owned(instanceId, handle);
    if (!op.finishedAt) {
      op.stopReason = needsJames ? { state: 'needs-james', reason: needsJames } : { state: 'cancelled' };
      op.controller.abort();
    }
    return { ...op.view };
  }

  private describeFailure(op: Operation, error: unknown): [ConnectorSignInState, string] {
    const name = op.record.name;
    if (op.stopReason?.state === 'needs-james') return ['needs-james', needsJamesMessage(name, op.stopReason.reason)];
    if (op.stopReason?.state === 'cancelled') return ['cancelled', `The ${name} sign-in was cancelled.`];
    if (error instanceof ConnectorSignInError) {
      if (error.outcome === 'needs-james') return ['needs-james', needsJamesMessage(name, error.message)];
      if (error.outcome === 'timed-out') {
        return ['timed-out', `The ${name} sign-in was not finished in time. Try again, or report that the ${name} connector needs James to sign in.`];
      }
      return [error.outcome, error.message];
    }
    return ['failed', error instanceof Error ? error.message : `Could not sign in to ${name}.`];
  }

  private finish(op: Operation, state: ConnectorSignInState, message: string): void {
    op.finishedAt = this.now();
    // The page is closed with the sign-in; only the computer it was on stays in the record.
    op.view = {
      handle: op.view.handle,
      connector: op.view.connector,
      state,
      ...(op.view.computer ? { computer: op.view.computer } : {}),
      message,
      expiresAt: op.view.expiresAt,
    };
    op.controller.abort();
    this.deps.audit({
      action: 'sign_in',
      instanceId: op.owner,
      connector: op.record.name,
      ...(op.view.computer ? { computer: op.view.computer } : {}),
      result: state,
      startedAt: op.startedAt,
    });
    this.deps.onChanged?.();
  }

  private owned(instanceId: string, handle: string): Operation {
    const op = this.operations.get(handle);
    if (!op || op.owner !== instanceId) throw new Error('No sign-in with that handle was started by this session.');
    return op;
  }

  private forgetOld(): void {
    const cutoff = this.now() - KEEP_FINISHED_MS;
    for (const [handle, op] of this.operations) {
      if (op.finishedAt !== undefined && (op.finishedAt < cutoff || this.operations.size > MAX_KEPT)) this.operations.delete(handle);
    }
  }
}

/** The plain blocked step an unattended run reports. */
export function needsJamesMessage(connectorName: string, reason: string): string {
  const oneLine = reason.replace(/\s+/g, ' ').trim().slice(0, 300);
  return `The ${connectorName} connector needs James to sign in: ${oneLine}`;
}
