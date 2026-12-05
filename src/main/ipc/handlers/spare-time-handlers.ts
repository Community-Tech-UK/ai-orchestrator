/**
 * IPC handlers for the "Spare time" list on the Plan Queue page and the account status lines on the Accounts page.
 * Renderer-only: every handler refuses a sender that is not the app's own window, and nothing here is reachable from an
 * MCP tool, an `aio-mcp` command or a session method (a test scans those for the spare-usage folder).
 *
 * The page is read-only apart from Stop. There is no call that approves a ticket: that is a person's move in Linear.
 * Ticket text is other people's text. The list carries titles (shown as plain text) and nothing else of a ticket; an error
 * message here is Harness's own words, never Linear's.
 */
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS } from '@contracts/channels';
import { validateIpcPayload } from '@contracts/schemas/common';
import {
  SpareTimeAccountsSchema,
  SpareTimeListSchema,
  SpareTimeNoPayloadSchema,
  SpareTimeStopPayloadSchema,
  SpareTimeStopResultSchema,
  type SpareTimeAccounts,
  type SpareTimeChangedEvent,
  type SpareTimeList,
  type SpareTimeStopResult,
} from '@contracts/schemas/spare-time';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import { getLogger } from '../../logging/logger';
import { getSettingsManager } from '../../core/config/settings-manager';
import { getProviderAccountStore } from '../../providers/account-pool/provider-account-store';
import { getLinearConnectionService } from '../../plan-queue/linear/linear-connection-singleton';
import { isLinearCallError } from '../../plan-queue/linear/linear-errors';
import { getPlanQueueLinearTicketStore } from '../../plan-queue/plan-queue-linear-ticket-store-singleton';
import type { SpareTimeClaimStore } from '../../spare-usage/spare-time-claim-store';
import { getSpareTimeClaimStore, getSpareTimeOutboxStore } from '../../spare-usage/spare-time-claim-store-singleton';
import { onSpareTimeChanged } from '../../spare-usage/spare-time-changes';
import type { SpareQueue } from '../../spare-usage/spare-time-queue';
import { readSpareQueue } from '../../spare-usage/spare-time-queue-singleton';
import { buildSpareTimeList } from '../../spare-usage/spare-time-view';
import { getSpareUsageService } from '../../spare-usage/spare-usage-service-singleton';
import type { SpareUsageService } from '../../spare-usage/spare-usage-service';
import type { WindowManager } from '../../window-manager';

const logger = getLogger('SpareTimeHandlers');

/** What the handlers need; the tests give fakes and the app gives the real ones. */
export interface SpareTimeHandlerDeps {
  /** The queue; a read that fails throws, and a Linear failure is turned into the list's own note. */
  readQueue(options: { refresh: boolean }): Promise<SpareQueue>;
  /** Null when the loop-store database is not available. */
  claims(): SpareTimeClaimStore | null;
  /** Null before the service has started. */
  service(): Pick<SpareUsageService, 'stopTicket' | 'accountStatuses' | 'skipReasonFor'> | null;
  accountLabel(provider: string, accountProfileId: string): string | null;
  teamName(teamId: string): string | null;
  /** The claimed ticket's title as it was frozen when the run was made, or null. */
  ticketTitle(itemId: string): string | null;
  /** The claims whose Linear writes Harness gave up on. */
  linearWritesGivenUp(): ReadonlySet<string>;
  /** A failed Linear read is checked again at once, as every Linear caller does. */
  noteLinearFailure(): void;
}

const NO_STORE_REASON = 'Harness cannot save its spare time claims right now. Restart it and try again.';
const NOT_STARTED_REASON = 'Spare time has not started yet. Try again in a moment.';
const LINEAR_FAILED_NOTE = 'Linear could not be read just now.';

/** The list, from the last read when it is under 15 minutes old, or from a new read. A Linear failure is part of the answer, not an error. */
export async function listSpareTime(deps: SpareTimeHandlerDeps, payload: unknown, refresh: boolean): Promise<SpareTimeList> {
  validateIpcPayload(SpareTimeNoPayloadSchema, payload ?? {}, refresh ? 'SPARE_TIME_REFRESH' : 'SPARE_TIME_LIST');
  let queue: SpareQueue | { status: 'unreadable'; note: string };
  try {
    queue = await deps.readQueue({ refresh });
  } catch (error) {
    if (!isLinearCallError(error)) throw error;
    if (error.code !== 'not-set-up') deps.noteLinearFailure();
    queue = { status: 'unreadable', note: error.message || LINEAR_FAILED_NOTE };
  }
  const service = deps.service();
  const givenUp = deps.linearWritesGivenUp();
  return SpareTimeListSchema.parse(buildSpareTimeList({
    queue,
    linearWriteGaveUp: (claimId) => givenUp.has(claimId),
    claims: deps.claims()?.list() ?? [],
    accountStatuses: service?.accountStatuses() ?? [],
    accountLabel: deps.accountLabel,
    teamName: deps.teamName,
    ticketTitle: deps.ticketTitle,
    skipReason: (linearId, readAt) => service?.skipReasonFor(linearId, readAt) ?? null,
  }));
}

export async function stopSpareTime(deps: SpareTimeHandlerDeps, payload: unknown): Promise<SpareTimeStopResult> {
  const { linearId } = validateIpcPayload(SpareTimeStopPayloadSchema, payload, 'SPARE_TIME_STOP');
  if (!deps.claims()) return { kind: 'refused', reason: NO_STORE_REASON };
  const service = deps.service();
  if (!service) return { kind: 'refused', reason: NOT_STARTED_REASON };
  return SpareTimeStopResultSchema.parse(await service.stopTicket(linearId));
}

export function spareTimeAccounts(deps: SpareTimeHandlerDeps, payload: unknown): SpareTimeAccounts {
  validateIpcPayload(SpareTimeNoPayloadSchema, payload ?? {}, 'SPARE_TIME_ACCOUNTS');
  return SpareTimeAccountsSchema.parse({ accounts: deps.service()?.accountStatuses() ?? [] });
}

const FAILED_MESSAGE = 'Spare time could not do that just now. Try again in a moment.';

/**
 * Fixed words only. A Linear call error's message is already fixed words written by Harness (its connector detail is kept
 * apart), so it is kept; anything else is replaced, and only its type goes to the log, never its text.
 */
export function failure(code: string, error: unknown): IpcResponse {
  logger.warn('A spare time request failed', { code, errorName: error instanceof Error ? error.name : 'unknown' });
  const message = isLinearCallError(error) && error.message ? error.message : FAILED_MESSAGE;
  return { success: false, error: { code, message, timestamp: Date.now() } };
}

function realDependencies(): SpareTimeHandlerDeps {
  return {
    readQueue: (options) => readSpareQueue(options),
    claims: getSpareTimeClaimStore,
    service: getSpareUsageService,
    accountLabel: (provider, accountProfileId) =>
      getProviderAccountStore().listProfiles().find((profile) => profile.provider === provider && profile.id === accountProfileId)?.label ?? null,
    teamName: (teamId) => (getSettingsManager().getAll().planQueueLinearTeams ?? []).find((team) => team.teamId === teamId)?.teamName ?? null,
    ticketTitle: (itemId) => getPlanQueueLinearTicketStore()?.get(itemId)?.approvedTitle ?? null,
    linearWritesGivenUp: () => getSpareTimeOutboxStore()?.gaveUpClaimIds() ?? new Set<string>(),
    noteLinearFailure: () => getLinearConnectionService().noteCallFailure(),
  };
}

export function registerSpareTimeHandlers(deps: {
  windowManager: Pick<WindowManager, 'sendToRenderer'>;
  ensureTrustedSender: (event: IpcMainInvokeEvent, channel: string) => IpcResponse | null;
  /** The tests give fakes; the app leaves it out. */
  handlerDeps?: SpareTimeHandlerDeps;
}): void {
  const handlerDeps = deps.handlerDeps ?? realDependencies();
  onSpareTimeChanged(() => {
    const event: SpareTimeChangedEvent = { at: Date.now() };
    deps.windowManager.sendToRenderer(IPC_CHANNELS.SPARE_TIME_CHANGED, event);
  });

  const register = (channel: string, code: string, run: (payload: unknown) => unknown): void => {
    ipcMain.handle(channel, async (event, payload: unknown): Promise<IpcResponse> => {
      const denied = deps.ensureTrustedSender(event, channel);
      if (denied) return denied;
      try {
        return { success: true, data: await run(payload) };
      } catch (error) {
        return failure(code, error);
      }
    });
  };
  register(IPC_CHANNELS.SPARE_TIME_LIST, 'SPARE_TIME_LIST_FAILED', (payload) => listSpareTime(handlerDeps, payload, false));
  register(IPC_CHANNELS.SPARE_TIME_REFRESH, 'SPARE_TIME_REFRESH_FAILED', (payload) => listSpareTime(handlerDeps, payload, true));
  register(IPC_CHANNELS.SPARE_TIME_STOP, 'SPARE_TIME_STOP_FAILED', (payload) => stopSpareTime(handlerDeps, payload));
  register(IPC_CHANNELS.SPARE_TIME_ACCOUNTS, 'SPARE_TIME_ACCOUNTS_FAILED', (payload) => spareTimeAccounts(handlerDeps, payload));
}
