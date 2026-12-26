/**
 * Live-test app only: start, read or cancel one multi-agent verification panel that ends in the
 * `merge` synthesis, the step that writes the `multi-verify-synthesis` cost-attribution row.
 *
 * `verify:start` itself is deliberately NOT exposed to the page (see verification-checking-policy.ts: the
 * panel's agents run in `instance.workingDirectory`, falling back to `process.cwd()`, so a page that could
 * start one could read any workspace). This handler exists only when Harness was started as a live-test copy
 * (its own profile and ownership receipt, see live-test-context.ts); a normal app never registers it. It
 * keeps the panel inside the copy:
 *   - the payload is a narrow subset (no context, task type, personalities, strategy or debate rounds);
 *   - every run merges at least two answers, so it always ends in a real merge synthesis, and never reads or
 *     fills the shared verification cache (the coordinator skips it for a tool-free run);
 *   - the instance must exist in this copy and its working directory must resolve inside the copy's own
 *     profile folder, so the panel can never run in another workspace or in the app's own folder;
 *   - every model call (each agent and the merge synthesis) is a plain Claude completion: no tools at all, no
 *     MCP servers and none of the user's settings, so it can read no file, even one the user's Claude settings
 *     would open up. When Claude is not the resolved provider the call is refused, never run on one without
 *     that mode (Copilot, for one, grants every tool and path);
 *   - at most MAX_ACTIVE runs started here are in flight at once;
 *   - `result` and `cancel` answer only for ids started here, so a stale id (an earlier process, or a panel
 *     the app started for a real session) is refused;
 *   - only the last MAX_REMEMBERED runs are kept: starting another forgets the oldest finished one, and its
 *     stored result, so finished runs neither pile up in memory nor slow later starts.
 */

import { realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS } from '@contracts/channels';
import { LiveTestMultiVerifyPayloadSchema } from '@contracts/schemas/orchestration';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import type { VerificationResult } from '../../../shared/types/verification.types';
import { harnessLiveTestDataPath, isHarnessLiveTest } from '../../app/live-test-context';
import type { InstanceManager } from '../../instance/instance-manager';
import { getMultiVerifyCoordinator } from '../../orchestration/multi-verify-coordinator';
import { validatedHandler } from '../validated-handler';

const MAX_ACTIVE = 2;
const DEFAULT_AGENTS = 2;
const DEFAULT_TIMEOUT_MS = 120000;
const MAX_REMEMBERED = 20;

/** Verification id to the error that ended it, or null while it has not failed. Ids started here only, oldest first. */
const owned = new Map<string, string | null>();

/** Forgets the oldest finished runs until there is room for one more. A running one is never forgotten. */
function makeRoom(coordinator: ReturnType<typeof getMultiVerifyCoordinator>): void {
  for (const id of owned.keys()) {
    if (owned.size < MAX_REMEMBERED) return;
    if (coordinator.isVerificationRunning(id)) continue;
    owned.delete(id);
    coordinator.forgetResult(id);
  }
}

function refuse(code: string, message: string): IpcResponse {
  return { success: false, error: { code, message, timestamp: Date.now() } };
}

function insideOwnedProfile(directory: string, dataPath: string): boolean {
  let real: string;
  let root: string;
  try {
    real = realpathSync(directory);
    root = realpathSync(dataPath);
  } catch {
    return false;
  }
  const rel = relative(root, real);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

/** What the probe needs to read back, without the agents' full answers. */
function summarise(result: VerificationResult) {
  return {
    synthesisMethod: result.synthesisMethod,
    synthesisConfidence: result.synthesisConfidence,
    synthesizedResponse: result.synthesizedResponse.slice(0, 2000),
    totalTokens: result.totalTokens,
    totalCost: result.totalCost,
    completedAt: result.completedAt,
    agents: result.responses.map(r => ({
      agentId: r.agentId, model: r.model, tokens: r.tokens, cost: r.cost, ...(r.error ? { error: r.error } : {}),
    })),
  };
}

export function registerLiveTestMultiVerifyHandler(deps: {
  instanceManager: Pick<InstanceManager, 'getInstance'>;
  ensureTrustedSender?: (event: IpcMainInvokeEvent, channel: string) => IpcResponse | null;
}): void {
  if (!isHarnessLiveTest()) return;
  const { instanceManager, ensureTrustedSender } = deps;
  // Built on first use: this runs while IPC handlers register, before the app's services are all up.
  let listening = false;
  const panel = () => {
    const coordinator = getMultiVerifyCoordinator();
    if (!listening) {
      listening = true;
      coordinator.on('verification:error', ({ request, error }: { request: { id: string }; error: unknown }) => {
        if (owned.has(request.id)) owned.set(request.id, error instanceof Error ? error.message : String(error));
      });
    }
    return coordinator;
  };

  ipcMain.handle(
    IPC_CHANNELS.LIVE_TEST_MULTI_VERIFY,
    validatedHandler(
      IPC_CHANNELS.LIVE_TEST_MULTI_VERIFY,
      LiveTestMultiVerifyPayloadSchema,
      async (payload): Promise<IpcResponse> => {
        const coordinator = panel();
        if (payload.action === 'start') {
          const dataPath = harnessLiveTestDataPath();
          if (!dataPath) throw new Error('The multi-verify control is only available in a live-test copy of Harness.');
          const instance = instanceManager.getInstance(payload.instanceId);
          if (!instance) {
            return refuse('LIVE_TEST_MULTI_VERIFY_REFUSED', 'No session with that id exists in this copy.');
          }
          if (!insideOwnedProfile(instance.workingDirectory, dataPath)) {
            return refuse(
              'LIVE_TEST_MULTI_VERIFY_REFUSED',
              "The session's working folder must be inside this copy's own profile folder.",
            );
          }
          const active = [...owned.keys()].filter(id => coordinator.isVerificationRunning(id)).length;
          if (active >= MAX_ACTIVE) {
            return refuse('LIVE_TEST_MULTI_VERIFY_REFUSED', `At most ${MAX_ACTIVE} live-test verifications may run at once.`);
          }
          makeRoom(coordinator);
          const verificationId = await coordinator.startVerification(
            payload.instanceId,
            payload.prompt,
            {
              agentCount: payload.agents ?? DEFAULT_AGENTS,
              synthesisStrategy: 'merge',
              timeout: payload.timeoutMs ?? DEFAULT_TIMEOUT_MS,
              // Keep every answer, so at least two always reach the merge synthesis; a filtered-out answer
              // could leave one, which the coordinator returns as is without a merge.
              confidenceThreshold: 0,
            },
            undefined,
            undefined,
            realpathSync(instance.workingDirectory),
            true,
          );
          owned.set(verificationId, null);
          return { success: true, data: { verificationId } };
        }

        if (!owned.has(payload.verificationId)) {
          return refuse(
            'NOT_A_LIVE_TEST_VERIFICATION',
            'Only a verification started by liveTestMultiVerify({action: "start"}) in this copy can be read or cancelled here.',
          );
        }

        if (payload.action === 'cancel') {
          return { success: true, data: { cancelled: coordinator.cancelVerification(payload.verificationId) } };
        }

        const result = coordinator.getResult(payload.verificationId);
        if (result) return { success: true, data: { status: 'complete', result: summarise(result) } };
        if (coordinator.isVerificationRunning(payload.verificationId)) return { success: true, data: { status: 'running' } };
        const failure = owned.get(payload.verificationId);
        return { success: true, data: { status: 'ended', ...(failure ? { error: failure } : {}) } };
      },
      { ensureTrustedSender, errorCode: 'LIVE_TEST_MULTI_VERIFY_FAILED' },
    ),
  );
}

/** Forgets every id this module started. Specs only. */
export function _resetForTesting(): void {
  owned.clear();
}
