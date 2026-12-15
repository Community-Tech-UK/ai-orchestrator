/**
 * Web links in session titles: what a leading link points at, and whether a
 * title is nothing but a site address. Used by `title-derivation.ts`.
 */

/** Code and document extensions: a dotted name ending in one is a file, not a site. */
const FILE_NAME_SUFFIXES = new Set<string>([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'cs', 'php',
  'json', 'yml', 'yaml', 'toml', 'xml', 'md', 'txt', 'html', 'css', 'scss', 'sh', 'sql',
]);

/**
 * A web address with at most one path segment ("Ebrd-it.atlassian.net/browse",
 * "https://github.com/") names a site, not a task: every link into it got that
 * name. Without a scheme or a path it is only a dotted name, which is far more
 * often a subject ("Node.js", "app.component.ts"), so it is left alone.
 */
export function isBareSiteAddress(title: string): boolean {
  const match = /^(https?:\/\/)?((?:[a-z0-9-]+\.)+([a-z]{2,}))(\/[^\s/]*)?\/?$/i.exec(title);
  if (!match || !(match[1] || match[4])) return false;
  return !FILE_NAME_SUFFIXES.has(match[3].toLowerCase());
}

/**
 * The ticket or change a link points at: a pull request, merge request or issue
 * with its repository ("api #42"), or a Jira key from a /browse/ or /issues/ link or a
 * board's selectedIssue ("MON-68616"). Without it every link into one tracker
 * named its session the same ("Ebrd-it.atlassian.net/browse").
 */
function linkSubject(path: string, query: string): string | null {
  const change = /\/([^/]+)(?:\/-)?\/(?:pull|pulls|issues|merge_requests)\/(\d+)\b/i.exec(path);
  if (change) return `${change[1]} #${change[2]}`;
  const ticketKey = /\/(?:browse|issues)\/([a-z][a-z0-9]+-\d+)\b/i.exec(path)
    ?? /[?&]selectedIssue=([a-z][a-z0-9]+-\d+)\b/i.exec(query);
  return ticketKey ? ticketKey[1].toUpperCase() : null;
}

/** Replace a leading bare URL with what it points at, or a readable host + first path segment. */
export function shortenLeadingUrl(text: string): string {
  const match = /^https?:\/\/(?:www\.)?([^/\s?#]+)(\/[^\s?#]*)?([?#]\S*)?/i.exec(text);
  if (!match) return text;
  const host = match[1];
  const path = match[2] ?? '';
  const firstSegment = path.split('/').filter(Boolean)[0];
  const label = linkSubject(path, match[3] ?? '') ?? (firstSegment ? `${host}/${firstSegment}` : host);
  return (label + text.slice(match[0].length)).trim();
}
