import type { CliDeviceSignInCustody, CliDeviceSignInView, DeviceSignInOwner } from './cli-device-sign-in-custody';
import type { DeviceSignInFillRequest } from './cli-device-sign-in-fill';

const refused = () => new Error('device_login_request_refused');

export interface CliDeviceSignInController {
  start(provider: string, owner: DeviceSignInOwner): Promise<CliDeviceSignInView>;
  read(handle: string, owner: DeviceSignInOwner): Promise<CliDeviceSignInView>;
  cancel(handle: string, owner: DeviceSignInOwner): Promise<CliDeviceSignInView>;
  fill(input: { loginHandle: string; profileId: string; targetId: string }, owner: DeviceSignInOwner): Promise<{ status: 'submitted'; operation: CliDeviceSignInView }>;
  owns(handle: string): boolean;
}

/**
 * The agent-facing side of a device sign-in started on this computer. Public results are views only: opaque and
 * non-secret. The code goes from the custody to the browser fill and nowhere else.
 */
export function createCliDeviceSignInController(deps: {
  custody: CliDeviceSignInCustody;
  /** The gateway's browser fill, with every dependency the gateway already holds. */
  fillCode(request: DeviceSignInFillRequest): Promise<boolean>;
}): CliDeviceSignInController {
  const { custody } = deps;
  return {
    start: (provider, owner) => custody.start(provider, owner),
    read: (handle, owner) => custody.read(handle, owner),
    cancel: (handle, owner) => custody.cancel(handle, owner),
    owns: (handle) => custody.owns(handle),
    async fill(input, owner) {
      const provider = custody.providerOf(input.loginHandle, owner);
      let released = false;
      const entered = await deps.fillCode({ instanceId: owner.sessionId, profileId: input.profileId, targetId: input.targetId,
        inputs: provider.codeInputs, pageAccountExpression: provider.pageAccountExpression,
        release: (page) => { const code = custody.release(input.loginHandle, owner, page); released = code !== null; return code; } });
      if (!entered) {
        // A spent code that was not entered cannot be used again, so end the sign-in rather than leave it waiting.
        if (released) await custody.cancel(input.loginHandle, owner).catch(() => undefined);
        throw refused();
      }
      return { status: 'submitted', operation: await custody.read(input.loginHandle, owner) };
    },
  };
}
