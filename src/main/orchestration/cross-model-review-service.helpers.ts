/**
 * Helpers for CrossModelReviewService: reviewer-JSON parsing and working
 * directory validation. Extracted to keep the class file focused.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getLogger } from '../logging/logger';
import type { OutputMessage } from '../../shared/types/instance.types';
import { commandsIn, isOnAnotherMachine, pathsNamedIn, shellFoldersAfter, workingFoldersNamedIn } from '../cli/adapters/tool-call-paths';
import { directoryExists } from '../cli/adapters/base-cli-adapter-utils';

const logger = getLogger('CrossModelReviewService');

/**
 * Validate a review working directory before handing it to a locally-spawned
 * reviewer CLI. A missing/invalid directory (remote-node path like `C:\...`
 * on macOS, deleted worktree, plain file) makes Node fail the spawn with a
 * misleading `spawn <cli> ENOENT`. Reviews carry their content in the prompt,
 * so falling back to the process cwd degrades gracefully instead of crashing.
 */
export function resolveReviewWorkingDirectory(candidate: string | undefined): string {
  if (candidate) {
    if (directoryExists(candidate)) {
      return candidate;
    }
    logger.warn('Review working directory missing or not a directory — falling back to process cwd', {
      candidate,
    });
  }
  return process.cwd();
}

/**
 * Every path the session's tools named from the prompt behind reply `replyId` onwards, read or changed, whichever
 * provider or shell command did it. The record of changed files misses shell edits, most providers' edits outside the
 * working directory, and all of it once the session has slept; the reply still talks about them.
 */
export function pathsNamedByTools(messages: readonly OutputMessage[], replyId: string, workingDirectory: string): string[] {
  return pathsNamedFrom(messages, promptBehind(messages, messages.findIndex(message => message.id === replyId)), workingDirectory);
}

/**
 * The same for a turn that has just ended: from after `notedTo`, the last message when the turn before ended, and at
 * least from the prompt behind the latest reply, as a turn can pause on the way. A waiting message can already follow
 * that reply. If `notedTo` has been trimmed, every message left is newer.
 */
export function pathsNamedSince(messages: readonly OutputMessage[], notedTo: string | undefined, workingDirectory: string): string[] {
  let latest = messages.length - 1;
  while (latest > 0 && messages[latest].type === 'user') latest -= 1;
  const start = Math.min(messages.findIndex(message => message.id === notedTo) + 1, promptBehind(messages, latest));
  return pathsNamedFrom(messages, start, workingDirectory);
}

function promptBehind(messages: readonly OutputMessage[], index: number): number {
  let start = Math.max(index, 0);
  while (start > 0 && messages[start]?.type !== 'user') start -= 1;
  return start;
}

function pathsNamedFrom(messages: readonly OutputMessage[], start: number, workingDirectory: string): string[] {
  // A shell can still be where an earlier turn left it.
  let shell: string[] = [];
  const paths = new Set<string>();
  messages.forEach(({ type, metadata }, index) => {
    if (type !== 'tool_use' && type !== 'tool_result') return;
    // Some tools name their files, or their command, only once they are under way, so those arrive with the result.
    const said = type === 'tool_use' ? metadata : { paths: metadata?.['paths'], cwd: metadata?.['cwd'], shellCommand: metadata?.['shellCommand'] };
    const commands = commandsIn(said);
    const given = workingFoldersNamedIn(said).map(folder => path.resolve(workingDirectory, folder));
    const before = shell;
    const after = shellFoldersAfter(commands, before, [workingDirectory, ...given]);
    // A call that says where it works starts there afresh, and leaves no shell behind.
    if (!given.length) shell = after;
    if (index < start) return;
    const from = new Set([workingDirectory, ...given, ...(commands.length ? [...before, ...after] : [])]);
    from.forEach(folder => paths.add(folder));
    const named = new Set(pathsNamedIn(said));
    for (const folder of from) for (const name of named) paths.add(path.resolve(folder, name));
  });
  return [...paths].filter(named => !isOnAnotherMachine(named));
}

/**
 * Other repositories the turn changed files in, such as a clone in the temp folder. Claude refuses to read outside
 * its working directory, so a reviewer has to be given these. A loose file adds nothing: its folder could hold
 * anything (saved passwords, say). Nor does a repository that contains the project or the home folder.
 */
export function changedReposOutside(workingDirectory: string, changedFiles: readonly string[]): string[] {
  const contains = (folder: string, file: string): boolean => {
    const relative = path.relative(folder, file);
    return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  const real = (folder: string): string => fs.existsSync(folder) ? fs.realpathSync.native(folder) : folder;
  const [project, home] = [real(workingDirectory), real(os.homedir())];
  const repos = new Map<string, string>();
  for (const file of changedFiles) {
    const absolute = path.resolve(workingDirectory, file);
    if (contains(workingDirectory, absolute)) continue;
    let folder = path.dirname(absolute);
    while (!fs.existsSync(path.join(folder, '.git')) && path.dirname(folder) !== folder) folder = path.dirname(folder);
    if (!fs.existsSync(path.join(folder, '.git'))) continue;
    // Compared by real path: `/tmp` and `/var` are links on macOS, so one folder has two spellings.
    const repo = real(folder);
    if (!contains(repo, project) && !contains(repo, home) && !repos.has(repo)) repos.set(repo, folder);
  }
  return [...repos.values()];
}

/**
 * Extract JSON from a reviewer response, handling common model output quirks:
 * markdown fences, preamble text, trailing commentary, nested braces.
 */
export function extractJson(rawResponse: string): unknown | null {
  let cleaned = rawResponse.trim();

  // Strategy 1: Extract from markdown fences (```json ... ``` or ``` ... ```)
  const fenceMatch = cleaned.match(/```(?:json)?\s*\n?([\s\S]*?)```/);
  if (fenceMatch) cleaned = fenceMatch[1].trim();

  // Strategy 2: Direct parse (works when model follows instructions perfectly)
  try {
    return JSON.parse(cleaned);
  } catch {
    // continue to fallback strategies
  }

  // Strategy 3: Find the outermost balanced JSON object
  const jsonStart = cleaned.indexOf('{');
  if (jsonStart >= 0) {
    const candidate = extractBalancedJson(cleaned, jsonStart);
    if (candidate) {
      try {
        return JSON.parse(candidate);
      } catch {
        // continue
      }
    }

    // Strategy 4: Greedy regex fallback (last resort)
    const greedyMatch = cleaned.match(/\{[\s\S]*\}/);
    if (greedyMatch) {
      try {
        return JSON.parse(greedyMatch[0]);
      } catch {
        // all strategies exhausted
      }
    }
  }

  return null;
}

/**
 * Extract a balanced JSON object starting at the given index.
 * Tracks brace depth to avoid grabbing trailing text.
 */
export function extractBalancedJson(text: string, startIdx: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\' && inString) { escaped = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(startIdx, i + 1);
    }
  }
  return null;
}
