import { ipcMain } from 'electron';
import { z } from 'zod';
import { IPC_CHANNELS } from '@contracts/channels';
import { NotificationMarkSeenPayloadSchema, NotificationSetBadgePayloadSchema } from '@contracts/schemas/observability';
import { getAttentionBadge } from '../../app/attention-badge';
import type { WindowManager } from '../../window-manager';
import { getNotificationService, type NotificationService } from '../../notifications/notification-service';
import { registerCleanup } from '../../util/cleanup-registry';
import { validatedHandler, type IpcResponse } from '../validated-handler';

const dismissSchema = z.object({ id: z.string().min(1) });

interface NotificationHandlerDependencies {
  windowManager: WindowManager;
  /** The session that started this one, when it is a helper agent. */
  getParentId: (instanceId: string) => string | null | undefined;
  notificationService?: NotificationService;
}

let activeCleanup: (() => void) | null = null;

export function registerNotificationHandlers(dependencies: NotificationHandlerDependencies): () => void {
  activeCleanup?.();
  const notificationService = dependencies.notificationService ?? getNotificationService();
  notificationService.setLeadResolver((instanceId) => {
    let lead: string | undefined;
    for (let parent = dependencies.getParentId(instanceId); parent; parent = dependencies.getParentId(parent)) lead = parent;
    return lead;
  });
  let acceptingDeltas = true;
  const unsubscribe = notificationService.subscribe((record) => {
    if (!acceptingDeltas) return;
    dependencies.windowManager.sendToRenderer(IPC_CHANNELS.NOTIFICATION_DELTA, record);
  });

  ipcMain.handle(
    IPC_CHANNELS.NOTIFICATION_LIST,
    async (): Promise<IpcResponse> => {
      // The page subscribes before it asks for the list, so a click that was waiting for a window can go out now.
      dependencies.windowManager.openTarget.pageListening();
      return { success: true, data: notificationService.list() };
    },
  );

  ipcMain.handle(IPC_CHANNELS.NOTIFICATION_SET_BADGE,
    validatedHandler(IPC_CHANNELS.NOTIFICATION_SET_BADGE, NotificationSetBadgePayloadSchema, async ({ count }) => {
      const badge = getAttentionBadge();
      badge.setWindowProvider(() => dependencies.windowManager.getMainWindow());
      badge.setCount(count);
      return { success: true };
    }));

  ipcMain.handle(
    IPC_CHANNELS.NOTIFICATION_DISMISS,
    validatedHandler(IPC_CHANNELS.NOTIFICATION_DISMISS, dismissSchema, async ({ id }) => ({
      success: true,
      data: { dismissed: notificationService.dismiss(id) },
    })),
  );

  ipcMain.handle(
    IPC_CHANNELS.NOTIFICATION_CLEAR,
    async (): Promise<IpcResponse> => ({ success: true, data: { cleared: notificationService.clear() } }),
  );

  ipcMain.handle(
    IPC_CHANNELS.NOTIFICATION_MARK_SEEN,
    validatedHandler(IPC_CHANNELS.NOTIFICATION_MARK_SEEN, NotificationMarkSeenPayloadSchema, async (selection) => {
      notificationService.markSeen(selection);
      return { success: true };
    }),
  );

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    acceptingDeltas = false;
    if (activeCleanup === cleanup) activeCleanup = null;
    unsubscribe();
    ipcMain.removeHandler(IPC_CHANNELS.NOTIFICATION_LIST);
    ipcMain.removeHandler(IPC_CHANNELS.NOTIFICATION_DISMISS);
    ipcMain.removeHandler(IPC_CHANNELS.NOTIFICATION_CLEAR);
    ipcMain.removeHandler(IPC_CHANNELS.NOTIFICATION_MARK_SEEN);
    ipcMain.removeHandler(IPC_CHANNELS.NOTIFICATION_SET_BADGE);
  };
  activeCleanup = cleanup;
  registerCleanup(cleanup);
  return cleanup;
}
