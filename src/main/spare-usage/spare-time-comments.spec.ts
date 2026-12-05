import { describe, expect, it } from 'vitest';
import {
  claimedComment,
  COMMENT_MAX_CHECKS,
  COMMENT_REASON_MAX_CHARS,
  COMMENT_SUMMARY_MAX_CHARS,
  harnessRefLine,
  landedComment,
  setAsideComment,
  stoppedFromLinearComment,
  ticketChangedComment,
} from './spare-time-comments';

const ROOT = '/work/example-project';
const REF = 'a1b2c3d4-0000-4000-8000-000000000000';
// Built at run time from obvious filler, so no secret-shaped literal sits in the repo.
const FAKE_ANTHROPIC_KEY = ['sk-ant', 'api03', 'A'.repeat(30)].join('-');
const FAKE_GITHUB_TOKEN = `ghp_${'x'.repeat(36)}`;

const landed = {
  ref: REF,
  projectRoot: ROOT,
  summary: 'Added the retry button to the settings page.',
  commit: 'abc1234def5678',
  branch: 'main',
  deferredChecks: ['Open the settings page in the rebuilt app and press Retry.'],
};

describe('the comment for each row of the spec table', () => {
  it('says the ticket was taken up, on the named account', () => {
    expect(claimedComment({ ref: REF, accountLabel: 'Claude (work)' })).toBe(
      'Harness has started on this using spare usage on Claude (work).\n\nHarness ref: a1b2c3d4',
    );
  });

  it('says what changed, the commit, the branch and each deferred check when a run lands', () => {
    expect(landedComment({ ...landed, deferredChecks: ['Check A.', 'Check B.'] })).toBe(
      [
        'Harness finished this work and it has landed.',
        'What changed: Added the retry button to the settings page.',
        'Commit: abc1234def5678 on branch main.',
        'Checks still to run by hand:\n- Check A.\n- Check B.',
        'Harness ref: a1b2c3d4',
      ].join('\n\n'),
    );
  });

  it('says there are no checks left when none was deferred', () => {
    expect(landedComment({ ...landed, deferredChecks: [] })).toContain('Checks still to run by hand: none.');
  });

  it('gives the reason and the way to try again when a run is set aside or stopped', () => {
    expect(setAsideComment({ ref: REF, projectRoot: ROOT, reason: 'The weekly usage on this account ran low.' })).toBe(
      [
        'Harness stopped working on this and set the work aside. Reason: The weekly usage on this account ran low.',
        'Move it to Ready for Harness to try again.',
        'Harness ref: a1b2c3d4',
      ].join('\n\n'),
    );
  });

  it('says the text changed, and how to approve the new text', () => {
    expect(ticketChangedComment({ ref: REF })).toBe(
      [
        'This ticket changed while Harness was working on it, so the work stopped. Move it to Ready for Harness to approve the new text.',
        'Harness ref: a1b2c3d4',
      ].join('\n\n'),
    );
  });

  it('says a person moved a running ticket and Harness stopped', () => {
    const body = stoppedFromLinearComment({ ref: REF });
    expect(body).toContain('Someone moved this ticket while Harness was working on it');
    expect(body).toContain('Move it to Ready for Harness to try again.');
    expect(body.endsWith('Harness ref: a1b2c3d4')).toBe(true);
  });

  it('says it did not move the ticket, before the ref line, when a person had moved it', () => {
    const body = claimedComment({ ref: REF, accountLabel: 'Codex', notMoved: true });
    expect(body).toContain('Harness did not move this ticket because someone else had moved it');
    expect(body.endsWith('Harness ref: a1b2c3d4')).toBe(true);
    expect(claimedComment({ ref: REF, accountLabel: 'Codex' })).not.toContain('did not move');
  });

  it('ends every comment with a visible Harness ref line made from the first characters of the ref', () => {
    expect(harnessRefLine(REF)).toBe('Harness ref: a1b2c3d4');
    expect(() => harnessRefLine('---')).toThrow('Harness ref');
    for (const body of [
      claimedComment({ ref: REF, accountLabel: 'x' }),
      landedComment(landed),
      setAsideComment({ ref: REF, projectRoot: ROOT, reason: 'x' }),
      ticketChangedComment({ ref: REF }),
      stoppedFromLinearComment({ ref: REF }),
    ])
      expect(body.split('\n').pop()).toBe('Harness ref: a1b2c3d4');
  });
});

describe('what a comment never holds', () => {
  it('masks a secret-shaped string in every field that takes text', () => {
    const dirty = `see ${FAKE_ANTHROPIC_KEY} and ${FAKE_GITHUB_TOKEN}`;
    const bodies = [
      claimedComment({ ref: REF, accountLabel: dirty }),
      landedComment({ ...landed, summary: dirty, commit: dirty, branch: dirty, deferredChecks: [dirty] }),
      setAsideComment({ ref: REF, projectRoot: ROOT, reason: dirty }),
    ];
    for (const body of bodies) {
      expect(body).not.toContain(FAKE_ANTHROPIC_KEY);
      expect(body).not.toContain(FAKE_GITHUB_TOKEN);
      expect(body).not.toContain('AAAAAAAAAAAAAAAAAAAA');
      expect(body).toContain('see ');
    }
  });

  it('masks a token placed in a query string or an authorization header', () => {
    const body = setAsideComment({ ref: REF, projectRoot: ROOT, reason: 'Failed at https://example.test/x?token=PLACEHOLDER_VALUE_123 after Authorization: Bearer PLACEHOLDER_VALUE_456' });
    expect(body).not.toContain('PLACEHOLDER_VALUE_123');
    expect(body).not.toContain('PLACEHOLDER_VALUE_456');
  });

  it('cuts a long summary, a long reason and a long list of checks', () => {
    const long = 'word '.repeat(2_000);
    const body = landedComment({ ...landed, summary: long, deferredChecks: Array.from({ length: COMMENT_MAX_CHECKS + 3 }, (_, i) => `Check ${i}`) });
    const summary = body.split('\n\n')[1];
    expect(summary.length).toBeLessThanOrEqual('What changed: '.length + COMMENT_SUMMARY_MAX_CHARS);
    expect(summary.endsWith('…')).toBe(true);
    expect(body).toContain(`- Check ${COMMENT_MAX_CHECKS - 1}`);
    expect(body).not.toContain(`- Check ${COMMENT_MAX_CHECKS}\n`);
    expect(body).toContain('- and 3 more');
    const reason = setAsideComment({ ref: REF, projectRoot: ROOT, reason: long }).split('\n\n')[0];
    expect(reason.length).toBeLessThanOrEqual('Harness stopped working on this and set the work aside. Reason: '.length + COMMENT_REASON_MAX_CHARS);
  });

  it('shows a path inside the project relative to it and removes every other absolute path', () => {
    const body = landedComment({
      ...landed,
      summary: `Edited ${ROOT}/src/app.ts and ${ROOT}\\src\\win.ts, read /Users/someone/.ssh/config, ~/notes/todo.md and C:\\Users\\someone\\secret.txt, see https://example.test/a/b.`,
    });
    expect(body).toContain('Edited src/app.ts and src\\win.ts,');
    expect(body).not.toContain('/Users/someone');
    expect(body).not.toContain('.ssh');
    expect(body).not.toContain('notes/todo');
    expect(body).not.toContain('C:\\');
    expect(body).toContain('[path removed]');
    expect(body).toContain('https://example.test/a/b');
  });

  it('removes network (UNC) paths and paths that climb out with ../, and keeps a bare .. and an ellipsis', () => {
    const body = landedComment({
      ...landed,
      summary: 'Read \\\\fileserver\\share\\keys\\id.txt, //nas/backup/db.sql, ../../etc/passwd, src/../../outside/x.txt and ..\\secret\\a.txt and done.. then wait... ok.',
    });
    expect(body).not.toContain('fileserver');
    expect(body).not.toContain('keys');
    expect(body).not.toContain('nas/backup');
    expect(body).not.toContain('passwd');
    expect(body).not.toContain('outside');
    expect(body).not.toContain('secret');
    expect(body.match(/\[path removed\]/g)).toHaveLength(5);
    expect(body).toContain(' and done.. then wait... ok.');
  });

  it('leaves ordinary text with slashes alone', () => {
    const body = landedComment({ ...landed, branch: 'queue/2026-12-04-x', summary: 'Handled and/or cases, 1/2 done.' });
    expect(body).toContain('branch queue/2026-12-04-x.');
    expect(body).toContain('Handled and/or cases, 1/2 done.');
  });
});
