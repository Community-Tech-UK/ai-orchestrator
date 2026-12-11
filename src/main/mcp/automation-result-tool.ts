/**
 * The `automation_result` tool as a scheduled job's session sees it. Shared by the controller's own tool server and a
 * worker's (LT-1237), so a job reads the same name, wording and arguments wherever it runs.
 */
export const AUTOMATION_RESULT_TOOL = {
  name: 'automation_result',
  description: 'Report the outcome of this scheduled job. Use no_change when nothing needs action, done for completed work, or needs_attention when a human should look. Set notify explicitly. Available from the first turn; do not infer failure from ordinary text.',
  inputSchema: { type: 'object', properties: {
    outcome: { type: 'string', enum: ['no_change', 'done', 'needs_attention'] }, notify: { type: 'boolean' },
  }, required: ['outcome', 'notify'], additionalProperties: false } as Record<string, unknown>,
};
