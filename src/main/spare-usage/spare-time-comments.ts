/**
 * The words Harness writes on a Linear ticket when it works on it in spare time (spec 2.5).
 *
 * Every comment is a fixed sentence plus fields Harness itself produced: the account label, the run's own summary,
 * the commit, the branch, the deferred checks and the stop reason. Nothing here takes ticket text, so ticket text
 * cannot reach a comment. Each field is redacted with the repo's secret masker, stripped of any path outside the
 * project, collapsed and cut to a fixed length before it is placed in a sentence. The last line is always
 * `Harness ref: <short id>`, which the outbox searches for to find a comment it may already have posted.
 *
 * This file imports nothing from the Linear folder: it only makes text. `linear-write.ts` posts it.
 */
import { redactLogOutput } from '../security/secret-redaction';

export const COMMENT_LABEL_MAX_CHARS = 100;
export const COMMENT_COMMIT_MAX_CHARS = 64;
export const COMMENT_BRANCH_MAX_CHARS = 200;
export const COMMENT_SUMMARY_MAX_CHARS = 2_000;
export const COMMENT_CHECK_MAX_CHARS = 300;
export const COMMENT_MAX_CHECKS = 10;
export const COMMENT_REASON_MAX_CHARS = 500;
const REF_LENGTH = 8;
const REMOVED_PATH = '[path removed]';

/** `Harness ref:` and the short id of one outbox write. Use a random id, so two writes for a ticket never share one. */
export function harnessRefLine(ref: string): string {
  const short = ref.replace(/[^A-Za-z0-9]/g, '').slice(0, REF_LENGTH);
  if (!short) throw new Error('A comment needs a Harness ref to carry.');
  return `Harness ref: ${short}`;
}

export interface CommentBase {
  /** The outbox row's id; its first characters become the `Harness ref:` line. */
  ref: string;
  /** True when a person moved the ticket since Harness's last write, so Harness is commenting instead of moving it. */
  notMoved?: boolean;
}

export interface ProjectText {
  /** The project's folder: paths inside it are shown relative to it, every other absolute path is removed. */
  projectRoot: string;
}

/** The ticket was taken up. */
export function claimedComment(input: CommentBase & { accountLabel: string }): string {
  return finish(
    [`Harness has started on this using spare usage on ${field(input.accountLabel, COMMENT_LABEL_MAX_CHARS)}.`],
    input,
  );
}

/** The run landed: what changed, the commit, and each check that still needs a person or a restarted app. */
export function landedComment(
  input: CommentBase &
    ProjectText & { summary: string; commit: string; branch: string; deferredChecks: readonly string[] },
): string {
  const checks = input.deferredChecks.slice(0, COMMENT_MAX_CHECKS).map((check) => `- ${field(check, COMMENT_CHECK_MAX_CHARS, input.projectRoot)}`);
  const more = input.deferredChecks.length - checks.length;
  if (more > 0) checks.push(`- and ${more} more`);
  return finish(
    [
      'Harness finished this work and it has landed.',
      `What changed: ${field(input.summary, COMMENT_SUMMARY_MAX_CHARS, input.projectRoot, true)}`,
      `Commit: ${field(input.commit, COMMENT_COMMIT_MAX_CHARS)} on branch ${field(input.branch, COMMENT_BRANCH_MAX_CHARS, input.projectRoot)}.`,
      checks.length > 0 ? `Checks still to run by hand:\n${checks.join('\n')}` : 'Checks still to run by hand: none.',
    ],
    input,
  );
}

/** The run was stopped or set aside and the ticket is handed back, with the reason in Harness's own words. */
export function setAsideComment(input: CommentBase & ProjectText & { reason: string }): string {
  return finish(
    [
      `Harness stopped working on this and set the work aside. Reason: ${field(input.reason, COMMENT_REASON_MAX_CHARS, input.projectRoot)}`,
      'Move it to Ready for Harness to try again.',
    ],
    input,
  );
}

/** The ticket's text changed while the run was going. */
export function ticketChangedComment(input: CommentBase): string {
  return finish(
    [
      'This ticket changed while Harness was working on it, so the work stopped. Move it to Ready for Harness to approve the new text.',
    ],
    input,
  );
}

/** A person moved a running ticket out of the started status, which Harness treats as an instruction to stop. */
export function stoppedFromLinearComment(input: CommentBase): string {
  return finish(
    [
      'Someone moved this ticket while Harness was working on it, so Harness stopped and set the work aside, keeping the branch.',
      'Move it to Ready for Harness to try again.',
    ],
    input,
  );
}

function finish(paragraphs: string[], input: CommentBase): string {
  const parts = [...paragraphs];
  if (input.notMoved)
    parts.push('Harness did not move this ticket because someone else had moved it since Harness last changed it.');
  parts.push(harnessRefLine(input.ref));
  return parts.join('\n\n');
}

/** One Harness-produced field made safe to place in a comment: masked, paths dealt with, tidied, cut. */
function field(value: string, maxChars: number, projectRoot?: string, keepLines = false): string {
  let text = redactLogOutput(value);
  text = removePaths(text, projectRoot);
  text = keepLines
    ? text
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+/g, ' ')
        .replace(/ ?\n ?/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    : text.replace(/\s+/g, ' ').trim();
  return text.length > maxChars ? `${text.slice(0, maxChars - 1).trimEnd()}…` : text;
}

/** For Harness's own reason text kept on a claim: the same masking, path removal, tidying and cut a comment's fields get. */
export { field as safeCommentField };

const WINDOWS_PATH = /\b[A-Za-z]:[\\/][^\s"'<>|]*/g;
const HOME_PATH = /(?<![\w.:/~-])~[\\/][^\s"'<>|]*/g;
const POSIX_PATH = /(?<![\w.:/~-])\/(?:[\w.@+-]+\/)*[\w.@+-]+\/?/g;
/** `\\host\share\...` and `//host/share/...`. */
const UNC_PATH = /(?:(?<![\w.:~\\-])\\\\|(?<![\w.:/~-])\/\/)[^\s"'<>|\\/]+(?:[\\/][^\s"'<>|]*)?/g;
/** A relative path that climbs out of where it starts, such as `../x` or `src/../../x`. A bare `..` is not one. */
const PARENT_PATH = /(?<![\w.:/~-])(?:[\w.@+-]+[\\/])*\.\.[\\/][^\s"'<>|]*/g;

/** Paths inside the project become relative; every other absolute, network (UNC) or `../` path goes. No path outside the project is shown. */
function removePaths(text: string, projectRoot?: string): string {
  let result = text;
  const root = projectRoot?.replace(/[\\/]+$/, '');
  if (root) {
    const separators = root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\\/]/g, '[\\\\/]');
    result = result.replace(new RegExp(`${separators}(?:[\\\\/]|(?![\\w.-]))`, 'gi'), '');
  }
  return result.replace(UNC_PATH, REMOVED_PATH).replace(WINDOWS_PATH, REMOVED_PATH).replace(HOME_PATH, REMOVED_PATH)
    .replace(POSIX_PATH, REMOVED_PATH).replace(PARENT_PATH, REMOVED_PATH);
}
