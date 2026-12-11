import type { IpcRenderer } from 'electron';
import type { IPC_CHANNELS } from '../generated/channels';
import type { IpcResponse } from './types';

/**
 * Live-test app only. A normal app registers no handlers for these channels, so
 * both calls fail there; the live-test copy's runbook explains their use.
 */
export function createLiveTestQuestionDomain(
  ipc: IpcRenderer,
  ch: typeof IPC_CHANNELS,
  withAuth: (payload?: Record<string, unknown>) => Record<string, unknown> & { ipcAuthToken?: string },
) {
  return {
    /**
     * Start a disposable session that raises a real question card. Its prompt picks the
     * card: "free-text" asks a free-text question, "permission" raises a permission card,
     * anything else asks an exact-choice question.
     */
    createLiveTestQuestionSession: (): Promise<IpcResponse> =>
      ipc.invoke(ch.LIVE_TEST_QUESTION_SESSION_CREATE, withAuth({})),
    /** Remove a session createLiveTestQuestionSession started; refuses any other. */
    removeLiveTestQuestionSession: (payload: { instanceId: string }): Promise<IpcResponse> =>
      ipc.invoke(ch.LIVE_TEST_QUESTION_SESSION_REMOVE, withAuth(payload)),
    /**
     * Make a stand-in Plan Queue session (worker, verifier or triage) of a test queue run this copy made
     * (planQueueLiveTestFixtureStart, kind 'livetests' for a live-check run), to be the caller of the live-test child tools.
     */
    planQueueLiveTestChildCallerCreate: (payload: { fixtureId: string; role: 'worker' | 'verifier' | 'triage'; nodeId?: string }): Promise<IpcResponse> =>
      ipc.invoke(ch.LIVE_TEST_CHILD_CALLER_CREATE, withAuth(payload)),
    /** Run plan_queue_livetest_child_<tool> as a caller made above; args are the tool's own (child_id, provider, task...). */
    planQueueLiveTestChildCall: (payload: { callerInstanceId: string; tool: 'start' | 'read' | 'message' | 'remove'; args?: Record<string, unknown> }): Promise<IpcResponse> =>
      ipc.invoke(ch.LIVE_TEST_CHILD_CALL, withAuth(payload)),
    /** End a caller made above, with the children it started. */
    planQueueLiveTestChildCallerRemove: (payload: { callerInstanceId: string }): Promise<IpcResponse> =>
      ipc.invoke(ch.LIVE_TEST_CHILD_CALLER_REMOVE, withAuth(payload)),
    /**
     * A stand-in live-test child whose owner is gone, to watch the next child `start` end it. `make` creates one and
     * records its identity, `restore` makes it again after the copy was stopped and started with the same data folder
     * (the restart itself ends it), `status` reads them, `clear` removes them and what they made.
     */
    planQueueLiveTestChildOrphan: (payload: { action: 'make' | 'restore' | 'status' | 'clear' }): Promise<IpcResponse> =>
      ipc.invoke(ch.LIVE_TEST_CHILD_ORPHAN, withAuth(payload)),
  };
}
