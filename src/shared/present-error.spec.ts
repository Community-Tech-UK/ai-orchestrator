import { describe, expect, it } from 'vitest';
import { presentError } from './present-error';

describe('presentError', () => {
  it.each(['quota', 'auth', 'network', 'provider-crash', 'concurrency', 'tool-server', 'cancelled', 'permission-refused', 'model-unavailable', 'unknown'] as const)(
    'gives %s a safe headline and a next step', category => {
      const result = presentError(category, { provider: 'codex', account: 'Work' });
      expect(result.category).toBe(category);
      expect(result.headline.length).toBeGreaterThan(0);
      expect(result.whatToDo).toMatch(/^(What to do:|No action needed:)/);
    },
  );

  it('says a refused tool call ended the turn, without offering to resend the same request', () => {
    const result = presentError({ code: 'permission-refused', message: 'rejected permission' }, { provider: 'opencode' });
    expect(result.headline).toBe('This turn ended because a tool call was refused. Your message and the work above are kept.');
    expect(result.whatToDo).toBe('What to do: Tell the agent how to carry on another way.');
    expect(result.action).toBeUndefined();
  });

  it.each([
    ["The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.", 'GPT-6.3 Astra'],
    ["The 'opus[1m]' model is not supported when using Codex with a ChatGPT account.", 'opus[1m]'],
    ["The 'PRIVATE text with spaces' model is not supported when using Codex.", 'the model it is set to'],
    ['refused - [codex_error_info: modelNotFound]', 'the model it is set to'],
  ])('names the model an account cannot use: %s', (message, model) => {
    const result = presentError({ code: 'model-unavailable', message }, { provider: 'codex' });
    expect(result.headline).toBe(`This session's Codex account can't use ${model}.`);
    expect(result.whatToDo).toContain('Choose another model or account');
    expect(result.rawDetail).toBe(message);
  });

  it('keeps arbitrary provider text out of visible sentences', () => {
    const detail = 'unrecognised payload: PRIVATE_DIAGNOSTIC_TEXT';
    const result = presentError(new Error(detail));
    expect(result.rawDetail).toBe(detail);
    expect(result.headline + result.whatToDo).not.toContain('PRIVATE_DIAGNOSTIC_TEXT');
    expect(result.category).toBe('unknown');
  });

  it('uses the account and full reset date for a weekly limit more than twelve hours away', () => {
    const now = new Date(2026, 9, 20, 12).getTime();
    const resetAt = new Date(2026, 9, 22, 23).getTime();
    const result = presentError('quota', { provider: 'claude', account: 'Work', allowance: 'weekly', resetAt, now });
    expect(result.headline).toContain('Your Work Claude account has used its weekly allowance.');
    expect(result.headline).toContain('Thursday');
    expect(result.headline).toContain('22 October');
    expect(result.headline).toContain('23:00');
    expect(result.action).toBe('switch-account');
    expect(result.headline).not.toMatch(/rejected|seven_day/);
  });

  it('shows only the time for a nearby reset and never invents an unknown reset', () => {
    const now = new Date(2026, 9, 20, 12).getTime();
    expect(presentError('quota', { resetAt: now + 60_000, now }).headline).toContain('12:01');
    expect(presentError('quota').headline).not.toContain('resets');
  });

  it('identifies a tool server using only an explicitly supplied display name', () => {
    const result = presentError('tool-server', { provider: 'codex', toolServer: 'Search' });
    expect(result.headline).toBe("A tool server didn't start for this Codex session: Search.");
  });

  it('uses actual concurrency and wait duration, rather than a fixed one-minute claim', () => {
    const result = presentError('concurrency', { provider: 'opencode', maxSessions: 20, waitedMs: 60_000 });
    expect(result.headline).toBe('OpenCode is already running its maximum of 20 sessions; this one waited a minute.');
    expect(presentError('concurrency', { provider: 'codex', waitedMs: 5000 }).headline).toContain('5 seconds');
    expect(presentError('concurrency', { provider: 'codex', waitedMs: 1000 }).headline).toContain('1 second.');
    expect(result.action).toBe('retry');
  });

  it('distinguishes a planned retry from a manual retry', () => {
    const retryAt = new Date(2025, 11, 12, 14, 5).getTime();
    const hour = 3_600_000;
    const nearby = presentError('network', { retryAt, now: retryAt - 12 * hour });
    expect(nearby.whatToDo).toBe('No action needed: Harness will try again at 14:05.');
    expect(nearby).not.toHaveProperty('action');
    const later = presentError('network', { retryAt, now: retryAt - 30 * hour });
    expect(later.whatToDo).toBe('No action needed: Harness will try again on Friday 12 December at 14:05.');
    expect(later).not.toHaveProperty('action');
    expect(presentError('network').whatToDo).toContain('What to do:');
  });

  it('describes an unknown failure outside a session without promising to keep work', () => {
    expect(presentError(new Error('diagnostic'), { action: 'save the folder list' })).toEqual({
      category: 'unknown', headline: "Couldn't save the folder list.", whatToDo: 'What to do: Check Details, then try again.',
      rawDetail: 'diagnostic', action: 'retry',
    });
  });

  const lock = "fatal: Unable to create '/r/.git/index.lock': File exists.";
  const gitFailure = "Command failed: git worktree add /x y\nfatal: '/x' already exists";
  const refusal = 'Only a paused run can be resumed.';
  const phoneTimeout = 'The request timed out; its result is not confirmed. Check the session before trying again.';
  const read = { readText: true };

  it.each([
    ['queue-lock', lock, 'Another Git step was using this project at the same moment.', 'Wait a moment, then try again.', 'retry'],
    ['git', 'fatal: not a git repository', "Git couldn't finish that step.", 'Check that the folder is a Git project with no unfinished merge, then try again.', 'retry'],
    ['work-folder', 'Missing working directory', "The work folder isn't available.", 'Check that the folder still exists and that Harness can open it, then choose it again.', undefined],
    ['file-not-found', 'NO SUCH FILE OR DIRECTORY', "A file or folder Harness needed wasn't found.", "Check that it hasn't been moved or deleted, then try again.", 'retry'],
    ['timeout', 'Operation timed out', 'This took too long and was stopped.', 'Try again. If it keeps happening, check your connection.', 'retry'],
  ] as const)('recognises %s by name always and by text when requested', (category, message, headline, advice, action) => {
    const result = presentError(new Error(message), read);
    expect(result).toMatchObject({ category, headline, whatToDo: `What to do: ${advice}`, rawDetail: message });
    expect(result.action).toBe(action);
    expect(presentError({ code: category, message })).toEqual(result);
    expect(presentError({ code: category, message }, read)).toEqual(result);
    expect(presentError(message).category).toBe('unknown');
  });

  it('keeps known codes ahead of text and checks for missing files before timeouts', () => {
    expect(presentError({ code: 'ETIMEDOUT', message: 'Operation timed out' }, read).category).toBe('network');
    expect(presentError({ code: 'ENOENT' }, read).category).toBe('file-not-found');
    expect(presentError({ code: 'ENOENT', message: 'timeout' }, read).category).toBe('file-not-found');
    expect(presentError('Network TIMEOUT', read).category).toBe('timeout');
    expect(presentError('Missing work folder', read).category).toBe('work-folder');
    expect(presentError('Not a git repository', read).category).toBe('work-folder');
  });

  it.each([
    new Error('ACP session/prompt request timed out after 50ms (id=1). The agent never answered this request.'),
    'fatal: not a git repository',
    { code: 'ENOENT' },
    { code: 'PLAN_QUEUE_CONTROL_FAILED', message: refusal },
    { code: 'MOBILE_HOST_MESSAGE', message: 'The request timed out on the host.' },
  ])('keeps the chat failure line for %j without text matching', error => {
    expect(presentError(error)).toMatchObject({ category: 'unknown', headline: "AI couldn't finish this request." });
  });

  it.each([true, false])('respects an explicit explanation even for a timeout (readText %s)', readText => {
    expect(presentError({ code: 'explained', message: phoneTimeout }, { readText })).toEqual({
      category: 'explained', headline: phoneTimeout, whatToDo: '', rawDetail: phoneTimeout,
    });
    expect(presentError({ code: 'git' }, { readText }).category).toBe('git');
  });

  it.each([
    ['PLAN_QUEUE_CONTROL_FAILED', refusal],
    ['MOBILE_HOST_MESSAGE', 'Answer this one on the Plan Queue page.'],
    ['MOBILE_HOST_MESSAGE', 'The request timed out on the host.'],
  ])('keeps the sentence from %s without suggesting another send: %s', (code, message) => {
    expect(presentError({ code, message }, read)).toEqual({
      category: 'explained', headline: message, whatToDo: '', rawDetail: message,
    });
    expect(presentError({ code, message }).category).toBe('unknown');
  });

  it.each(['PLAN_QUEUE_CONTROL_FAILED', 'MOBILE_HOST_MESSAGE'])('checks for Git failures before trusting %s', code => {
    expect(presentError({ code, message: gitFailure }, read)).toMatchObject({
      category: 'git', headline: "Git couldn't finish that step.", rawDetail: gitFailure,
    });
    const message = `Command failed: git worktree add /x y\n${lock}`;
    expect(presentError({ code, message }, read)).toMatchObject({ category: 'queue-lock', rawDetail: message });
  });

  it('recognises closed error codes without echoing the code or error payload', () => {
    const result = presentError({ code: 'ECONNRESET', message: 'PRIVATE_DIAGNOSTIC_TEXT' });
    expect(result.category).toBe('network');
    expect(result.rawDetail).toBe('PRIVATE_DIAGNOSTIC_TEXT');
    expect(result.headline).not.toContain('ECONNRESET');
  });

  it('does not let an unknown provider id or a malformed reset become visible text', () => {
    const result = presentError('quota', { provider: 'PRIVATE_PROVIDER_ID', resetAt: Infinity });
    expect(result.headline).not.toContain('PRIVATE_PROVIDER_ID');
    expect(result.headline).not.toContain('Invalid Date');
  });
});
