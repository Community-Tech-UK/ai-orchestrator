import { z } from 'zod';
import { LIVETEST_CHILD_APPROVABLE_TOOLS } from './livetest-child-tool-approval';

/** Arguments for the four Plan Queue live-test child tools (see plan-queue-livetest-child.ts for the bounds). */
export const LivetestChildStartArgsSchema = z.object({
  provider: z.string().trim().min(1).max(50).refine((value) => value !== 'auto', 'Name the provider, for example "codex"; "auto" is refused.'),
  task: z.string().trim().min(1).max(20_000),
  name: z.string().trim().min(1).max(80).optional(),
  model: z.string().trim().min(1).max(100).optional(),
  node: z.string().trim().min(1).max(200).optional(),
  approve_tools: z.array(z.enum(LIVETEST_CHILD_APPROVABLE_TOOLS)).min(1).max(LIVETEST_CHILD_APPROVABLE_TOOLS.length).optional(),
}).strict();
export const LivetestChildReadArgsSchema = z.object({
  child_id: z.string().trim().min(1).max(200),
  last_n: z.number().int().min(1).max(200).optional(),
}).strict();
export const LivetestChildMessageArgsSchema = z.object({
  child_id: z.string().trim().min(1).max(200),
  message: z.string().trim().min(1).max(20_000),
}).strict();
export const LivetestChildRemoveArgsSchema = z.object({ child_id: z.string().trim().min(1).max(200) }).strict();

export type LivetestChildStartArgs = z.infer<typeof LivetestChildStartArgsSchema>;
export type LivetestChildReadArgs = z.infer<typeof LivetestChildReadArgsSchema>;
export type LivetestChildMessageArgs = z.infer<typeof LivetestChildMessageArgsSchema>;
export type LivetestChildRemoveArgs = z.infer<typeof LivetestChildRemoveArgsSchema>;

export const LIVETEST_CHILD_TOOL_SPECS = {
  plan_queue_livetest_child_start: {
    description: 'Live-test worker or checker only (livetests run or running capability repair): start a disposable hardened (Seatbelt) session in your folder; returns its id at once. Name a provider tested in the jail. Never auto-approved except approve_tools: it may then call just those, so a second session can try them. browser.* ones need a claude child, which must name windows-pc or ct-test-mac; gateway approvals apply, and removal closes tabs it opened and filled. With node (connected worker name or id) and provider claude: an unjailed Claude session there with no shell, write, web, subagent or ticket-tracker tools (worker up to date, default Claude account signed in there; no approve_tools). Yours alone, max 2, removed when you end. Refused off-Mac without node, or for an untested provider.',
    inputSchema: z.toJSONSchema(LivetestChildStartArgsSchema),
  },
  plan_queue_livetest_child_read: {
    description: 'Read a test child you started: status, hardened flag and last visible output lines, while it works and after.',
    inputSchema: z.toJSONSchema(LivetestChildReadArgsSchema),
  },
  plan_queue_livetest_child_message: {
    description: 'Message a test child you started; returns without waiting for its turn (use plan_queue_livetest_child_read).',
    inputSchema: z.toJSONSchema(LivetestChildMessageArgsSchema),
  },
  plan_queue_livetest_child_remove: {
    description: 'End and remove a test child you started.',
    inputSchema: z.toJSONSchema(LivetestChildRemoveArgsSchema),
  },
} as const;
