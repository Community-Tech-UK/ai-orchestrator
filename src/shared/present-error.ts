import { accountFamilyName, providerName } from './display-names';
import { isGitLockText } from './git-lock-text';
import { unavailableModelName } from './unavailable-model';

const CATEGORIES = [
  'quota', 'auth', 'network', 'provider-crash', 'concurrency', 'tool-server', 'cancelled', 'permission-refused',
  'model-unavailable',
  'queue-lock', 'git', 'work-folder', 'file-not-found', 'timeout', 'explained', 'unknown',
] as const;

export type ErrorCategory = typeof CATEGORIES[number];

export interface ErrorPresentationContext {
  provider?: string;
  account?: string;
  resetAt?: number;
  now?: number;
  allowance?: 'weekly' | 'daily' | 'session';
  toolServer?: string;
  maxSessions?: number;
  waitedMs?: number;
  action?: string;
  retryAt?: number;
  /** Opt in to screen-specific diagnostics. Chat uses explicit categories and known codes only. */
  readText?: boolean;
}

export interface PresentedError {
  category: ErrorCategory;
  headline: string;
  whatToDo: string;
  action?: 'retry' | 'switch-account' | 'sign-in';
  rawDetail: string;
}

const PROVIDERS = new Set(['claude', 'codex', 'antigravity', 'copilot', 'cursor', 'grok', 'opencode', 'ollama']);

/** Only an explained error supplies its own user-facing sentence. */
export function presentError(codeOrError: unknown, context: ErrorPresentationContext = {}): PresentedError {
  const rawDetail = errorDetail(codeOrError);
  const category = errorCategory(codeOrError, context.readText ? rawDetail : undefined);
  const known = Boolean(context.provider && PROVIDERS.has(context.provider));
  // Concurrency names the tool's process; allowances and sign-in name the account family.
  const provider = known ? providerName(context.provider) : 'AI';
  const accountOwner = known ? accountFamilyName(context.provider) : provider;
  const account = displayLabel(context.account);
  let headline: string;
  let advice: string;
  let action: PresentedError['action'];
  switch (category) {
    case 'quota': {
      const owner = account ? `Your ${account} ${accountOwner} account` : `Your ${accountOwner} account`;
      const allowance = context.allowance === 'weekly' ? 'weekly allowance'
        : context.allowance === 'daily' ? 'daily allowance' : 'current allowance';
      headline = `${owner} has used its ${allowance}.${resetSentence(context)}`;
      advice = 'Wait for the allowance to reset, or switch account.';
      action = 'switch-account';
      break;
    }
    case 'auth':
      headline = `Signed out of ${account || accountOwner}.`;
      advice = 'Sign in to continue.';
      action = 'sign-in';
      break;
    case 'network':
      headline = `The connection to ${provider} was interrupted.`;
      advice = 'Check your connection, then try again.';
      action = 'retry';
      break;
    case 'provider-crash':
      headline = `${provider} stopped before this turn finished.`;
      advice = 'Continue from where it stopped. Your message and the work above are kept.';
      action = 'retry';
      break;
    case 'concurrency': {
      const maximum = finitePositive(context.maxSessions);
      const waited = finitePositive(context.waitedMs);
      const seconds = waited ? Math.ceil(waited / 1000) : undefined;
      const duration = waited === 60_000 ? 'a minute' : seconds ? `${seconds} second${seconds === 1 ? '' : 's'}` : undefined;
      headline = `${provider} is already running ${maximum ? `its maximum of ${maximum} sessions` : 'its maximum number of sessions'}${duration ? `; this one waited ${duration}` : ''}.`;
      advice = 'Wait for another session to finish, then try again.';
      action = 'retry';
      break;
    }
    case 'tool-server': {
      const server = displayLabel(context.toolServer);
      headline = `A tool server didn't start for this ${provider} session${server ? `: ${server}` : ''}.`;
      advice = 'Check the tool server in Settings, then try again.';
      action = 'retry';
      break;
    }
    case 'cancelled':
      headline = 'This turn was stopped. Your message and the work above are kept.';
      advice = 'Continue when you are ready.';
      action = 'retry';
      break;
    case 'permission-refused':
      // No retry action: resending the same request is refused again.
      headline = 'This turn ended because a tool call was refused. Your message and the work above are kept.';
      advice = 'Tell the agent how to carry on another way.';
      break;
    case 'model-unavailable':
      headline = `This session's ${accountOwner} account can't use ${unavailableModelName(rawDetail) ?? 'the model it is set to'}.`;
      advice = 'Choose another model or account in the message box, then try again. Your message and the work above are kept.';
      action = 'retry';
      break;
    case 'queue-lock':
      headline = 'Another Git step was using this project at the same moment.';
      advice = 'Wait a moment, then try again.';
      action = 'retry';
      break;
    case 'git':
      headline = "Git couldn't finish that step.";
      advice = 'Check that the folder is a Git project with no unfinished merge, then try again.';
      action = 'retry';
      break;
    case 'work-folder':
      headline = "The work folder isn't available.";
      advice = 'Check that the folder still exists and that Harness can open it, then choose it again.';
      break;
    case 'file-not-found':
      headline = "A file or folder Harness needed wasn't found.";
      advice = "Check that it hasn't been moved or deleted, then try again.";
      action = 'retry';
      break;
    case 'timeout':
      headline = 'This took too long and was stopped.';
      advice = 'Try again. If it keeps happening, check your connection.';
      action = 'retry';
      break;
    case 'explained':
      headline = rawDetail;
      advice = '';
      break;
    case 'unknown':
      headline = context.action ? `Couldn't ${context.action}.` : `${provider} couldn't finish this request.`;
      advice = context.action ? 'Check Details, then try again.' : 'Check Details, then try again. Your message and the work above are kept.';
      action = 'retry';
  }
  const retry = whenText(context.retryAt, context.now);
  return {
    category, headline,
    whatToDo: retry ? `No action needed: Harness will try again ${retry}.` : advice ? `What to do: ${advice}` : '',
    ...(retry || !action ? {} : { action }), rawDetail,
  };
}

/** Raw diagnostic text for a failure. Visible copy presents it under Details, never as the headline. */
export function rawErrorText(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

function errorDetail(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const message = (value as Record<string, unknown>)['message'];
    if (typeof message === 'string') return message;
  }
  return '';
}

const TEXT_RULES = [
  ['git', /^fatal:|Command failed: git\b/i],
  ['work-folder', /not a git repository|work folder|working directory/i],
  ['file-not-found', /no such file or directory/i],
  ['timeout', /timed out|timeout/i],
] as const;

function errorCategory(value: unknown, text: string | undefined): ErrorCategory {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
  const code = typeof value === 'string' ? value : record?.['code'];
  if (typeof code === 'string') {
    const named = CATEGORIES.find(category => category === code);
    if (named) return named;
    if (['ECONNRESET', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT', 'EPIPE'].includes(code)) return 'network';
    if (['AUTH_REQUIRED', 'UNAUTHORIZED'].includes(code)) return 'auth';
    if (['QUOTA_EXCEEDED', 'RATE_LIMITED'].includes(code)) return 'quota';
    if (['ABORT_ERR', 'ERR_CANCELED'].includes(code)) return 'cancelled';
  }
  if (text === undefined) return 'unknown';
  if (isGitLockText(text)) return 'queue-lock';
  for (const [category, pattern] of TEXT_RULES) {
    // The host may have acted on a phone request before it timed out. Don't suggest sending it twice.
    if (category === 'timeout' && code === 'MOBILE_HOST_MESSAGE') continue;
    if (category === 'file-not-found' && code === 'ENOENT') return category;
    if (pattern.test(text)) return category;
  }
  if (code === 'PLAN_QUEUE_CONTROL_FAILED' || code === 'MOBILE_HOST_MESSAGE') return 'explained';
  return 'unknown';
}

function displayLabel(value: string | undefined): string {
  return typeof value === 'string' ? value.replace(/\p{Cc}/gu, ' ').trim().slice(0, 80) : '';
}

function finitePositive(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
}

function resetSentence(context: ErrorPresentationContext): string {
  const when = whenText(context.resetAt, context.now);
  return when ? ` It resets ${when}.` : '';
}

function whenText(at: number | undefined, now: number | undefined): string {
  if (at === undefined || !finitePositive(at)) return '';
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return '';
  const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  const current = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  if (at - current <= 12 * 60 * 60_000) return `at ${time}`;
  const day = date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  return `on ${day} at ${time}`;
}
