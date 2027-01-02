import { describe, expect, it, vi } from 'vitest';
import { createOrchestratorToolsForwarderTools } from './orchestrator-tools-mcp-forwarder';
import { OrchestratorToolsTimeoutError, type OrchestratorToolsRpcClientLike } from './orchestrator-tools-rpc-client';

function stubClient(impl: OrchestratorToolsRpcClientLike['call']): OrchestratorToolsRpcClientLike {
  return { call: impl };
}

describe('createOrchestratorToolsForwarderTools', () => {
  it('exposes the orchestrator MCP tools', () => {
    const tools = createOrchestratorToolsForwarderTools(stubClient(async () => null));
    expect(tools.map((t) => t.name)).toEqual([
      'git_batch_pull',
      'list_remote_nodes',
      'run_on_node',
      'exec_on_node',
      'windows_job',
      'reset_node_connection',
      'issue_remote_node_pairing',
      'install_test_browser_extension',
      'restore_test_browser_extension',
      'probe_test_browser_unshared_tab',
      'send_node_input',
      'list_host_processes',
      'stop_leftover_processes',
      'account_trial',
      'codex_test_profile',
      'connector_status',
      'connector_sign_in',
      'connector_sign_in_status',
      'connector_sign_in_cancel',
      'connector_add',
      'connector_call',
      'read_session',
      'start_project_session',
      'mail_wait',
      'mail_wait_status',
      'mail_wait_cancel',
      'mail_matches',
      'mail_read_match',
      'mail_acknowledge',
      'read_node_output',
      'terminate_node_instance',
      'list_node_files',
      'find_node_files',
      'get_node_file_info',
      'download_from_node',
      'upload_to_node',
      'sync_to_node',
      'sync_from_node',
      'collect_browser_download',
      'list_settings',
      'get_setting',
      'set_setting',
      'reset_setting',
      'update_node_config',
      'automation_result',
      'create_automation',
      'list_automations',
      'delete_automation',
      'update_automation',
      'postpone_automation',
      'request_doc_review',
      'get_doc_review_result',
      'plan_queue_report_capability_gap',
      'plan_queue_report_capability_probe',
      'plan_queue_report_capability_check',
      'plan_queue_authorize_capability_repairs',
      'plan_queue_livetest_child_start',
      'plan_queue_livetest_child_read',
      'plan_queue_livetest_child_message',
      'plan_queue_livetest_child_remove',
      'plan_queue_start',
      'plan_queue_status',
      'plan_queue_answer',
      'plan_queue_control',
      'plan_queue_set_aside_take_over',
      'plan_queue_set_aside',
      'plan_queue_set_aside_clear',
      'plan_queue_set_aside_answer',
      'plan_queue_set_aside_report',
      'plan_queue_report_triage',
      'plan_queue_report_ready',
      'plan_queue_report_verdict',
      'build_release_operational_readiness_report',
      'build_ios_release_plan',
      'build_android_release_plan',
      'build_new_app_setup_plan',
      'generate_play_data_safety_csv',
      'execute_android_play_release',
      'execute_ios_asc_finalization',
      'evidence_list',
      'evidence_search',
      'evidence_read',
      'evidence_compare',
      'evidence_verify',
    ]);
  });

  it('forwards evidence reads without a model-controlled conversation id', async () => {
    const call = vi.fn(async () => ({ evidenceId: 'evidence-1' }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (candidate) => candidate.name === 'evidence_read',
    );

    await tool!.handler({
      evidenceId: 'evidence-1', startByte: 0, endByte: 7, tokenLimit: 512,
    });

    expect(call).toHaveBeenCalledWith('orchestrator_tools.evidence_read', {
      evidenceId: 'evidence-1', startByte: 0, endByte: 7, tokenLimit: 512,
    });
  });

  it('forwards release tool invocations with canonical method names', async () => {
    const call = vi.fn(async () => ({ release: { committed: true } }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'execute_android_play_release',
    );

    const result = await tool!.handler({
      appPath: '/repo/app',
      packageName: 'com.example.app',
      versionCode: 42,
      destinationTrack: 'internal',
      track: 'internal',
      aabPath: '/repo/app/build/app-release.aab',
      playServiceAccountJsonPath: '/creds/play.json',
      keystorePropertiesPath: 'keys/app-upload.keystore.properties',
    });

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.execute_android_play_release', {
      appPath: '/repo/app',
      packageName: 'com.example.app',
      versionCode: 42,
      destinationTrack: 'internal',
      track: 'internal',
      aabPath: '/repo/app/build/app-release.aab',
      playServiceAccountJsonPath: '/creds/play.json',
      keystorePropertiesPath: 'keys/app-upload.keystore.properties',
    });
    expect(result).toEqual({ release: { committed: true } });
  });

  it('exposes concrete release tool input schemas', () => {
    const tools = createOrchestratorToolsForwarderTools(stubClient(async () => null));
    const readinessTool = tools.find((t) => t.name === 'build_release_operational_readiness_report');
    const androidExecuteTool = tools.find((t) => t.name === 'execute_android_play_release');
    const iosExecuteTool = tools.find((t) => t.name === 'execute_ios_asc_finalization');

    expect(readinessTool?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        expectedWorkerVersion: { type: 'string' },
        expectedExtensionVersion: { type: 'string' },
        remoteNodes: { type: 'array' },
        nativeHostRecoveryDrill: { type: 'object' },
        testflightInternalRelease: { type: 'object' },
        playInternalRelease: { type: 'object' },
      },
      required: ['remoteNodes'],
      additionalProperties: false,
    });
    expect(androidExecuteTool?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        appPath: { type: 'string' },
        packageName: { type: 'string' },
        playServiceAccountJsonPath: { type: 'string' },
        keystorePropertiesPath: { type: 'string' },
      },
      required: expect.arrayContaining([
        'appPath',
        'packageName',
        'versionCode',
        'destinationTrack',
        'aabPath',
        'playServiceAccountJsonPath',
        'keystorePropertiesPath',
      ]),
      additionalProperties: false,
    });
    expect(iosExecuteTool?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        appPath: { type: 'string' },
        bundleId: { type: 'string' },
        ascPrivateKeyPath: { type: 'string' },
        usesNonExemptEncryption: { type: 'boolean' },
      },
      required: expect.arrayContaining([
        'appPath',
        'bundleId',
        'archivePath',
        'exportPath',
        'exportOptionsPlist',
        'ipaPath',
        'buildNumber',
        'destination',
        'ascKeyId',
        'ascIssuerId',
        'ascPrivateKeyPath',
        'buildId',
        'usesNonExemptEncryption',
      ]),
      additionalProperties: false,
    });
  });

  it('advertises browserTargetId and overwrite for collect_browser_download', () => {
    const tool = createOrchestratorToolsForwarderTools(stubClient(async () => null)).find(
      (t) => t.name === 'collect_browser_download',
    );

    expect(tool?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        node: { type: 'string' },
        profileId: { type: 'string' },
        browserTargetId: { type: 'string' },
        overwrite: { type: 'boolean' },
      },
      required: ['node'],
      additionalProperties: false,
    });
    expect((tool?.inputSchema['properties'] as Record<string, unknown> | undefined)?.['targetId']).toBeUndefined();
  });

  it('advertises localPath as optional for download_from_node', () => {
    const tool = createOrchestratorToolsForwarderTools(stubClient(async () => null)).find(
      (t) => t.name === 'download_from_node',
    );

    expect(tool?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        node: { type: 'string' },
        remotePath: { type: 'string' },
        localPath: { type: 'string' },
      },
      additionalProperties: false,
    });
    expect(tool?.inputSchema['required']).toEqual(['node', 'remotePath']);
  });

  it('advertises fileTransfer updates for update_node_config', () => {
    const tool = createOrchestratorToolsForwarderTools(stubClient(async () => null)).find(
      (t) => t.name === 'update_node_config',
    );

    expect(tool?.description).toMatch(/fileTransfer/);
    expect(tool?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        fileTransfer: {
          type: 'object',
          properties: {
            enabled: { type: 'boolean' },
            roots: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  label: { type: 'string' },
                  path: { type: 'string' },
                  read: { type: 'boolean' },
                  write: { type: 'boolean' },
                  approvalRequired: { type: 'boolean' },
                },
                required: ['id', 'label', 'path', 'read', 'write'],
                additionalProperties: false,
              },
              maxItems: 64,
            },
            maxFileBytes: { type: 'integer', minimum: 1, maximum: 50 * 1024 * 1024 },
          },
          required: ['enabled'],
          additionalProperties: false,
        },
      },
      required: ['nodeId'],
      additionalProperties: false,
    });
  });

  it('forwards set_setting invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({ ok: true, key: 'theme' }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'set_setting',
    );

    const result = await tool!.handler({ key: 'theme', value: 'light' });

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.settings.set', {
      key: 'theme',
      value: 'light',
    });
    expect(result).toEqual({ ok: true, key: 'theme' });
  });

  it('describes set_setting JSON values without suggesting secret endpoint arrays are writable', () => {
    const tool = createOrchestratorToolsForwarderTools(stubClient(async () => null)).find(
      (t) => t.name === 'set_setting',
    );

    expect(tool?.description).toContain('JSON-backed settings accept real objects');
    expect(tool?.description).not.toContain('arrays/objects');
  });

  it('forwards update_node_config invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({ ok: true }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'update_node_config',
    );

    await tool!.handler({ nodeId: 'windows-pc', extensionRelay: { enabled: true } });

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.node_config.update', {
      nodeId: 'windows-pc',
      extensionRelay: { enabled: true },
    });
  });

  it('forwards delete_automation invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({ id: 'auto-1', name: 'Daily sweep', deleted: true, detachedInstanceIds: [] }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'delete_automation',
    );

    const result = await tool!.handler({ id: 'auto-1' });

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.delete_automation', { id: 'auto-1' });
    expect(result).toEqual({ id: 'auto-1', name: 'Daily sweep', deleted: true, detachedInstanceIds: [] });
  });

  it('forwards update_automation invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({ id: 'auto-1' }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'update_automation',
    );

    await tool!.handler({ id: 'auto-1', enabled: false });

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.update_automation', {
      id: 'auto-1',
      enabled: false,
    });
  });

  it('forwards postpone_automation invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({ id: 'auto-1' }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'postpone_automation',
    );

    await tool!.handler({ id: 'auto-1', delayMinutes: 60 });

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.postpone_automation', {
      id: 'auto-1',
      delayMinutes: 60,
    });
  });

  it('forwards request_doc_review invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({ reviewId: 'rev-1' }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'request_doc_review',
    );

    await tool!.handler({ artifact_path: '.aio-review/plan.html', title: 'Plan review' });

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.request_doc_review', {
      artifact_path: '.aio-review/plan.html',
      title: 'Plan review',
    });
  });

  it('forwards get_doc_review_result invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({ found: true, reviewId: 'rev-1', status: 'pending' }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'get_doc_review_result',
    );

    await tool!.handler({ review_id: 'rev-1' });

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.get_doc_review_result', {
      review_id: 'rev-1',
    });
  });

  it('offers Microsoft calendars only through account connectors', () => {
    const tools = createOrchestratorToolsForwarderTools(stubClient(async () => null));
    expect(tools.filter((candidate) => candidate.name.startsWith('graph_calendar_'))).toEqual([]);
  });

  it('forwards create_automation invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({ id: 'auto-1', name: 'Daily sweep' }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'create_automation',
    );

    const result = await tool!.handler({ name: 'Daily sweep', prompt: 'Review PRs', cron: '0 9 * * 1-5' });

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.create_automation', {
      name: 'Daily sweep',
      prompt: 'Review PRs',
      cron: '0 9 * * 1-5',
    });
    expect(result).toEqual({ id: 'auto-1', name: 'Daily sweep' });
  });

  it('forwards list_automations invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({ count: 0, automations: [] }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'list_automations',
    );

    const result = await tool!.handler({});

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.list_automations', {});
    expect(result).toEqual({ count: 0, automations: [] });
  });

  it('forwards list_remote_nodes invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({ connectedCount: 1, totalCount: 1, nodes: [] }));
    const listTool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'list_remote_nodes',
    );

    const result = await listTool!.handler({});

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.list_remote_nodes', {});
    expect(result).toEqual({ connectedCount: 1, totalCount: 1, nodes: [] });
  });

  it('forwards read_node_output invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({ status: 'idle', done: true, messages: [] }));
    const readTool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'read_node_output',
    );

    const result = await readTool!.handler({ instanceId: 'inst-1', limit: 10 });

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.read_node_output', {
      instanceId: 'inst-1',
      limit: 10,
    });
    expect(result).toEqual({ status: 'idle', done: true, messages: [] });
  });

  it('forwards send_node_input invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({ instanceId: 'inst-1', status: 'busy', started: true }));
    const sendTool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'send_node_input',
    );

    const result = await sendTool!.handler({ instanceId: 'inst-1', message: 'second prompt' });

    expect(call).toHaveBeenCalledWith('orchestrator_tools.send_node_input', {
      instanceId: 'inst-1',
      message: 'second prompt',
    });
    expect(result).toEqual({ instanceId: 'inst-1', status: 'busy', started: true });
  });

  it('rejects malformed send_node_input args before contacting the parent', async () => {
    const call = vi.fn();
    const sendTool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'send_node_input',
    );

    await expect(sendTool!.handler([] as never)).rejects.toThrow(/args must be an object/);
    expect(call).not.toHaveBeenCalled();
  });

  it('rejects malformed read_node_output args before contacting the parent', async () => {
    const call = vi.fn();
    const readTool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'read_node_output',
    );

    await expect(readTool!.handler(null as unknown as Record<string, unknown>)).rejects.toThrow(/must be an object/);
    await expect(readTool!.handler('string' as unknown as Record<string, unknown>)).rejects.toThrow(/must be an object/);
    await expect(readTool!.handler([] as unknown as Record<string, unknown>)).rejects.toThrow(/must be an object/);
    expect(call).not.toHaveBeenCalled();
  });

  it('forwards run_on_node invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({
      instanceId: 'inst-1',
      nodeId: 'node-1',
    }));
    const runTool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'run_on_node',
    );

    const result = await runTool!.handler({
      node: 'windows-pc',
      prompt: 'run the tests',
      requiresAndroid: true,
      androidDeviceKind: 'emulator',
    });

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.run_on_node', {
      node: 'windows-pc',
      prompt: 'run the tests',
      requiresAndroid: true,
      androidDeviceKind: 'emulator',
    });
    expect(result).toEqual({ instanceId: 'inst-1', nodeId: 'node-1' });
  });

  it('forwards exec_on_node argv without rewriting it', async () => {
    const call = vi.fn(async () => ({ exitCode: 7, stdout: '', stderr: 'failed' }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (candidate) => candidate.name === 'exec_on_node',
    )!;
    const payload = {
      node: 'windows-pc', executable: 'fixture.exe',
      args: ['one two', '$literal'], scriptSha256: 'b'.repeat(64), timeoutMs: 1_000,
    };

    await expect(tool.handler(payload)).resolves.toMatchObject({ exitCode: 7 });
    expect(call).toHaveBeenCalledWith('orchestrator_tools.exec_on_node', payload);
    expect(tool.description).toMatch(/shared Chrome.*coordinator/i);
  });

  it('describes machine-targeted requests as remote-node work', () => {
    const runTool = createOrchestratorToolsForwarderTools(stubClient(async () => null)).find(
      (t) => t.name === 'run_on_node',
    );

    expect(runTool?.description).toMatch(/list_remote_nodes/i);
    expect(runTool?.description).not.toMatch(/Noah's laptop/i);
  });

  it('forwards terminate_node_instance invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({
      terminated: [{ instanceId: 'inst-1' }],
      skipped: [],
    }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'terminate_node_instance',
    );

    const result = await tool!.handler({ allIdle: true, node: 'noahlaptop' });

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.terminate_node_instance', {
      allIdle: true,
      node: 'noahlaptop',
    });
    expect(result).toEqual({ terminated: [{ instanceId: 'inst-1' }], skipped: [] });
  });

  it('forwards reset_node_connection invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({ nodeId: 'node-1', nodeName: 'windows-pc', reset: true }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'reset_node_connection',
    );

    const result = await tool!.handler({ node: 'windows-pc' });

    expect(call).toHaveBeenCalledWith('orchestrator_tools.reset_node_connection', { node: 'windows-pc' });
    expect(result).toEqual({ nodeId: 'node-1', nodeName: 'windows-pc', reset: true });
    await expect(tool!.handler([] as unknown as Record<string, unknown>)).rejects.toThrow('must be an object');
  });

  it('forwards issue_remote_node_pairing invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({ command: 'aio-worker pair "<link>"' }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'issue_remote_node_pairing',
    );

    await tool!.handler({ label: 'ct-test-mac' });

    expect(call).toHaveBeenCalledWith('orchestrator_tools.issue_remote_node_pairing', { label: 'ct-test-mac' });
    await expect(tool!.handler([] as unknown as Record<string, unknown>)).rejects.toThrow('must be an object');
  });

  it('forwards host process tools with the canonical method names', async () => {
    const call = vi.fn(async () => ({ ok: true }));
    const tools = createOrchestratorToolsForwarderTools(stubClient(call));
    const list = tools.find((t) => t.name === 'list_host_processes');
    const stop = tools.find((t) => t.name === 'stop_leftover_processes');

    await list!.handler({ limit: 5 });
    await stop!.handler({ pids: [4242], force: true });

    expect(call).toHaveBeenNthCalledWith(1, 'orchestrator_tools.list_host_processes', { limit: 5 });
    expect(call).toHaveBeenNthCalledWith(2, 'orchestrator_tools.stop_leftover_processes', { pids: [4242], force: true });
    await expect(stop!.handler([] as unknown as Record<string, unknown>)).rejects.toThrow('must be an object');
  });

  it('forwards download_from_node invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({ ok: true, sha256: 'a'.repeat(64) }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'download_from_node',
    );

    const result = await tool!.handler({
      node: 'windows-pc',
      remotePath: 'C:\\Users\\James\\Downloads\\file.docx',
      localPath: '_scratch/file.docx',
      overwrite: false,
    });

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.download_from_node', {
      node: 'windows-pc',
      remotePath: 'C:\\Users\\James\\Downloads\\file.docx',
      localPath: '_scratch/file.docx',
      overwrite: false,
    });
    expect(result).toEqual({ ok: true, sha256: 'a'.repeat(64) });
  });

  it('forwards upload_to_node invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({ ok: true, sha256: 'b'.repeat(64) }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'upload_to_node',
    );

    const result = await tool!.handler({
      node: 'windows-pc',
      localPath: '_scratch/file.docx',
      overwrite: false,
    });

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.upload_to_node', {
      node: 'windows-pc',
      localPath: '_scratch/file.docx',
      overwrite: false,
    });
    expect(result).toEqual({ ok: true, sha256: 'b'.repeat(64) });
  });

  it('forwards collect_browser_download invocations with the canonical method name', async () => {
    const call = vi.fn(async () => ({ ok: false, code: 'no_download_candidates' }));
    const tool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'collect_browser_download',
    );

    const result = await tool!.handler({
      node: 'windows-pc',
      fileNameHint: 'invoice',
      extensions: ['.pdf'],
    });

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.collect_browser_download', {
      node: 'windows-pc',
      fileNameHint: 'invoice',
      extensions: ['.pdf'],
    });
    expect(result).toEqual({ ok: false, code: 'no_download_candidates' });
  });

  it('rejects malformed run_on_node args before contacting the parent', async () => {
    const call = vi.fn();
    const runTool = createOrchestratorToolsForwarderTools(stubClient(call)).find(
      (t) => t.name === 'run_on_node',
    );

    await expect(runTool!.handler(null as unknown as Record<string, unknown>)).rejects.toThrow(/must be an object/);
    await expect(runTool!.handler('string' as unknown as Record<string, unknown>)).rejects.toThrow(/must be an object/);
    await expect(runTool!.handler([] as unknown as Record<string, unknown>)).rejects.toThrow(/must be an object/);
    expect(call).not.toHaveBeenCalled();
  });

  it('forwards tool invocations to the RPC client with the canonical method name', async () => {
    const call = vi.fn(async () => ({ summary: 'ok' }));
    const [pullTool] = createOrchestratorToolsForwarderTools(stubClient(call));

    const result = await pullTool!.handler({ root: '/repo', concurrency: 2 });

    expect(call).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledWith('orchestrator_tools.git_batch_pull', {
      root: '/repo',
      concurrency: 2,
    });
    expect(result).toEqual({ summary: 'ok' });
  });

  it('rejects malformed args before contacting the parent', async () => {
    const call = vi.fn();
    const [pullTool] = createOrchestratorToolsForwarderTools(stubClient(call));

    // null / undefined / primitive args should be rejected client-side rather
    // than crossing the wire and consuming a parent rate-limit slot.
    await expect(pullTool!.handler(null as unknown as Record<string, unknown>)).rejects.toThrow(/must be an object/);
    await expect(pullTool!.handler('string' as unknown as Record<string, unknown>)).rejects.toThrow(/must be an object/);
    await expect(pullTool!.handler([] as unknown as Record<string, unknown>)).rejects.toThrow(/must be an object/);
    expect(call).not.toHaveBeenCalled();
  });

  it('surfaces RPC client errors verbatim so the forwarder turns them into JSON-RPC errors', async () => {
    const [pullTool] = createOrchestratorToolsForwarderTools(
      stubClient(async () => {
        throw new Error('parent unavailable');
      }),
    );

    await expect(pullTool!.handler({ root: '/repo' })).rejects.toThrow(/parent unavailable/);
  });

  it('says a queue tool may still have been applied when its request times out', async () => {
    const tools = createOrchestratorToolsForwarderTools(
      stubClient(async () => {
        throw new OrchestratorToolsTimeoutError();
      }),
    );
    const answer = tools.find((t) => t.name === 'plan_queue_answer')!;
    await expect(answer.handler({ item_id: 'item-1', option_id: 'a' })).rejects.toThrow(
      'This may still have been applied. Check the status before retrying.',
    );
  });

  it('passes a queue tool error that is not a timeout through unchanged', async () => {
    const tools = createOrchestratorToolsForwarderTools(
      stubClient(async () => {
        throw new Error('Refused: nope. Do not retry unless the reason above has changed.');
      }),
    );
    const answer = tools.find((t) => t.name === 'plan_queue_answer')!;
    await expect(answer.handler({ item_id: 'item-1', option_id: 'a' })).rejects.toThrow(
      'Refused: nope. Do not retry unless the reason above has changed.',
    );
  });

  it('leaves the client timeout error as it is for a scheduled-job tool', async () => {
    const tools = createOrchestratorToolsForwarderTools(
      stubClient(async () => {
        throw new OrchestratorToolsTimeoutError();
      }),
    );
    const list = tools.find((t) => t.name === 'list_automations')!;
    const failure = list.handler({});
    await expect(failure).rejects.toBeInstanceOf(OrchestratorToolsTimeoutError);
    await expect(failure).rejects.toThrow('orchestrator-tools RPC request timed out');
  });
});
