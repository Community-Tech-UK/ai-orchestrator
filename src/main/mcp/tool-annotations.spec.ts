import { beforeEach, describe, expect, it } from 'vitest';
import { createBrowserMcpTools } from '../browser-gateway/browser-mcp-tools';
import { createDesktopMcpTools } from '../desktop-gateway/desktop-mcp-tools';
import { McpServer } from './mcp-server';
import { defaultToolAnnotations } from './tool-annotations';

describe('defaultToolAnnotations', () => {
  // Browser Gateway tools that only read; a hardened Codex session refuses any tool not marked read-only.
  it.each([
    'browser.list_targets', 'browser.preflight_target', 'browser.snapshot', 'browser.accessibility_snapshot',
    'browser.screenshot', 'browser.console_messages', 'browser.network_requests', 'browser.wait_for',
    'browser.query_elements', 'browser.health', 'browser.get_audit_log', 'browser.check_session',
    'browser.assert_persisted', 'browser.write_journal', 'browser.checkpoint_resume',
  ])('marks %s read-only', (name) => {
    expect(defaultToolAnnotations(name)).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });

  it.each([
    'browser.click', 'browser.navigate', 'browser.find_or_open', 'browser.evaluate', 'browser.fill_credential', 'unknown_tool',
    // Classed `read` by the gateway, but they change which tab is selected and restart the extension relay.
    'browser.select_target', 'browser.recover_extension',
    // Same leaf names as Browser Gateway read tools, but not Browser Gateway tools: they keep their own classification.
    'computer.wait_for', 'computer.accessibility_snapshot', 'other.write_journal',
  ])(
    'marks %s as mutating',
    (name) => {
      expect(defaultToolAnnotations(name)).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    },
  );
});

describe('Browser Gateway tools as advertised by the MCP server', () => {
  beforeEach(() => McpServer._resetForTesting());

  it('advertises exactly the reading tools as read-only', async () => {
    const server = McpServer.getInstance();
    server.registerTools(createBrowserMcpTools({ call: async () => ({}) } as never));
    const result = await server.handleRequest({ method: 'tools/list' }) as {
      tools: { name: string; annotations: { readOnlyHint: boolean } }[];
    };
    const readOnly = result.tools.filter(tool => tool.annotations.readOnlyHint).map(tool => tool.name).sort();
    expect(readOnly).toEqual([
      'browser.accessibility_snapshot', 'browser.assert_persisted', 'browser.check_session',
      'browser.checkpoint_resume', 'browser.console_messages', 'browser.get_approval_status',
      'browser.get_audit_log', 'browser.get_campaign',
      'browser.get_credential_access_status', 'browser.health', 'browser.list_campaigns', 'browser.list_grants',
      'browser.list_login_recipes', 'browser.list_targets', 'browser.network_requests', 'browser.preflight_target',
      'browser.query_elements', 'browser.read_device_login', 'browser.screenshot', 'browser.snapshot',
      'browser.wait_for',
      'browser.write_journal',
    ]);
  });
});

describe('desktop tools as advertised by the MCP server', () => {
  beforeEach(() => McpServer._resetForTesting());

  // Browser Gateway read tools are matched by full name, so the desktop server's hints stay as they were (LT-1264 fix).
  it('keeps computer.wait_for and computer.accessibility_snapshot mutating', async () => {
    const server = McpServer.getInstance();
    server.registerTools(createDesktopMcpTools({ call: async () => ({}) }));
    const result = await server.handleRequest({ method: 'tools/list' }) as {
      tools: { name: string; annotations: { readOnlyHint: boolean } }[];
    };
    const readOnly = result.tools.filter(tool => tool.annotations.readOnlyHint).map(tool => tool.name).sort();
    expect(readOnly).toEqual([
      'computer.get_approval_status', 'computer.get_audit_log', 'computer.health', 'computer.list_apps',
      'computer.list_grants', 'computer.query_elements', 'computer.screenshot',
    ]);
  });
});
