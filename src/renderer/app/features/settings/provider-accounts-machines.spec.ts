import { describe, expect, it } from 'vitest';
import type { ProviderAccountView } from '../../core/services/ipc/provider-account-ipc.service';
import { signInCoverageFor } from './provider-accounts-machines';

const account = (provider: ProviderAccountView['provider']): ProviderAccountView => ({
  id: 'a', provider, label: 'A', expectedIdentity: null, expectedAccountKey: null, planLabel: null, priority: 0, enabled: true,
  automationPolicy: 'allow-routed', isLegacy: false, createdAt: 1, updatedAt: 1,
});
const node = (name: string, supportedClis: string[]) => ({ id: name, name, capabilities: { supportedClis } });

describe('signInCoverageFor', () => {
  it('covers each connected computer that has the tool', () => {
    expect(signInCoverageFor(account('codex'), [node('Windows PC', ['claude', 'codex']), node('Test Mac', ['claude'])]))
      .toEqual({ tool: 'Codex', computers: ['Windows PC'] });
  });

  it('covers no computer when none is connected, and names MiMo accounts as MiMo', () => {
    expect(signInCoverageFor(account('opencode'), [])).toEqual({ tool: 'MiMo', computers: [] });
  });
});
