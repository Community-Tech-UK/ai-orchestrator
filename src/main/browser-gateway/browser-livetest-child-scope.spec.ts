import { describe, expect, it } from 'vitest';
import type { BrowserTarget } from '@contracts/types/browser';
import type { WorkerNodeInfo } from '../../shared/types/worker-node.types';
import { LIVETEST_CHILD_BROWSER_TOOLS, type LivetestChildBrowserTool } from '../mcp/livetest-child-tool-approval';
import { scopeLivetestChildBrowserRequest, type LivetestChildBrowserScopeDeps } from './browser-livetest-child-scope';

const node = (id: string, name: string): WorkerNodeInfo => ({ id, name, status: 'connected' } as WorkerNodeInfo);
const target = (id: string, nodeId?: string): BrowserTarget => ({ id, profileId: `profile-${id}`, nodeId, mode: 'existing-tab', driver: 'extension', status: 'open', lastSeenAt: 0 } as unknown as BrowserTarget);
/** The two fields every tab tool names its tab with. */
const tab = (id: string): { profileId: string; targetId: string } => ({ profileId: `profile-${id}`, targetId: id });

const deps: LivetestChildBrowserScopeDeps = {
  getGrant: () => [],
  getConnectedNodes: () => [node('n-pc', 'windows-pc'), node('n-mac', 'ct-test-mac'), node('n-other', 'noah-laptop')],
  listTargets: () => [target('t-pc', 'n-pc'), target('t-mac', 'n-mac'), target('t-other', 'n-other'), target('t-local')],
};
const ALL: readonly LivetestChildBrowserTool[] = LIVETEST_CHILD_BROWSER_TOOLS;
const check = (method: string, payload: Record<string, unknown>, granted: readonly LivetestChildBrowserTool[] = ALL) =>
  () => scopeLivetestChildBrowserRequest(method, payload, granted, deps);

describe('scopeLivetestChildBrowserRequest', () => {
  describe('computer-choosing methods', () => {
    it.each(['windows-pc', 'ct-test-mac', 'Windows-PC', 'CT Test Mac'])('lets the child open and list on the test computer "%s"', (computer) => {
      expect(check('browser.find_or_open', { computer, url: 'https://example.test' })).not.toThrow();
      expect(check('browser.list_targets', { computer })).not.toThrow();
    });

    it.each([
      ['its name', { computer: 'CT Test Mac' }],
      ['its node id', { nodeId: 'n-mac' }],
      ['both', { computer: 'ct-test-mac', nodeId: 'n-mac' }],
    ])('passes on the node id approved, whether the child gave %s', (_name, naming) => {
      expect(check('browser.find_or_open', { url: 'https://example.test', ...naming })()).toEqual({ url: 'https://example.test', nodeId: 'n-mac' });
    });

    it('lets the child name a test computer by its node id', () => {
      expect(check('browser.find_or_open', { nodeId: 'n-pc', url: 'https://example.test' })).not.toThrow();
      expect(check('browser.find_or_open', { nodeId: 'n-pc', computer: 'windows-pc' })).not.toThrow();
    });

    it.each([
      ['no computer at all (the router would pick one, possibly this Mac)', {}],
      ['this Mac', { computer: 'local' }],
      ['the coordinator alias', { computer: 'coordinator' }],
      ['another connected worker', { computer: 'noah-laptop' }],
      ['another worker by node id', { nodeId: 'n-other' }],
      ['a computer that is not connected', { computer: 'ghost' }],
      ['a node id that is not connected', { nodeId: 'n-ghost' }],
      ['a test computer name with a different node id', { computer: 'windows-pc', nodeId: 'n-mac' }],
      ['a test computer name with another worker\'s node id', { computer: 'windows-pc', nodeId: 'n-other' }],
      ['this Mac with a test computer\'s node id', { computer: 'local', nodeId: 'n-pc' }],
      ['an empty computer', { computer: '' }],
      ['a non-string computer', { computer: 7 }],
    ])('refuses %s', (_name, payload) => {
      expect(check('browser.find_or_open', { url: 'https://example.test', ...payload })).toThrow(/browser_livetest_child_scope/);
      expect(check('browser.list_targets', payload)).toThrow(/browser_livetest_child_scope/);
    });

    it('refuses a name that matches two connected computers rather than choosing one', () => {
      const twin: LivetestChildBrowserScopeDeps = { ...deps, getConnectedNodes: () => [node('a', 'windows-pc'), node('b', 'Windows PC')] };
      expect(() => scopeLivetestChildBrowserRequest('browser.find_or_open', { computer: 'windows-pc' }, ALL, twin)).toThrow(/more than one/);
    });
  });

  describe('tab methods', () => {
    it.each(['browser.query_elements', 'browser.request_credential_access', 'browser.fill_credential', 'browser.snapshot', 'browser.screenshot'])('allows %s on a tab on a test computer', (method) => {
      expect(check(method, tab('t-pc'))).not.toThrow();
      expect(check(method, tab('t-mac'))).not.toThrow();
    });

    it.each([
      ['a tab on another worker', tab('t-other')],
      ['a tab on this Mac', tab('t-local')],
      ['an unknown tab', tab('t-ghost')],
      ['no tab', {}],
      ['a test computer tab under another profile', { profileId: 'p-1', targetId: 't-pc' }],
      ['a tab with no profile', { targetId: 't-pc' }],
      ['a profile instead of a tab', { profileId: 'p-1' }],
    ])('refuses a request naming %s', (_name, payload) => {
      expect(check('browser.fill_credential', payload)).toThrow(/browser_livetest_child_scope/);
      expect(check('browser.query_elements', payload)).toThrow(/browser_livetest_child_scope/);
    });

    it('refuses a tab whose computer has since disconnected', () => {
      const gone: LivetestChildBrowserScopeDeps = { ...deps, getConnectedNodes: () => [node('n-mac', 'ct-test-mac')] };
      expect(() => scopeLivetestChildBrowserRequest('browser.query_elements', tab('t-pc'), ALL, gone)).toThrow(/not on windows-pc or ct-test-mac/);
    });
  });

  describe('which methods', () => {
    it.each([
      'browser.evaluate', 'browser.navigate', 'browser.click', 'browser.type', 'browser.fill_form', 'browser.fill_secret', 'browser.fill_http_auth',
      'browser.close_tab', 'browser.close_matching', 'browser.request_grant', 'browser.request_user_login', 'browser.fill_device_login',
      'browser.start_device_login', 'browser.create_agent_credential', 'browser.upload_file', 'browser.download_file', 'browser.checkpoint_save',
      'browser.open_profile', 'browser.recover_extension', 'browser.nonexistent',
    ])('refuses %s, which was not granted', (method) => {
      expect(check(method, { ...tab('t-pc'), computer: 'windows-pc' })).toThrow(/is not available to it/);
    });

    it('allows only what was granted, not the rest of the five', () => {
      const only: readonly LivetestChildBrowserTool[] = ['browser.find_or_open'];
      expect(check('browser.find_or_open', { computer: 'windows-pc' }, only)).not.toThrow();
      expect(check('browser.fill_credential', tab('t-pc'), only)).toThrow(/given only browser\.find_or_open/);
      expect(check('browser.list_targets', { computer: 'windows-pc' }, only)).toThrow(/is not available/);
    });

    it('keeps the read tools every Claude session has, still scoped to the test computers', () => {
      expect(check('browser.health', {}, ['browser.find_or_open'])).not.toThrow();
      expect(check('browser.get_audit_log', {}, ['browser.find_or_open'])).not.toThrow();
      expect(check('browser.snapshot', tab('t-pc'), ['browser.find_or_open'])).not.toThrow();
      expect(check('browser.screenshot', tab('t-local'), ['browser.find_or_open'])).toThrow(/not on windows-pc or ct-test-mac/);
    });

    it('lets the forwarder keep its own tool list', () => {
      for (const method of ['browser.tool_reveal_get', 'browser.tool_reveal_record', 'browser.report_tool_surface']) {
        expect(check(method, {})).not.toThrow();
      }
    });
  });
});
