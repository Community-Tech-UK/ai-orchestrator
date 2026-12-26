import { describe, expect, it, vi } from 'vitest';
import { runBrowserCredentialsCli } from './browser-credentials-cli';
import { OrchestratorToolsRpcClient } from './orchestrator-tools-rpc-client';

function result(status: 'pending' | 'approved' | 'denied' | 'expired' = 'pending') {
  return {
    decision: status === 'pending' ? 'requires_user' : 'allowed',
    outcome: status === 'pending' ? 'not_run' : 'succeeded',
    auditId: 'audit-1', requestId: 'request-1',
    data: {
      id: 'request-1', requestId: 'request-1', instanceId: 'instance-1',
      provider: 'codex', profileId: 'profile-1', targetId: 'target-1',
      toolName: 'browser.request_credential_access', action: 'credential_access', actionClass: 'credential',
      origin: 'https://portal.example.com', status, createdAt: 1, expiresAt: 2,
      proposedGrant: {
        mode: 'session', allowedOrigins: [{ scheme: 'https', hostPattern: 'portal.example.com', includeSubdomains: false }],
        allowedActionClasses: ['credential'], allowExternalNavigation: false, autonomous: false,
      },
      credentialAccess: {
        taskScope: 'task-1', sessionName: 'Test session', reason: 'Sign in for this task',
        origin: 'https://portal.example.com', computerName: 'windows-pc', computerId: 'node-1', scope: 'node-1',
        vaultItemRef: 'item-1', itemTitle: 'Portal test login', vaultFolder: 'AIO-Agent',
        moveIntoFolder: false, purposes: ['login'], permission: 'task',
        ...(status === 'approved' ? { authorizationId: 'authorization-1' } : {}),
      },
    },
  };
}

function harness(response: unknown) {
  const call = vi.fn().mockResolvedValue(response);
  const output: string[] = [];
  return { call, output, deps: { client: { call }, stdout: (text: string) => output.push(text) } };
}

const requestArgs = ['request', '--profile', 'profile-1', '--target', 'target-1', '--item', 'Portal test login', '--reason', 'Sign in for this task'];

describe('browser-credentials approved-access CLI', () => {
  it('requests bounded access and reports a real pending reference', async () => {
    const h = harness(result());
    await runBrowserCredentialsCli(requestArgs, h.deps);
    expect(h.call).toHaveBeenCalledWith('orchestrator_tools.browser_credentials.request', {
      profileId: 'profile-1', targetId: 'target-1', item: 'Portal test login', reason: 'Sign in for this task',
    });
    expect(h.output.join('')).toContain('request-1: pending');
    expect(h.output.join('')).toContain('approval in Harness');
    expect(h.output.join('')).not.toContain('Authorization created');
  });

  it('deduplicates only login and totp purposes without allowing an agent lifetime choice', async () => {
    const h = harness(result());
    await runBrowserCredentialsCli([...requestArgs, '--purpose', 'login', '--purpose', 'login', '--purpose', 'totp'], h.deps);
    expect(h.call.mock.calls[0]?.[1]).toMatchObject({ purposes: ['login', 'totp'] });
    for (const flags of [['--expires-in', '1d'], ['--purpose', 'secret_fill'], ['--move-into-folder'], ['--local']]) {
      const rejected = harness(result());
      await expect(runBrowserCredentialsCli([...requestArgs, ...flags], rejected.deps)).rejects.toThrow();
      expect(rejected.call).not.toHaveBeenCalled();
    }
  });

  it.each(['pending', 'approved', 'denied', 'expired'] as const)('reports the real %s decision when polling', async (status) => {
    const h = harness(result(status));
    await runBrowserCredentialsCli(['status', '--id', 'request-1', '--json'], h.deps);
    expect(h.call).toHaveBeenCalledWith('orchestrator_tools.browser_credentials.status', { requestId: 'request-1' });
    expect(JSON.parse(h.output.join('')).data.status).toBe(status);
  });

  it('cancels the existing request instead of creating a new authorization', async () => {
    const h = harness(result('denied'));
    await runBrowserCredentialsCli(['cancel', '--id', 'request-1'], h.deps);
    expect(h.call).toHaveBeenCalledWith('orchestrator_tools.browser_credentials.cancel', { requestId: 'request-1' });
    expect(h.output.join('')).toContain('request-1: denied');
  });

  it('rejects mismatched approval and polling references', async () => {
    const response = result();
    const h = harness({ ...response, data: { ...response.data, id: 'approval-record-1' } });
    await expect(runBrowserCredentialsCli(requestArgs, h.deps)).rejects.toThrow(/Malformed credential access/);
    expect(h.output).toEqual([]);
  });

  it('refuses manual handoffs and approved requests with no completed authorization', async () => {
    const manual = result('approved');
    const noMetadata = { ...manual, data: { ...manual.data, credentialAccess: undefined } };
    const noAuthorization = { ...manual, data: { ...manual.data, credentialAccess: { ...manual.data.credentialAccess, authorizationId: undefined } } };
    for (const response of [noMetadata, noAuthorization]) {
      const h = harness(response);
      await expect(runBrowserCredentialsCli(['status', '--id', 'request-1'], h.deps)).rejects.toThrow(/Malformed credential access/);
      expect(h.output).toEqual([]);
    }
  });

  it('rejects responses carrying unexpected credential fields without printing them', async () => {
    const response = result();
    const h = harness({ ...response, data: { ...response.data, password: 'PLACEHOLDER_PASSWORD' } });
    await expect(runBrowserCredentialsCli(requestArgs, h.deps)).rejects.toThrow(/Malformed credential access/);
    expect(h.output).toEqual([]);
  });

  it('asks for a new agent-owned login without an item and points at create_agent_credential', async () => {
    const response = result();
    const { vaultItemRef: _ref, itemTitle: _title, ...access } = response.data.credentialAccess;
    const h = harness({ ...response, data: { ...response.data, credentialAccess: { ...access, purposes: ['register'] } } });
    await runBrowserCredentialsCli(['request', '--profile', 'profile-1', '--target', 'target-1', '--purpose', 'register',
      '--origin', 'https://dashboard.example.com', '--reason', 'Create a monitoring account'], h.deps);
    expect(h.call).toHaveBeenCalledWith('orchestrator_tools.browser_credentials.request', {
      profileId: 'profile-1', targetId: 'target-1', origin: 'https://dashboard.example.com',
      reason: 'Create a monitoring account', purposes: ['register'],
    });
    expect(h.output.join('')).toContain('Retry browser.create_agent_credential only when approved');
  });

  it('refuses register mixed with an item or another purpose before calling Harness', async () => {
    for (const extra of [['--item', 'Portal test login'], ['--purpose', 'login']]) {
      const h = harness(result());
      await expect(runBrowserCredentialsCli(['request', '--profile', 'profile-1', '--target', 'target-1',
        '--purpose', 'register', '--reason', 'Create a monitoring account', ...extra], h.deps)).rejects.toThrow();
      expect(h.call).not.toHaveBeenCalled();
    }
  });

  describe('one named vault field', () => {
    const fieldArgs = [...requestArgs, '--purpose', 'secret_fill', '--field', 'Portal recovery phrase', '--selector', '#userIdentificationAnswer'];
    const fieldResult = (status: 'pending' | 'approved') => {
      const base = result(status);
      return { ...base, data: { ...base.data, credentialAccess: { ...base.data.credentialAccess, purposes: ['secret_fill'], secretField: { name: 'Portal recovery phrase', selector: '#userIdentificationAnswer' } } } };
    };

    it('asks with names only and points at browser.fill_secret', async () => {
      const h = harness(fieldResult('pending'));
      await runBrowserCredentialsCli(fieldArgs, h.deps);
      expect(h.call).toHaveBeenCalledExactlyOnceWith('orchestrator_tools.browser_credentials.request', {
        profileId: 'profile-1', targetId: 'target-1', item: 'Portal test login', reason: 'Sign in for this task',
        purposes: ['secret_fill'], fieldName: 'Portal recovery phrase', selector: '#userIdentificationAnswer',
      });
      expect(h.output.join('')).toContain('Retry browser.fill_secret (vaultItemRef item-1');
    });

    it('says what to retry once approved', async () => {
      const h = harness(fieldResult('approved'));
      await runBrowserCredentialsCli(['status', '--id', 'request-1'], h.deps);
      expect(h.output.join('')).toContain('Retry browser.fill_secret');
    });

    it.each([
      ['no field', fieldArgs.filter((arg) => arg !== '--field' && arg !== 'Portal recovery phrase')],
      ['no selector', fieldArgs.slice(0, -2)],
      ['a value', [...fieldArgs, '--value', 'TEST_ONLY_PLACEHOLDER']],
      ['a second purpose', [...fieldArgs, '--purpose', 'login']],
      ['a field without the purpose', [...requestArgs, '--field', 'Portal recovery phrase', '--selector', '#answer']],
    ])('refuses %s before calling Harness', async (_case, args) => {
      const h = harness(fieldResult('pending'));
      await expect(runBrowserCredentialsCli(args, h.deps)).rejects.toThrow();
      expect(h.call).not.toHaveBeenCalled();
    });

    it('explains a refused bank, card, tax, policy or ID field', async () => {
      const h = harness({ decision: 'denied', outcome: 'not_run', auditId: 'audit-1', reason: 'secret_category_not_allowed', data: null });
      await expect(runBrowserCredentialsCli(fieldArgs, h.deps)).rejects.toThrow(/Ask James to enter this value himself/);
    });

    it.each([
      ['secret_field_needs_shared_tab', /Use a shared Chrome tab/],
      ['secret_field_needs_tab_lock', /Ask him to switch it on/],
    ])('explains %s', async (reason, advice) => {
      const h = harness({ decision: 'denied', outcome: 'not_run', auditId: 'audit-1', reason, data: null });
      await expect(runBrowserCredentialsCli(fieldArgs, h.deps)).rejects.toThrow(advice);
    });

    it('documents the request in the help', async () => {
      const h = harness(null);
      await runBrowserCredentialsCli(['--help'], h.deps);
      expect(h.output.join('')).toContain('--purpose secret_fill');
      expect(h.output.join('')).toContain('--field <exact field name>');
    });
  });

  it('says plainly that it needs a Harness session when run from an ordinary terminal', async () => {
    const output: string[] = [];
    const deps = { client: new OrchestratorToolsRpcClient({ env: {} }), stdout: (text: string) => output.push(text) };
    for (const args of [requestArgs, ['authorize', '--node', 'node-1', '--origin', 'https://a.example', '--purpose', 'register',
      '--vault-folder', 'AIO-Agent', '--expires-in', '90d']]) {
      const error = await runBrowserCredentialsCli(args, deps).then(() => undefined, (caught: unknown) => caught as Error);
      expect(error?.message).toBe('This command only works inside a Harness agent session. To grant a permission yourself, '
        + 'use Browser Gateway > Permissions in Harness.');
      expect(error?.message).not.toContain('parent socket');
    }
    expect(output).toEqual([]);
  });
});
