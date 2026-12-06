import * as path from 'node:path';
import type { BrowserExistingTabAttachment } from './browser-extension-tab-store';
import { tryParseWebUrl } from './browser-gateway-service-helpers';
import { deriveBrowserTargetInspectionState, isPageTextUnreadableReason } from './browser-target-inspection';

export function findExistingTabCandidate(
  tabs: BrowserExistingTabAttachment[],
  url: string | undefined,
  titleHint: string | undefined,
  options: { minUpdatedAt?: number } = {},
): BrowserExistingTabAttachment | null {
  const parsedUrl = url ? tryParseWebUrl(url) : null;
  // Within each match below, a copy of the page Chrome can read beats a newer
  // one it cannot, such as a tab Chrome has unloaded to save memory.
  // A protected tab never matches: it reports only its site, so any page of that
  // site would match it. A caller that wants that exact tab uses its target id.
  const candidates = tabs
    .filter((tab) => deriveBrowserTargetInspectionState(tab) !== 'secret_tainted')
    .filter((tab) => options.minUpdatedAt === undefined || tab.updatedAt >= options.minUpdatedAt)
    .sort((a, b) => unreadableRank(a) - unreadableRank(b) || b.updatedAt - a.updatedAt);

  if (parsedUrl && url) {
    const exactOrPrefix = candidates.find((tab) =>
      tab.url === url || isSameOriginUrlPrefix(tab.url, parsedUrl),
    );
    if (exactOrPrefix) {
      return exactOrPrefix;
    }
    const sameOrigin = candidates.find((tab) => tab.origin === parsedUrl.origin);
    if (sameOrigin) {
      return sameOrigin;
    }
  }

  if (titleHint) {
    return candidates.find((tab) =>
      (tab.title ?? '').toLowerCase().includes(titleHint),
    ) ?? null;
  }

  return null;
}

function unreadableRank(tab: BrowserExistingTabAttachment): number {
  return isPageTextUnreadableReason(tab.textUnavailableReason) ? 1 : 0;
}

function isSameOriginUrlPrefix(
  candidateUrl: string,
  parsedRequestedUrl: URL,
): boolean {
  const parsedCandidateUrl = tryParseWebUrl(candidateUrl);
  return parsedCandidateUrl?.origin === parsedRequestedUrl.origin
    && parsedCandidateUrl.href.startsWith(parsedRequestedUrl.href);
}

export function browserActionTargetLabel(request: { selector?: string; uid?: string }): string {
  return request.selector ?? `uid:${request.uid}`;
}

export function browserFillFieldTargetLabel(field: { selector?: string; uid?: string }): string {
  return field.selector ?? `uid:${field.uid}`;
}

export function browserActionTargetPayload(request: { selector?: string; uid?: string }): Record<string, unknown> {
  return {
    ...(request.selector ? { selector: request.selector } : {}),
    ...(request.uid ? { uid: request.uid } : {}),
  };
}

export function placeholderExistingTabProfileRoot(filePath: string): string {
  const root = path.parse(path.resolve(filePath)).root;
  return path.join(root, '.aio-browser-gateway-existing-tab-profile');
}
