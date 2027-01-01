import { realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';

/**
 * True when `directory` resolves, links followed, to `profile` or a folder inside it. Live-test controls use it to act
 * only on sessions whose working folder belongs to the copy's own profile. A path that does not resolve is outside.
 *
 * `profile` must be the canonical path verified at startup (`harnessLiveTestDataPath()`), and it is compared as it is,
 * never resolved again: if the profile folder has since been replaced by a link, a resolved folder can no longer lie
 * beneath that path, so everything is refused rather than accepted beneath wherever the link now leads.
 */
export function isInsideLiveTestProfile(directory: string, profile: string): boolean {
  let real: string;
  try {
    real = realpathSync(directory);
  } catch {
    return false;
  }
  const rel = relative(profile, real);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}
