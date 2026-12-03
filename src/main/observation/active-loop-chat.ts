import { getLoopCoordinator } from '../orchestration/loop-coordinator';

/** The "machine session" check both the observation runtime and the spare-usage service give `isUnattendedSession`. */
export function isActiveLoopChat(instanceId: string): boolean {
  return getLoopCoordinator().getActiveLoops().some(loop => loop.chatId === instanceId && loop.endedAt === null);
}
