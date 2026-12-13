import { describe, expect, it } from 'vitest';
import {
  CodexDeviceLoginDeliverParamsSchema, CodexDeviceLoginHandoffParamsSchema, CodexDeviceLoginOwnedParamsSchema,
  CodexDeviceLoginPolicySchema, CodexDeviceLoginStartParamsSchema, CodexDeviceLoginViewSchema, CopilotDeviceLoginPolicySchema,
} from '../codex-device-login-rpc';
import { isNativeLoginOrigin, nativeLoginOrigin } from '../../providers/account-pool/native-login-flows';

const owner = { sessionId: 's', generation: 'g' };
const uuid = '11111111-1111-4111-8111-111111111111';
const binding = (origin: string, expectedIdentity: string) => ({ browserNodeId: 'b', profileId: 'p', targetId: 't', origin,
  documentId: 'd', extensionInstanceId: 'i', extensionGeneration: 'g', approvalId: 'a', expectedIdentity });
const codexBinding = binding('https://auth.openai.com', 'account@example.test');
const copilotBinding = binding('https://github.com', 'octo-account');

describe('native sign-in messages for more than one tool', () => {
  it('treats a message with no provider as a Codex one, so older coordinators and workers still agree', () => {
    expect(CodexDeviceLoginStartParamsSchema.parse({ profileId: 'fresh', owner }).provider).toBe('codex');
    expect(CodexDeviceLoginOwnedParamsSchema.parse({ handle: uuid, owner }).provider).toBe('codex');
    expect(CodexDeviceLoginHandoffParamsSchema.parse({ handle: uuid, owner, binding: codexBinding, transferId: uuid }).provider).toBe('codex');
  });

  it('accepts a Copilot start for a fresh profile only, and refuses the legacy one', () => {
    expect(CodexDeviceLoginStartParamsSchema.safeParse({ provider: 'copilot', profileId: 'work-1a2b', owner }).success).toBe(true);
    for (const profileId of ['legacy', 'UPPER', 'with_underscore', '']) {
      expect(CodexDeviceLoginStartParamsSchema.safeParse({ provider: 'copilot', profileId, owner }).success).toBe(false);
    }
    expect(CodexDeviceLoginStartParamsSchema.safeParse({ provider: 'antigravity', profileId: 'fresh', owner }).success).toBe(false);
  });

  it('only lets a code go to the named tool\'s own website, naming the account the way that tool does', () => {
    const handoff = (provider: string, b: object) => CodexDeviceLoginHandoffParamsSchema.safeParse({ provider, handle: uuid, owner, binding: b, transferId: uuid }).success;
    expect(handoff('copilot', copilotBinding)).toBe(true);
    expect(handoff('codex', codexBinding)).toBe(true);
    expect(handoff('copilot', codexBinding)).toBe(false);
    expect(handoff('codex', copilotBinding)).toBe(false);
    expect(handoff('copilot', binding('https://github.com', 'account@example.test'))).toBe(false);
    expect(handoff('codex', binding('https://auth.openai.com', 'octo-account'))).toBe(false);
    expect(handoff('copilot', binding('https://github.com.evil.test', 'octo-account'))).toBe(false);
    const deliver = (provider: string, b: object) => CodexDeviceLoginDeliverParamsSchema.safeParse({ provider, handle: uuid, owner, binding: b, transferId: uuid, expiresAt: 5, code: 'ABCD-1234' }).success;
    expect(deliver('copilot', copilotBinding)).toBe(true);
    expect(deliver('copilot', codexBinding)).toBe(false);
  });

  it('keeps each tool\'s worker policy to its own kind of account name', () => {
    expect(CodexDeviceLoginPolicySchema.safeParse({ enabled: true, expectedIdentity: 'account@example.test' }).success).toBe(true);
    expect(CodexDeviceLoginPolicySchema.safeParse({ enabled: true, expectedIdentity: 'octo-account' }).success).toBe(false);
    expect(CopilotDeviceLoginPolicySchema.safeParse({ enabled: true, expectedIdentity: 'octo-account' }).success).toBe(true);
    expect(CopilotDeviceLoginPolicySchema.safeParse({ enabled: true, expectedIdentity: 'account@example.test' }).success).toBe(false);
  });

  it('reports which tool an operation is for', () => {
    const view = { handle: uuid, profileId: 'work-1a2b', provider: 'copilot', nodeId: 'n', expectedIdentity: 'octo-account', expiresAt: 5, state: 'starting' };
    expect(CodexDeviceLoginViewSchema.safeParse(view).success).toBe(true);
    expect(CodexDeviceLoginViewSchema.safeParse({ ...view, provider: 'antigravity' }).success).toBe(false);
  });

  it('knows each tool\'s sign-in origin and no other', () => {
    expect(nativeLoginOrigin('codex')).toBe('https://auth.openai.com');
    expect(nativeLoginOrigin('copilot')).toBe('https://github.com');
    expect(isNativeLoginOrigin('https://github.com')).toBe(true);
    expect(isNativeLoginOrigin('https://github.com.evil.test')).toBe(false);
    expect(isNativeLoginOrigin('http://github.com')).toBe(false);
  });
});
