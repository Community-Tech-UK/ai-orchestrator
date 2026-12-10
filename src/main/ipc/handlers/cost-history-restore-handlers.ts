/**
 * LT-707 cost history restoration — explicit maintenance IPC.
 *
 * These channels drive the application maintenance flow that restores the
 * Claude per-turn costs wrongly differenced by the old A0 history repair
 * (`core/system/cost-entries-a0-restore.ts`, run through
 * `core/system/cost-history-restore-actions.ts`). Nothing here is wired to
 * startup: restoration runs only when the user explicitly asks for it, from
 * the cost surface or through an agent running `aio-mcp cost-history` at his
 * request, and every run is atomic and reversible.
 */

import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { IPC_CHANNELS } from '@contracts/channels';
import type {
  CostRestoreInspection,
  CostRestoreRollbackSummary,
  CostRestoreSummary,
} from '../../../shared/types/cost-history-restore.types';
import {
  applyCostHistoryRestore,
  inspectCostHistoryRestore,
  undoCostHistoryRestore,
} from '../../core/system/cost-history-restore-actions';
import { validatedHandler, type IpcResponse } from '../validated-handler';

const CostHistoryRestorePayloadSchema = z.object({}).optional();

export interface RegisterCostHistoryRestoreHandlersDeps {
  ensureTrustedSender?: (event: IpcMainInvokeEvent, channel: string) => IpcResponse | null;
}

export function registerCostHistoryRestoreHandlers(
  deps: RegisterCostHistoryRestoreHandlersDeps = {},
): void {
  const options = { ensureTrustedSender: deps.ensureTrustedSender };

  ipcMain.handle(
    IPC_CHANNELS.COST_HISTORY_RESTORE_STATUS,
    validatedHandler<Record<string, never> | undefined, CostRestoreInspection>(
      IPC_CHANNELS.COST_HISTORY_RESTORE_STATUS,
      CostHistoryRestorePayloadSchema,
      async () => ({ success: true, data: inspectCostHistoryRestore() }),
      options,
    ),
  );

  ipcMain.handle(
    IPC_CHANNELS.COST_HISTORY_RESTORE_APPLY,
    validatedHandler<Record<string, never> | undefined, CostRestoreSummary>(
      IPC_CHANNELS.COST_HISTORY_RESTORE_APPLY,
      CostHistoryRestorePayloadSchema,
      async () => ({ success: true, data: applyCostHistoryRestore() }),
      options,
    ),
  );

  ipcMain.handle(
    IPC_CHANNELS.COST_HISTORY_RESTORE_ROLLBACK,
    validatedHandler<Record<string, never> | undefined, CostRestoreRollbackSummary>(
      IPC_CHANNELS.COST_HISTORY_RESTORE_ROLLBACK,
      CostHistoryRestorePayloadSchema,
      async () => ({ success: true, data: undoCostHistoryRestore() }),
      options,
    ),
  );
}
