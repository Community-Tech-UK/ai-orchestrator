/**
 * What a session started by an email may use. Anyone can send an email, so the session is held to reading files and its
 * own matches: in the arguments Claude starts with, and again by Harness for every tool call it receives.
 */
export const MAIL_TRIAGE_HARNESS_TOOLS: readonly string[] = ['mail_matches', 'mail_read_match', 'mail_acknowledge', 'automation_result'];
export const MAIL_TRIAGE_CLAUDE_TOOLS: readonly string[] = ['Read', 'Grep', 'Glob', 'ToolSearch'];
export const MAIL_TRIAGE_ALLOWED_TOOLS: readonly string[] = [
  ...MAIL_TRIAGE_CLAUDE_TOOLS,
  ...[...MAIL_TRIAGE_HARNESS_TOOLS, 'orchestrator_tool_search', 'orchestrator_tool_describe'].map((name) => `mcp__orchestrator__${name}`),
];

/**
 * Set only by the automation runner. Session continuity and History carry it, because a revived, reopened or forked
 * session gets new metadata and still holds what the email said.
 */
export function isMailTriageSession(metadata: Readonly<Record<string, unknown>> | undefined): boolean {
  return metadata?.['mailTriage'] === true;
}

/** Said when something would let a session that an email started do more than read. */
export const MAIL_SESSION_NO_LOOP = 'An email started this session, so it can only read. A goal or loop would let it change files. Start a new session for that work.';
export const MAIL_SESSION_NO_SIDE_CHAT = 'An email started this session, so it can only read. A sidechat can\'t be held to that. Ask here, or start a new session.';
export const MAIL_SESSION_NO_BUILD = 'An email started this session, so it can only read, and its plan can\'t be taken to a session that builds. Start a new session for that work.';
export const MAIL_SESSION_NO_AUTO_APPROVE = 'An email started this session, so it can only read. Auto-approve can\'t be turned on for it.';
export const MAIL_SESSION_PROVIDER_FIXED = 'An email started this session, and only Claude can be held to reading. Its provider can\'t be changed.';

/** The metadata entry that marks a session, to spread into a create config's metadata. */
export function mailTriageMark(marked: boolean): Record<string, true> {
  return marked ? { mailTriage: true } : {};
}
