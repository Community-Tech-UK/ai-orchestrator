import type { BrowserElementContext } from '@contracts/types/browser';
import { truncateToolOutput, type TruncationOptions } from '../util/tool-output-truncation';

const REDACTED = '[REDACTED]';

const SENSITIVE_KEY_PARTS = [
  'authorization',
  'cookie',
  'set-cookie',
  'token',
  'password',
  'secret',
  'key',
  'session',
];

const SENSITIVE_ATTRIBUTE_NAMES = new Set([
  'value',
  'data-value',
]);

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase();
  return (
    SENSITIVE_ATTRIBUTE_NAMES.has(normalized) ||
    SENSITIVE_KEY_PARTS.some((part) => normalized.includes(part))
  );
}

export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const redacted: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    redacted[key] = isSensitiveKey(key) ? REDACTED : value;
  }
  return redacted;
}

export function redactBrowserText(value: string): string {
  let redacted = redactLoopbackCallbacks(value);
  // One `\s*` after the colon, folded into the optional scheme group. The old
  // `\s*(?:scheme)?\s*token` split a single whitespace run across two adjacent
  // `\s*`, so a header followed by N spaces and no token retried the second
  // `\s*` from every split point: quadratic. Whitespace cannot start a token, so
  // the match set and match ends are unchanged.
  redacted = redacted.replace(
    /\b(authorization|proxy-authorization)\s*:\s*(?:(?:Bearer|Basic|Digest)\s*)?[A-Za-z0-9._~+/=-]+/gi,
    (_match, key: string) => `${key}: ${REDACTED}`,
  );
  redacted = redacted.replace(
    /\b(cookie|set-cookie)\s*:\s*[^\r\n]+/gi,
    (_match, key: string) => `${key}: ${REDACTED}`,
  );
  // The lookahead (atomic in JS) finds the keyword once per quoted segment.
  // Putting the keyword inside the capture, between two `[^"]*`, retried the
  // trailing `[^"]*"` from every keyword position: quadratic on an unterminated
  // quote followed by repeated keywords.
  redacted = redacted.replace(
    /"(?=[^"]*(?:authorization|cookie|set-cookie|token|password|secret|key|session))([^"]*)"\s*:\s*"[^"]*"/gi,
    (_match, key: string) => `"${key}": "${REDACTED}"`,
  );
  // The two patterns below start only at the beginning of a [A-Za-z0-9_-] run.
  // A `\b` start retried the whole run tail from every `-` inside it (cubic on
  // `key-key-key-...`), and any later start in a run fails whenever the first
  // one does: the run's end and the keyword test are the same.
  redacted = redacted.replace(
    /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*(?:authorization|cookie|set-cookie|token|password|secret|key|session))([A-Za-z0-9_-]+)\s*=\s*([^\s&]+)/gi,
    (_match, key: string) => `${key}=${REDACTED}`,
  );
  redacted = redacted.replace(
    /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*(?:authorization|cookie|set-cookie|token|password|secret|key|session))([A-Za-z0-9_-]+)\s*:\s*([^\s]+)/gi,
    (_match, key: string) => `${key}: ${REDACTED}`,
  );
  return redacted;
}

/**
 * A connector sign-in sends the browser back to Harness's callback on this Mac, `http://127.0.0.1:<port>/callback?code=…`.
 * On a browser computer that address fails to load, and Harness reads the code from the tab's address
 * (connector-browser-sign-in.ts). Its query never goes back to a session: this hides it in everything the gateway
 * returns, including text already serialised as JSON, and from every audit row, because redactBrowserText applies it.
 */
export function redactLoopbackCallbacks(text: string): string {
  return text.replace(
    /(https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}\/callback)[?#][^\s"'<>\\]*/gi,
    `$1?${REDACTED}`,
  );
}

export function redactBrowserUrl(value: string): string {
  try {
    const parsed = new URL(value);
    if (parsed.username) {
      parsed.username = REDACTED;
    }
    if (parsed.password) {
      parsed.password = REDACTED;
    }
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (isSensitiveKey(key)) {
        parsed.searchParams.set(key, REDACTED);
      }
    }
    if (parsed.hash) {
      parsed.hash = REDACTED;
    }
    return parsed.toString();
  } catch {
    return redactBrowserText(value);
  }
}

export function redactElementContext(
  context: BrowserElementContext,
): BrowserElementContext {
  const redacted: BrowserElementContext = {};
  for (const [key, value] of Object.entries(context)) {
    if (value === undefined) {
      continue;
    }
    if (key === 'attributes' && isStringRecord(value)) {
      redacted.attributes = {};
      for (const [attribute, attributeValue] of Object.entries(value)) {
        redacted.attributes[attribute] = isSensitiveKey(attribute)
          ? REDACTED
          : redactBrowserText(attributeValue).slice(0, 1_000);
      }
      continue;
    }
    if (typeof value === 'string') {
      (redacted as Record<string, string>)[key] =
        key === 'formAction' ? redactBrowserUrl(value) : redactBrowserText(value);
    }
  }
  return redacted;
}

export function redactBrowserNetworkRequests(entries: unknown[]): unknown[] {
  return entries.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return entry;
    }
    const record = entry as Record<string, unknown>;
    return {
      ...record,
      ...(typeof record['url'] === 'string'
        ? { url: redactBrowserUrl(record['url']) }
        : {}),
      ...(isStringRecord(record['headers'])
        ? { headers: redactHeaders(record['headers']) }
        : {}),
    };
  });
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return Boolean(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.values(value).every((item) => typeof item === 'string'),
  );
}

/**
 * Fable WS11.1 — redact then BOUND page text through the shared tool-output
 * spillover util (12,000-byte / 400-line preview; full redacted text spilled to a
 * file the agent can Read with offset/limit). Replaces the old silent
 * `.slice(0, 12_000)` that dropped the rest of large pages irrecoverably.
 * Redaction runs FIRST so the spilled file never contains raw secrets.
 */
export function boundBrowserText(value: string, options?: Partial<TruncationOptions>): string {
  return truncateToolOutput(redactBrowserText(value), {
    maxBytes: 12_000,
    maxLines: 400,
    ...options,
  }).content;
}
