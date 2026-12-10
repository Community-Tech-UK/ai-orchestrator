/**
 * A scripted checker for a disposable Plan Queue run, in a live-test copy of Harness only.
 *
 * A live test of what the queue does with a checker's verdict (a PASS that carries a low suggestion, a FAIL with a high
 * and a low finding) cannot rely on a real checker model returning that verdict: the model's findings are not repeatable.
 * A fixture run started with `scriptedChecker` replaces its checker's session with a stand-in that reports the supplied
 * verdict. Everything from the verdict tool down is the code a real checker's verdict runs: `coordinator.reportVerdict`
 * (the caller check, the capability rule, the consistency rules), the verdict receipt, the checker's turn end, the
 * tree-unchanged check, the saved report and the next fix prompt. Only the model that would have chosen the verdict is
 * replaced, and it runs no tools: it cannot read, write or run anything.
 *
 * Bounds:
 * - The verdict comes from the fixture's own record in the live-test profile (`plan-queue-livetest-fixture.ts`), found
 *   by the run's id and checked against the repository the fixture made, so no other run can be given one. That lookup
 *   returns nothing outside a live-test copy.
 * - The stand-in session is the live-test question session (`cli/adapters/live-test-scripted-checker.ts`): local, OpenCode
 *   provider name only, never YOLO, no account, in a folder inside the fixture's own folder that is deleted with it.
 * - The verdict goes through the real verdict tool as that session, so a session that is not the item's current checker
 *   (a second one, a stale one after a hold) is refused by the tool's own rule.
 * - The same verdict is reported in every round of that run; there is nothing to change it from outside.
 */
import { mkdirSync } from 'node:fs';
import { z } from 'zod';
import { PlanQueueReportVerdictArgsSchema, type PlanQueueReportVerdictArgs } from '@contracts/schemas/plan-queue';
import type { InstanceCreateConfig } from '../../shared/types/instance.types';
import { claimScriptedCheckerFolder } from '../cli/adapters/live-test-scripted-checker';
import { MAX_LIVE_TEST_QUESTION_SESSIONS } from '../cli/adapters/live-test-question-fixtures';
import { getLogger } from '../logging/logger';
import type { PlanQueueInstancePort } from './plan-queue-host';

const logger = getLogger('PlanQueueLiveTestScriptedChecker');

/** What a checker reports through `plan_queue_report_verdict`, less the item it names, which is always the session's own. */
export const ScriptedCheckerVerdictSchema = PlanQueueReportVerdictArgsSchema.omit({ item_id: true })
  .extend({ not_checked: PlanQueueReportVerdictArgsSchema.shape.not_checked.default([]) })
  .strict();
export type ScriptedCheckerVerdict = z.infer<typeof ScriptedCheckerVerdictSchema>;

/** A fixture run's scripted checker: the verdict, and the folder its stand-in session runs in. */
export interface ScriptedCheckerSource { verdict: ScriptedCheckerVerdict; folder: string }

export interface ScriptedCheckerDeps {
  instances: Pick<PlanQueueInstancePort, 'createInstance' | 'getInstance'>;
  /** The queue's own verdict tool, as the coordinator runs it. */
  reportVerdict: (callerInstanceId: string, args: PlanQueueReportVerdictArgs) => unknown;
}

/**
 * Starts the stand-in checker session for one round. `config` is what a real checker would have started with; only the
 * parts that name a provider, an account or a folder are dropped, and the stand-in's own are used.
 */
export async function startScriptedChecker(
  deps: ScriptedCheckerDeps, source: ScriptedCheckerSource, config: InstanceCreateConfig,
): ReturnType<PlanQueueInstancePort['createInstance']> {
  mkdirSync(source.folder, { recursive: true, mode: 0o700 });
  const report = async (instanceId: string | undefined): Promise<string> => {
    const itemId = instanceId ? deps.instances.getInstance(instanceId)?.metadata?.['planQueueItemId'] : undefined;
    if (!instanceId || typeof itemId !== 'string') throw new Error('This session is not a queue checker, so it has no verdict to report.');
    deps.reportVerdict(instanceId, { ...source.verdict, item_id: itemId });
    logger.info('Scripted checker verdict reported', { instanceId, itemId, verdict: source.verdict.verdict, findings: source.verdict.findings.length });
    return `Scripted checker verdict reported: ${source.verdict.verdict} with ${source.verdict.findings.length} finding(s).`;
  };
  if (!claimScriptedCheckerFolder(source.folder, report)) {
    throw new Error(`A scripted checker needs a stand-in session, and at most ${MAX_LIVE_TEST_QUESTION_SESSIONS} may exist at once in a live-test copy. Remove one first.`);
  }
  // The claim is kept if this fails: an earlier round's session may still use the folder, and removing the fixture releases it.
  return deps.instances.createInstance({
    displayName: config.displayName, isRenamed: config.isRenamed, parentId: config.parentId, initialPrompt: config.initialPrompt,
    metadata: { ...config.metadata, planQueueScriptedChecker: true, spendPurpose: 'plan-queue' },
    workingDirectory: source.folder, provider: 'opencode', yoloMode: false,
  });
}
