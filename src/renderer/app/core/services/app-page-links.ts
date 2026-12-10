import type { Lexer, RendererExtension, Token, TokenizerExtension, Tokens } from 'marked';
import { CONTROL_SURFACES } from '../../shared/control-surface/control-surface.registry';
import { NAV_ITEMS, type SettingsTab } from '../../features/settings/settings-navigation';

/**
 * Turns the names agents use for Harness screens into links that open them:
 * "the Plan Queue page", "the Automations page", "Settings → Accounts".
 *
 * Many screen names are ordinary words other products use too ("the Vercel
 * Logs page", "System Settings > Keyboard", "In Xcode, open Settings →
 * Accounts"), so only two written forms are linked: "the <screen> page" with
 * nothing between "the" and the screen name, and "Settings → <section>" with
 * only a plain lead-in such as "in" or "open" before "Settings" (not "your
 * site's Settings") and not part of a longer path or name ("Settings → Display
 * & Brightness"). Both need a sentence that names no other product. When in
 * doubt it leaves plain text: a missed link is harmless, a link to the wrong
 * screen is not.
 *
 * Only the text before the name in the same sentence and run of formatting is
 * checked, so a product named in bold or a link ("In **Xcode**, open Settings →
 * Accounts"), outside a bold path ("In Xcode, open **Settings → Accounts**"),
 * after the name ("the Plugins page in WP admin"), or in an earlier sentence,
 * line, list item or table cell is not seen, and neither is a product written
 * without a capital letter ("In wp-admin, go to Settings → General").
 */

/** Names agents are told to use that differ from the on-screen label. */
const PAGE_ALIASES: Readonly<Record<string, string>> = {
  Accounts: '/settings#provider-accounts',
  Computers: '/remote-nodes',
  Costs: '/cost',
};

const SETTINGS_SECTION_ALIASES: Readonly<Record<string, SettingsTab>> = {
  Accounts: 'provider-accounts',
  'Remote Nodes': 'remote-nodes',
};

function buildPageRoutes(): Map<string, string> {
  const routes = new Map<string, string>();
  for (const surface of CONTROL_SURFACES) {
    if (surface.showInControlNav) routes.set(surface.label, surface.path);
  }
  for (const [name, route] of Object.entries(PAGE_ALIASES)) routes.set(name, route);
  return routes;
}

function buildSettingsSectionRoutes(): Map<string, string> {
  const routes = new Map<string, string>();
  for (const item of NAV_ITEMS) routes.set(item.label, `/settings#${item.id}`);
  for (const [name, tab] of Object.entries(SETTINGS_SECTION_ALIASES)) routes.set(name, `/settings#${tab}`);
  return routes;
}

const PAGE_ROUTES = buildPageRoutes();
const SETTINGS_SECTION_ROUTES = buildSettingsSectionRoutes();
const KNOWN_ROUTES = new Set<string>([...PAGE_ROUTES.values(), ...SETTINGS_SECTION_ROUTES.values()]);

function alternation(names: Iterable<string>): string {
  return [...names]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
}

// Groups: 1 = Settings section, 2 = "the " before a page, 3 = page name.
const ARROW = '(?:→|->|>|›)';
const LINK_SOURCE = `Settings ?${ARROW} ?(${alternation(SETTINGS_SECTION_ROUTES.keys())})(?!\\w| ?${ARROW}| (?:&|[A-Z]))`
  + `|([Tt]he )(${alternation(PAGE_ROUTES.keys())}) page(?!\\w)`;
const LINK_AT_START = new RegExp(`^(?:${LINK_SOURCE})`);
const ENDS_WITH_ARROW = new RegExp(`${ARROW}\\s*$`);
const LINK_ANYWHERE = new RegExp(`(?<!\\w)(?:${LINK_SOURCE})`, 'g');

/** Capitalised words that do not name another product. */
const NEUTRAL_WORDS = new Set<string>(['Harness', 'I']);
/** Ordinary sentence openers ("Open Settings → Accounts", "Sign in again in Settings → Accounts"). */
const SENTENCE_OPENERS = new Set<string>([
  'A', 'After', 'Also', 'And', 'Before', 'Change', 'Check', 'Choose', 'Click', 'Find', 'First', 'From', 'Go', 'If',
  'In', 'It', 'Look', 'Next', 'Now', 'On', 'Once', 'Open', 'Or', 'Pick', 'Please', 'See', 'Select', 'Set', 'Sign',
  'Switch', 'The', 'Then', 'This', 'To', 'Try', 'Turn', 'Under', 'Use', 'Via', 'Visit', 'When', 'You', 'Your',
]);

/** Words that may sit right before "Settings" ("in Settings → Accounts", "go to Settings → Accounts"). */
const SETTINGS_LEAD_INS = new Set<string>(['in', 'open', 'to', 'under', 'from', 'via', 'see', 'check', 'then', 'and', 'or', 'on', 'at']);

/** True when "Settings" stands alone as Harness's screen name, not "your site's Settings" or "the app's Settings". */
function leadsIntoHarnessSettings(previous: string): boolean {
  const lastWord = /([A-Za-z'’]+)\s*$/.exec(previous)?.[1];
  return lastWord === undefined || SETTINGS_LEAD_INS.has(lastWord.toLowerCase());
}

/**
 * True when the sentence before the name mentions something other than
 * Harness: a word with a capital letter after the first ("In Xcode, open",
 * "On the iPhone, go to"), a path that continues into the name ("WordPress
 * dashboard → Settings"), or a first word that is not an ordinary opener
 * ("System Settings", "iPhone: Settings", "WordPress lists them on").
 */
function namesAnotherProduct(previous: string): boolean {
  if (/\w$/.test(previous) || ENDS_WITH_ARROW.test(previous)) return true;
  const sentence = previous.split(/[.!?;](?=\s|$)|\n/).at(-1) ?? '';
  const words = sentence.match(/[A-Za-z][\w'’-]*/g) ?? [];
  return words.some((word, index) => /[A-Z]/.test(word) && !NEUTRAL_WORDS.has(word)
    && (index > 0 || !SENTENCE_OPENERS.has(word)));
}

interface AppPageLinkToken extends Tokens.Generic {
  type: 'appPageLink';
  lead: string;
  text: string;
  route: string;
}

/** True only for routes this module produces, so authored HTML cannot steer navigation. */
export function isAppPageRoute(route: string): boolean {
  return KNOWN_ROUTES.has(route);
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
}

interface InlineScan {
  length: number;
  positions: number[];
  next: number;
}

// One scan per inline context, so `start` never re-searches the rest of a long
// paragraph (the same approach as codex-followup-markdown.ts).
const inlineScans = new WeakMap<Token[], InlineScan>();
const activeScans = new WeakMap<Lexer, InlineScan>();

export const appPageLinkExtension: TokenizerExtension & RendererExtension = {
  name: 'appPageLink',
  level: 'inline',
  start(source) {
    // Marked excludes the current first character from this remaining suffix.
    const scan = activeScans.get(this.lexer);
    if (!scan) return;
    const offset = scan.length - source.length;
    while (scan.next < scan.positions.length && scan.positions[scan.next] < offset) scan.next++;
    return scan.positions[scan.next] === undefined ? undefined : scan.positions[scan.next] - offset;
  },
  tokenizer(source, tokens): AppPageLinkToken | undefined {
    let scan = inlineScans.get(tokens);
    if (!scan) {
      scan = { length: source.length, positions: Array.from(source.matchAll(LINK_ANYWHERE), (match) => match.index), next: 0 };
      inlineScans.set(tokens, scan);
    }
    activeScans.set(this.lexer, scan);
    if (this.lexer.state.inLink) return undefined;
    const match = LINK_AT_START.exec(source);
    if (!match) return undefined;
    if (match[1] !== undefined) {
      const previous = tokens.at(-1)?.raw ?? '';
      if (!leadsIntoHarnessSettings(previous) || namesAnotherProduct(previous)) return undefined;
      const route = SETTINGS_SECTION_ROUTES.get(match[1]);
      return route ? { type: 'appPageLink', raw: match[0], lead: '', text: match[0], route } : undefined;
    }
    const route = PAGE_ROUTES.get(match[3]);
    if (!route) return undefined;
    if (namesAnotherProduct(tokens.at(-1)?.raw ?? '')) return undefined;
    return { type: 'appPageLink', raw: match[0], lead: match[2], text: match[0].slice(match[2].length), route };
  },
  renderer(token) {
    const { lead, text, route } = token as AppPageLinkToken;
    const escapedRoute = escapeHtml(route);
    return `${escapeHtml(lead)}<a href="${escapedRoute}" class="app-page-link" data-app-route="${escapedRoute}">${escapeHtml(text)}</a>`;
  },
};
