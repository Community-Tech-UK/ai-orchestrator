import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { EventEmitter } from 'events';
import type { MobilePromptDto } from '../../shared/types/mobile-gateway.types';
import type { PermissionRequest } from '../../shared/types/permission-registry.types';
import { PermissionRegistry } from '../orchestration/permission-registry';
import { routeErrorStatus } from './mobile-gateway-http-utils';
import {
  MobileGatewayProtectedApprovalHandlers,
  createLiveProtectedApprovalSource,
  projectProtectedPrompt,
} from './mobile-gateway-protected-approval-handlers';
import { MobileGatewayPromptStore, isOwnerOnlyPrompt } from './mobile-gateway-prompt-store';
import { MobileGatewayHomeBaseHandlers } from './mobile-gateway-home-base-handlers';

function request(overrides: Partial<PermissionRequest> = {}): PermissionRequest {
  return {
    id: 'settings_proposal_1',
    instanceId: 'agent-1',
    action: 'settings_change_proposal',
    description: 'An agent asks to change the protected setting "Plan Queue account rules". Nothing changes unless you approve this.',
    details: { setting: 'planQueueAccountRules', before: '{"never":[]}', after: '{"never":["a"]}' },
    createdAt: 1,
    timeoutMs: 600_000,
    ...overrides,
  };
}

describe('protected-change approvals on the phone', () => {
  it('shows a setting proposal with its exact before and after', () => {
    expect(projectProtectedPrompt(request())).toMatchObject({
      id: 'settings_proposal_1',
      kind: 'protected',
      title: 'Change to a protected setting',
      protectedDetails: [
        { label: 'Setting', value: 'planQueueAccountRules' },
        { label: 'Before', value: '{"never":[]}' },
        { label: 'After', value: '{"never":["a"]}' },
      ],
    });
  });

  it('shows an administrator action with the computer and action named', () => {
    const prompt = projectProtectedPrompt(request({
      id: 'admin_action_1',
      action: 'admin_action_run',
      description: 'Turn off automatic macOS updates on ct-test-mac.',
      details: { node: 'ct-test-mac', action: 'macos-auto-updates-off' },
    }));
    expect(prompt?.title).toBe('Administrator action on your computer');
    expect(prompt?.protectedDetails).toEqual([
      { label: 'Computer', value: 'ct-test-mac' },
      { label: 'Action', value: 'macos-auto-updates-off' },
    ]);
  });

  it('leaves every other permission request on the desktop card', () => {
    expect(projectProtectedPrompt(request({ action: 'store_release_mutation' }))).toBeNull();
  });

  it('cuts a very long line so the card still fits', () => {
    const prompt = projectProtectedPrompt(request({ details: { setting: 'k', before: 'x'.repeat(9_000), after: 'y' } }));
    expect(prompt?.protectedDetails?.[1].value.length).toBeLessThan(4_100);
  });

  it('keeps protected approvals away from other profiles', () => {
    expect(isOwnerOnlyPrompt({ kind: 'protected' })).toBe(true);
    expect(isOwnerOnlyPrompt({ kind: 'browser' })).toBe(true);
    expect(isOwnerOnlyPrompt({ kind: 'permission' })).toBe(false);
  });

  it('a paired Harness is refused the route', () => {
    const handlers = new MobileGatewayHomeBaseHandlers({ issuePhoneCode: vi.fn(), getInvitations: vi.fn() });
    expect(handlers.permits({ role: 'operator' }, 'POST', ['api', 'protected-approvals', 'x', 'respond'])).toBe(false);
    expect(handlers.permits({ role: undefined }, 'POST', ['api', 'protected-approvals', 'x', 'respond'])).toBe(true);
  });

  describe('through the real permission queue', () => {
    let registry: PermissionRegistry;
    let prompts: MobileGatewayPromptStore;
    let sent: MobilePromptDto[];
    let handlers: MobileGatewayProtectedApprovalHandlers;
    let server: Server;
    let base: string;

    beforeEach(async () => {
      PermissionRegistry._resetForTesting();
      registry = PermissionRegistry.getInstance();
      sent = [];
      prompts = new MobileGatewayPromptStore({
        broadcast: () => undefined,
        scheduleSnapshotBroadcast: () => undefined,
        sendPush: (prompt) => { sent.push(prompt); },
      });
      handlers = new MobileGatewayProtectedApprovalHandlers({
        getSource: () => createLiveProtectedApprovalSource(),
        prompts,
      });
      server = createServer((req, res) => {
        const segments = new URL(req.url ?? '/', 'http://x').pathname.split('/').filter(Boolean);
        handlers.handle(req, res, segments, req.method ?? 'GET')
          .then((handled) => { if (!handled) { res.writeHead(404); res.end('{}'); } })
          .catch((error: unknown) => {
            res.writeHead(routeErrorStatus(error) ?? 500);
            res.end(JSON.stringify({ error: String(error instanceof Error ? error.message : error) }));
          });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterEach(async () => {
      handlers.detach();
      PermissionRegistry._resetForTesting();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const answer = (id: string, decisionAction: string) => fetch(`${base}/api/protected-approvals/${id}/respond`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decisionAction }),
    });

    it('shows a new request, pushes once, and a tap on Allow answers it as the person', async () => {
      handlers.attach();
      const decision = registry.requestPermission(request());
      expect(prompts.values().map((p) => p.id)).toEqual(['settings_proposal_1']);
      expect(sent).toHaveLength(1);
      const response = await answer('settings_proposal_1', 'allow');
      expect(response.status).toBe(200);
      await expect(decision).resolves.toMatchObject({ granted: true, decidedBy: 'user' });
      expect(prompts.values()).toEqual([]);
    });

    it('a tap on Deny declines it, so the setting stays as it was', async () => {
      handlers.attach();
      const decision = registry.requestPermission(request());
      expect((await answer('settings_proposal_1', 'deny')).status).toBe(200);
      await expect(decision).resolves.toMatchObject({ granted: false, decidedBy: 'user' });
    });

    it('picks up a request that was already waiting when the gateway started', () => {
      void registry.requestPermission(request());
      handlers.attach();
      expect(prompts.values()).toHaveLength(1);
    });

    it('takes the card away when the desktop answers first or the request expires', async () => {
      handlers.attach();
      void registry.requestPermission(request());
      registry.resolve('settings_proposal_1', false, 'timeout');
      expect(prompts.values()).toEqual([]);
      expect((await answer('settings_proposal_1', 'allow')).status).toBe(404);
    });

    it('refuses an answer that is not allow or deny, and ids it never showed', async () => {
      handlers.attach();
      const decision = registry.requestPermission(request());
      expect((await answer('settings_proposal_1', 'maybe')).status).toBe(400);
      expect(registry.getPending('settings_proposal_1')).toBeDefined();
      expect((await answer('nope', 'allow')).status).toBe(404);
      registry.resolve('settings_proposal_1', false, 'timeout');
      await decision;
    });

    it('does not show other permission requests', () => {
      handlers.attach();
      void registry.requestPermission(request({ id: 'other', action: 'store_release_mutation' }));
      expect(prompts.values()).toEqual([]);
    });

    it('stops listening once detached', () => {
      handlers.attach();
      handlers.detach();
      void registry.requestPermission(request());
      expect(prompts.values()).toEqual([]);
    });
  });
});

describe('the live source', () => {
  it('answers only what is still waiting', () => {
    PermissionRegistry._resetForTesting();
    const emitter: EventEmitter = PermissionRegistry.getInstance();
    expect(emitter).toBeInstanceOf(EventEmitter);
    expect(createLiveProtectedApprovalSource().resolve('gone', true)).toBe(false);
    PermissionRegistry._resetForTesting();
  });
});
