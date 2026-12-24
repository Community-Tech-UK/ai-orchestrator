import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as path from 'node:path';

// `vi.hoisted` so the mock factory (hoisted above declarations) can reference it.
const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
  error: vi.fn(),
}));

// Mock the logger to avoid electron / filesystem dependencies
vi.mock('../logging/logger', () => ({
  getLogger: () => mockLogger,
}));

// Mock fs/promises before importing the module under test
vi.mock('node:fs/promises', () => {
  const fs = { readdir: vi.fn() };
  return { ...fs, default: fs };
});

import fs from 'node:fs/promises';
import { ProjectDiscovery } from './project-discovery';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface MockDirent {
  name: string;
  isDirectory: () => boolean;
  isSymbolicLink: () => boolean;
}

function makeDir(name: string): MockDirent {
  return { name, isDirectory: () => true, isSymbolicLink: () => false };
}

function makeFile(name: string): MockDirent {
  return { name, isDirectory: () => false, isSymbolicLink: () => false };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ProjectDiscovery', () => {
  let discovery: ProjectDiscovery;
  const mockReaddir = vi.mocked(fs.readdir);

  beforeEach(() => {
    discovery = new ProjectDiscovery();
    vi.clearAllMocks();
  });

  // -------------------------------------------------------------------------
  // Test 1: Discovers projects with .git marker
  // -------------------------------------------------------------------------

  it('discovers projects with .git marker', async () => {
    const home = path.resolve('/home');
    const app = path.join(home, 'my-app');
    // Root: /home returns one directory 'my-app'
    // /home/my-app: contains '.git' and 'package.json'
    mockReaddir.mockImplementation(async (dirPath: unknown) => {
      if (dirPath === home) {
        return [makeDir('my-app')] as never;
      }
      if (dirPath === app) {
        return [makeFile('.git'), makeFile('package.json')] as never;
      }
      return [] as never;
    });

    const results = await discovery.scan([home]);

    expect(results).toHaveLength(1);
    expect(results[0].name).toBe('my-app');
    expect(results[0].path).toBe(app);
    expect(results[0].markers).toContain('.git');
    expect(results[0].markers).toContain('package.json');
  });

  // -------------------------------------------------------------------------
  // Test 2: Skips node_modules and .git directories
  // -------------------------------------------------------------------------

  it('skips node_modules and .git directories', async () => {
    const home = path.resolve('/home');
    mockReaddir.mockImplementation(async (dirPath: unknown) => {
      if (dirPath === home) {
        return [makeDir('node_modules'), makeDir('.git')] as never;
      }
      return [] as never;
    });

    const results = await discovery.scan([home]);

    expect(results).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // Test 3: Respects max depth of 4
  // -------------------------------------------------------------------------

  it('respects max depth of 4 (no more than 5 readdir calls)', async () => {
    // Every directory always has one subdirectory called 'sub'
    // so without a depth limit this would recurse forever.
    // With MAX_DEPTH=4, readdir should be called at depths 0–4 = 5 calls max.
    mockReaddir.mockImplementation(async () => {
      return [makeDir('sub')] as never;
    });

    await discovery.scan(['/root']);

    expect(mockReaddir).toHaveBeenCalledTimes(5);
  });

  // -------------------------------------------------------------------------
  // Test 4: Permission-denied dirs are logged at debug, not warn
  // -------------------------------------------------------------------------

  it('logs expected permission/missing errors at debug, not warn', async () => {
    for (const code of ['EPERM', 'EACCES', 'ENOENT', 'ENOTDIR', 'ELOOP']) {
      mockReaddir.mockImplementationOnce(async () => {
        const err = new Error(`${code}: nope`) as NodeJS.ErrnoException;
        err.code = code;
        throw err;
      });
      await discovery.scan([`/locked-${code}`]);
    }

    expect(mockLogger.warn).not.toHaveBeenCalled();
    expect(mockLogger.debug).toHaveBeenCalledWith(
      'Skipping unreadable directory during scan',
      expect.objectContaining({ code: 'EPERM' }),
    );
  });

  // -------------------------------------------------------------------------
  // Test 5: Unexpected read errors still warn
  // -------------------------------------------------------------------------

  it('still warns on unexpected read errors', async () => {
    mockReaddir.mockImplementationOnce(async () => {
      const err = new Error('EIO: disk exploded') as NodeJS.ErrnoException;
      err.code = 'EIO';
      throw err;
    });

    await discovery.scan(['/flaky']);

    expect(mockLogger.warn).toHaveBeenCalledWith(
      'Failed to read directory',
      expect.objectContaining({ dirPath: '/flaky' }),
    );
  });
});

describe('ProjectDiscovery scan logging', () => {
  const mockReaddir = vi.mocked(fs.readdir);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  function stubTree(entries: MockDirent[]): void {
    mockReaddir.mockImplementation(async (dirPath: unknown) =>
      (dirPath === '/root' ? entries : []) as never,
    );
  }

  it('logs at info the first time a project set is seen', async () => {
    const discovery = new ProjectDiscovery();
    stubTree([makeFile('package.json')]);

    await discovery.scan(['/root']);

    expect(mockLogger.info).toHaveBeenCalledWith(
      'Scan complete',
      expect.objectContaining({ count: 1, changed: true }),
    );
  });

  it('drops repeat scans of an unchanged set to debug', async () => {
    // The worker rebuilds capabilities every 10s heartbeat. Before this, each
    // one wrote an identical info line — ~8,600/day — which rotated the log
    // window away and destroyed the forensics after a silent worker death.
    const discovery = new ProjectDiscovery();
    stubTree([makeFile('package.json')]);

    await discovery.scan(['/root']);
    mockLogger.info.mockClear();

    await discovery.scan(['/root']);
    await discovery.scan(['/root']);

    expect(mockLogger.info).not.toHaveBeenCalled();
    expect(mockLogger.debug).toHaveBeenCalledWith(
      'Scan complete (unchanged)',
      expect.objectContaining({ count: 1 }),
    );
  });

  it('logs at info again as soon as the project set changes', async () => {
    const discovery = new ProjectDiscovery();
    stubTree([makeFile('package.json')]);
    await discovery.scan(['/root']);
    mockLogger.info.mockClear();

    stubTree([makeFile('package.json'), makeFile('Cargo.toml')]);
    await discovery.scan(['/root']);

    expect(mockLogger.info).toHaveBeenCalledWith(
      'Scan complete',
      expect.objectContaining({ changed: true }),
    );
  });
});

// Opening a folder macOS guards blocks until someone answers its privacy prompt.
describe('ProjectDiscovery on a Mac home folder', () => {
  const mockReaddir = vi.mocked(fs.readdir);
  beforeEach(() => vi.clearAllMocks());

  const GUARDED = ['Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures'];
  const home = path.join('/Users', 'sam');

  function stubHome(): void {
    mockReaddir.mockImplementation((async (dir: string) =>
      dir === home ? [...GUARDED, 'work'].map(makeDir) : [makeFile('package.json')]) as never);
  }

  it('does not open the guarded folders while walking a Mac home folder', async () => {
    stubHome();

    const results = await new ProjectDiscovery({ homeDir: home, platform: 'darwin' }).scan([home]);

    expect(results.map((project) => project.name)).toEqual(['work']);
    expect(mockReaddir.mock.calls.map((call) => call[0])).toEqual([home, path.join(home, 'work')]);
  });

  it('still scans a guarded folder that was chosen as a working folder', async () => {
    stubHome();
    const documents = path.join(home, 'Documents');

    const results = await new ProjectDiscovery({ homeDir: home, platform: 'darwin' }).scan([documents]);

    expect(results.map((project) => project.path)).toEqual([documents]);
  });

  it('walks folders of those names on other platforms, and below the home folder', async () => {
    stubHome();
    const onLinux = await new ProjectDiscovery({ homeDir: home, platform: 'linux' }).scan([home]);
    expect(onLinux).toHaveLength(GUARDED.length + 1);

    mockReaddir.mockImplementation((async (dir: string) => {
      if (dir === home) return [makeDir('work')];
      return dir === path.join(home, 'work') ? [makeDir('Documents')] : [makeFile('package.json')];
    }) as never);
    const nested = await new ProjectDiscovery({ homeDir: home, platform: 'darwin' }).scan([home]);
    expect(nested.map((project) => project.name)).toEqual(['Documents']);
  });
});
