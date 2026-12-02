import type { EventEmitter } from 'node:events';
import type { BrowserAuditStore } from './browser-audit-store';
import { createCliDeviceSignInController, type CliDeviceSignInController } from './cli-device-sign-in-controller';
import { CliDeviceSignInCustody, type DeviceSignInOwner } from './cli-device-sign-in-custody';
import type { DeviceSignInFillRequest } from './cli-device-sign-in-fill';
import { getCliDeviceSignInProvider, type CliDeviceSignInAccountSetting } from './cli-device-sign-in-providers';
import type { CliDeviceSignInRunner } from './cli-device-sign-in-runner';

export interface CliDeviceSignInRuntimeDependencies {
  instances: Pick<EventEmitter, 'on' | 'off'>;
  runner: CliDeviceSignInRunner;
  audit: Pick<BrowserAuditStore, 'record'>;
  settings(): Partial<Record<CliDeviceSignInAccountSetting, string>>;
  isOwnerCurrent(owner: DeviceSignInOwner): boolean;
  fillCode(request: DeviceSignInFillRequest): Promise<boolean>;
}

/** Wires the custody to the app: the settings that switch it on, and the sessions whose end must stop a sign-in. */
export function createCliDeviceSignInRuntime(deps: CliDeviceSignInRuntimeDependencies): { controller: CliDeviceSignInController; stop(): void } {
  const custody = new CliDeviceSignInCustody({
    runner: deps.runner, audit: deps.audit, isOwnerCurrent: deps.isOwnerCurrent,
    expectedAccount: (providerId) => {
      const provider = getCliDeviceSignInProvider(providerId);
      return provider ? (deps.settings()[provider.accountSetting] ?? '').trim() : '';
    },
  });
  const sessionEnded = (sessionId: string) => custody.invalidateOwner(sessionId);
  deps.instances.on('instance:removed', sessionEnded);
  return {
    controller: createCliDeviceSignInController({ custody, fillCode: deps.fillCode }),
    stop: () => { deps.instances.off('instance:removed', sessionEnded); custody.shutdown(); },
  };
}
