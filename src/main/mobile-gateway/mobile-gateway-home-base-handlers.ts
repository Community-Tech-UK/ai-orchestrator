import type { IncomingMessage, ServerResponse } from 'http';
import type { ClaudeSignInEnding } from '../../shared/claude-sign-in-end';
import type { MobileDevice, MobileGatewayStatus } from '../../shared/types/mobile-gateway.types';
import type { HomeBaseCodeReply } from '../home-base/home-base-control';
import { issueHomeBaseCode } from '../home-base/home-base-pairing';
import { getPhoneInvitations, homeBasePairingDeps } from '../home-base/home-base-runtime';
import type { PhoneInvitations } from '../home-base/phone-invitations';
import { mailWatchHealth } from '../mail-watch/mail-watch-control';
import type { MailHealthReport } from '../mail-watch/mail-watch-views';
import { getActiveMailDeviceAccess, type MailDeviceAccess } from '../mail-watch/mail-device-access';
import { getClaudeSignInsEndingForJobs } from '../providers/account-pool/claude-sign-in-end-notifier';
import { MobileRouteError, sendJsonResponse } from './mobile-gateway-http-utils';
import type { MobileDeviceRegistry } from './mobile-device-registry';
import { handleMailWatchRoute, MAIL_WATCH_ROUTES } from './mobile-gateway-mail-watch-handlers';

const OPERATOR_ROUTES = new Set([
  'GET api/instances',
  'POST api/instances',
  'POST api/pairing-codes',
  'DELETE api/devices/me',
  ...MAIL_WATCH_ROUTES,
]);

interface HomeBaseHandlerDeps {
  /** Home base side: a code for a phone, asked for by a paired operator Harness. */
  issuePhoneCode(operatorDeviceId: string): HomeBaseCodeReply;
  /** Main Harness side: invitations waiting for the owner's phone. */
  getInvitations(): PhoneInvitations;
  /** Home base side: sign-ins the Windows checker warns about by email. */
  getSignInsEnding(): ClaudeSignInEnding[];
  /** Home base side: the folders each paired Harness was given. Null until email watching has started. */
  getMailAccess(): MailDeviceAccess | null;
  /** Home base side: what is wrong with email watching, for the Windows checker. Null until it has started. */
  getMailHealth(): Promise<MailHealthReport> | null;
}

/**
 * Owner-only routes that let Harnesses help each other pair, the phone's one-tap invitations, and the sign-ins the
 * home-base checker warns about.
 * Everything here is reached only with a device token, so only an already-paired device can ask.
 */
export class MobileGatewayHomeBaseHandlers {
  constructor(private readonly deps: HomeBaseHandlerDeps) {}

  /**
   * A paired Harness is an owner-profile device, but all it needs on the home base is to start and list sessions, ask
   * for a phone pairing code, remove its own pairing, and wait on mailbox folders it was given. Everything else (answering prompts, approving, pausing) is
   * refused, so a stolen operator token is worth no more than that.
   */
  permits(device: Pick<MobileDevice, 'role'>, method: string, segments: string[]): boolean {
    if (device.role !== 'operator') return true;
    const route = `${method} ${segments.join('/')}`;
    return OPERATOR_ROUTES.has(route);
  }

  async handle(
    req: IncomingMessage,
    res: ServerResponse,
    segments: string[],
    method: string,
    device: Pick<MobileDevice, 'deviceId' | 'role'>,
  ): Promise<boolean> {
    if (segments[0] !== 'api') return false;
    if (segments[1] === 'mail-watch') return handleMailWatchRoute(req, res, segments, method, device, this.deps.getMailAccess());
    if (segments[1] === 'pairing-codes' && segments.length === 2 && method === 'POST') {
      if (device.role !== 'operator') {
        throw new MobileRouteError('Only a paired Harness can ask for a pairing code.', 403);
      }
      sendJsonResponse(res, 200, this.run(() => this.deps.issuePhoneCode(device.deviceId)));
      return true;
    }
    if (segments[1] === 'claude-sign-ins-ending' && segments.length === 2 && method === 'GET') {
      sendJsonResponse(res, 200, this.deps.getSignInsEnding());
      return true;
    }
    if (segments[1] === 'mail-watch-health' && segments.length === 2 && method === 'GET') {
      const health = await this.deps.getMailHealth();
      if (!health) throw new MobileRouteError('Email watching has not started on the home base yet.', 503);
      sendJsonResponse(res, 200, health);
      return true;
    }
    if (segments[1] !== 'pairing-invitations') return false;
    if (device.role === 'operator') {
      throw new MobileRouteError('Pairing invitations are for phones.', 403);
    }
    const invitations = this.deps.getInvitations();
    if (segments.length === 2 && method === 'GET') {
      sendJsonResponse(res, 200, invitations.list().map((invitation) => ({
        id: invitation.id,
        homeBaseName: invitation.homeBase,
        createdAt: invitation.createdAt,
        expiresAt: invitation.expiresAt,
      })));
      return true;
    }
    if (segments.length === 4 && method === 'POST') {
      const id = decodeURIComponent(segments[2]);
      if (segments[3] === 'accept') {
        let code;
        try {
          code = await invitations.accept(id);
        } catch (error) {
          throw new MobileRouteError(error instanceof Error ? error.message : 'The invitation could not be accepted.', 409);
        }
        if (!code) {
          sendJsonResponse(res, 404, { error: 'This invitation has expired or was already used.' });
          return true;
        }
        sendJsonResponse(res, 200, code);
        return true;
      }
      if (segments[3] === 'decline') {
        const declined = invitations.decline(id);
        sendJsonResponse(res, declined ? 200 : 404, declined ? { ok: true } : { error: 'Invitation not found.' });
        return true;
      }
    }
    return false;
  }

  private run<T>(action: () => T): T {
    try {
      return action();
    } catch (error) {
      throw new MobileRouteError(error instanceof Error ? error.message : 'Could not make a pairing code.', 409);
    }
  }
}

export function createMobileGatewayHomeBaseHandlers(source: {
  registry(): MobileDeviceRegistry;
  status(): MobileGatewayStatus;
}): MobileGatewayHomeBaseHandlers {
  return new MobileGatewayHomeBaseHandlers({
    issuePhoneCode: (operatorDeviceId) => issueHomeBaseCode(
      { ...homeBasePairingDeps(source.status), registry: source.registry() },
      { role: 'phone', issuedBy: `paired Harness ${operatorDeviceId}` },
    ),
    getInvitations: getPhoneInvitations,
    getSignInsEnding: getClaudeSignInsEndingForJobs,
    getMailAccess: getActiveMailDeviceAccess,
    getMailHealth: mailWatchHealth,
  });
}
