import { z } from 'zod';
import { PlanQueueReportCapabilityGapArgsSchema, PlanQueueReportCapabilityProbeArgsSchema,
  PlanQueueReportCapabilityCheckArgsSchema, PlanQueueCapabilityControlArgsSchema } from '@contracts/schemas/plan-queue';

/**
 * The static missing-tool rules every queue prompt used to carry, now read on demand (Step 7 of the December leaner
 * sessions plan). Claude Code cuts a tool description at 2,048 characters, so a spec asserts this stays under it.
 */
const GAP_REPORT_DESCRIPTION = [
  'Assigned queue triage, worker or checker only: record a missing test ability after investigating tools, health and safe alternatives. Give item_id, or run_id and document_path for triage, and one `gap`. After a technical gap is accepted, keep the original check open and end your turn; Harness saves your work and creates a linked, bounded repair plan.',
  'Gap: capabilityKey and provider stable lowercase; check the exact acceptance text; observedAt current Unix milliseconds; implementation a bounded proposal. platform macos, windows, linux or any; classification capability, setup, human-authority or human-input. Evidence recent and redacted: no secrets or raw session contents. Example, using your own observations: '
    + JSON.stringify({ capabilityKey: 'owned-test-session', check: 'Create an owned test session', requiredAction: 'Create a disposable restricted session', platform: 'macos', provider: 'codex', classification: 'capability', attempts: [{ operation: 'Find owned session controls', observedAt: 1796854025587, result: 'No creation control found.' }], alternative: 'Production sessions are outside test authority.', expectedResult: 'Session responds, then is removed.', implementation: 'Extend the test-owned session interface; test ownership and cleanup.' }),
  'A report grants no authority. Implementation needs existing user authority for the source repository; only the owning parent can enable plan_queue_authorize_capability_repairs. A repair cannot create another repair: report the prerequisite and stop.',
  'For a control owned by Harness or another project, give its repository path on the computer running the queue in repairRepository (other paths are refused): that hands it to the owner and is not permission to edit there. Never work around a missing Harness control by changing the blocked application.',
].join('\n');

export const CAPABILITY_TOOL_SPECS = {
  plan_queue_report_capability_gap: {
    description: GAP_REPORT_DESCRIPTION,
    inputSchema: z.toJSONSchema(PlanQueueReportCapabilityGapArgsSchema),
  },
  plan_queue_report_capability_probe: {
    description: 'Current independent checker of a capability repair only: attest the new runtime control on the reviewed checkpoint using a durable, ignored relative JSON receipt. The receipt has launch (the actual AIO_DEV_APP_RECEIPT object), runtime {application,version,isPackaged} read back from the running app, operation, result and observedAt. Build with dev-app start --checked-tree <checkpoint tree>; the coordinator validates its source tree, time, digest and location. Evidence is retained before worktree cleanup. This never passes the originating check.',
    inputSchema: z.toJSONSchema(PlanQueueReportCapabilityProbeArgsSchema),
  },
  plan_queue_report_capability_check: {
    description: 'Current independent checker of an original item only: record that one exact originating check now passes after its linked capability repair. Give the exact check text from plan_queue_status, repair_id and concrete evidence. This resolves only that check after ordinary PASS and landing; remaining checks and genuine human boundaries stay open.',
    inputSchema: z.toJSONSchema(PlanQueueReportCapabilityCheckArgsSchema),
  },
  plan_queue_authorize_capability_repairs: {
    description: 'Owning parent session only: authorise implementation of capability repair plans in this run’s own repository when the existing user task includes repairing missing test abilities. Use run_id and the canonical repository path. Also retries a waiting preflight for an unstarted repair. Cross-project scope and additional permissions are never inferred. Capture and design already work without this; this enables automatic implementation under the original routing and account restrictions.',
    inputSchema: z.toJSONSchema(PlanQueueCapabilityControlArgsSchema),
  },
} as const;
