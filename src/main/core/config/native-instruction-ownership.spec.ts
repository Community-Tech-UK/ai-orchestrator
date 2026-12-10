import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  collectClaudeAtImportPaths,
  nativeOwnedInstructionPaths,
  omitNativeOwnedInstructionStack,
  removeParagraphsLoadedNatively,
} from './native-instruction-ownership';

describe('native-instruction-ownership', () => {
  it('resolves Claude @imports including ~/ and relative paths', () => {
    const imports = collectClaudeAtImportPaths(
      '/proj/CLAUDE.md',
      '@AGENTS.md\n@~/work/global.md\n@https://example.com/skip\n@not a path\n',
      '/Users/james',
    );
    expect(imports).toEqual([
      '/proj/AGENTS.md',
      '/Users/james/work/global.md',
    ]);
  });

  it('Claude owns CLAUDE.md files plus their @import closure', () => {
    const files = new Map<string, string>([
      ['/Users/james/.claude/CLAUDE.md', '@AGENTS.md\n'],
      ['/Users/james/.claude/AGENTS.md', 'global agents'],
      ['/proj/CLAUDE.md', '@docs/angular-conventions.md\n'],
      ['/proj/docs/angular-conventions.md', 'conventions'],
      ['/proj/AGENTS.md', 'project agents'],
    ]);
    const owned = nativeOwnedInstructionPaths({
      provider: 'claude',
      sources: [
        { path: '/Users/james/.claude/CLAUDE.md', kind: 'claude', scope: 'project', loaded: true, applied: true },
        { path: '/proj/CLAUDE.md', kind: 'claude', scope: 'project', loaded: true, applied: true },
        { path: '/proj/AGENTS.md', kind: 'agents', scope: 'project', loaded: true, applied: true },
      ],
      readFile: (filePath) => files.get(filePath) ?? null,
      homeDir: '/Users/james',
    });

    expect(owned.has('/Users/james/.claude/CLAUDE.md')).toBe(true);
    expect(owned.has('/Users/james/.claude/AGENTS.md')).toBe(true);
    expect(owned.has('/proj/CLAUDE.md')).toBe(true);
    expect(owned.has('/proj/docs/angular-conventions.md')).toBe(true);
    expect(owned.has('/proj/AGENTS.md')).toBe(false);
  });

  it('Codex skips AGENTS.md and keeps CLAUDE.md', () => {
    const owned = nativeOwnedInstructionPaths({
      provider: 'codex',
      sources: [
        { path: '/proj/CLAUDE.md', kind: 'claude', scope: 'project', loaded: true, applied: true },
        { path: '/proj/AGENTS.md', kind: 'agents', scope: 'project', loaded: true, applied: true },
      ],
      readFile: () => null,
    });
    expect([...owned]).toEqual(['/proj/AGENTS.md']);
  });

  it('skips nothing when the provider is empty or unknown', () => {
    const sources = [
      { path: '/proj/AGENTS.md', kind: 'agents' as const, scope: 'project' as const, loaded: true, applied: true },
    ];
    expect(nativeOwnedInstructionPaths({
      provider: '',
      sources,
      readFile: () => null,
    }).size).toBe(0);
    expect(nativeOwnedInstructionPaths({
      provider: 'grok',
      sources,
      readFile: () => null,
    }).size).toBe(0);
  });

  it('rebuilds mergedContent after dropping native-owned parts', () => {
    const omitted = omitNativeOwnedInstructionStack(
      {
        mergedContent: 'claude file\n\n---\n\nagents file',
        sources: [
          { path: '/proj/CLAUDE.md', kind: 'claude', scope: 'project', loaded: true, applied: true, reason: undefined },
          { path: '/proj/AGENTS.md', kind: 'agents', scope: 'project', loaded: true, applied: true, reason: undefined },
        ],
      },
      'claude',
      () => null,
    );
    expect(omitted.mergedContent).toBe('agents file');
    expect(omitted.sources[0]?.applied).toBe(false);
    expect(omitted.sources[0]?.reason).toMatch(/native CLI already loads/i);
    expect(omitted.sources[1]?.applied).toBe(true);
  });
});


it('OpenCode owns root and nested AGENTS files but keeps Claude and global Harness rules', () => {
  const owned = nativeOwnedInstructionPaths({ provider: 'opencode', readFile: () => null, sources: [
    { path: '/proj/AGENTS.md', kind: 'agents', scope: 'project', loaded: true, applied: true },
    { path: '/proj/src/AGENTS.md', kind: 'agents', scope: 'path-specific', loaded: true, applied: true },
    { path: '/proj/CLAUDE.md', kind: 'claude', scope: 'project', loaded: true, applied: true },
    { path: '/home/.claude/CLAUDE.md', kind: 'claude', scope: 'user', loaded: true, applied: true },
  ] });
  expect([...owned]).toEqual(['/proj/AGENTS.md', '/proj/src/AGENTS.md']);
});

it('Copilot owns project native files but never global or .claude rules', () => {
  const owned = nativeOwnedInstructionPaths({ provider: 'copilot', readFile: () => null, sources: [
    { path: '/proj/AGENTS.md', kind: 'agents', scope: 'project', loaded: true, applied: true },
    { path: '/proj/GEMINI.md', kind: 'gemini', scope: 'project', loaded: true, applied: true },
    { path: '/proj/CLAUDE.md', kind: 'claude', scope: 'project', loaded: true, applied: true },
    { path: '/proj/.claude/CLAUDE.md', kind: 'claude', scope: 'project', loaded: true, applied: true },
    { path: '/home/.claude/CLAUDE.md', kind: 'claude', scope: 'user', loaded: true, applied: true },
    { path: '/proj/.github/copilot-instructions.md', kind: 'copilot', scope: 'project', loaded: true, applied: true },
  ] });
  expect([...owned]).toEqual(['/proj/AGENTS.md', '/proj/GEMINI.md', '/proj/CLAUDE.md', '/proj/.github/copilot-instructions.md']);
});


it('removes native Codex paragraphs locally, keeps remote and non-Codex text, and prefers override', () => {
  const globalText = '# Shared rules\n\nUse type-safe code.\n\n# Harness-only rules\n\nVerify the real runtime.';
  const resolution = { mergedContent: globalText, sources: [
    { path: '/home/.claude/CLAUDE.md', kind: 'claude' as const, scope: 'user' as const, loaded: true, applied: true, reason: undefined },
  ] };
  const files = new Map([
    ['/home/.codex/AGENTS.override.md', '# Native rules\n\nUse type-safe code.'],
    ['/home/.codex/AGENTS.md', 'Verify the real runtime.'],
  ]);
  const readFile = (filePath: string) => files.get(filePath) ?? null;
  const local = omitNativeOwnedInstructionStack(resolution, 'codex', readFile, '/home');
  expect(local.mergedContent).not.toContain('Use type-safe code.');
  expect(local.mergedContent).not.toContain('# Shared rules');
  expect(local.mergedContent).toContain('Verify the real runtime.');
  expect(local.mergedContent).toContain('(Paragraphs that Codex already loads from its own AGENTS.md are left out here.)');
  expect(local.sources[0].reason).toContain('Paragraphs');
  expect(omitNativeOwnedInstructionStack(resolution, 'codex', readFile, '/home')).toEqual(local);
  expect(omitNativeOwnedInstructionStack(resolution, 'codex', readFile, '/home', { remote: true })).toEqual(resolution);
  expect(omitNativeOwnedInstructionStack(resolution, 'opencode', readFile, '/home')).toEqual(resolution);
});

it('falls back to native Codex AGENTS.md when no override exists', () => {
  const resolution = { mergedContent: 'Shared paragraph.\n\nHarness paragraph.', sources: [
    { path: '/home/.claude/CLAUDE.md', kind: 'claude' as const, scope: 'user' as const, loaded: true, applied: true },
  ] };
  const result = omitNativeOwnedInstructionStack(resolution, 'codex', (filePath) => filePath === '/home/.codex/AGENTS.md' ? 'Shared paragraph.' : null, '/home');
  expect(result.mergedContent).not.toContain('Shared paragraph.');
  expect(result.mergedContent).toContain('Harness paragraph.');
});

it('preserves a resolution whose internal separators break source/part pairing', () => {
  const resolution = { mergedContent: 'First clause\n\n---\n\nSecond clause\n\n---\n\nNative AGENTS clause', sources: [
    { path: '/proj/CLAUDE.md', kind: 'claude' as const, scope: 'project' as const, loaded: true, applied: true },
    { path: '/proj/AGENTS.md', kind: 'agents' as const, scope: 'project' as const, loaded: true, applied: true },
  ] };
  expect(omitNativeOwnedInstructionStack(resolution, 'codex', () => null)).toEqual(resolution);
});


it('keeps fenced code whole and retains headings with surviving paragraphs', () => {
  const source = '# Rules\n\nShared rule.\n\n## Unique examples\n\n```ts\nconst first = 1;\n\nconst second = 2;\n```\n\nUnique paragraph.';
  expect(removeParagraphsLoadedNatively(source, 'Shared rule.\n\nconst first = 1;')).toBe('# Rules\n\n## Unique examples\n\n```ts\nconst first = 1;\n\nconst second = 2;\n```\n\nUnique paragraph.');
  expect(removeParagraphsLoadedNatively(source, 'Shared rule.\n\n```ts\nconst first = 1;\n\nconst second = 2;\n```')).toBe('# Rules\n\n## Unique examples\n\nUnique paragraph.');
});


describe('instruction files the CLI loads by itself, checked against real folders', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  /** A temporary home folder with a project inside it, so each case builds only what it needs. */
  function makeHome(): { home: string; project: string; work: string } {
    const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'aio-ownership-')));
    roots.push(home);
    const project = path.join(home, 'work', 'project');
    const work = path.join(project, 'src');
    mkdirSync(work, { recursive: true });
    return { home, project, work };
  }
  function put(file: string, text = 'rules'): string {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  }
  const readFile = (filePath: string): string | null => {
    try {
      return readFileSync(filePath, 'utf8');
    } catch {
      return null;
    }
  };
  const agentsSource = (file: string) => ({ path: file, kind: 'agents' as const, scope: 'project' as const, loaded: true, applied: true });
  const claudeOwnsAgents = (
    file: string,
    home: string,
    extra: { workingDirectory?: string; remote?: boolean },
  ): boolean => nativeOwnedInstructionPaths({
    provider: 'claude', sources: [agentsSource(file)], readFile, homeDir: home, ...extra,
  }).has(file);

  describe('Claude and a project AGENTS.md', () => {
    it('owns it when no Claude instruction file is in the working directory or above', () => {
      const { home, project } = makeHome();
      const agents = put(path.join(project, 'AGENTS.md'));
      expect(claudeOwnsAgents(agents, home, { workingDirectory: project })).toBe(true);
    });

    it('owns it from a working directory below the project, and when only ~/.claude/CLAUDE.md exists', () => {
      const { home, project, work } = makeHome();
      const agents = put(path.join(project, 'AGENTS.md'));
      put(path.join(home, '.claude', 'CLAUDE.md'));
      expect(claudeOwnsAgents(agents, home, { workingDirectory: work })).toBe(true);
    });

    it.each([
      ['a CLAUDE.md in the project', (r: { project: string }) => path.join(r.project, 'CLAUDE.md')],
      ['only .claude/CLAUDE.md in the project', (r: { project: string }) => path.join(r.project, '.claude', 'CLAUDE.md')],
      ['only CLAUDE.local.md in the project', (r: { project: string }) => path.join(r.project, 'CLAUDE.local.md')],
      ['a CLAUDE.md in a folder above the project', (r: { project: string }) => path.join(path.dirname(r.project), 'CLAUDE.md')],
      ['a CLAUDE.md in the home folder itself', (r: { home: string }) => path.join(r.home, 'CLAUDE.md')],
      ['a CLAUDE.md between the project root and the working directory', (r: { work: string }) => path.join(r.work, 'CLAUDE.md')],
    ])('does not own it with %s', (_label, claudeFile) => {
      const layout = makeHome();
      const agents = put(path.join(layout.project, 'AGENTS.md'));
      put(claudeFile(layout));
      expect(claudeOwnsAgents(agents, layout.home, { workingDirectory: layout.work })).toBe(false);
    });

    it('does not own it when the resolved stack lists a project CLAUDE.md the reader cannot see', () => {
      const { home, project } = makeHome();
      const agents = put(path.join(project, 'AGENTS.md'));
      const owned = nativeOwnedInstructionPaths({
        provider: 'claude',
        sources: [
          { path: path.join(project, '.claude', 'CLAUDE.md'), kind: 'claude', scope: 'project', loaded: true, applied: true },
          agentsSource(agents),
        ],
        readFile: (file) => (file === agents ? 'rules' : null),
        homeDir: home,
        workingDirectory: project,
      });
      expect(owned.has(agents)).toBe(false);
    });

    it('does not own it with no working directory or on another computer', () => {
      const { home, project } = makeHome();
      const agents = put(path.join(project, 'AGENTS.md'));
      expect(claudeOwnsAgents(agents, home, {})).toBe(false);
      expect(claudeOwnsAgents(agents, home, { workingDirectory: project, remote: true })).toBe(false);
    });

    it('does not own an AGENTS.md below the working directory, a user-scope one, or a path-specific one', () => {
      const { home, project, work } = makeHome();
      const nested = put(path.join(work, 'deep', 'AGENTS.md'));
      expect(claudeOwnsAgents(nested, home, { workingDirectory: project })).toBe(false);
      const global = put(path.join(home, 'AGENTS.md'));
      const owned = nativeOwnedInstructionPaths({
        provider: 'claude',
        sources: [
          { path: global, kind: 'agents', scope: 'user', loaded: true, applied: true },
          { path: nested, kind: 'agents', scope: 'path-specific', loaded: true, applied: true },
        ],
        readFile,
        homeDir: home,
        workingDirectory: work,
      });
      expect(owned.size).toBe(0);
    });

    it('drops the file from the sent stack, and keeps it once a CLAUDE.md appears', () => {
      const { home, project } = makeHome();
      const agents = put(path.join(project, 'AGENTS.md'));
      const resolution = { mergedContent: 'project agents', sources: [agentsSource(agents)] };
      const dropped = omitNativeOwnedInstructionStack(resolution, 'claude', readFile, home, { workingDirectory: project });
      expect(dropped.mergedContent).toBe('');
      expect(dropped.sources[0]?.applied).toBe(false);
      put(path.join(project, 'CLAUDE.md'));
      expect(omitNativeOwnedInstructionStack(resolution, 'claude', readFile, home, { workingDirectory: project })).toEqual(resolution);
    });
  });

  describe('OpenCode and the global file', () => {
    const globalSource = (file: string) => ({ path: file, kind: 'claude' as const, scope: 'user' as const, loaded: true, applied: true });
    const openCodeOwns = (
      file: string,
      home: string,
      extra: { workingDirectory?: string; remote?: boolean },
    ): boolean => nativeOwnedInstructionPaths({
      provider: 'opencode', sources: [globalSource(file)], readFile, homeDir: home, ...extra,
    }).has(file);

    it('owns ~/.claude/CLAUDE.md when it and ~/AGENTS.md are links to one file', () => {
      const { home, work } = makeHome();
      const real = put(path.join(home, '.agents', 'AGENTS.md'));
      mkdirSync(path.join(home, '.claude'), { recursive: true });
      const claudeLink = path.join(home, '.claude', 'CLAUDE.md');
      symlinkSync(real, claudeLink);
      symlinkSync(real, path.join(home, 'AGENTS.md'));
      expect(openCodeOwns(claudeLink, home, { workingDirectory: work })).toBe(true);
    });

    it('keeps a global file that is a different real file from ~/AGENTS.md', () => {
      const { home, work } = makeHome();
      put(path.join(home, 'AGENTS.md'), 'one');
      const claudeFile = put(path.join(home, '.claude', 'CLAUDE.md'), 'two');
      expect(openCodeOwns(claudeFile, home, { workingDirectory: work })).toBe(false);
    });

    it('keeps the global file when no AGENTS.md exists to be loaded', () => {
      const { home, work } = makeHome();
      const claudeFile = put(path.join(home, '.claude', 'CLAUDE.md'));
      expect(openCodeOwns(claudeFile, home, { workingDirectory: work })).toBe(false);
    });

    it('keeps it for a working directory outside the home folder, with none, or on another computer', () => {
      const { home, work } = makeHome();
      const real = put(path.join(home, '.agents', 'AGENTS.md'));
      mkdirSync(path.join(home, '.claude'), { recursive: true });
      const claudeLink = path.join(home, '.claude', 'CLAUDE.md');
      symlinkSync(real, claudeLink);
      symlinkSync(real, path.join(home, 'AGENTS.md'));
      const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'aio-outside-')));
      roots.push(outside);
      expect(openCodeOwns(claudeLink, home, { workingDirectory: outside })).toBe(false);
      expect(openCodeOwns(claudeLink, home, {})).toBe(false);
      expect(openCodeOwns(claudeLink, home, { workingDirectory: work, remote: true })).toBe(false);
    });

    it('treats a link to a project AGENTS.md above the working directory as the same file', () => {
      const { home, project, work } = makeHome();
      const projectAgents = put(path.join(project, 'AGENTS.md'));
      const claudeLink = path.join(home, '.claude', 'CLAUDE.md');
      mkdirSync(path.dirname(claudeLink), { recursive: true });
      symlinkSync(projectAgents, claudeLink);
      expect(openCodeOwns(claudeLink, home, { workingDirectory: work })).toBe(true);
    });
  });

  it('leaves the third case alone: Claude in a folder with no CLAUDE.md up to home still gets the global AGENTS.md', () => {
    const { home, work } = makeHome();
    const global = put(path.join(home, 'AGENTS.md'));
    const owned = nativeOwnedInstructionPaths({
      provider: 'claude',
      sources: [{ path: global, kind: 'agents', scope: 'user', loaded: true, applied: true }],
      readFile,
      homeDir: home,
      workingDirectory: work,
    });
    expect(owned.has(global)).toBe(false);
  });
});
