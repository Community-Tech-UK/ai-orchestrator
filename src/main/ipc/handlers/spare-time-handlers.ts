/**
 * IPC handlers for the "Spare time" list on the Plan Queue page and the account status lines on the Accounts page.
 * Renderer-only: every handler refuses a sender that is not the app's own window, and nothing here is reachable from an
 * MCP tool, an `aio-mcp` command or a session method (a test scans those for the confirm service).
 *
 * Ticket text is other people's text. Only `show` returns the brief; the list carries titles (shown as plain text) and a
 * done ticket's result; an error message here is Harness's own words, never Linear's.
 */
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS } from '@contracts/channels';
import { validateIpcPayload } from '@contracts/schemas/common';
import {
  SpareTimeAccountsSchema,
  SpareTimeConfirmPayloadSchema,
  SpareTimeConfirmResultSchema,
  SpareTimeListSchema,
  SpareTimeNoPayloadSchema,
  SpareTimeShowPayloadSchema,
  SpareTimeShowResultSchema,
  SpareTimeStopPayloadSchema,
  SpareTimeStopResultSchema,
  SpareTimeUnconfirmPayloadSchema,
  SpareTimeUnconfirmResultSchema,
  type SpareTimeAccounts,
  type SpareTimeChangedEvent,
  type SpareTimeConfirmResult,
  type SpareTimeList,
  type SpareTimeShowResult,
  type SpareTimeStopResult,
  type SpareTimeUnconfirmResult,
} from '@contracts/schemas/spare-time';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import { getSettingsManager } from '../../core/config/settings-manager';
import { getProviderAccountStore } from '../../providers/account-pool/provider-account-store';
import { getLinearConnectionService } from '../../plan-queue/linear/linear-connection-singleton';
import { isLinearCallError } from '../../plan-queue/linear/linear-errors';
import { announceSpareTimeChanged, onSpareTimeChanged } from '../../spare-usage/spare-time-changes';
import type { SpareTimeConfirmService } from '../../spare-usage/spare-time-confirm';
import { getSpareTimeConfirmService } from '../../spare-usage/spare-time-confirm-singleton';
import { buildSpareTimeList } from '../../spare-usage/spare-time-list';
import type { SpareTimeReader } from '../../spare-usage/spare-time-reader';
import { getSpareTimeReader } from '../../spare-usage/spare-time-reader-singleton';
import type { SpareTimeTicketStore } from '../../spare-usage/spare-time-ticket-store';
import { getSpareTimeTicketStore } from '../../spare-usage/spare-time-ticket-store-singleton';
import { getSpareUsageService } from '../../spare-usage/spare-usage-service-singleton';
import type { SpareUsageService } from '../../spare-usage/spare-usage-service';
import type { WindowManager } from '../../window-manager';

/** What the handlers need; the tests give fakes and the app gives the real ones. */
export interface SpareTimeHandlerDeps {
  reader: Pick<SpareTimeReader, 'list'>;
  confirm: Pick<SpareTimeConfirmService, 'showTicket' | 'confirmTicket' | 'unconfirmTicket'>;
  /** Null when the loop-store database is not available. */
  store(): SpareTimeTicketStore | null;
  /** Null before the service has started. */
  service(): Pick<SpareUsageService, 'stopTicket' | 'accountStatuses'> | null;
  accountLabel(provider: string, accountProfileId: string): string | null;
  teamName(teamId: string): string | null;
  /** A failed Linear read is checked again at once, as every Linear caller does. */
  noteLinearFailure(): void;
  /** Tells the window the list or a status may have changed. */
  announce(): void;
}

const NO_STORE_REASON = 'Harness cannot save Spare time tickets right now. Restart it and try again.';
const NOT_STARTED_REASON = 'Spare time has not started yet. Try again in a moment.';
const IN_USE_REASON = 'This ticket is already running or finished.';

/** A Linear failure says Harness's own words; anything else is a fault and goes up as it is. */
async function readLinear<T>(deps: SpareTimeHandlerDeps, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!isLinearCallError(error)) throw error;
    if (error.code !== 'not-set-up') deps.noteLinearFailure();
    throw new Error(error.message);
  }
}

/** The list, from the last read when it is under 15 minutes old, or from a new read. */
export async function listSpareTime(deps: SpareTimeHandlerDeps, payload: unknown, refresh: boolean): Promise<SpareTimeList> {
  validateIpcPayload(SpareTimeNoPayloadSchema, payload ?? {}, refresh ? 'SPARE_TIME_REFRESH' : 'SPARE_TIME_LIST');
  const listing = await readLinear(deps, () => deps.reader.list(refresh ? { refresh: true } : {}));
  const store = deps.store();
  return SpareTimeListSchema.parse(buildSpareTimeList({
    listing,
    stored: store ? store.list() : [],
    accountLabel: deps.accountLabel,
    teamName: deps.teamName,
  }));
}

/** The only call that returns a ticket's brief. A running or finished ticket is not shown again. */
export async function showSpareTime(deps: SpareTimeHandlerDeps, payload: unknown): Promise<SpareTimeShowResult> {
  const { linearId } = validateIpcPayload(SpareTimeShowPayloadSchema, payload, 'SPARE_TIME_SHOW');
  const held = deps.store()?.get(linearId);
  if (held && (held.state === 'running' || held.state === 'done')) return { kind: 'refused', reason: IN_USE_REASON };
  return SpareTimeShowResultSchema.parse(await readLinear(deps, () => deps.confirm.showTicket(linearId)));
}

export function confirmSpareTime(deps: SpareTimeHandlerDeps, payload: unknown): SpareTimeConfirmResult {
  const { token } = validateIpcPayload(SpareTimeConfirmPayloadSchema, payload, 'SPARE_TIME_CONFIRM');
  const result = SpareTimeConfirmResultSchema.parse(deps.confirm.confirmTicket(token));
  if (result.kind === 'confirmed') deps.announce();
  return result;
}

export function unconfirmSpareTime(deps: SpareTimeHandlerDeps, payload: unknown): SpareTimeUnconfirmResult {
  const { linearId } = validateIpcPayload(SpareTimeUnconfirmPayloadSchema, payload, 'SPARE_TIME_UNCONFIRM');
  const result = SpareTimeUnconfirmResultSchema.parse(deps.confirm.unconfirmTicket(linearId));
  if (result.kind === 'taken-back') deps.announce();
  return result;
}

export function stopSpareTime(deps: SpareTimeHandlerDeps, payload: unknown): SpareTimeStopResult {
  const { linearId } = validateIpcPayload(SpareTimeStopPayloadSchema, payload, 'SPARE_TIME_STOP');
  if (!deps.store()) return { kind: 'refused', reason: NO_STORE_REASON };
  const service = deps.service();
  if (!service) return { kind: 'refused', reason: NOT_STARTED_REASON };
  return SpareTimeStopResultSchema.parse(service.stopTicket(linearId));
}

export function spareTimeAccounts(deps: SpareTimeHandlerDeps, payload: unknown): SpareTimeAccounts {
  validateIpcPayload(SpareTimeNoPayloadSchema, payload ?? {}, 'SPARE_TIME_ACCOUNTS');
  return SpareTimeAccountsSchema.parse({ accounts: deps.service()?.accountStatuses() ?? [] });
}

function failure(code: string, error: unknown): IpcResponse {
  return { success: false, error: { code, message: error instanceof Error ? error.message : String(error), timestamp: Date.now() } };
}

function realDependencies(): SpareTimeHandlerDeps {
  return {
    reader: getSpareTimeReader(),
    confirm: getSpareTimeConfirmService(),
    store: getSpareTimeTicketStore,
    service: getSpareUsageService,
    accountLabel: (provider, accountProfileId) =>
      getProviderAccountStore().listProfiles().find((profile) => profile.provider === provider && profile.id === accountProfileId)?.label ?? null,
    teamName: (teamId) => (getSettingsManager().getAll().planQueueLinearTeams ?? []).find((team) => team.teamId === teamId)?.teamName ?? null,
    noteLinearFailure: () => getLinearConnectionService().noteCallFailure(),
    announce: announceSpareTimeChanged,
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
  register(IPC_CHANNELS.SPARE_TIME_SHOW, 'SPARE_TIME_SHOW_FAILED', (payload) => showSpareTime(handlerDeps, payload));
  register(IPC_CHANNELS.SPARE_TIME_CONFIRM, 'SPARE_TIME_CONFIRM_FAILED', (payload) => confirmSpareTime(handlerDeps, payload));
  register(IPC_CHANNELS.SPARE_TIME_UNCONFIRM, 'SPARE_TIME_UNCONFIRM_FAILED', (payload) => unconfirmSpareTime(handlerDeps, payload));
  register(IPC_CHANNELS.SPARE_TIME_STOP, 'SPARE_TIME_STOP_FAILED', (payload) => stopSpareTime(handlerDeps, payload));
  register(IPC_CHANNELS.SPARE_TIME_ACCOUNTS, 'SPARE_TIME_ACCOUNTS_FAILED', (payload) => spareTimeAccounts(handlerDeps, payload));
}
