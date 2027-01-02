import { beforeEach, describe, expect, it } from 'vitest';
import type { McpServerToolDefinition } from './mcp-server-tools';
import { McpServer } from './mcp-server';
import { createBrowserMcpTools } from '../browser-gateway/browser-mcp-tools';
import { createDeferredBrowserMcpTools, measureToolSchemaBytes } from '../browser-gateway/browser-mcp-deferral';
import { createStableBrowserMcpTools } from '../browser-gateway/browser-mcp-stable-tools';
import { createOrchestratorToolsForwarderTools } from './orchestrator-tools-mcp-forwarder';
import { createDeferredOrchestratorTools, measureOrchestratorToolSchemaBytes } from './orchestrator-mcp-deferral';
import { createStableOrchestratorTools } from './orchestrator-mcp-stable-tools';

const client = { call: async () => ({}) };
const all = () => createOrchestratorToolsForwarderTools(client, { sessionMessagingEnabled: true });
const deferred = (remoteWorkersConnected: boolean) => createDeferredOrchestratorTools(all(), { onReveal: () => undefined, remoteWorkersConnected });
const stable = (remoteWorkersConnected: boolean) => createStableOrchestratorTools(all(), { remoteWorkersConnected });
// Initial advertised-byte ceilings are measured after server registration,
// including annotations and receipt paging schemas. Rounded to 1 KiB. Any
// later increase requires a reason comment and review of the added tool bytes.
const BUDGET = {
  // Main added browser.handle_dialog during integration: 71,707 advertised
  // bytes including its approval schema; round up to the next 1 KiB as above.
  // Nov-15: four reference-only Codex device-login tools bring the measured full
  // surface to 75,377 bytes. Existing tools retain their separate ceiling below.
  // Nov-17: browser.recover_secret_observation lets agents ask the user to restore
  // access, which the popup-only reset never allowed (76,667 bytes measured); it has its own ceiling
  // below. Next 1 KiB ceiling is 76,800.
  // Nov-22: browser.request_credential_access accepts purpose `register` with an optional `origin` (one-click
  // approval for browser.create_agent_credential; descriptions trimmed to ~230 bytes): 76,983 bytes; next 1 KiB
  // ceiling is 77,824.
  browserFull: { bytes: 77824, render: () => createBrowserMcpTools(client), measure: measureToolSchemaBytes },
  browserDeferred: { bytes: 12288, render: () => createDeferredBrowserMcpTools(client, { onReveal: () => undefined }), measure: measureToolSchemaBytes },
  browserStable: { bytes: 12288, render: () => createStableBrowserMcpTools(client), measure: measureToolSchemaBytes },
  // Nov-07: plan_queue_report_ready (the worker completion report, roughly 2 KB of schema)
  // takes the full set to 74,770 bytes; next 1 KiB ceiling is 75,776.
  // Nov-08: main's land-anyway change and step 5.2 (finding kind and missing, deferred_checks, criteria_total on
  // plan_queue_report_verdict, descriptions already trimmed) together measure 76,140 bytes; next 1 KiB ceiling is 76,800.
  // Nov-09: the work-source layer adds `workspace` on plan_queue_start (the saved-folder start) and `sourceRef` on the
  // triage items of plan_queue_report_triage (a source's own reference, alongside documentPath), which takes the full
  // set to 76,866 bytes; next 1 KiB ceiling is 77,824.
  // Nov-14: live-test capability repair adds four tools (report_capability_gap/_check/_probe and
  // authorize_capability_repairs), the recheck-readiness control and capability_gaps on the worker report:
  // 84,986 bytes; next 1 KiB ceiling is 84,992.
  // Nov-16: install_test_browser_extension and restore_test_browser_extension (leased test build of the browser
  // extension on a browser computer) add 1,330 bytes.
  // Nov-17: `stale_plan_text` on plan_queue_report_ready and plan_queue_report_verdict (one shared, trimmed schema), so
  // agents can say which plan sentence a change made directly on main overtook: 85,415 bytes.
  // Nov-21 (merge): those plus the optional `effort` on the plan_queue route choice (+1,008 bytes): 88,404 bytes;
  // next 1 KiB ceiling is 89,088.
  // Nov-27: `account_trial` (reserve accounts, start a chat on a chosen account, release; one tool with an action
  // field, descriptions already trimmed) adds about 2 KB: 90,390 bytes; next 1 KiB ceiling is 90,624.
  // Nov-29: `account_trial` read and stop (read or stop one session of your own lease) add 511 bytes: 90,901 bytes;
  // next 1 KiB ceiling is 91,136.
  // Nov-29 (later): `account_trial` send (a follow-up user message to one of your lease's sessions) adds 220 bytes:
  // 91,121 bytes, still under the same 1 KiB ceiling of 91,136.
  // Nov-26 (merge): four plan_queue_livetest_child_* tools (start/read/message/remove: a live-test worker's disposable
  // hardened session, answered in the same turn, descriptions trimmed) on top of the above: 93,550 bytes; next 1 KiB
  // ceiling is 94,208.
  // Dec-09: `skipWhenUnchanged` on create_automation and update_automation (a built-in folder or web page test that
  // decides whether a scheduled run starts the AI; descriptions kept short) takes the full set to 94,494 bytes
  // (about 93,570 before); next 1 KiB ceiling is 95,232.
  // Dec-09 (later, leaner sessions Step 7): the missing-tool rules moved out of every queue prompt into the description of
  // plan_queue_report_capability_gap (470 to 1,801 characters, under the 2,048 Claude Code keeps), which takes the full
  // set to 96,244 bytes (+1,750); next 1 KiB ceiling is 96,256. The deferred and stable lists hold only core tools and
  // did not move (measured 9,147 / 3,196 and 9,457 / 3,506 against unchanged ceilings).
  // Dec-09 (later): `probe_test_browser_unshared_tab` (open a URL in a new tab of a disposable worker's test-owned
  // browser and read what the extension recorded; description kept short) adds about 1 KB on top of the above: 97,270
  // bytes.
  // Dec-10 (merge): `send_node_input` (a follow-up prompt to an instance started with run_on_node; two short
  // fields, one description) plus its mention in the run_on_node and remote-node hints adds about 1,018 bytes
  // on top of the above: 97,262 bytes; next 1 KiB ceiling is 97,280.
  // Dec-10 (scheduled jobs Step 7): `until` (the last day a repeating job may run) on create_automation and
  // update_automation, one shared short description, adds about 250 bytes: 97,512 bytes; next 1 KiB ceiling is 98,304.
  // Dec-10 (capability repair): `approve_tools` on plan_queue_livetest_child_start (the install/restore tools a live-test
  // child may call, one short description) adds 321 bytes (about 97,833 with the line above, measured separately on each side).
  // Dec-10 (queue keeps going Step 11): `put-checker-back` on plan_queue_control (the action name, a `provider` property and one
  // sentence of the description, so a chat can put a left-out reviewer back) adds 232 bytes. All merged: about 98,065 bytes
  // (computed; the test below checks the ceiling); next 1 KiB ceiling is 98,304. The deferred and stable lists hold only core
  // tools and did not move.
  // Dec-10 (queue keeps going Step 15): `window_ends_at` on plan_queue_start (the local time Harness ends a livetests run on its
  // own; one short description, no pattern: the tool's own check refuses a malformed time) adds about 295 bytes: 98,360 bytes
  // measured on its own; next 1 KiB ceiling is 99,328.
  // Dec-10 (scheduled jobs Step 9): `decisionNote` on update_automation (one short sentence the agent sends with a new prompt,
  // shown to the user once with a button to put the job back; one description) adds about 336 bytes: 98,401 bytes measured
  // on its own. Both merged (Dec-10): about 98,696 bytes (computed; the test below checks the ceiling); next 1 KiB ceiling
  // is 99,328.
  // Dec-11 (merge): those plus `probe_test_browser_unshared_tab` (about 1 KB, above): 99,738 bytes measured; next 1 KiB
  // ceiling is 100,352. The deferred and stable lists hold only core tools and did not move.
  // Dec-11 (capability probe): list_remote_nodes names extensionRelay.installRecord (Chrome's own record of the unpacked
  // Harness extension) in its description, +about 190 bytes, which takes the deferred connected list (it holds
  // list_remote_nodes) from about 10,210 to 10,401 bytes; next 1 KiB ceiling is 10,752. Full list: 99,738 measured before,
  // still under its ceiling.
  // 13 Dec 2026 (agent connector sign-in): six connector tools (status, sign in, its status and cancel, add, call) add
  // 3,513 bytes; the full list measures 103,829 bytes; next 1 KiB ceiling is 104,448. They are not core tools, so the
  // deferred and stable lists did not move.
  // 19 Dec 2026 (capability repair): `codex_test_profile` (a live-test campaign's own named Codex profile: create, status,
  // claim, remove; one tool with an action field, description trimmed) adds about 1,300 bytes; the full list measures
  // 105,129 bytes; next 1 KiB ceiling is 105,472. The deferred and stable lists did not move.
  // Dec-24: start_project_session adds about 1,170 bytes for its four required inputs and retry guidance.
  // About 105,036 bytes, rounded to the next KiB. Both compact lists keep the existing ceilings.
  // Dec-25 (Plan Queue readiness): one list_remote_nodes sentence naming planQueueJobs, about 125 bytes, takes the full list
  // from about 105,470 to 105,590 bytes. Both compact lists keep the existing ceilings.
  // 25 Dec 2026 (Set aside follow-up): `plan_queue_set_aside_report`, `item_ids` on plan_queue_set_aside and
  // `corrects_item_id` on plan_queue_start add about 3,000 bytes: 108,048 measured; next 1 KiB ceiling is 108,544.
  // None is a core tool, so the deferred and stable lists did not move.
  // 28 Dec 2026 (taking over sorting): `plan_queue_set_aside_take_over` and `plan_queue_set_aside_answer` add about 1,430
  // bytes: 109,475 measured; next 1 KiB ceiling is 109,568. Neither is a core tool.
  // 28 Dec 2026 (merge): the planQueueJobs sentence was shortened to fit under 109,568 with those two tools.
  // 29 Dec 2026 (merge): those plus `codex_test_profile` (1,482 bytes) measure 111,048 bytes; next 1 KiB ceiling is
  // 111,616.
  // 29 Dec 2026 (merge): `rerun_specs` on plan_queue_report_ready (spec files a worker asks Harness to run on the computer
  // where a check failed; one description) adds 292 bytes: 111,124 measured (110,832 without it), so the ceiling stays.
  // 29 Dec 2026 (central email watching): six mail tools (wait, its status and cancel, matches, read one, acknowledge) add
  // 4,276 bytes with their patterns left out: 115,324 measured; next 1 KiB ceiling is 115,712. None is a core tool, so the
  // deferred and stable lists did not move.
  // 30 Dec 2026 (merge): `rerun_specs` and the six mail tools together: 115,630 measured, so the ceiling stays 115,712.
  // Jan 2, Windows jobs. The new deferred tool includes the resource bounds and both hashes.
  // Measured 116,535 bytes after trimming the date schema and remote-agent hint. Keep the prior
  // ceiling for all other tools and round the combined list to the next KiB.
  orchestratorBeforeWindowsJobs: { bytes: 115712, render: () => all().filter(tool => tool.name !== 'windows_job'), measure: measureOrchestratorToolSchemaBytes },
  orchestratorFull: { bytes: 116736, render: all, measure: measureOrchestratorToolSchemaBytes },
  orchestratorDeferredConnected: { bytes: 10752, render: () => deferred(true), measure: measureOrchestratorToolSchemaBytes },
  orchestratorDeferredOffline: { bytes: 4096, render: () => deferred(false), measure: measureOrchestratorToolSchemaBytes },
  orchestratorStableConnected: { bytes: 11264, render: () => stable(true), measure: measureOrchestratorToolSchemaBytes },
  orchestratorStableOffline: { bytes: 5120, render: () => stable(false), measure: measureOrchestratorToolSchemaBytes },
};

describe('advertised tool schema byte budgets', () => {
  beforeEach(() => McpServer._resetForTesting());

  it('keeps pre-dialog browser schemas within the documented credential extension', async () => {
    const server = McpServer.getInstance();
    server.registerTools(createBrowserMcpTools(client));
    const advertised = await server.handleRequest({ method: 'tools/list' }) as { tools: McpServerToolDefinition[] };
    const dialog = advertised.tools.filter(tool => tool.name === 'browser.handle_dialog');
    expect(dialog).toHaveLength(1);
    const deviceLogin = advertised.tools.filter(tool => tool.name.endsWith('_device_login'));
    expect(deviceLogin).toHaveLength(4);
    expect(measureToolSchemaBytes(deviceLogin)).toBeLessThanOrEqual(4096);
    // The new approval-aware tool accounts for 1,435 bytes. The rest still
    // newer HEAD also adds 817 bytes for email-code sender authorization and
    // one-use code submission guidance. Its next 1 KiB ceiling is 71,680;
    // device-login tools are measured separately, preserving this older ceiling.
    expect(measureToolSchemaBytes(dialog)).toBeLessThanOrEqual(1536);
    const recovery = advertised.tools.filter(tool => tool.name === 'browser.recover_secret_observation');
    expect(recovery).toHaveLength(1);
    expect(measureToolSchemaBytes(recovery)).toBeLessThanOrEqual(1536);
    expect(measureToolSchemaBytes(advertised.tools.filter(tool =>
      tool.name !== 'browser.handle_dialog' && tool.name !== 'browser.recover_secret_observation'
      && !tool.name.endsWith('_device_login')))).toBeLessThanOrEqual(71680);
  });

  it.each(Object.entries(BUDGET))('%s stays within its measured ceiling', async (_surface, entry) => {
    const tools = entry.render();
    const server = McpServer.getInstance();
    server.registerTools(tools);
    const advertised = await server.handleRequest({ method: 'tools/list' }) as { tools: McpServerToolDefinition[] };
    expect(advertised.tools.every(tool => typeof tool.annotations?.readOnlyHint === 'boolean')).toBe(true);
    const measured = entry.measure(advertised.tools);
    expect(measured).toBe(advertised.tools.reduce((bytes, tool) => bytes + Buffer.byteLength(JSON.stringify(tool), 'utf8'), 0));
    expect(measured).toBeLessThanOrEqual(entry.bytes);
  });
});
