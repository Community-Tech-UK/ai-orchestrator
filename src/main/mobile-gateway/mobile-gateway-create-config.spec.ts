import { describe, expect, it } from 'vitest';
import { buildMobileCreateConfig } from './mobile-gateway-create-config';

describe('buildMobileCreateConfig', () => {
  it.each(['codex', 'claude'])('rejects a Windows preset on a Mac before starting %s', (provider) => {
    const request = { workingDirectory: 'C:\\Users\\example\\Documents\\Work', provider, nodeName: '' };
    const deps = { accounts: () => [], resolveNodeId: () => 'pc' };
    if (process.platform !== 'win32') {
      expect(() => buildMobileCreateConfig(request, undefined, deps)).toThrow(/Choose a folder/);
    }
    expect(buildMobileCreateConfig({ ...request, nodeName: 'windows' }, undefined, deps))
      .toMatchObject({ forceNodeId: 'pc', workingDirectory: request.workingDirectory });
    expect(buildMobileCreateConfig({ ...request, forceNodeId: 'pc' }, undefined, deps))
      .toMatchObject({ forceNodeId: 'pc', workingDirectory: request.workingDirectory });
  });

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
