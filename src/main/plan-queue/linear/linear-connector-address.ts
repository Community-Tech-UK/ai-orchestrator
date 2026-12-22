/**
 * Which connector is Linear's: decided by its address, never by its name. A pure function over a connector record, so
 * it can be checked again on every call. That re-check is what keeps the sign-in token on Linear's own address even if
 * someone later edits the connector to point somewhere else.
 */
import type { OrchestratorMcpServer } from '../../../shared/types/mcp-orchestrator.types';
import { isHarnessLiveTest } from '../../app/live-test-context';
import type { LinearConnectorProblem } from './linear-errors';

export const LINEAR_CONNECTOR_HOST = 'mcp.linear.app';
/** The read-and-write address and the older streaming one, which Linear still serves. */
export const LINEAR_CONNECTOR_PATHS: readonly string[] = ['/mcp', '/sse'];
const LINEAR_READ_ONLY_PATH = '/mcp/readonly';
/** The id of the one connector a live-test copy's stand-in Linear makes for itself. */
export const LIVE_TEST_LINEAR_CONNECTOR_ID = 'live-test-linear';

export type LinearRecordCheck =
  | { ok: true }
  | { ok: false; problem: LinearConnectorProblem; reason: string };

/**
 * Live-test copies only: the one loopback address of the copy's own stand-in Linear (`linear-live-test-stand-in.ts`), or
 * null. Held in memory, so it ends with the copy. It adds exactly this address, for the stand-in's own remote bearer
 * record only, and relaxes nothing else: every other connector, and that record when it is off or changed, is judged by
 * the Linear rule below.
 */
let liveTestStandInUrl: string | null = null;

/** Accepts (or, with null, stops accepting) the stand-in's address. Refused outside a live-test copy and for any address but loopback `/mcp`. */
export function setLiveTestLinearStandInAddress(url: string | null): void {
  if (url === null) {
    liveTestStandInUrl = null;
    return;
  }
  if (!isHarnessLiveTest()) throw new Error('The stand-in Linear address is only accepted in a live-test copy of Harness.');
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' || parsed.pathname !== '/mcp' || parsed.port === '' || parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '')
    throw new Error('The stand-in Linear address must be http://127.0.0.1:<port>/mcp.');
  liveTestStandInUrl = parsed.href;
}

function refuse(problem: LinearConnectorProblem, reason: string): LinearRecordCheck {
  return { ok: false, problem, reason };
}

/** Whether the connector record may carry the Linear sign-in. The reason is fixed words, safe to show. */
export function checkLinearConnectorRecord(record: OrchestratorMcpServer): LinearRecordCheck {
  if (record.kind === 'local' || record.transport === 'stdio')
    return refuse('not-linear', 'A local program cannot be the Linear connector.');
  if (record.kind === 'microsoft365')
    return refuse('not-linear', 'A Microsoft 365 connector cannot be the Linear connector.');
  if (!record.autoConnect) return refuse('off', 'The connector is turned off.');
  if (record.authType !== 'oauth' && record.authType !== 'bearer')
    return refuse('not-linear', 'The connector has no sign-in set up.');
  let url: URL;
  try {
    url = new URL(record.url ?? '');
  } catch {
    return refuse('not-linear', 'The connector address is not a web address.');
  }
  if (url.href === liveTestStandInUrl && record.id === LIVE_TEST_LINEAR_CONNECTOR_ID && record.kind === 'remote'
    && record.transport === 'http' && record.authType === 'bearer') return { ok: true };
  if (url.protocol !== 'https:' || url.hostname !== LINEAR_CONNECTOR_HOST)
    return refuse('not-linear', 'The connector is not at Linear\'s own address.');
  if (url.username !== '' || url.password !== '' || url.port !== '' || url.search !== '' || url.hash !== '')
    return refuse('not-linear', 'The connector address has extra parts that Linear\'s own address does not.');
  if (url.pathname === LINEAR_READ_ONLY_PATH)
    return refuse(
      'read-only',
      'The connector uses Linear\'s read-only address. Harness needs the read and write address, https://mcp.linear.app/mcp.',
    );
  if (!LINEAR_CONNECTOR_PATHS.includes(url.pathname))
    return refuse('not-linear', 'The connector is not at Linear\'s own address.');
  return { ok: true };
}

export function isLinearConnectorRecord(record: OrchestratorMcpServer): boolean {
  return checkLinearConnectorRecord(record).ok;
}
