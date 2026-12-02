import { HOME_BASE_CLI_METHODS, HOME_BASE_CLI_PAYLOADS } from './home-base-cli';
import type { HomeBaseService } from '../home-base/home-base-service';
import type { PhoneInvitations } from '../home-base/phone-invitations';

export interface HomeBaseCliOperations {
  service: Pick<HomeBaseService, 'list' | 'pair' | 'startSession' | 'status' | 'revoke'>;
  invitations: Pick<PhoneInvitations, 'create'>;
}

export function isHomeBaseCliRpcMethod(method: string): boolean {
  return Object.values(HOME_BASE_CLI_METHODS).some(value => value === method);
}

/**
 * Agent-callable home base commands. The service decides whether the setting is on; every action is logged there
 * with the asking session. Results hold names, addresses and session facts only, never a token or code.
 */
export async function dispatchHomeBaseCliRpc(
  method: string,
  instanceId: string,
  payload: Record<string, unknown>,
  injected?: HomeBaseCliOperations,
): Promise<unknown> {
  if (!isHomeBaseCliRpcMethod(method)) throw new Error('Unknown home-base command');
  const operations = injected ?? await defaultOperations();
  const actor = `session:${instanceId}`;
  switch (method) {
    case HOME_BASE_CLI_METHODS.list:
      HOME_BASE_CLI_PAYLOADS[method].parse(payload);
      return { homeBases: operations.service.list() };
    case HOME_BASE_CLI_METHODS.pair: {
      const input = HOME_BASE_CLI_PAYLOADS[method].parse(payload);
      return operations.service.pair({ name: input.name, baseUrl: input.baseUrl, code: input.code, actor });
    }
    case HOME_BASE_CLI_METHODS.start: {
      const { name, ...start } = HOME_BASE_CLI_PAYLOADS[method].parse(payload);
      return { homeBase: name, session: await operations.service.startSession(name, start, actor) };
    }
    case HOME_BASE_CLI_METHODS.status: {
      const input = HOME_BASE_CLI_PAYLOADS[method].parse(payload);
      return operations.service.status(input.name, input.instanceId);
    }
    case HOME_BASE_CLI_METHODS.revoke:
      return operations.service.revoke(HOME_BASE_CLI_PAYLOADS[method].parse(payload).name, actor);
    default: {
      const input = HOME_BASE_CLI_PAYLOADS[HOME_BASE_CLI_METHODS.invitePhone].parse(payload);
      const invitation = operations.invitations.create(input.name, actor);
      return { homeBase: invitation.homeBase, invitationId: invitation.id, expiresAt: invitation.expiresAt };
    }
  }
}

async function defaultOperations(): Promise<HomeBaseCliOperations> {
  // Lazy: keeps Electron, the secure token store and the gateway out of the RPC server's module graph.
  const { getHomeBaseService, getPhoneInvitations } = await import('../home-base/home-base-runtime');
  return { service: getHomeBaseService(), invitations: getPhoneInvitations() };
}
