import { describe, expect, it } from 'vitest';
import { LivetestChildStartArgsSchema } from './plan-queue-livetest-child-tools';
import { createBrowserMcpTools } from '../browser-gateway/browser-mcp-tools';
import {
  approvableBrowserToolsIn, approvableToolsIn, approvedBrowserToolsOf, approvedToolsOf, claudeBrowserToolName,
  LIVETEST_CHILD_APPROVED_BROWSER_TOOLS_KEY, LIVETEST_CHILD_APPROVED_TOOLS_KEY, LIVETEST_CHILD_BROWSER_TOOLS,
} from './livetest-child-tool-approval';

describe('livetest child tool approval', () => {
  const start = { provider: 'codex', task: 'Call install, then restore.' };

  it('accepts only the install and restore tools in approve_tools', () => {
    expect(LivetestChildStartArgsSchema.parse({ ...start, approve_tools: ['install_test_browser_extension', 'restore_test_browser_extension'] }).approve_tools)
      .toEqual(['install_test_browser_extension', 'restore_test_browser_extension']);
    expect(LivetestChildStartArgsSchema.parse(start).approve_tools).toBeUndefined();
    for (const bad of [['run_on_node'], ['install_test_browser_extension', 'set_setting'], [], '*', 'install_test_browser_extension']) {
      expect(LivetestChildStartArgsSchema.safeParse({ ...start, approve_tools: bad }).success).toBe(false);
    }
  });

  it('reads the grant back from metadata, dropping anything it does not recognise', () => {
    expect(approvedToolsOf(undefined)).toEqual([]);
    expect(approvedToolsOf({})).toEqual([]);
    expect(approvedToolsOf({ [LIVETEST_CHILD_APPROVED_TOOLS_KEY]: 'install_test_browser_extension' })).toEqual([]);
    expect(approvedToolsOf({ [LIVETEST_CHILD_APPROVED_TOOLS_KEY]: ['restore_test_browser_extension', 'run_on_node', 7, 'restore_test_browser_extension'] }))
      .toEqual(['restore_test_browser_extension']);
    expect(approvableToolsIn(['exec_on_node'])).toEqual([]);
  });

  it('accepts exactly the five browser tools a sign-in check needs, and no other gateway tool', () => {
    const tools = ['browser.find_or_open', 'browser.request_credential_access', 'browser.query_elements', 'browser.fill_credential', 'browser.list_targets'];
    expect(LivetestChildStartArgsSchema.parse({ ...start, approve_tools: tools }).approve_tools).toEqual(tools);
    for (const refused of ['browser.evaluate', 'browser.navigate', 'browser.click', 'browser.type', 'browser.request_grant', 'browser.fill_secret', 'browser.fill_device_login', 'browser.close_tab', 'find_or_open']) {
      expect(LivetestChildStartArgsSchema.safeParse({ ...start, approve_tools: [refused] }).success).toBe(false);
    }
  });

  it('keeps the two families apart: each reader sees only its own tools', () => {
    const mixed = ['install_test_browser_extension', 'browser.find_or_open', 'run_on_node', 'browser.evaluate'];
    expect(approvableToolsIn(mixed)).toEqual(['install_test_browser_extension']);
    expect(approvableBrowserToolsIn(mixed)).toEqual(['browser.find_or_open']);
    expect(approvedBrowserToolsOf(undefined)).toEqual([]);
    expect(approvedBrowserToolsOf({ [LIVETEST_CHILD_APPROVED_TOOLS_KEY]: ['browser.find_or_open'] })).toEqual([]);
    expect(approvedBrowserToolsOf({ [LIVETEST_CHILD_APPROVED_BROWSER_TOOLS_KEY]: ['browser.list_targets', 'browser.evaluate', 'browser.list_targets'] })).toEqual(['browser.list_targets']);
  });

  it('names each browser tool the way Claude sees the real gateway catalog', () => {
    const catalog = createBrowserMcpTools({ call: async () => { throw new Error('not called'); } }).map((tool) => tool.name);
    for (const tool of LIVETEST_CHILD_BROWSER_TOOLS) {
      expect(catalog).toContain(tool);
      expect(claudeBrowserToolName(tool)).toBe(`mcp__browser-gateway__${tool.replace('.', '_')}`);
    }
  });
});
