/**
 * The tools for sorting out a project's Set aside list, for the agent Harness starts and any session James tells to take the
 * list over. Names, descriptions and input schemas only: the queue checks the caller and its scope.
 */
const JOB_IDS = { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 40 } as const;

export const SET_ASIDE_TOOL_SPECS = {
  plan_queue_set_aside_take_over: {
    description: 'Take over sorting a project\'s Set aside list, only when James asks for it in the message he typed that you are replying to. The list and Harness\'s follow-up messages move to this session, and the session that had them is told it has stopped. After that the other plan_queue_set_aside tools work here.',
    inputSchema: {
      type: 'object',
      properties: { workspace: { type: 'string', description: 'The project folder. Defaults to the folder this session works in.' } },
      additionalProperties: false,
    },
  },
  plan_queue_set_aside: {
    description: 'Only for the session sorting out the list: list the set-aside jobs you deal with, 40 at a time. Each job gives its itemId and runId and says what its branch still holds (holding: nothing, nothing-new, documents-only, new-code or unknown), whether it merges cleanly, whether its checks passed, whether its document was closed or landed later, and every repair it is linked to (repairs, each with nextAction). The last page lists the jobs still without an outcome under unhandled. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        offset: { type: 'integer', minimum: 0, description: 'Start of the page. Pass the previous result\'s nextOffset; defaults to 0.' },
        item_ids: { ...JOB_IDS, description: 'Read only these jobs. offset is then ignored.' },
      },
      additionalProperties: false,
    },
  },
  plan_queue_set_aside_clear: {
    description: 'Only for the session sorting out the list: remove every job you deal with in this folder that Harness proves holds nothing and has nothing left to do: no branch or one that adds nothing to the base branch, and a document that is closed, gone or has another attempt. Jobs holding any work or not yet built stay, and so does the last empty job waiting for an unfinished repair. Call again until more is false.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  plan_queue_set_aside_answer: {
    description: 'Record James\'s answer when a set-aside job waits for his approval or for something only he knows, and the message he typed that you are replying to answers it. Harness checks the words against that message, shows them on the job, gives them to its next worker and reviewer, and stops listing the job as waiting for him. For a sign-in or a payment, only his words that he has done it himself. Never anything he did not say. The reply names the job to resume.',
    inputSchema: {
      type: 'object',
      properties: {
        item_id: { type: 'string', description: 'The job that waits for him.' },
        answer: { type: 'string', maxLength: 2000, description: 'His own words, copied exactly from his message. Harness keeps the whole sentences.' },
        question: { type: 'string', maxLength: 8000, description: 'The question he answered, word for word as the job asks it.' },
      },
      required: ['item_id', 'answer', 'question'],
      additionalProperties: false,
    },
  },
  plan_queue_set_aside_report: {
    description: 'Only for the session sorting out the list: record why jobs are still set aside, one entry per reason. Read each job first; a reason lapses when the job changes. It never marks a check as passed. The reply lists what was refused and the jobs still without an outcome.',
    inputSchema: {
      type: 'object',
      properties: {
        reports: {
          type: 'array', minItems: 1, maxItems: 40,
          items: {
            type: 'object',
            properties: {
              item_ids: { ...JOB_IDS, description: 'The jobs this reason covers. Group jobs only when one answer or change covers them all.' },
              outcome: { type: 'string', enum: ['waiting-for-job', 'cannot-observe', 'needs-james', 'cause-fixed'] },
              explanation: { type: 'string', maxLength: 1500, description: 'Why, in one or two plain sentences James can read. No ids, hashes or passwords.' },
              evidence: { type: 'string', maxLength: 1500, description: 'What shows it: a check, file or log line.' },
              waits_for_item_id: { type: 'string', description: 'waiting-for-job: the job that has to finish first. It must be under way.' },
              changes_when: { type: 'string', maxLength: 1500, description: 'cannot-observe: exactly what has to change.' },
              need: { type: 'string', enum: ['approval', 'decision', 'sign-in', 'device', 'live-check'], description: 'needs-james: what only James can give.' },
              question: { type: 'string', maxLength: 1500, description: 'needs-james: one specific question or action.' },
              recommendation: { type: 'string', maxLength: 1500, description: 'needs-james: what you recommend.' },
              tried: { type: 'string', maxLength: 1500, description: 'needs-james: what you tried.' },
              unlocks: { type: 'string', maxLength: 1500, description: 'needs-james: what his answer lets Harness do.' },
              fix_commit: { type: 'string', description: 'cause-fixed: your commit on the base branch that fixed what made the job fail.' },
            },
            required: ['item_ids', 'outcome', 'explanation'],
            additionalProperties: false,
          },
        },
      },
      required: ['reports'],
      additionalProperties: false,
    },
  },
} as const;
