/** What a transcript link points at, as the text worth putting on the clipboard. */
export interface LinkTarget {
  kind: 'file' | 'link';
  text: string;
}

/**
 * Marks a link the phone cannot open, such as a file on the computer. As a bare
 * href, `/Users/me/notes.md` would send the web view to a page inside the app,
 * and the sanitizers drop `file:///…` and `notes.md:12`. They keep a fragment,
 * and LinkHoldDirective stops a tap from following it.
 */
const UNOPENABLE_PREFIX = '#target:';
const OPENABLE = /^(?:https?|mailto|tel):/i;
/** Written without http://, where the number is a port and not a line. */
const LOCAL_SERVER = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}):\d+(?:[/?#]|$)/i;

export function isOpenableHref(href: string): boolean {
  return OPENABLE.test(href);
}

export function transcriptHref(href: string): string {
  return isOpenableHref(href) || href.startsWith('#') ? href : `${UNOPENABLE_PREFIX}${href}`;
}

const FILE_EXTENSIONS = [
  'md|markdown|txt|log|pdf|docx?|xlsx?|pptx?|csv|tsv|rtf',
  'tsx?|mts|cts|jsx?|mjs|cjs|jsonc?|jsonl|html?|s?css|vue|svelte|php|py|java|kts?|swift|go|rs|rb|sh|zsh|ps1|sql|lua',
  'ya?ml|toml|xml|plist|ini|conf|gradle',
  'png|jpe?g|gif|webp|svg|heic|ico|mp[34]|mov|wav|zip|gz|jar|dmg',
].join('|');
const FILE_NAME = new RegExp(
  `^(?:~?/|[a-z]:[\\\\/])?(?:[\\p{L}\\p{N}_.@+-]+[\\\\/])*[\\p{L}\\p{N}_.@+-]+\\.(?:${FILE_EXTENSIONS})(?::\\d+(?::\\d+|-\\d+)?)?$`, 'iu');

/** Two files joined by a slash, such as `a.md/b.md`, or a name shortened with dots. `next.js/` is a real kind of folder. */
const NOT_ONE_PATH = new RegExp(`\\.{3}|\\.(?!js[\\\\/])(?:${FILE_EXTENSIONS})[\\\\/]`, 'i');

/** Look like file names, but in a message they are products and code. */
const NOT_A_FILE = /^(?:(?:console|math|log|logger)\.log|(?:[\w.]+\/)?(?:node|next|nuxt|nest|vue|react|angular|express|electron|ember|backbone|alpine|three|chart|d3|p5|moment|vite|discord)\.js)$/i;

/** Whether the whole text is a file's name or path, such as `myfile.md` or `src/app.ts:12`. */
export function isFileName(text: string): boolean {
  return FILE_NAME.test(text) && !NOT_ONE_PATH.test(text) && !NOT_A_FILE.test(text);
}

/** Null for an empty link or a heading in the message, which have nothing to copy. */
export function linkTarget(href: string): LinkTarget | null {
  const raw = href.startsWith(UNOPENABLE_PREFIX) ? href.slice(UNOPENABLE_PREFIX.length) : href;
  if (!raw || raw.startsWith('#')) return null;
  // Another app's address, such as vscode:. Two letters or more, so `C:\notes.md` stays a file; no digit
  // after the colon, so `notes.md:12` does too.
  const isOtherApp = /^(?!file:)[a-z][a-z\d+.-]+:(?!\d)/i.test(raw);
  if (isOpenableHref(raw) || LOCAL_SERVER.test(raw) || isOtherApp) return { kind: 'link', text: raw };
  return { kind: 'file', text: filePath(raw) };
}

/** The path alone, without a file:// wrapper, URL escapes or a line number, so it can be pasted into Finder. */
function filePath(raw: string): string {
  const path = raw
    .replace(/^file:\/\/(?:localhost)?(?=\/)/i, '')
    .replace(/^\/(?=[a-z]:[\\/])/i, '')
    .replace(/#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/i, '')
    // On a bare word, such as `my-server:4200`, the number may be a port.
    .replace(/^(.*?):\d+(?::\d+|-\d+)?$/, (whole, name: string) => (isFileName(name) || /[\\/]/.test(name) ? name : whole));
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
