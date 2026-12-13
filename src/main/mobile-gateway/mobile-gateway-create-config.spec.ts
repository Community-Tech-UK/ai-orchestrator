import { describe, expect, it } from 'vitest';
import { buildMobileCreateConfig } from './mobile-gateway-create-config';

describe('buildMobileCreateConfig', () => {
  it('starts Antigravity when a phone that has not updated asks for the removed Gemini CLI', () => {
    const config = buildMobileCreateConfig(
      { workingDirectory: '/work', provider: 'gemini', model: 'gemini-3-pro-preview' } as never,
      undefined,
      { accounts: () => [], resolveNodeId: () => null },
    );

    expect(config.provider).toBe('antigravity');
    expect(config.modelOverride).toBeUndefined();
  });
});
