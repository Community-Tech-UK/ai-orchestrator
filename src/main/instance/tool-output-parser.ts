/**
 * ToolOutputParser – Extracts file paths that a tool_use message will write to.
 *
 * Only `tool_use` messages are processed; all other message types are ignored.
 * Read-only tools are skipped so that we only track mutations.
 * Returned paths are absolute and either inside workingDirectory or user-facing
 * artifacts outside it. Outside code files are ignored unless the caller asks for
 * those an edit tool names.
 */

import * as path from 'path';
import type { OutputMessage } from '../../shared/types/instance.types';
import { isArtifactPath } from '../../shared/utils/artifact-extensions';

// ---------------------------------------------------------------------------
// Read-only tool names (skip – they never mutate files)
// ---------------------------------------------------------------------------

export const EDIT_TOOL_NAMES = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'edit_file', 'write_file', 'editFile', 'createFile']);
export const READ_ONLY_TOOLS = new Set([
  // Claude
  'Read',
  'Glob',
  'Grep',
  'WebSearch',
  'WebFetch',
  'Agent',
  'TodoWrite',
  'LS',
  // Codex / Gemini / generic
  'ListFiles',
  'SearchFiles',
  'read_file',
  'list_dir',
  'grep',
  'list_directory',
  'search_files',
  // Copilot
  'readFile',
  'listFiles',
  'searchFiles',
]);

const WINDOWS_ABSOLUTE_PATH_RE = /^[A-Za-z]:[\\/]|^\\\\/;

function pathApiFor(workingDirectory: string, filePath?: string): path.PlatformPath {
  if (WINDOWS_ABSOLUTE_PATH_RE.test(workingDirectory) || (filePath && WINDOWS_ABSOLUTE_PATH_RE.test(filePath))) {
    return path.win32;
  }
  if (workingDirectory.startsWith('/') || filePath?.startsWith('/')) {
    return path.posix;
  }
  return path;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Resolves `p` relative to `workingDirectory` when it is relative, then
 * returns the absolute path only if it lives inside `workingDirectory` or is a
 * user-facing artifact. Outside code files stay ignored unless `outsideCode`.
 * Returns `null` otherwise.
 */
function resolveWithinDir(p: unknown, workingDirectory: string, outsideCode = false): string | null {
  if (typeof p !== 'string' || p.trim() === '') return null;

  const pathApi = pathApiFor(workingDirectory, p);
  const abs = pathApi.isAbsolute(p) ? p : pathApi.resolve(workingDirectory, p);
  const normalised = pathApi.normalize(abs);
  const base = pathApi.normalize(workingDirectory);

  if (normalised === base || normalised.startsWith(base + pathApi.sep)) {
    return normalised;
  }
  if (outsideCode || isArtifactPath(normalised)) {
    return normalised;
  }
  return null;
}

/**
 * Extracts file paths from shell-style command strings.
 * Handles: output redirection (> / >>), tee, sed -i, mv, cp.
 */
function extractFromCommand(command: string, workingDirectory: string): string[] {
  const found: string[] = [];

  // 1. Output redirection:  cmd > file  or  cmd >> file
  //    Match '>>' before '>' so the longer token wins.
  const redirectRe = />>?\s*(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = redirectRe.exec(command)) !== null) {
    const resolved = resolveWithinDir(m[1], workingDirectory);
    if (resolved) found.push(resolved);
  }

  // 2. tee:  tee [-a] file
  const teeRe = /\btee\b(?:\s+-a)?\s+(\S+)/g;
  while ((m = teeRe.exec(command)) !== null) {
    const resolved = resolveWithinDir(m[1], workingDirectory);
    if (resolved) found.push(resolved);
  }

  // 3. sed -i:  sed -i [suffix] 's/.../.../' file
  const sedRe = /\bsed\b\s+(?:-i(?:\s+\S+)?\s+)?(?:'[^']*'|"[^"]*")\s+(\S+)/g;
  while ((m = sedRe.exec(command)) !== null) {
    const resolved = resolveWithinDir(m[1], workingDirectory);
    if (resolved) found.push(resolved);
  }

  // 4. mv / cp:  mv src dst  or  cp src dst  (destination is the write target)
  const mvCpRe = /\b(?:mv|cp)\b\s+\S+\s+(\S+)/g;
  while ((m = mvCpRe.exec(command)) !== null) {
    const resolved = resolveWithinDir(m[1], workingDirectory);
    if (resolved) found.push(resolved);
  }

  // 5. Generic artifact-extension token scan — catches tools that produce
  //    artifact files via flags (`pandoc -o foo.docx`), positional args
  //    (`convert in.png out.jpg`), or library calls inside `-c "..."` script
  //    blocks (`python3 -c "doc.save('foo.docx')"`), none of which match the
  //    redirection / tee / sed / mv patterns above.
  //
  //    The match is intentionally limited to the artifact whitelist
  //    (`isArtifactPath`) so source-code paths are not dragged in — those
  //    are tracked via the explicit Write/Edit tool calls. Read-only refs
  //    (e.g. `cat foo.pdf | head`) are also picked up here, but the diff
  //    tracker now compares size+mtime for binary baselines, so unchanged
  //    files do not surface as "Updated".
  //
  //    Token chars are a conservative path-safe set: word chars plus `.`,
  //    `/`, `\`, `:` (Windows drives), `~`, `-`. The surrounding lookbehind
  //    / lookahead delimit on shell separators (whitespace, quotes, parens,
  //    `=`, `>`, `,`) so paths inside quoted Python/JS string literals are
  //    captured correctly.
  const artifactTokenRe = /(?<=^|[\s"'`(=,>])([\w./~:\\-]+\.[a-zA-Z0-9]{2,8})(?=[\s"'`),]|$)/g;
  for (const match of command.matchAll(artifactTokenRe)) {
    const token = match[1];
    if (!isArtifactPath(token)) continue;
    const resolved = resolveWithinDir(token, workingDirectory);
    if (resolved) found.push(resolved);
  }

  return found;
}

/**
 * Extract file paths from short adapter-generated status text such as Codex
 * app-server's "Editing file: src/foo.ts" / "File modified: src/foo.ts".
 */
function extractFromContent(content: string, workingDirectory: string): string[] {
  const found: string[] = [];
  const text = content.trim();
  const patterns = [
    /^Editing file:\s*(.+)$/i,
    /^File\s+\S+:\s*(.+)$/i,
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    if (match[1].trim().toLowerCase() === 'unknown') continue;
    const resolved = resolveWithinDir(match[1], workingDirectory);
    if (resolved) found.push(resolved);
  }

  return found;
}

/**
 * Parses a unified diff patch (Codex apply_patch) and extracts destination paths.
 */
function extractFromPatch(patch: string, workingDirectory: string, outsideCode: boolean): string[] {
  const found: string[] = [];

  for (const line of patch.split('\n')) {
    // +++ b/path  (unified diff destination)
    const plusMatch = /^\+\+\+\s+(?:b\/)?(.+)$/.exec(line.trimEnd());
    if (plusMatch) {
      const p = plusMatch[1].split('\t')[0].trim();
      if (p !== '/dev/null') {
        const resolved = resolveWithinDir(p, workingDirectory, outsideCode);
        if (resolved) found.push(resolved);
      }
      continue;
    }

    // rename to <path>
    const renameMatch = /^rename to\s+(.+)$/.exec(line.trimEnd());
    if (renameMatch) {
      const resolved = resolveWithinDir(renameMatch[1].trim(), workingDirectory, outsideCode);
      if (resolved) found.push(resolved);
      continue;
    }
  }

  return found;
}

// ---------------------------------------------------------------------------
// Provider-specific extractors
// ---------------------------------------------------------------------------

type ToolInput = Record<string, unknown>;

function extractClaude(toolName: string, input: ToolInput, workingDirectory: string, outsideCode: boolean): string[] {
  switch (toolName) {
    case 'Write':
    case 'Edit':
    case 'NotebookEdit': {
      const resolved = resolveWithinDir(input[toolName === 'NotebookEdit' ? 'notebook_path' : 'file_path'], workingDirectory, outsideCode);
      return resolved ? [resolved] : [];
    }
    case 'MultiEdit': {
      const edits = input['edits'];
      if (!Array.isArray(edits)) return [];
      return edits.flatMap((e: unknown) => {
        if (e && typeof e === 'object') {
          const resolved = resolveWithinDir(
            (e as Record<string, unknown>)['file_path'],
            workingDirectory,
            outsideCode
          );
          return resolved ? [resolved] : [];
        }
        return [];
      });
    }
    case 'Bash': {
      const cmd = input['command'];
      if (typeof cmd !== 'string') return [];
      return extractFromCommand(cmd, workingDirectory);
    }
    default:
      return [];
  }
}

function extractCodex(toolName: string, input: ToolInput, workingDirectory: string, outsideCode: boolean): string[] {
  switch (toolName) {
    // What the Codex adapter calls every file change; one can cover several files.
    case 'Edit': {
      const changes = input['changes'];
      if (!Array.isArray(changes)) return [];
      return changes.flatMap((change: { path?: unknown } | null) => resolveWithinDir(change?.path, workingDirectory, outsideCode) ?? []);
    }
    case 'write_file': {
      const resolved = resolveWithinDir(input['path'], workingDirectory, outsideCode);
      return resolved ? [resolved] : [];
    }
    case 'apply_patch': {
      const patch = input['patch'];
      if (typeof patch !== 'string') return [];
      return extractFromPatch(patch, workingDirectory, outsideCode);
    }
    case 'shell': {
      const cmd = input['command'];
      if (typeof cmd !== 'string') return [];
      return extractFromCommand(cmd, workingDirectory);
    }
    default:
      return [];
  }
}

function extractCopilot(toolName: string, input: ToolInput, workingDirectory: string, outsideCode: boolean): string[] {
  switch (toolName) {
    case 'editFile':
    case 'createFile': {
      const resolved = resolveWithinDir(input['path'], workingDirectory, outsideCode);
      return resolved ? [resolved] : [];
    }
    case 'runCommand': {
      const cmd = input['command'];
      if (typeof cmd !== 'string') return [];
      return extractFromCommand(cmd, workingDirectory);
    }
    default:
      return [];
  }
}

/**
 * Generic fallback that probes common field names found across providers.
 */
function extractGeneric(input: ToolInput, workingDirectory: string, outsideCode: boolean): string[] {
  const found: string[] = [];

  for (const key of ['file_path', 'path', 'filePath', 'filename']) {
    const val = input[key];
    if (typeof val === 'string') {
      const resolved = resolveWithinDir(val, workingDirectory, outsideCode);
      if (resolved) found.push(resolved);
    }
  }

  for (const key of ['command', 'cmd']) {
    const val = input[key];
    if (typeof val === 'string') {
      found.push(...extractFromCommand(val, workingDirectory));
    }
  }

  return found;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Extracts the set of file paths that a `tool_use` or `tool_result` message is
 * about to write or has just written.
 *
 * @param message          The output message to inspect.
 * @param workingDirectory Absolute path to the instance working directory.
 * @param provider         CLI provider hint ('claude' | 'codex' | 'copilot' | ...).
 * @param outsideCode      Also return code files outside `workingDirectory` that an edit tool names.
 * @returns                Deduplicated list of absolute paths to track.
 */
export function extractFilePaths(
  message: OutputMessage,
  workingDirectory: string,
  provider: string,
  outsideCode = false
): string[] {
  if (message.type !== 'tool_use' && message.type !== 'tool_result') return [];

  const meta = message.metadata;
  if (!meta) return [];

  const toolName = typeof meta['name'] === 'string' ? meta['name'] : '';
  const rawInput = meta['input'];
  const input: ToolInput =
    rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
      ? (rawInput as ToolInput)
      : {};
  const metadataAsInput: ToolInput = meta as ToolInput;

  if (READ_ONLY_TOOLS.has(toolName)) return [];

  const lowerProvider = provider.toLowerCase();
  let paths: string[];

  if (lowerProvider === 'claude') {
    paths = extractClaude(toolName, input, workingDirectory, outsideCode);
  } else if (lowerProvider === 'codex') {
    paths = extractCodex(toolName, input, workingDirectory, outsideCode);
  } else if (lowerProvider === 'copilot') {
    paths = extractCopilot(toolName, input, workingDirectory, outsideCode);
  } else {
    paths = extractGeneric(input, workingDirectory, outsideCode);
  }

  // If provider-specific extraction yielded nothing, try the generic fallback
  if (paths.length === 0) {
    paths = extractGeneric({ ...metadataAsInput, ...input }, workingDirectory, outsideCode);
  }

  if (paths.length === 0) {
    paths = extractFromContent(message.content, workingDirectory);
  }

  return [...new Set(paths)];
}

/**
 * Class wrapper around `extractFilePaths` for use as an injectable instance.
 */
export class ToolOutputParser {
  extractFilePaths(
    message: OutputMessage,
    workingDirectory: string,
    provider: string,
    outsideCode = false
  ): string[] {
    return extractFilePaths(message, workingDirectory, provider, outsideCode);
  }
}
