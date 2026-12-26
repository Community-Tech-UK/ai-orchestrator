import { IpcRenderer, IpcRendererEvent } from 'electron';
import { IPC_CHANNELS } from '../generated/channels';
import type { IpcResponse } from './types';
import type {
  PlanQueueAnswerPayload,
  PlanQueueControlPayload,
  PlanQueueKind,
  PlanQueueLinearConfirmPayload,
  PlanQueueLinearIdentifyPayload,
  PlanQueueLinearLinksSavePayload,
  PlanQueueLinearPreviewLoadPayload,
  PlanQueueLinearPreviewTextPayload,
  PlanQueueLinearStartPayload,
  PlanQueueLinearTeamMembersPayload,
  PlanQueueLinearTeamsSavePayload,
  PlanQueuePreviewPayload,
  PlanQueueRouteChoice,
  PlanQueueSetAsideCheckAgainPayload,
  PlanQueueSetAsideFolderPayload,
  PlanQueueStartSetAsideAgentPayload,
  PlanQueueTicketAskAnswerPayload,
  PlanQueueTicketAskReadPayload,
} from '@contracts/schemas/plan-queue';

export function createPlanQueueDomain(ipcRenderer: IpcRenderer, ch: typeof IPC_CHANNELS) {
  return {
    planQueuePreview: (payload: PlanQueuePreviewPayload): Promise<IpcResponse> => ipcRenderer.invoke(ch.PLAN_QUEUE_PREVIEW, payload),
    planQueueList: (payload?: { limit?: number }): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_LIST, payload ?? {}),

    planQueueGet: (payload: { runId: string }): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_GET, payload),

    planQueueAlerts: (): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_ALERTS, {}),

    planQueueDiffstat: (payload: { itemId: string }): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_DIFFSTAT, payload),

    planQueueStart: (payload: {
      parentInstanceId: string;
      kind: PlanQueueKind;
      workspaceCwd: string;
      glob?: string;
      config?: { keepOnThisMac?: boolean };
    }): Promise<IpcResponse> => ipcRenderer.invoke(ch.PLAN_QUEUE_START, payload),

    planQueueStartSetAsideAgent: (payload: PlanQueueStartSetAsideAgentPayload): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_START_SET_ASIDE_AGENT, payload),

    planQueueSetAsideList: (): Promise<IpcResponse> => ipcRenderer.invoke(ch.PLAN_QUEUE_SET_ASIDE_LIST, {}),

    planQueueSetAsideStop: (payload: PlanQueueSetAsideFolderPayload): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_SET_ASIDE_STOP, payload),

    planQueueSetAsideCheckAgain: (payload: PlanQueueSetAsideCheckAgainPayload): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_SET_ASIDE_CHECK_AGAIN, payload),

    onPlanQueueSetAsideChanged: (callback: (project: unknown) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.PLAN_QUEUE_SET_ASIDE_CHANGED, listener);
      return () => ipcRenderer.removeListener(ch.PLAN_QUEUE_SET_ASIDE_CHANGED, listener);
    },

    /** Live-test copies only; every other app refuses. See plan-queue-livetest-fixture.ts. */
    planQueueLiveTestFixtureStart: (payload: {
      parentInstanceId: string;
      routing: { workers: PlanQueueRouteChoice[]; verifiers: PlanQueueRouteChoice[]; stepUp?: PlanQueueRouteChoice };
      workload?: 'small' | 'long' | 'failing-test';
      kind?: 'plans' | 'livetests';
      routeCutOnce?: boolean;
      /** Replaces the run's checker with a stand-in that reports this verdict (`plan_queue_report_verdict` arguments, without `item_id`). */
      scriptedChecker?: { verdict: 'PASS' | 'FAIL' } & Record<string, unknown>;
      /** The run's verification-round limit, 1 to 10; the run kind's default when left out. */
      maxRounds?: number;
    }): Promise<IpcResponse> => ipcRenderer.invoke(ch.PLAN_QUEUE_LIVETEST_FIXTURE_START, payload),

    planQueueLiveTestFixtureRemove: (payload: { fixtureId: string }): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_LIVETEST_FIXTURE_REMOVE, payload),

    planQueueLiveTestFixtureList: (): Promise<IpcResponse> => ipcRenderer.invoke(ch.PLAN_QUEUE_LIVETEST_FIXTURE_LIST, {}),

    planQueueAnswer: (payload: PlanQueueAnswerPayload): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_ANSWER, payload),

    planQueueControl: (payload: PlanQueueControlPayload): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_CONTROL, payload),

    planQueueLinearList: (): Promise<IpcResponse> => ipcRenderer.invoke(ch.PLAN_QUEUE_LINEAR_LIST, {}),

    planQueueLinearIdentify: (payload: PlanQueueLinearIdentifyPayload): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_LINEAR_IDENTIFY, payload),

    planQueueLinearConfirm: (payload: PlanQueueLinearConfirmPayload): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_LINEAR_CONFIRM, payload),

    planQueueLinearForget: (): Promise<IpcResponse> => ipcRenderer.invoke(ch.PLAN_QUEUE_LINEAR_FORGET, {}),

    planQueueLinearCheck: (): Promise<IpcResponse> => ipcRenderer.invoke(ch.PLAN_QUEUE_LINEAR_CHECK, {}),

    planQueueLinearProjects: (): Promise<IpcResponse> => ipcRenderer.invoke(ch.PLAN_QUEUE_LINEAR_PROJECTS, {}),

    planQueueLinearLinks: (): Promise<IpcResponse> => ipcRenderer.invoke(ch.PLAN_QUEUE_LINEAR_LINKS, {}),

    planQueueLinearLinksSave: (payload: PlanQueueLinearLinksSavePayload): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_LINEAR_LINKS_SAVE, payload),

    planQueueLinearTeamChoices: (): Promise<IpcResponse> => ipcRenderer.invoke(ch.PLAN_QUEUE_LINEAR_TEAM_CHOICES, {}),

    planQueueLinearTeamMembers: (payload: PlanQueueLinearTeamMembersPayload): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_LINEAR_TEAM_MEMBERS, payload),

    planQueueLinearTeamsCheck: (): Promise<IpcResponse> => ipcRenderer.invoke(ch.PLAN_QUEUE_LINEAR_TEAMS_CHECK, {}),

    planQueueLinearPreviewLoad: (payload: PlanQueueLinearPreviewLoadPayload): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_LINEAR_PREVIEW_LOAD, payload),

    planQueueLinearPreviewText: (payload: PlanQueueLinearPreviewTextPayload): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_LINEAR_PREVIEW_TEXT, payload),

    planQueueLinearStart: (payload: PlanQueueLinearStartPayload): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_LINEAR_START, payload),

    planQueueTicketAskRead: (payload: PlanQueueTicketAskReadPayload): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_TICKET_ASK_READ, payload),

    planQueueTicketAskAnswer: (payload: PlanQueueTicketAskAnswerPayload): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_TICKET_ASK_ANSWER, payload),

    planQueueLinearTeamsSave: (payload: PlanQueueLinearTeamsSavePayload): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_QUEUE_LINEAR_TEAMS_SAVE, payload),

    onPlanQueueStateChanged: (callback: (event: unknown) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.PLAN_QUEUE_STATE_CHANGED, listener);
      return () => ipcRenderer.removeListener(ch.PLAN_QUEUE_STATE_CHANGED, listener);
    },
  };
}
