import { ipcMain } from 'electron';
import { z } from 'zod';
import { IPC_CHANNELS } from '@contracts/channels';
import { SinceLastLookedMarkPayloadSchema, SinceLastLookedNeedsYouPayloadSchema } from '@contracts/schemas/since-last-looked';
import { getSinceLastLookedStore } from '../../since-last-looked';
import { setNeedsYouMirror, setNeedsYouMirrorWindow } from '../../since-last-looked/needs-you-mirror';
import { getSinceLastLookedSummary } from '../../since-last-looked/since-last-looked-summary';
import type { WindowManager } from '../../window-manager';
import { validatedHandler, type EnsureTrustedSender } from '../validated-handler';

export function registerSinceLastLookedHandlers(dependencies: {
  windowManager: WindowManager;
  ensureTrustedSender: EnsureTrustedSender;
}): void {
  const { ensureTrustedSender } = dependencies;
  // The mirror labels a list with whichever window is current, so only that window may send one.
  setNeedsYouMirrorWindow(() => dependencies.windowManager.getMainWindow());

  ipcMain.handle(IPC_CHANNELS.SINCE_LAST_LOOKED_GET,
    validatedHandler(IPC_CHANNELS.SINCE_LAST_LOOKED_GET, z.undefined(), async () => ({
      success: true,
      data: getSinceLastLookedSummary(),
    }), { ensureTrustedSender }));

  ipcMain.handle(IPC_CHANNELS.SINCE_LAST_LOOKED_MARK,
    validatedHandler(IPC_CHANNELS.SINCE_LAST_LOOKED_MARK, SinceLastLookedMarkPayloadSchema, async ({ at }) => {
      getSinceLastLookedStore()?.markLooked(at);
      return { success: true };
    }, { ensureTrustedSender }));

  ipcMain.handle(IPC_CHANNELS.SINCE_LAST_LOOKED_SET_NEEDS_YOU,
    validatedHandler(IPC_CHANNELS.SINCE_LAST_LOOKED_SET_NEEDS_YOU, SinceLastLookedNeedsYouPayloadSchema, async ({ entries }) => {
      setNeedsYouMirror(entries);
      return { success: true };
    }, { ensureTrustedSender }));
}
