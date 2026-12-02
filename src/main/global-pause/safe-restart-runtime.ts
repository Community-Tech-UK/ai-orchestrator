import { app } from 'electron';
import { join } from 'node:path';
import { getSettingsManager } from '../core/config/settings-manager';
import { getGlobalPauseService } from './global-pause-service';
import { createFileSafeRestartStore, SafeRestartService } from './safe-restart';

let instance: SafeRestartService | null = null;

/** The real pause, settings switch and data folder. Created on first use. */
export function getSafeRestartService(): SafeRestartService {
  instance ??= new SafeRestartService({
    pause: getGlobalPauseService(),
    isEnabled: () => getSettingsManager().get('agentSafeRestartEnabled') === true,
    store: createFileSafeRestartStore(join(app.getPath('userData'), 'safe-restart-request.json')),
    relaunch: () => { app.relaunch(); app.quit(); },
  });
  return instance;
}

export function _resetSafeRestartForTesting(): void { instance = null; }
