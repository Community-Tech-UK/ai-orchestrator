import { describe, expect, it } from 'vitest';
import { omitNativeOwnedInstructionStack, type NativeInstructionSource } from './native-instruction-ownership';

const resolution = () => ({
  mergedContent: 'Lengthy global Claude rules\n\n---\n\nProject-specific rules\n\n---\n\nNative Gemini rules',
  sources: [
    { path: '/home/.claude/CLAUDE.md', kind: 'claude', scope: 'user', loaded: true, applied: true },
    { path: '/repo/CLAUDE.md', kind: 'claude', scope: 'project', loaded: true, applied: true },
    { path: '/repo/GEMINI.md', kind: 'gemini', scope: 'project', loaded: true, applied: true },
  ] as NativeInstructionSource[],
});
const noNativeFiles = () => null;

describe('Google global instruction diet', () => {
  it.each([
    ['local', {}],
    ['remote', { remote: true }],
  ])('replaces only the global Claude source with the safety digest for Antigravity, %s, even without a GEMINI.md', (_label, options) => {
    const result = omitNativeOwnedInstructionStack(resolution(), 'antigravity', noNativeFiles, '/home', options);
    expect(result.mergedContent).not.toContain('Lengthy global Claude rules');
    expect(result.mergedContent).toContain('Project-specific rules');
    expect(result.mergedContent).not.toContain('windows-pc');
    expect(result.mergedContent).not.toContain('Mac');
    expect(result.mergedContent).not.toContain('branches/worktrees');
    expect(result.mergedContent).toContain('current user and project instructions');
    expect(result.mergedContent).toContain('Never expose secrets');
    expect(result.sources[0]).toMatchObject({ path: '/home/.claude/CLAUDE.md', applied: true });
    expect(result.sources[0].reason).toContain('safety digest');
    expect(result.sources[0].reason).not.toContain('native CLI already loads');
    expect(result.sources[0].reason).not.toContain('Gemini loads');
  });
});
