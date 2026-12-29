import { ConfirmService } from '../confirm/confirm.service';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ProviderAccountIpcService,
  type ProviderAccountRoutePreview,
  type ProviderAccountView,
} from '../../core/services/ipc/provider-account-ipc.service';
import { defaultProviderAccountPools } from '../../../../shared/types/provider-account.types';
import { ProviderAccountChipComponent } from './provider-account-chip.component';
import { InstanceStateService } from '../../core/state/instance/instance-state.service';
import type { Instance } from '../../core/state/instance/instance.types';

function account(overrides: Partial<ProviderAccountView> = {}): ProviderAccountView {
  return {
    id: 'legacy',
    provider: 'claude',
    label: 'Max A',
    expectedIdentity: null,
    expectedAccountKey: null,
    planLabel: null,
    priority: 0,
    enabled: true,
    automationPolicy: 'allow-routed',
    isLegacy: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

let profiles: ProviderAccountView[];
let pools = defaultProviderAccountPools();
let preview: ProviderAccountRoutePreview | null;
const ipc = {
  list: vi.fn(async () => ({ profiles, pools })),
  previewRoute: vi.fn(async () => preview),
  switchSession: vi.fn(async () => ({ success: true })),
  acknowledgeOwnership: vi.fn(async () => ({ success: true })),
  update: vi.fn(async () => ({ success: true })),
};

function acknowledgePools(): void {
  pools = defaultProviderAccountPools();
  for (const provider of ['claude', 'codex', 'opencode'] as const) {
    pools[provider] = { ...pools[provider], acknowledgedOwnershipAt: 1 };
  }
}

async function render(inputs: Record<string, unknown>): Promise<ComponentFixture<ProviderAccountChipComponent>> {
  const fixture = TestBed.createComponent(ProviderAccountChipComponent);
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  fixture.detectChanges();
  for (let tick = 0; tick < 5; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }
  return fixture;
}

beforeEach(async () => {
  profiles = [account(), account({ id: 'max-b-1a2b', label: 'Max B', priority: 1, isLegacy: false })];
  pools = defaultProviderAccountPools();
  preview = {
    outcome: { ok: true, route: { provider: 'claude', profileId: 'max-b-1a2b', source: 'default', executionNodeId: 'local', profileLabel: 'Max B' } },
    considered: [{ profileId: 'legacy', vetoReason: 'parked' }],
  };
  for (const spy of Object.values(ipc)) spy.mockClear();
  await TestBed.configureTestingModule({
    imports: [ProviderAccountChipComponent],
    providers: [{ provide: ProviderAccountIpcService, useValue: ipc }],
  }).compileComponents();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ProviderAccountChipComponent', () => {
  it('renders nothing while only the existing sign-in exists', async () => {
    profiles = [account()];
    const fixture = await render({ provider: 'claude' });
    expect(fixture.nativeElement.querySelector('.provider-account-chip')).toBeNull();
    expect(ipc.previewRoute).not.toHaveBeenCalled();
  });

  it('renders nothing when the provider has only one enabled account', async () => {
    profiles = [account({ id: 'suas', label: 'Codex SUAS', isLegacy: false })];
    const fixture = await render({ provider: 'claude', mode: 'session', instanceId: 'inst-1' });
    expect(fixture.nativeElement.querySelector('.provider-account-chip')).toBeNull();
  });

  it('renders nothing when a second account was turned off after ownership was confirmed', async () => {
    acknowledgePools();
    profiles = [account(), account({ id: 'max-b-1a2b', label: 'Max B', priority: 1, isLegacy: false, enabled: false })];
    const fixture = await render({ provider: 'claude', mode: 'session', instanceId: 'inst-1' });
    expect(fixture.nativeElement.querySelector('.provider-account-chip')).toBeNull();
  });

  describe('when the account a conversation is on was switched off', () => {
    beforeEach(() => {
      acknowledgePools();
      profiles = [account(), account({ id: 'max-b-1a2b', label: 'Max B', priority: 1, isLegacy: false, enabled: false })];
    });

    it.each(['session', 'continuation'] as const)('stays in %s mode and says so', async (mode) => {
      const fixture = await render({ provider: 'claude', mode, instanceId: 'inst-1', accountProfileId: 'max-b-1a2b' });
      expect(fixture.nativeElement.querySelector('.text').textContent).toBe('Max B (switched off)');
      const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
      expect(select.value).toBe('max-b-1a2b');
      expect([...select.options].map((option) => [option.textContent, option.disabled]))
        .toEqual([['Max A', false], ['Max B (switched off)', true]]);
    });

    it('does not promise that an old conversation continues on that account', async () => {
      const inputs = { provider: 'claude', mode: 'continuation', accountProfileId: 'max-b-1a2b' };
      expect((await render(inputs)).componentInstance.title()).toBe('The account this conversation was last on. Pick another to continue there.');
      expect((await render({ ...inputs, chosenProfileId: 'legacy' })).componentInstance.title()).toContain('will continue on');
    });

    it('says when the account is on but set to never be used automatically', async () => {
      profiles = [account(), account({ id: 'max-b-1a2b', label: 'Max B', priority: 1, isLegacy: false, automationPolicy: 'disabled' })];
      const fixture = await render({ provider: 'claude', mode: 'session', instanceId: 'inst-1', accountProfileId: 'max-b-1a2b' });
      expect(fixture.nativeElement.querySelector('.text').textContent).toBe('Max B (automatic use: never)');
    });

    it('moves the conversation to the account that is still on', async () => {
      vi.spyOn(TestBed.inject(ConfirmService), 'confirm').mockResolvedValue(true);
      const fixture = await render({ provider: 'claude', mode: 'session', instanceId: 'inst-1', accountProfileId: 'max-b-1a2b' });
      const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
      select.value = 'legacy';
      await fixture.componentInstance.onSelect({ target: select } as unknown as Event);
      expect(ipc.switchSession).toHaveBeenCalledWith('inst-1', 'legacy');
    });

    it('stays while that move waits for the session to be free', async () => {
      TestBed.inject(InstanceStateService).addInstance({
        id: 'inst-1', provider: 'claude', status: 'busy', accountProfileId: 'max-b-1a2b', desiredRuntime: { provider: 'claude', accountProfileId: 'legacy' },
      } as unknown as Instance);
      const fixture = await render({ provider: 'claude', mode: 'session', instanceId: 'inst-1', accountProfileId: 'max-b-1a2b' });
      expect(fixture.nativeElement.querySelector('.text').textContent).toBe('Max B (switched off) → Max A');
      expect(fixture.nativeElement.querySelector('select').getAttribute('aria-label')).not.toContain('to stay');
    });

    it.each(['session', 'continuation'] as const)('stays hidden in %s mode for a conversation on a local model', async (mode) => {
      const fixture = await render({ provider: 'claude', mode, instanceId: 'inst-1', accountProfileId: 'max-b-1a2b', localModel: true });
      expect(fixture.nativeElement.querySelector('.provider-account-chip')).toBeNull();
    });

    it.each(['session', 'continuation'] as const)('stays hidden in %s mode while no account is recorded', async (mode) => {
      profiles = [account({ enabled: false }), account({ id: 'max-b-1a2b', label: 'Max B', priority: 1, isLegacy: false })];
      const unrecorded = await render({ provider: 'claude', mode, instanceId: 'inst-1' });
      expect(unrecorded.nativeElement.querySelector('.provider-account-chip')).toBeNull();
      const recorded = await render({ provider: 'claude', mode, instanceId: 'inst-1', accountProfileId: 'legacy' });
      expect(recorded.nativeElement.querySelector('.text').textContent).toBe('Max A (switched off)');
    });

    it('shows an OpenCode conversation only while it is on a MiMo model', async () => {
      profiles = [
        account({ provider: 'opencode', label: 'MiMo A', enabled: false }),
        account({ provider: 'opencode', id: 'mimo-b', label: 'MiMo B', priority: 1, isLegacy: false }),
      ];
      const inputs = { provider: 'opencode', mode: 'session', instanceId: 'inst-1', accountProfileId: 'legacy' };
      const free = await render({ ...inputs, model: 'opencode/free' });
      expect(free.nativeElement.querySelector('.provider-account-chip')).toBeNull();
      const mimo = await render({ ...inputs, model: 'xiaomi-token-plan-ams/mimo-v2.6-pro' });
      expect(mimo.nativeElement.querySelector('.text').textContent).toBe('MiMo A (switched off)');
    });

    it('drops the choice a new session remembered, so it starts on an account that is on', async () => {
      const chosen: (string | null)[] = [];
      const fixture = TestBed.createComponent(ProviderAccountChipComponent);
      fixture.componentInstance.accountChosen.subscribe((value) => chosen.push(value));
      fixture.componentRef.setInput('provider', 'claude');
      fixture.componentRef.setInput('chosenProfileId', 'max-b-1a2b');
      fixture.detectChanges();
      await vi.waitFor(() => expect(chosen).toEqual([null]));
      expect(ipc.previewRoute).not.toHaveBeenCalled();
    });
  });

  it('offers a MiMo account that is off only because ownership is not confirmed yet', async () => {
    profiles = [
      account({ provider: 'opencode', label: 'SuasMimo', region: 'ams' }),
      account({
        id: 'comtechspare-f7a6',
        provider: 'opencode',
        label: 'ComTechSpare',
        priority: 1,
        isLegacy: false,
        enabled: false,
        region: 'ams',
      }),
    ];
    const confirm = vi.spyOn(TestBed.inject(ConfirmService), 'confirm').mockResolvedValue(false);
    const fixture = await render({ provider: 'opencode', model: 'xiaomi-token-plan-ams/mimo-v2.6-pro' });
    expect(fixture.nativeElement.querySelector('.provider-account-chip')).not.toBeNull();
    const options = [...fixture.nativeElement.querySelectorAll('option')].map((option) => option.textContent);
    expect(options).toContain('ComTechSpare');

    const chosen: (string | null)[] = [];
    fixture.componentInstance.accountChosen.subscribe((value) => chosen.push(value));
    const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
    select.value = 'comtechspare-f7a6';
    await fixture.componentInstance.onSelect({ target: select } as unknown as Event);
    expect(chosen).toEqual([]);
    expect(ipc.acknowledgeOwnership).not.toHaveBeenCalled();
    expect(ipc.update).not.toHaveBeenCalled();
    expect(select.value).toBe('');

    confirm.mockResolvedValue(true);
    select.value = 'comtechspare-f7a6';
    await fixture.componentInstance.onSelect({ target: select } as unknown as Event);
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('MiMo Token Plan'),
      danger: true,
    }));
    expect(ipc.acknowledgeOwnership).toHaveBeenCalledWith('opencode');
    expect(ipc.update).toHaveBeenCalledWith({
      provider: 'opencode',
      profileId: 'comtechspare-f7a6',
      enabled: true,
    });
    expect(chosen).toEqual(['comtechspare-f7a6']);
    expect(ipc.switchSession).not.toHaveBeenCalled();
  });

  it('renders nothing for providers without pools', async () => {
    const fixture = await render({ provider: 'antigravity' });
    expect(fixture.nativeElement.querySelector('.provider-account-chip')).toBeNull();
    expect(ipc.list).not.toHaveBeenCalled();
  });

  it('explains why a draft skips an account at its limit', async () => {
    const fixture = await render({ provider: 'claude', model: 'opus' });
    expect(fixture.nativeElement.textContent).toContain('Max B · Max A is at its limit');
    expect(ipc.previewRoute).toHaveBeenCalledWith({ provider: 'claude', model: 'opus' });
  });

  it('previews for the worker node the draft targets', async () => {
    await render({ provider: 'claude', model: 'opus', executionNodeId: 'node-1' });
    expect(ipc.previewRoute).toHaveBeenLastCalledWith({ provider: 'claude', model: 'opus', executionNodeId: 'node-1' });
  });

  it('emits the account the user picks for a draft', async () => {
    const fixture = await render({ provider: 'claude' });
    const chosen: (string | null)[] = [];
    fixture.componentInstance.accountChosen.subscribe((value) => chosen.push(value));
    const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
    select.value = 'max-b-1a2b';
    select.dispatchEvent(new Event('change'));
    expect(chosen).toEqual(['max-b-1a2b']);
  });

  it.each(['draft', 'session', 'continuation'] as const)(
    'selects the second account after delayed loading in %s mode', async (mode) => {
      let release: (() => void) | undefined;
      const pending = new Promise<void>((resolve) => { release = resolve; });
      ipc.list.mockImplementationOnce(async () => { await pending; return { profiles, pools }; });
      const fixture = TestBed.createComponent(ProviderAccountChipComponent);
      fixture.componentRef.setInput('provider', 'claude');
      fixture.componentRef.setInput('mode', mode);
      fixture.componentRef.setInput(mode === 'draft' ? 'chosenProfileId' : 'accountProfileId', 'max-b-1a2b');
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('select')).toBeNull();
      release?.();
      await pending;
      await new Promise((resolve) => setTimeout(resolve, 0));
      fixture.detectChanges();
      const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
      expect(select.value).toBe('max-b-1a2b');
      expect(select.selectedOptions[0]?.textContent).toBe('Max B');

      fixture.componentRef.setInput(mode === 'draft' ? 'chosenProfileId' : 'accountProfileId', mode === 'draft' ? null : 'legacy');
      fixture.detectChanges();
      expect(select.value).toBe(mode === 'draft' ? '' : 'legacy');
      expect(select.selectedOptions[0]?.textContent).toBe(mode === 'draft' ? 'Choose automatically' : 'Max A');
    },
  );

  it('clears a draft choice that is not one of this provider\'s accounts', async () => {
    const fixture = TestBed.createComponent(ProviderAccountChipComponent);
    const emitted: (string | null)[] = [];
    fixture.componentInstance.accountChosen.subscribe((value) => emitted.push(value));
    fixture.componentRef.setInput('provider', 'claude');
    fixture.componentRef.setInput('chosenProfileId', 'removed-account');
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(emitted).toEqual([null]);
    expect(ipc.previewRoute).not.toHaveBeenCalled();
  });

  it('emits a continuation account without switching a session', async () => {
    profiles = [
      account({ id: 'codexsuas-1', provider: 'codex', label: 'codexsuas' }),
      account({ id: 'codexcomtech-1', provider: 'codex', label: 'codexcomtech', priority: 1, isLegacy: false }),
    ];
    const fixture = await render({
      provider: 'codex',
      mode: 'continuation',
      accountProfileId: 'codexsuas-1',
    });
    expect(fixture.nativeElement.querySelector('.text')?.textContent).toBe('codexsuas');
    expect(fixture.nativeElement.querySelector('select')?.getAttribute('aria-label')).toBe(
      'Account to continue this session on',
    );
    const chosen: (string | null)[] = [];
    fixture.componentInstance.accountChosen.subscribe((value) => chosen.push(value));
    const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
    select.value = 'codexcomtech-1';
    await fixture.componentInstance.onSelect({ target: select } as unknown as Event);
    expect(chosen).toEqual(['codexcomtech-1']);
    expect(ipc.switchSession).not.toHaveBeenCalled();
    expect(ipc.previewRoute).not.toHaveBeenCalled();
  });

  it('switches a live session only after confirmation', async () => {
    const confirm = vi.spyOn(TestBed.inject(ConfirmService), 'confirm').mockResolvedValue(false);
    const fixture = await render({ provider: 'claude', mode: 'session', instanceId: 'inst-1', accountProfileId: 'legacy', accountRoutingSource: 'failover' });
    expect(fixture.nativeElement.querySelector('.text')?.textContent).toBe('Max A');
    expect(fixture.nativeElement.textContent).not.toContain('moved here at a usage limit');
    expect(fixture.nativeElement.textContent).not.toContain('the account this conversation runs on');
    const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
    select.value = 'max-b-1a2b';
    await fixture.componentInstance.onSelect({ target: select } as unknown as Event);
    expect(ipc.switchSession).not.toHaveBeenCalled();
    expect(select.value).toBe('legacy');

    confirm.mockResolvedValue(true);
    select.value = 'max-b-1a2b';
    await fixture.componentInstance.onSelect({ target: select } as unknown as Event);
    expect(ipc.switchSession).toHaveBeenCalledWith('inst-1', 'max-b-1a2b');
  });

  describe('a move that waits for the session to be free', () => {
    function sleepingSession(desiredRuntime?: Instance['desiredRuntime']): Instance {
      return { id: 'inst-1', displayName: 'Session', createdAt: 1, parentId: null, childrenIds: [], agentId: 'build',
        agentMode: 'build', provider: 'claude', accountProfileId: 'legacy', status: 'hibernated',
        contextUsage: { used: 0, total: 1, percentage: 0 }, lastActivity: 1, sessionId: 'session-a',
        historyThreadId: 'history', providerSessionId: 'native-a', restartEpoch: 0,
        workingDirectory: '/tmp/account-pending-fixture', yoloMode: false, launchMode: 'interactive', outputBuffer: [],
        ...(desiredRuntime ? { desiredRuntime } : {}) };
    }
    const sessionInputs = { provider: 'claude', mode: 'session', instanceId: 'inst-1', accountProfileId: 'legacy' };

    it('names both accounts and ticks the one it is moving to', async () => {
      TestBed.inject(InstanceStateService).addInstance(sleepingSession({
        provider: 'claude', accountProfileId: 'max-b-1a2b', accountHandoffKind: 'explicit', accountHandoffConfirmed: true,
      }));
      const fixture = await render(sessionInputs);
      expect(fixture.nativeElement.querySelector('.text')?.textContent).toBe('Max A → Max B');
      expect(fixture.nativeElement.querySelector('.dot.pending')).not.toBeNull();
      const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
      expect(select.value).toBe('max-b-1a2b');
      expect(select.getAttribute('aria-label')).toBe('Moving from Max A to Max B once the session is free. Pick Max A to stay');
    });

    it('shows the live account again once the move lands', async () => {
      const instances = TestBed.inject(InstanceStateService);
      instances.addInstance(sleepingSession({ provider: 'claude', accountProfileId: 'max-b-1a2b' }));
      const fixture = await render(sessionInputs);
      instances.updateInstance('inst-1', { accountProfileId: 'max-b-1a2b', desiredRuntime: undefined, status: 'idle' });
      fixture.componentRef.setInput('accountProfileId', 'max-b-1a2b');
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.text')?.textContent).toBe('Max B');
      expect(fixture.nativeElement.querySelector('.dot.pending')).toBeNull();
      expect(fixture.nativeElement.querySelector('select')?.getAttribute('aria-label')).toBe('Switch this session to another account');
    });

    it('does not show a move for a queued change that keeps the account', async () => {
      TestBed.inject(InstanceStateService).addInstance(sleepingSession({ provider: 'claude', model: 'sonnet' }));
      const fixture = await render(sessionInputs);
      expect(fixture.nativeElement.querySelector('.text')?.textContent).toBe('Max A');
    });

    it('withdraws the waiting move without asking when the live account is picked', async () => {
      const confirm = vi.spyOn(TestBed.inject(ConfirmService), 'confirm');
      TestBed.inject(InstanceStateService).addInstance(sleepingSession({ provider: 'claude', accountProfileId: 'max-b-1a2b' }));
      const fixture = await render(sessionInputs);
      const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;

      select.value = 'max-b-1a2b';
      await fixture.componentInstance.onSelect({ target: select } as unknown as Event);
      expect(ipc.switchSession).not.toHaveBeenCalled();

      select.value = 'legacy';
      await fixture.componentInstance.onSelect({ target: select } as unknown as Event);
      expect(confirm).not.toHaveBeenCalled();
      expect(ipc.switchSession).toHaveBeenCalledWith('inst-1', 'legacy');
    });

    it.each(['initializing', 'idle'] as const)('asks first when the move may already be under way (%s)', async (status) => {
      const confirm = vi.spyOn(TestBed.inject(ConfirmService), 'confirm').mockResolvedValue(false);
      const instances = TestBed.inject(InstanceStateService);
      instances.addInstance(sleepingSession({ provider: 'claude', accountProfileId: 'max-b-1a2b' }));
      instances.updateInstance('inst-1', { status });
      const fixture = await render(sessionInputs);
      const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
      select.value = 'legacy';
      await fixture.componentInstance.onSelect({ target: select } as unknown as Event);
      expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Move this conversation to "Max A"?') }));
      expect(ipc.switchSession).not.toHaveBeenCalled();
      expect(select.value).toBe('max-b-1a2b');
    });

    it('puts the dropdown back on the waiting move when withdrawing it fails', async () => {
      ipc.switchSession.mockResolvedValueOnce({ success: false, error: { message: 'That account no longer exists.' } } as never);
      TestBed.inject(InstanceStateService).addInstance(sleepingSession({ provider: 'claude', accountProfileId: 'max-b-1a2b' }));
      const fixture = await render(sessionInputs);
      const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
      select.value = 'legacy';
      await fixture.componentInstance.onSelect({ target: select } as unknown as Event);
      fixture.detectChanges();
      expect(select.value).toBe('max-b-1a2b');
      expect(fixture.nativeElement.textContent).toContain('That account no longer exists.');
    });
  });

  it('ignores an older preview that resolves after a newer one', async () => {
    let releaseSlow: (value: ProviderAccountRoutePreview | null) => void = () => undefined;
    const slow = new Promise<ProviderAccountRoutePreview | null>((resolve) => { releaseSlow = resolve; });
    const fresh: ProviderAccountRoutePreview = {
      outcome: { ok: true, route: { provider: 'claude', profileId: 'legacy', source: 'explicit', executionNodeId: 'local', profileLabel: 'Max A' } },
      considered: [],
    };
    ipc.previewRoute.mockImplementationOnce(() => slow).mockImplementationOnce(async () => fresh);
    const fixture = await render({ provider: 'claude', model: 'opus' });
    fixture.componentRef.setInput('model', 'sonnet');
    for (let tick = 0; tick < 5; tick += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      fixture.detectChanges();
    }
    releaseSlow(preview);
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Max A · you chose this account');
  });

  it('shows why a draft cannot start', async () => {
    preview = { outcome: { ok: false, code: 'all-profiles-parked', detail: 'Every Claude account is at its limit.' }, considered: [] };
    const fixture = await render({ provider: 'claude' });
    expect(fixture.nativeElement.textContent).toContain('Every Claude account is at its limit.');
  });
});
