import type { IncomingMessage, ServerResponse } from 'http';
import { MAIL_LINK_OPERATIONS, type MailLinkOperation } from '@contracts/schemas/mail-watch';
import type { MobileDevice } from '../../shared/types/mobile-gateway.types';
import { MailLinkRefusal, type MailDeviceAccess } from '../mail-watch/mail-device-access';
import { MobileRouteError, readJsonBody, sendJsonResponse } from './mobile-gateway-http-utils';

/** A wait's filters are the largest thing sent here. */
const MAX_REQUEST_BYTES = 128 * 1024;

/** One route per operation, so a paired Harness can reach nothing else through this path. */
export const MAIL_WATCH_ROUTES = Object.keys(MAIL_LINK_OPERATIONS).map((operation) => `POST api/mail-watch/${operation}`);

export async function handleMailWatchRoute(
  req: IncomingMessage,
  res: ServerResponse,
  segments: string[],
  method: string,
  device: Pick<MobileDevice, 'deviceId' | 'role'>,
  access: MailDeviceAccess | null,
): Promise<boolean> {
  if (!MAIL_WATCH_ROUTES.includes(`${method} ${segments.join('/')}`)) return false;
  if (device.role !== 'operator') throw new MobileRouteError('Only a paired Harness can wait for email here.', 403);
  if (!access) throw new MobileRouteError('Email watching has not started on the home base yet.', 503);
  const body = await readJsonBody(req, MAX_REQUEST_BYTES);
  try {
    sendJsonResponse(res, 200, await access.handle(device.deviceId, segments[2] as MailLinkOperation, body));
  } catch (error) {
    throw error instanceof MailLinkRefusal ? new MobileRouteError(error.message, error.status) : error;
  }
  return true;
}
