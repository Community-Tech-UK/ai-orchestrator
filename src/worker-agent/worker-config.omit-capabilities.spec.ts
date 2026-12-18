import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const home = vi.hoisted(() => ({ isDefault: false }));
vi.mock('./worker-home', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./worker-home')>()),
  isDefaultWorkerHome: () => home.isDefault,
}));

import { loadWorkerConfig } from './worker-config';
import { normalizeOmittedCapabilities, OMITTABLE_CAPABILITIES } from './omitted-capabilities';

describe('omitCapabilities in a worker config file', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-omit-spec-'));
    home.isDefault = false;
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  function write(extra: Record<string, unknown>): string {
    const file = path.join(dir, 'worker-node.json');
    fs.writeFileSync(file, JSON.stringify({ nodeId: '11111111-1111-4111-8111-111111111111', name: 'spec', workingDirectories: [dir], ...extra }));
    return file;
  }

  it('keeps the recognised names for a disposable worker, de-duplicated, and drops the rest', () => {
    const file = write({ isolatedProviderState: true, omitCapabilities: ['codexHelperPolicy', 'codexHelperPolicy', 'queuePushGuard', 7, 'codexThreadCredits'] });
    expect(loadWorkerConfig(file).omitCapabilities).toEqual(['codexHelperPolicy', 'codexThreadCredits']);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).omitCapabilities).toEqual(['codexHelperPolicy', 'codexThreadCredits']);
  });

  it('has none when the file names none, or only names that cannot be omitted', () => {
    expect(loadWorkerConfig(write({})).omitCapabilities).toBeUndefined();
    const file = write({ isolatedProviderState: true, omitCapabilities: ['claudeSpawnPolicy', 'nonsense'] });
    expect(loadWorkerConfig(file).omitCapabilities).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).not.toHaveProperty('omitCapabilities');
  });

  it.each([
    ['the default home', true],
    ['a custom home (an installer-placed or service worker)', false],
  ])('refuses to load for a regular worker on %s, and leaves the file as it was', (_name, isDefault) => {
    home.isDefault = isDefault;
    const file = write({ omitCapabilities: ['codexHelperPolicy'] });
    const before = fs.readFileSync(file, 'utf8');
    expect(() => loadWorkerConfig(file)).toThrow(/only a disposable test worker/);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('refuses a worker with the installer home marker beside its config but no disposable marker', () => {
    fs.writeFileSync(path.join(dir, '.aio-worker-home'), dir);
    expect(() => loadWorkerConfig(write({ omitCapabilities: ['codexHelperPolicy'] }))).toThrow(/only a disposable test worker/);
  });

  it('refuses a false or non-boolean isolatedProviderState', () => {
    expect(() => loadWorkerConfig(write({ isolatedProviderState: false, omitCapabilities: ['codexHelperPolicy'] }))).toThrow(/only a disposable test worker/);
    expect(() => loadWorkerConfig(write({ isolatedProviderState: 'true', omitCapabilities: ['codexHelperPolicy'] }))).toThrow(/only a disposable test worker/);
  });

  it('still loads a regular worker that names nothing to omit', () => {
    home.isDefault = true;
    expect(loadWorkerConfig(write({ omitCapabilities: [] })).omitCapabilities).toBeUndefined();
    home.isDefault = false;
    expect(loadWorkerConfig(write({ omitCapabilities: ['nonsense'] })).omitCapabilities).toBeUndefined();
  });
});

describe('normalizeOmittedCapabilities', () => {
  it('accepts only the Codex policy fences', () => {
    expect([...OMITTABLE_CAPABILITIES]).toEqual(['codexSpawnMetadata', 'codexHelperPolicy', 'codexThreadCredits', 'codexExecSkillsPolicy']);
    expect(normalizeOmittedCapabilities('codexHelperPolicy')).toBeUndefined();
    expect(normalizeOmittedCapabilities([])).toBeUndefined();
    expect(normalizeOmittedCapabilities(['codexExecSkillsPolicy', 'queueJobs'])).toEqual(['codexExecSkillsPolicy']);
  });
});
