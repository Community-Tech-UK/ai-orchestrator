import { describe, expect, it } from 'vitest';
import { LivetestChildStartArgsSchema } from './plan-queue-livetest-child-tools';
import { approvableToolsIn, approvedToolsOf, LIVETEST_CHILD_APPROVED_TOOLS_KEY } from './livetest-child-tool-approval';

describe('livetest child tool approval', () => {
  const start = { provider: 'codex', task: 'Call install, then restore.' };

  it('accepts only the install and restore tools in approve_tools', () => {
    expect(LivetestChildStartArgsSchema.parse({ ...start, approve_tools: ['install_test_browser_extension', 'restore_test_browser_extension'] }).approve_tools)
      .toEqual(['install_test_browser_extension', 'restore_test_browser_extension']);
    expect(LivetestChildStartArgsSchema.parse(start).approve_tools).toBeUndefined();
    for (const bad of [['run_on_node'], ['install_test_browser_extension', 'set_setting'], [], ['install_test_browser_extension', 'install_test_browser_extension', 'restore_test_browser_extension'], '*', 'install_test_browser_extension']) {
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
});
