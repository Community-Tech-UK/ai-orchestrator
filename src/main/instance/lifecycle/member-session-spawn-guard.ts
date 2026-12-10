/**
 * A phone-app member's session only ever starts on a computer of their own.
 *
 * Creation, History restore and crash recovery name that computer. A restart, wake, fork or runtime change reuses
 * whatever the live session records, and one that failed before it was placed still records this Mac, where it would
 * run as the owner, with the owner's files and without approval prompts. So every start is checked here.
 */
import type { Instance } from '../../../shared/types/instance.types';
import type { ExecutionLocation } from '../../../shared/types/worker-node.types';
import { memberProfileIdOf } from '../../../shared/utils/mobile-profile-stamp';
import { getMobileDeviceRegistry } from '../../mobile-gateway/mobile-device-registry';
import { resolveExecutionLocation } from './execution-location-resolver';
import { ForcedWorkerUnavailableError, isForcedWorkerUnavailableError } from './forced-worker-unavailable-error';

export const MEMBER_SESSION_NOT_ON_THEIR_COMPUTER =
  'This session belongs to another person on your phone app and is not on the computer set up for them, so it can\'t be started. Start a new one instead.';

/** Throws unless `executionLocation` is a usable computer of the member's own; does nothing for the owner's sessions. */
export function assertMemberSpawnsOnTheirComputer(
  instance: Pick<Instance, 'metadata' | 'workingDirectory'>,
  executionLocation: ExecutionLocation | undefined,
): void {
  const profileId = memberProfileIdOf(instance.metadata);
  if (!profileId) return;
  // A removed person has no saved computer; their live session may still carry on where it was, never here.
  const savedNodeId = getMobileDeviceRegistry().getMember(profileId)?.session?.workerNodeId;
  if (executionLocation?.type !== 'remote' || (savedNodeId && executionLocation.nodeId !== savedNodeId)) {
    throw new Error(MEMBER_SESSION_NOT_ON_THEIR_COMPUTER);
  }
  try {
    resolveExecutionLocation({ workingDirectory: instance.workingDirectory, forceNodeId: executionLocation.nodeId });
  } catch (error) {
    if (!isForcedWorkerUnavailableError(error)) throw error;
    // A wake or restart shows the message itself (the phone too), so it has to be the plain sentence.
    throw new ForcedWorkerUnavailableError(error.plainSentence);
  }
}
