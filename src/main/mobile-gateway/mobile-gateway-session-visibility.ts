import type { Instance } from "../../shared/types/instance.types";
import { isProjectRailHiddenSession } from "../../shared/utils/project-rail-hidden-session";
import { isHiddenAutomationSession } from "../../shared/utils/hidden-automation-sessions";
import { isThrowawayChat } from "../../shared/utils/throwaway-chat";

type SessionView = Pick<Instance, "status" | "parentId" | "metadata">;

/** Sessions Harness starts for its own work; each reports through its own screen. */
const BACKGROUND_SPEND_PURPOSES = new Set<unknown>(["channel", "review", "repo-job"]);

/**
 * Mirrors the desktop project rail (`project-rail-builder.service.ts`):
 * internal worker sessions are never listed, and neither is a hidden
 * automation's session or anything under it until a session in it fails,
 * parks waiting for a person, or the operator takes the automation's session
 * over (`isHiddenAutomationSession`). The phone has no open session to exempt.
 */
export function isHiddenFromMobile(
  instance: Instance,
  getInstance: (instanceId: string) => Instance | undefined,
): boolean {
  return isProjectRailHiddenSession(instance.metadata)
    || isHiddenAutomationSession(instance.id, getInstance, (session) => session.childrenIds);
}

/**
 * True for a top-level session the operator started or took over. A turn
 * ending anywhere else (automation runs, Plan Queue workers, child agents,
 * reviewers, channel replies, repo jobs, an agent's throwaway chats) is not waiting on the operator:
 * those report success and failure through their own screens and pushes.
 */
export function isOperatorSession(instance: SessionView): boolean {
  const metadata = instance.metadata ?? {};
  if (instance.parentId) return false;
  if (isProjectRailHiddenSession(metadata) || isThrowawayChat(metadata)) return false;
  if (typeof metadata["planQueueRole"] === "string") return false;
  if (typeof metadata["automationId"] === "string") return metadata["automationRevealed"] === true;
  return !BACKGROUND_SPEND_PURPOSES.has(metadata["spendPurpose"]);
}
