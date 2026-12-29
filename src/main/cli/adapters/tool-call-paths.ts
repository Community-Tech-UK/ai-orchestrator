/**
 * What a tool call names, read or changed, for deciding who may review the turn. One reading for every provider: the
 * chat's messages are searched with it, and `AcpCliAdapter` uses it to keep what its messages would otherwise lose.
 */
import { existsSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Longer than any path in real use. Looking one up takes time that grows with the square of its length. */
const MAX_NAMED_PATH = 1024;
/** What was written into a file. Its path stands beside it, and a body can hold thousands of things that look like one. */
const FILE_BODY_KEY = /^(diff|contents?|file_?text|(old|new)_?(str|string|text|source)|(code|replacement|target)_?content)$/i;
const CREDENTIAL_KEY = /token|secret|passw|authorization|credential|api_?key|cookie/i;
const PATH_KEY = /path|file|dir|folder|root|cwd/i;
const WORKING_FOLDER_KEY = /^(cwd|(current_?)?(work|working)?_?dir(ectory)?|(base|project)_?(dir|directory|path|root)|root)$/i;
const COMMAND_KEY = /^(command|cmd|command_?line|shell_?command|script|code|input|args)$/i;
const MAX_CARRIED_FOLDERS = 4;
const PATCH_HEADER = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm;
const SEPARATORS = /[\s'"`;|&<>(){}[\],=:*?]+/;

/**
 * Everything `value` could name: a short text whole, every word with a slash in it, and what stands between quotes,
 * which may hold spaces. Split rather than matched, so a very long text takes time in step with its length.
 */
export function pathsNamedIn(value: unknown, key = ''): string[] {
  if (Array.isArray(value)) return value.flatMap(item => pathsNamedIn(item, key));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([name, item]) => [...(name.includes('/') ? pathsNamedIn(name) : []), ...pathsNamedIn(item, name)]);
  }
  if (typeof value !== 'string' || FILE_BODY_KEY.test(key) || (CREDENTIAL_KEY.test(key) && !PATH_KEY.test(key))) return [];
  const patched = [...value.matchAll(PATCH_HEADER)].map(([, file]) => file);
  if (value.trimStart().startsWith('*** Begin Patch')) return patched;
  const text = value.replace(/\$HOME\b|\$\{HOME\}|(?<![\w/.])~(?=\/)/g, () => os.homedir());
  const whole = text.trim() && text.length <= MAX_NAMED_PATH && !text.includes('\n') && (PATH_KEY.test(key) || /[\\/]/.test(text)) ? [text] : [];
  if (!text.includes('/')) return [...patched, ...whole];
  // An escaped space belongs to its word: held as a private-use character while the text is split.
  const words = text.replace(/\\([ '"`;|&<>(){}[\],=:*?])/g, (_, mark: string) => String.fromCharCode(0xe000 + mark.charCodeAt(0)))
    .split(SEPARATORS).map(word => word.length > MAX_NAMED_PATH ? '' : word.replace(/[\ue000-\ue0ff]/g, held => String.fromCharCode(held.charCodeAt(0) - 0xe000)));
  const quoted = [/["\n=]+/, /['\n=]+/].flatMap(mark => text.split(mark)).filter(part => part.length <= MAX_NAMED_PATH);
  return [...patched, ...whole, ...[...words, ...quoted].filter(part => part.includes('/')).map(part => part.replace(/\\(.)/g, '$1').replace(/\\$/, ''))]
    // `//host/a`, left of a web address, is a network share on Windows, and looking it up would contact that host.
    .map(part => part.replace(/^\/{2,}/, '/'));
}

/** The commands a call runs, under whatever name its provider gives them. */
export function commandsIn(value: unknown, key = ''): string[] {
  if (Array.isArray(value)) return value.flatMap(item => commandsIn(item, key));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([name, item]) => commandsIn(item, name));
  return typeof value === 'string' && COMMAND_KEY.test(key) && !value.trimStart().startsWith('*** Begin Patch') ? [value] : [];
}

/**
 * macOS keeps `/home` for network home folders, so a path there in a command is a Linux server's. Looking one up asks
 * the network and takes about a quarter of a second each, with the whole app waiting.
 */
export function isOnAnotherMachine(named: string): boolean {
  return process.platform === 'darwin' && /^\/(home|net|Network\/Servers)(\/|$)/i.test(named);
}

/**
 * The folders a shell may be in after `commands`, given those it may have been in before. Whether a `cd` lasts to the
 * next command depends on the provider, so each one counts from `starts`, and from where the shell was if that leads
 * to a folder: without that check, `cd app` in every command would leave a trail of `app/app/app`.
 */
export function shellFoldersAfter(commands: readonly string[], before: readonly string[], starts: readonly string[]): string[] {
  let folders = [...new Set(before)];
  for (const [, rest] of commands.flatMap(command => [...command.matchAll(/(?:^|[\s;&|('"])(?:cd|pushd)[ \t]+([^\n;&|]+)/g)])) {
    // Its first word, quoted or escaped, whether or not it has a slash.
    const word = /^(?:"([^"]+)"|'([^']+)'|((?:\\.|[^\s\\'")])+))/.exec(rest.trimStart());
    const target = (word?.[1] ?? word?.[2] ?? word?.[3]?.replace(/\\(.)/g, '$1'))?.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, () => os.homedir());
    if (!target || target.startsWith('-') || target.length > MAX_NAMED_PATH) continue;
    const fromStart = starts.map(folder => path.resolve(folder, target));
    const carriedOn = folders.map(folder => path.resolve(folder, target))
      .filter(folder => !fromStart.includes(folder) && !isOnAnotherMachine(folder) && existsSync(folder));
    folders = [...new Set([...fromStart, ...carriedOn.slice(0, MAX_CARRIED_FOLDERS)])];
  }
  return folders;
}

/** The folders a call says to work from, which the relative paths beside them start at. */
export function workingFoldersNamedIn(value: unknown): string[] {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) => typeof item !== 'string' ? workingFoldersNamedIn(item)
    : WORKING_FOLDER_KEY.test(key) ? pathsNamedIn(item, key).slice(0, 1) : []);
}
