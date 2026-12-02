import {
  BrowserStartDeviceLoginRequestSchema,
  BrowserReadDeviceLoginRequestSchema,
  BrowserCancelDeviceLoginRequestSchema,
  BrowserFillDeviceLoginRequestSchema,
} from '@contracts/schemas/browser';
import { verifyBrowserDeviceLoginCapability } from './browser-device-login-capability';
import type { BrowserDeviceLoginOperationController } from './browser-device-login-operation';
import type { CliDeviceSignInController } from './cli-device-sign-in-controller';

type DeviceLoginOwner = { sessionId: string; generation: string };
type DeviceLoginStartInput = { provider?: 'codex' | 'copilot'; nodeId: string; profileId: string } | { provider: string };
export interface BrowserDeviceLoginRpcController {
  start(input: DeviceLoginStartInput, owner: DeviceLoginOwner): Promise<unknown>;
  read(handle: string, owner: DeviceLoginOwner): Promise<unknown>;
  cancel(handle: string, owner: DeviceLoginOwner): Promise<unknown>;
  fill(input: { loginHandle: string; profileId: string; targetId: string }, owner: DeviceLoginOwner): Promise<unknown>;
}

/**
 * One set of device-login tools for two kinds of sign-in. A start names its kind (a command-line tool's provider, or
 * a native worker node and profile for Codex or Copilot); every later call follows the handle to whichever side issued it.
 */
export function composeDeviceLoginControllers(codex: Pick<BrowserDeviceLoginOperationController, 'start' | 'read' | 'cancel' | 'fill'>, cli: CliDeviceSignInController): BrowserDeviceLoginRpcController {
  return {
    start: (input, owner) => ('nodeId' in input ? codex.start(input, owner) : cli.start(input.provider, owner)),
    read: (handle, owner) => (cli.owns(handle) ? cli.read(handle, owner) : codex.read(handle, owner)),
    cancel: (handle, owner) => (cli.owns(handle) ? cli.cancel(handle, owner) : codex.cancel(handle, owner)),
    fill: (input, owner) => (cli.owns(input.loginHandle) ? cli.fill(input, owner) : codex.fill(input, owner)),
  };
}

/** Device destinations are explicit and immutable; generic browser offload must not rewrite them. */
export async function dispatchBrowserDeviceLoginRpc(
  controller: BrowserDeviceLoginRpcController | undefined,
  method: string,
  params: { instanceId: string; deviceLoginCapabilityToken?: string; payload: Record<string, unknown> },
): Promise<unknown> {
  try {
    const generation = verifyBrowserDeviceLoginCapability(params.instanceId, params.deviceLoginCapabilityToken);
    if (!controller || !generation) throw new Error('device_login_request_refused');
    const owner = { sessionId: params.instanceId, generation };
    switch (method) {
      case 'browser.start_device_login':
        return await controller.start(BrowserStartDeviceLoginRequestSchema.parse(params.payload), owner);
      case 'browser.read_device_login':
        return await controller.read(BrowserReadDeviceLoginRequestSchema.parse(params.payload).loginHandle, owner);
      case 'browser.cancel_device_login':
        return await controller.cancel(BrowserCancelDeviceLoginRequestSchema.parse(params.payload).loginHandle, owner);
      case 'browser.fill_device_login':
        return await controller.fill(BrowserFillDeviceLoginRequestSchema.parse(params.payload), owner);
      default:
        throw new Error('device_login_request_refused');
    }
  } catch {
    // Neither parser details nor native/controller errors belong in model-visible output.
    throw new Error('device_login_request_refused');
  }
}
