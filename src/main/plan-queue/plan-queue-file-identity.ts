/**
 * Telling that two recorded paths are one file. A chat's run records the path as it was typed, and a disk that ignores letter
 * case opens one file under many spellings. Only runs Harness owns compare files this way; chats' runs compare paths.
 */
import { realpathSync } from 'node:fs';
import { basename } from 'node:path';
import type { WorkCandidate } from './plan-queue-work-source';

/** The path as the disk spells it: the same for every spelling of one file. */
export function fileKey(file: string): string {
  try {
    // The native form: the plain one keeps the letter case it is given.
    return realpathSync.native(file);
  } catch {
    // A file that has since gone, cannot be read, or never was one (a ticket) is known only by what was recorded.
    return file;
  }
}

/** One key for every letter case and Unicode form of a file's name. Two names may share a key and still be two files. */
function nameKey(file: string): string {
  // Changing case can split an accented letter into parts, so the Unicode form is settled last as well as first.
  return basename(file).normalize('NFD').toLowerCase().toUpperCase().normalize('NFC');
}

/**
 * Gives each candidate every path earlier jobs recorded its file under, so what they learned about it is found. However a
 * file's folder is spelled or linked to, its own name stays the same, so the disk is asked only about records with that name.
 */
export function withRecordedSpellings(candidates: readonly WorkCandidate[], recordedPaths: readonly string[]): WorkCandidate[] {
  const names = new Set(candidates.map(({ ref }) => nameKey(ref)));
  const spellings = new Map<string, string[]>();
  for (const recorded of recordedPaths) {
    if (!names.has(nameKey(recorded))) continue;
    const key = fileKey(recorded);
    spellings.set(key, [...(spellings.get(key) ?? []), recorded]);
  }
  return candidates.map((candidate) => (
    { ...candidate, recordedAs: [...new Set([candidate.ref, ...(spellings.get(fileKey(candidate.ref)) ?? [])])] }));
}
