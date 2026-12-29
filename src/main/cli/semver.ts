/**
 * Dependency-free semver comparison, ported from t3code
 * (`packages/shared/src/semver.ts`). Used by the CLI update poller to decide
 * whether an installed CLI is behind the latest published version.
 *
 * Tolerant by design: handles a leading `v`, two-segment versions (`1.2` →
 * `1.2.0`), prerelease ordering, and build metadata (`1.2.3+build`), which,
 * as in the semver spec and npm, plays no part in the order. When either side
 * cannot be parsed as semver it falls back to `localeCompare` so callers always
 * get a total order.
 */

interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

const SEMVER_NUMBER_SEGMENT = /^\d+$/;

/**
 * Splits a version at its first hyphen only: a prerelease may itself hold hyphens (`1.2.3-beta-x` has the one identifier
 * `beta-x`), so a split that stops at the second would drop part of it and misorder the version.
 */
function splitPrerelease(version: string): [main: string, prerelease: string | undefined] {
  const hyphen = version.indexOf('-');
  return hyphen === -1 ? [version, undefined] : [version.slice(0, hyphen), version.slice(hyphen + 1)];
}

/**
 * Splits off a version's build metadata, everything after its first `+` (no other part of a version may hold one), before the
 * prerelease is split: the metadata may itself hold hyphens (`1.2.3+build-1`).
 */
function splitBuild(version: string): [core: string, build: string | undefined] {
  const plus = version.indexOf('+');
  return plus === -1 ? [version, undefined] : [version.slice(0, plus), version.slice(plus + 1)];
}

export function normalizeSemverVersion(version: string): string {
  const [core, build] = splitBuild(version.trim());
  const [main, prerelease] = splitPrerelease(core);
  const segments = main
    .split('.')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);

  if (segments.length === 2) {
    segments.push('0');
  }

  const normalized = prerelease ? `${segments.join('.')}-${prerelease}` : segments.join('.');
  return build === undefined ? normalized : `${normalized}+${build}`;
}

export function parseSemver(value: string): ParsedSemver | null {
  // Build metadata is left out: it never changes the order (1.2.10+build is 1.2.10, newer than 1.2.9).
  const [normalized] = splitBuild(normalizeSemverVersion(value).replace(/^v/, ''));
  const [main, prerelease] = splitPrerelease(normalized);
  const segments = main.split('.');
  if (segments.length !== 3) {
    return null;
  }

  const [majorSegment, minorSegment, patchSegment] = segments;
  if (majorSegment === undefined || minorSegment === undefined || patchSegment === undefined) {
    return null;
  }
  if (
    !SEMVER_NUMBER_SEGMENT.test(majorSegment) ||
    !SEMVER_NUMBER_SEGMENT.test(minorSegment) ||
    !SEMVER_NUMBER_SEGMENT.test(patchSegment)
  ) {
    return null;
  }

  const major = Number.parseInt(majorSegment, 10);
  const minor = Number.parseInt(minorSegment, 10);
  const patch = Number.parseInt(patchSegment, 10);
  if (![major, minor, patch].every(Number.isInteger)) {
    return null;
  }

  return {
    major,
    minor,
    patch,
    prerelease:
      prerelease
        ?.split('.')
        .map((segment) => segment.trim())
        .filter((segment) => segment.length > 0) ?? [],
  };
}

function comparePrereleaseIdentifier(left: string, right: string): number {
  const leftNumeric = SEMVER_NUMBER_SEGMENT.test(left);
  const rightNumeric = SEMVER_NUMBER_SEGMENT.test(right);

  if (leftNumeric && rightNumeric) {
    return Number.parseInt(left, 10) - Number.parseInt(right, 10);
  }
  if (leftNumeric) {
    return -1;
  }
  if (rightNumeric) {
    return 1;
  }
  // Text identifiers compare in ASCII order, as the semver spec and npm do (not by locale, which puts `alpha` before `Beta`).
  return left === right ? 0 : left < right ? -1 : 1;
}

/**
 * Returns a negative number when `left` is an older version than `right`,
 * zero when they are equal, and a positive number when `left` is newer.
 */
export function compareSemverVersions(left: string, right: string): number {
  const parsedLeft = parseSemver(left);
  const parsedRight = parseSemver(right);
  if (!parsedLeft || !parsedRight) {
    return left.localeCompare(right);
  }

  if (parsedLeft.major !== parsedRight.major) {
    return parsedLeft.major - parsedRight.major;
  }
  if (parsedLeft.minor !== parsedRight.minor) {
    return parsedLeft.minor - parsedRight.minor;
  }
  if (parsedLeft.patch !== parsedRight.patch) {
    return parsedLeft.patch - parsedRight.patch;
  }

  if (parsedLeft.prerelease.length === 0 && parsedRight.prerelease.length === 0) {
    return 0;
  }
  // A version with no prerelease tag (1.0.0) is newer than one with a
  // prerelease tag (1.0.0-beta), per the semver spec.
  if (parsedLeft.prerelease.length === 0) {
    return 1;
  }
  if (parsedRight.prerelease.length === 0) {
    return -1;
  }

  const length = Math.max(parsedLeft.prerelease.length, parsedRight.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftIdentifier = parsedLeft.prerelease[index];
    const rightIdentifier = parsedRight.prerelease[index];
    if (leftIdentifier === undefined) {
      return -1;
    }
    if (rightIdentifier === undefined) {
      return 1;
    }
    const comparison = comparePrereleaseIdentifier(leftIdentifier, rightIdentifier);
    if (comparison !== 0) {
      return comparison;
    }
  }

  return 0;
}

/**
 * Whether `latestVersion` is strictly newer than `currentVersion`. Returns
 * false unless both versions are known — an unknown latest (registry
 * unreachable, or a provider with no registry source) must never be reported
 * as an available update. Shared by the update poller and the CLI Health
 * diagnosis so both decide "update available" identically.
 */
export function isUpdateAvailable(
  currentVersion: string | null | undefined,
  latestVersion: string | null | undefined,
): boolean {
  return Boolean(
    currentVersion && latestVersion && compareSemverVersions(currentVersion, latestVersion) < 0,
  );
}
