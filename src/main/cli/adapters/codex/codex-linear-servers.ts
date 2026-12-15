import { existsSync, readFileSync, realpathSync } from 'fs';
import { homedir } from 'os';
import { dirname, join, resolve } from 'path';
import { getStaticTOMLValue, parseTOML, type AST } from 'toml-eslint-parser';
import { cliServerReachesLinear } from '../../../../shared/utils/linear-reach';
import { removeCodexMcpServers } from './codex-mcp-config-merge';

/**
 * Codex's app connectors (its `codex_apps` server) carry Linear's tools from James's ChatGPT account: 91 of its 776
 * tools on 5 December 2026. Switching the single Linear app off does not remove them (Codex 0.174.0), so a Linear
 * ticket session runs with no app connectors (`scripts/probe-linear-tools.ts`).
 */
export const CODEX_APPS_OFF_OVERRIDE = 'features.apps=false';

/**
 * Each `<root>.<name>` entry's own text (`mcp_servers` or `plugins`), from every form TOML allows: `[<root>.<name>]` and
 * its sub-tables (such as `.env`), dotted keys, and inline tables. Both the source and the decoded values count, so an
 * escape such as `lin\u0065ar` hides nothing.
 */
function entryTexts(config: string, wanted: 'mcp_servers' | 'plugins'): Map<string, string[]> {
  const texts = new Map<string, string[]>();
  const add = (name: string | number | undefined, node: AST.TOMLTable | AST.TOMLKeyValue) => {
    if (typeof name !== 'string') return;
    const source = config.slice(node.range[0], node.range[1]);
    texts.set(name, [...(texts.get(name) ?? []), source, JSON.stringify(getStaticTOMLValue(node))]);
  };
  const keyOf = (node: AST.TOMLKeyValue) => node.key.keys.map((part) => part.type === 'TOMLBare' ? part.name : part.value);
  const addInline = (node: AST.TOMLKeyValue) => {
    if (node.value.type !== 'TOMLInlineTable') return;
    for (const child of node.value.body) add(keyOf(child)[0], child);
  };
  for (const entry of parseTOML(config, { tomlVersion: '1.1' }).body[0].body) {
    if (entry.type === 'TOMLTable') {
      const [root, name] = entry.resolvedKey;
      if (root !== wanted) continue;
      if (entry.resolvedKey.length > 1) add(name, entry);
      // `[mcp_servers]` with one key per server under it.
      else for (const node of entry.body) add(keyOf(node)[0], node);
      continue;
    }
    const [root, name] = keyOf(entry);
    if (root !== wanted) continue;
    if (name !== undefined) add(name, entry);
    else addInline(entry);
  }
  return texts;
}

function linearEntries(config: string, root: 'mcp_servers' | 'plugins'): string[] {
  return [...entryTexts(config, root)].filter(([name, texts]) => cliServerReachesLinear(name, texts.join('\n'))).map(([name]) => name);
}

/** The Linear servers in one Codex configuration, by name (`cliServerReachesLinear` over each entry's own text). */
export function linearCodexServers(config: string): string[] {
  return linearEntries(config, 'mcp_servers');
}

/**
 * Leaves every Linear server out of the configuration Harness writes for a Codex session working on a Linear ticket
 * (`linear-run-session.ts`). Harness's own connectors never reach such a session; Codex's app connectors are switched
 * off separately (`features.apps=false` in `adapter-factory.ts`), and a project's own configuration is checked before
 * the session starts (`assertNoProjectLinearServers`).
 */
export function dropLinearMcpServers(config: string): string {
  const linear = new Set(linearCodexServers(config));
  return linear.size === 0 ? config : removeCodexMcpServers(config, (name) => linear.has(name));
}

function assertNoLinearServersIn(folder: string): void {
  const file = join(folder, '.codex', 'config.toml');
  if (!existsSync(file)) return;
  let found: string[];
  try {
    const config = readFileSync(file, 'utf-8');
    // A plugin can bring its own servers. James's own Linear plugin gives a session no tools with app connectors off
    // (`scripts/probe-linear-tools.ts`), but one a project switches on is not proved, so a plugin named for Linear
    // there counts as a Linear server.
    found = [...linearCodexServers(config), ...linearEntries(config, 'plugins')];
  } catch {
    throw new Error(`This session works on a Linear ticket, and Harness could not read ${file} to check it for Linear tool servers. Fix or remove that file to run Linear tickets here.`);
  }
  if (found.length > 0) {
    throw new Error(`This session works on a Linear ticket, but ${file} adds a Linear tool server or plugin Harness can't take away (${found.join(', ')}). Remove it to run Linear tickets here.`);
  }
}

/** The folder's real path through any link, or the path as given for one that does not exist (Codex cannot start there either). */
function realFolder(folder: string): string {
  const given = resolve(folder);
  try {
    return realpathSync(given);
  } catch {
    return given;
  }
}

/**
 * Codex also reads `.codex/config.toml` in a trusted project's folders (Codex 0.174.0), and a server there cannot be
 * switched off from the command line without knowing its kind, so a Linear run session refuses to start when one in
 * its working folder or any folder above it names a Linear server, or cannot be read. Both the folder as given and its
 * real path (through any link) are walked, and every folder is checked whether or not it is trusted, since trust can
 * change between spawns.
 *
 * The home folder's `.codex` is James's own Codex configuration, which Harness copies into the session's own Codex home
 * without Linear servers (`codex-home-manager.ts`). Codex reads project folders only from the project's root (the
 * nearest folder with `.git`, its default `project_root_markers`) down, so the home folder is skipped unless it is the
 * working folder or has a `.git` of its own.
 */
export function assertNoProjectLinearServers(workingDirectory: string, homeFolder = homedir()): void {
  const home = realFolder(homeFolder);
  const checked = new Set<string>();
  for (const start of [resolve(workingDirectory), realFolder(workingDirectory)]) {
    for (let folder = start; !checked.has(folder); folder = dirname(folder)) {
      checked.add(folder);
      const ownCodexHome = folder !== start && realFolder(folder) === home && !existsSync(join(folder, '.git'));
      if (!ownCodexHome) assertNoLinearServersIn(folder);
      if (dirname(folder) === folder) break;
    }
  }
}
