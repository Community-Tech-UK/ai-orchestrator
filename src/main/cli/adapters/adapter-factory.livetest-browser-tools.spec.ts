/**
 * A live-test child started with Browser Gateway tools gets exactly those tool names in Claude's allowed list, on every
 * spawn, and an ordinary session gets none (`createClaudeAdapter` reads the per-instance grant the lifecycle records).
 */
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { createClaudeAdapter } from './adapter-factory';
import { _resetLivetestBrowserToolsScopingForTesting, removeInstanceLivetestBrowserTools, setInstanceLivetestBrowserTools } from '../../instance/lifecycle/livetest-child-browser-tools-scoping';
import { LIVETEST_CHILD_APPROVED_BROWSER_TOOLS_KEY } from '../../mcp/livetest-child-tool-approval';

function allowedTools(instanceId: string | undefined, existing?: string[]): string[] | undefined {
  const adapter = createClaudeAdapter({ workingDirectory: tmpdir(), model: 'claude-opus-4-8', instanceId, allowedTools: existing });
  return (Reflect.get(adapter as object, 'spawnOptions') as { allowedTools?: string[] }).allowedTools;
}

describe('createClaudeAdapter allowed tools for a live-test child with browser tools', () => {
  afterEach(() => _resetLivetestBrowserToolsScopingForTesting());

  it('adds exactly the granted gateway tools, after any the session already had', () => {
    setInstanceLivetestBrowserTools('child-1', { [LIVETEST_CHILD_APPROVED_BROWSER_TOOLS_KEY]: ['browser.find_or_open', 'browser.fill_credential'] });
    expect(allowedTools('child-1')).toEqual(['mcp__browser-gateway__browser_find_or_open', 'mcp__browser-gateway__browser_fill_credential']);
    expect(allowedTools('child-1', ['Read'])).toEqual(['Read', 'mcp__browser-gateway__browser_find_or_open', 'mcp__browser-gateway__browser_fill_credential']);
  });

  it('adds nothing for another session, an unknown one, a removed child or a grant of tools that cannot be approved', () => {
    setInstanceLivetestBrowserTools('child-1', { [LIVETEST_CHILD_APPROVED_BROWSER_TOOLS_KEY]: ['browser.find_or_open'] });
    setInstanceLivetestBrowserTools('child-2', { [LIVETEST_CHILD_APPROVED_BROWSER_TOOLS_KEY]: ['browser.evaluate'] });
    expect(allowedTools('ordinary')).toBeUndefined();
    expect(allowedTools(undefined, ['Read'])).toEqual(['Read']);
    expect(allowedTools('child-2')).toBeUndefined();
    removeInstanceLivetestBrowserTools('child-1');
    expect(allowedTools('child-1')).toBeUndefined();
  });
});
