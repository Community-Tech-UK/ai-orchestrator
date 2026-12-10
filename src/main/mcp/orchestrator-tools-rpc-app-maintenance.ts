import { z } from 'zod';
import { getLogger } from '../logging/logger';
import { APP_MAINTENANCE_CLI_METHODS } from './app-maintenance-cli';

const logger = getLogger('AppMaintenanceCli');

export function isAppMaintenanceCliRpcMethod(method: string): boolean {
  return Object.values(APP_MAINTENANCE_CLI_METHODS).some(value => value === method);
}

/**
 * Lazy imports: these reach Electron and the databases, which the RPC server's module graph must not.
 * Results go back unchecked: a restore or undo has committed by the time it returns, so a failed
 * check here would report a write that happened as one that did not. The CLI validates them.
 */
export async function dispatchAppMaintenanceCliRpc(method: string, payload: Record<string, unknown>, instanceId: string): Promise<unknown> {
  z.object({}).strict().parse(payload);
  if (method === APP_MAINTENANCE_CLI_METHODS.about) {
    const { app } = await import('electron');
    const { readRunningBuildInfo } = await import('../app/running-build-info');
    return readRunningBuildInfo(app.getVersion(), app.getPath('userData'));
  }
  const actions = await import('../core/system/cost-history-restore-actions');
  switch (method) {
    case APP_MAINTENANCE_CLI_METHODS.costHistoryStatus: return actions.inspectCostHistoryRestore();
    case APP_MAINTENANCE_CLI_METHODS.costHistoryRestore: {
      logger.info('Cost history restore requested from the CLI', { instanceId });
      return actions.applyCostHistoryRestore();
    }
    case APP_MAINTENANCE_CLI_METHODS.costHistoryUndo: {
      logger.info('Cost history undo requested from the CLI', { instanceId });
      return actions.undoCostHistoryRestore();
    }
    default: throw new Error('Unknown app maintenance command');
  }
}
