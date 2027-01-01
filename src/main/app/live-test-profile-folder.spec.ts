import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isInsideLiveTestProfile } from './live-test-profile-folder';

describe('isInsideLiveTestProfile', () => {
  let root: string;
  let profile: string;
  let elsewhere: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'aio-profile-folder-spec-')));
    profile = join(root, 'profile');
    elsewhere = join(root, 'elsewhere');
    mkdirSync(join(profile, 'work'), { recursive: true });
    mkdirSync(join(elsewhere, 'work'), { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('accepts the profile and a folder inside it', () => {
    expect(isInsideLiveTestProfile(profile, profile)).toBe(true);
    expect(isInsideLiveTestProfile(join(profile, 'work'), profile)).toBe(true);
  });

  it('refuses a folder outside, a missing folder and a link leading out', () => {
    expect(isInsideLiveTestProfile(join(elsewhere, 'work'), profile)).toBe(false);
    expect(isInsideLiveTestProfile(join(profile, 'missing'), profile)).toBe(false);
    symlinkSync(elsewhere, join(profile, 'escape'));
    expect(isInsideLiveTestProfile(join(profile, 'escape', 'work'), profile)).toBe(false);
    expect(isInsideLiveTestProfile(`${profile}-sibling`, profile)).toBe(false);
  });

  it('refuses every folder once the verified profile folder itself has become a link to somewhere else', () => {
    rmSync(profile, { recursive: true });
    symlinkSync(elsewhere, profile);
    expect(isInsideLiveTestProfile(join(profile, 'work'), profile)).toBe(false);
    expect(isInsideLiveTestProfile(profile, profile)).toBe(false);
    expect(isInsideLiveTestProfile(join(elsewhere, 'work'), profile)).toBe(false);
  });
});
