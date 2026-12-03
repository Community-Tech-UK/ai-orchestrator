import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { By } from '@angular/platform-browser';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import {
  ProviderAccountIpcService,
  type ProviderAccountDoctorView,
  type ProviderAccountView,
} from '../../core/services/ipc/provider-account-ipc.service';
import { ProviderKeyIpcService } from '../../core/services/ipc/provider-key-ipc.service';
import { ProviderIpcService } from '../../core/services/ipc/provider-ipc.service';
import { SpareTimeIpcService } from '../../core/services/ipc/spare-time-ipc.service';
import type { SpareAccountStatusView } from '@contracts/schemas/spare-time';
import { defaultProviderAccountPools, type ProviderAccountPools } from '../../../../shared/types/provider-account.types';
import { ProviderAccountsTabComponent } from './provider-accounts-tab.component';
import { RemoteNodeStore } from '../../core/state/remote-node.store';
import { ConfirmService } from '../../shared/confirm/confirm.service';

const template = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), './provider-accounts-tab.component.html'), 'utf8');

await resolveComponentResources((url) => {
  if (url.endsWith('provider-accounts-tab.component.html')) return Promise.resolve(template);
  if (url.endsWith('.html') || url.endsWith('.scss')) return Promise.resolve('');
  return Promise.reject(new Error(`Unexpected resource: ${url}`));
});

function account(overrides: Partial<ProviderAccountView> = {}): ProviderAccountView {
  return {
    id: 'legacy',
    provider: 'claude',
    label: 'Existing Claude account',
    expectedIdentity: 'a@example.com',
    expectedAccountKey: null,
    planLabel: 'max',
    priority: 0,
    enabled: true,
    automationPolicy: 'allow-routed',
    isLegacy: true,
    createdAt: 1,
    updatedAt: 1,
    binding: { nodeId: 'local', state: 'authenticated', observedIdentity: 'a@example.com', checkedAt: 1 },
    ...overrides,
  };
}

interface MutationResult {
  success: boolean;
  data?: unknown;
  error?: { message?: string };
}

/** Deterministic worker roster for the per-machine MiMo rows. */
let connectedNodesValue: { id: string; name: string; capabilities: { accountProfileIds?: { opencode?: string[] }; supportedClis?: string[] } }[] = [];

let pools: ProviderAccountPools;
const ipc = {
  list: vi.fn(async () => ({ profiles: [account(), account({ id: 'max-b-1a2b', label: 'Max B', priority: 1, isLegacy: false, enabled: false, binding: { nodeId: 'local', state: 'unauthenticated' as const, checkedAt: 1 } })], pools })),
  doctor: vi.fn(async (): Promise<ProviderAccountDoctorView | null> => null),
  create: vi.fn(async (): Promise<MutationResult> => ({ success: true, data: account({ id: 'max-c-1a2b', label: 'Max C', isLegacy: false }) })),
  update: vi.fn(async (): Promise<MutationResult> => ({ success: true })),
  setPriorityOrder: vi.fn(async (): Promise<MutationResult> => ({ success: true })),
  remove: vi.fn(async (): Promise<MutationResult> => ({ success: true })),
  verify: vi.fn(async (): Promise<MutationResult> => ({ success: true })),
  launchLogin: vi.fn(async (): Promise<MutationResult> => ({ success: true, data: { terminal: 'Terminal' } })),
  quotaSession: vi.fn(async (): Promise<MutationResult> => ({ success: true })),
  updatePool: vi.fn(async (): Promise<MutationResult> => ({ success: true })),
  acknowledgeOwnership: vi.fn(async (): Promise<MutationResult> => ({ success: true })),
};

/** The account statuses behind each switch's status line (Step 9's `spare-time:accounts`). */
const spareIpc = {
  accounts: vi.fn(async (): Promise<MutationResult> => ({ success: true, data: { accounts: [] } })),
  onChanged: vi.fn(() => () => { /* noop */ }),
};

/** Sign-in for providers that have no account list on this page. */
const keyIpc = {
  status: vi.fn(async () => ({ present: false })),
  save: vi.fn(async () => ({ ok: true as const, savedAt: 1 })),
};

const providerIpc = {
  runProviderLogin: vi.fn(async (): Promise<MutationResult> => ({
    success: true,
    data: { terminal: 'Terminal', command: 'grok login' },
  })),
};

async function settle(fixture: ComponentFixture<ProviderAccountsTabComponent>): Promise<void> {
  for (let tick = 0; tick < 5; tick += 1) {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }
}

async function render(): Promise<ComponentFixture<ProviderAccountsTabComponent>> {
  const fixture = TestBed.createComponent(ProviderAccountsTabComponent);
  fixture.detectChanges();
  await settle(fixture);
  return fixture;
}

function claudeSection(fixture: ComponentFixture<ProviderAccountsTabComponent>): HTMLElement {
  return fixture.nativeElement.querySelector('[data-provider="claude"]') as HTMLElement;
}

beforeEach(async () => {
  pools = defaultProviderAccountPools();
  connectedNodesValue = [];
  for (const spy of Object.values(ipc)) spy.mockClear();
  providerIpc.runProviderLogin.mockClear();
  keyIpc.status.mockClear();
  spareIpc.accounts.mockReset();
  spareIpc.accounts.mockResolvedValue({ success: true, data: { accounts: [] } });
  providerIpc.runProviderLogin.mockResolvedValue({ success: true, data: { terminal: 'Terminal', command: 'grok login' } });
  await TestBed.configureTestingModule({
    imports: [ProviderAccountsTabComponent],
    providers: [
      { provide: ProviderAccountIpcService, useValue: ipc },
      { provide: ProviderIpcService, useValue: providerIpc },
      { provide: ProviderKeyIpcService, useValue: keyIpc },
      { provide: SpareTimeIpcService, useValue: spareIpc },
      // Deterministic worker roster: the per-machine MiMo rows read it.
      { provide: RemoteNodeStore, useValue: { connectedNodes: () => connectedNodesValue } },
    ],
  }).compileComponents();
});

describe('ProviderAccountsTabComponent', () => {
  it('has one Cursor key box, headed with the shared tool name', async () => {
    const fixture = await render();
    const section = fixture.nativeElement.querySelector('[data-provider="cursor-key"]') as HTMLElement;
    expect(section.querySelector('.provider-title')?.textContent?.trim()).toBe('Cursor key');
    expect(section.querySelectorAll('app-provider-key-box').length).toBe(1);
    expect(keyIpc.status).toHaveBeenCalledWith('cursor', 'default');
  });

  it('shows each Claude account in priority order with identity, plan and sign-in state', async () => {
    const fixture = await render();
    const section = claudeSection(fixture);
    const titles = Array.from(section.querySelectorAll('.account-title strong')).map((node) => node.textContent?.trim());
    expect(titles).toEqual(['Existing Claude account', 'Max B']);
    expect(section.textContent).toContain('Signed in as a@example.com');
    expect(section.textContent).toContain('Not signed in');
    expect(section.textContent).toContain('max');
    expect(fixture.nativeElement.textContent).not.toMatch(/(claude|codex)-cli-profiles/);
  });

  it('marks the first enabled account as the default, skipping a disabled one', async () => {
    const original = ipc.list.getMockImplementation();
    ipc.list.mockImplementation(async () => ({
      profiles: [
        account({ enabled: false }),
        account({ id: 'max-b-1a2b', label: 'Max B', priority: 1, isLegacy: false, enabled: true }),
      ],
      pools,
    }));
    try {
      const fixture = await render();
      const cards = Array.from(claudeSection(fixture).querySelectorAll('.account-card'));
      expect(cards.map((card) => Boolean(card.querySelector('.chip.default')))).toEqual([false, true]);
    } finally {
      if (original) ipc.list.mockImplementation(original);
    }
  });

  it('keeps polling after a sign-in check fails, then reports the account signed in', async () => {
    const fixture = await render();
    vi.useFakeTimers();
    try {
      ipc.verify
        .mockImplementationOnce(async () => { throw new Error('ipc closed'); })
        .mockImplementationOnce(async () => ({ success: true, data: account({ id: 'max-c-1a2b', label: 'Max C', isLegacy: false }) }));
      fixture.componentInstance.setNewLabel('claude', 'Max C');
      await fixture.componentInstance.addAccount('claude');
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(ipc.verify).toHaveBeenCalledTimes(2);
      expect(fixture.componentInstance.notice()).toBe('"Max C" is signed in.');
    } finally {
      vi.useRealTimers();
      fixture.destroy();
    }
  });

  it('never lets a failed sign-in check reject out of the poll tick', async () => {
    const fixture = await render();
    ipc.verify.mockImplementationOnce(async () => { throw new Error('ipc closed'); });
    const tick = (fixture.componentInstance as unknown as { checkSignIn(view: ProviderAccountView): Promise<void> })
      .checkSignIn(account({ id: 'max-c-1a2b', label: 'Max C', isLegacy: false }));
    await expect(tick).resolves.toBeUndefined();
    fixture.destroy();
  });

  it('adds an account and copies its sign-in command instead of opening a terminal', async () => {
    const fixture = await render();
    fixture.componentInstance.setNewLabel('claude', 'Max C');
    await fixture.componentInstance.addAccount('claude');
    expect(ipc.create).toHaveBeenCalledWith({ provider: 'claude', label: 'Max C' });
    expect(ipc.launchLogin).toHaveBeenCalledWith('claude', 'max-c-1a2b', undefined);
    expect(fixture.componentInstance.notice()).toContain('Paste it in your own terminal');
    fixture.destroy();
  });

  it('shows a global error when a newly created account’s sign-in command cannot be copied before its card loads', async () => {
    const fixture = await render();
    try {
      ipc.launchLogin.mockResolvedValueOnce({ success: false, error: { message: 'Sign-in command could not be copied.' } });
      fixture.componentInstance.setNewLabel('claude', 'Max C');
      await fixture.componentInstance.addAccount('claude');
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.provider-accounts-tab > [role="alert"]')?.textContent)
        .toContain('Sign-in command could not be copied.');
      expect(fixture.nativeElement.querySelector('.notice-banner[role="status"]')).toBeNull();
    } finally {
      fixture.destroy();
    }
  });

  it('opens a Harness terminal only from the explicit button', async () => {
    const fixture = await render();
    await fixture.componentInstance.signIn(account({ id: 'max-b-1a2b', label: 'Max B', isLegacy: false }), true);
    expect(ipc.launchLogin).toHaveBeenCalledWith('claude', 'max-b-1a2b', { openTerminal: true });
    expect(fixture.componentInstance.notice()).toContain('Opened a terminal');
    fixture.destroy();
  });

  it('asks for the ownership acknowledgement until it is given', async () => {
    const fixture = await render();
    expect(claudeSection(fixture).textContent).toContain('I confirm these are my own accounts');
    const button = Array.from(claudeSection(fixture).querySelectorAll('button')).find((node) => node.textContent?.includes('I confirm'))!;
    button.click();
    await settle(fixture);
    expect(ipc.acknowledgeOwnership).toHaveBeenCalledWith('claude');
  });

  it('warns when a signed-in Claude account must sign in again soon and makes that the main button', async () => {
    const original = ipc.list.getMockImplementation();
    const day = 24 * 60 * 60 * 1000;
    const binding = (loginExpiresAt: number) => ({ nodeId: 'local', state: 'authenticated' as const, checkedAt: 1, loginExpiresAt });
    ipc.list.mockImplementation(async () => ({
      profiles: [
        account({ binding: binding(Date.now() + 5 * day) }),
        account({ id: 'max-b-1a2b', label: 'Max B', priority: 1, isLegacy: false, binding: binding(Date.now() + 30 * day) }),
      ],
      pools,
    }));
    try {
      const cards = Array.from(claudeSection(await render()).querySelectorAll<HTMLElement>('.account-card'));
      const signInAgain = (card: HTMLElement) => Array.from(card.querySelectorAll('button')).find((node) => node.textContent?.trim() === 'Sign in again')!;
      expect(cards[0]!.querySelector('.sign-in-ending')?.textContent).toMatch(/^This sign-in ends between .+\. Only signing in again moves that date\.$/);
      expect(signInAgain(cards[0]!).classList).toContain('btn-primary');
      expect(cards[1]!.querySelector('.sign-in-ending')).toBeNull();
      expect(signInAgain(cards[1]!).classList).toContain('btn-secondary');
    } finally {
      if (original) ipc.list.mockImplementation(original);
    }
  });

  it('hides reordering and switching rules until a provider has a second account', async () => {
    const original = ipc.list.getMockImplementation();
    ipc.list.mockImplementation(async () => ({ profiles: [account()], pools }));
    try {
      const section = claudeSection(await render());
      expect(section.querySelector('[aria-label^="Move "]')).toBeNull();
      expect(section.querySelector('.pool-policy')).toBeNull();
      expect(section.textContent).not.toContain('I confirm these are my own accounts');
      expect(section.textContent).toContain('Add a second Claude account');
    } finally {
      if (original) ipc.list.mockImplementation(original);
    }
  });

  it('locks the Enabled toggle on the only enabled account', async () => {
    // Confirmed ownership, so only the last-enabled rule applies here.
    pools = { ...pools, claude: { ...pools.claude, acknowledgedOwnershipAt: 1 } };
    const section = claudeSection(await render());
    // The Enabled switches only: each card also has its own sign-in approval and spare-usage switches.
    const toggles = Array.from(section.querySelectorAll<HTMLInputElement>('.account-card input[type="checkbox"]'))
      .filter((toggle) => !toggle.closest('.sign-in-approval') && !toggle.closest('.spare-usage'));
    expect(toggles.map((toggle) => toggle.disabled)).toEqual([false, false]);
    expect(toggles.map((toggle) => toggle.getAttribute('aria-disabled'))).toEqual(['true', null]);
  });

  it('makes the last-account explanation available on focus while refusing to disable it', async () => {
    const fixture = await render();
    const toggle = claudeSection(fixture).querySelector<HTMLInputElement>('.account-card input[type="checkbox"]')!;
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute('aria-disabled')).toBe('true');
    const matches = toggle.matches.bind(toggle);
    vi.spyOn(toggle, 'matches').mockImplementation(selector => selector === ':focus-visible' || matches(selector));
    toggle.dispatchEvent(new FocusEvent('focus'));
    fixture.detectChanges();
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('At least one account must stay enabled');
    toggle.click();
    await settle(fixture);
    expect(toggle.checked).toBe(true);
    expect(ipc.update).not.toHaveBeenCalled();
  });

  it('leads with the Sign in button only for an account that is not signed in', async () => {
    const section = claudeSection(await render());
    const cards = Array.from(section.querySelectorAll('.account-card'));
    const primaries = cards.map(
      (card) => card.querySelector('.btn-primary')?.textContent?.trim() ?? null,
    );
    expect(primaries).toEqual([null, 'Sign in']);
    // The copy-to-clipboard command stays available, just not as the lead action.
    expect(cards[1]!.textContent).toContain('Copy sign-in command');
  });

  it('still names the expected email on an account that is signed out', async () => {
    const statuses = Array.from(claudeSection(await render()).querySelectorAll('.account-card .status'))
      .map((node) => node.textContent?.replace(/\s+/g, ' ').trim());
    expect(statuses).toEqual(['Signed in as a@example.com', 'Not signed in · a@example.com']);
  });

  it('adds an account when Enter is pressed in the name field', async () => {
    const fixture = await render();
    const input = claudeSection(fixture).querySelector<HTMLInputElement>('.add-row input')!;
    input.value = 'Work';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await settle(fixture);
    expect(ipc.create).toHaveBeenCalledWith({ provider: 'claude', label: 'Work' });
    fixture.destroy();
  });

  it('moves an account up by sending the full new order', async () => {
    const fixture = await render();
    const second = fixture.componentInstance.accountsFor('claude')[1]!;
    await fixture.componentInstance.move(second, -1);
    expect(ipc.setPriorityOrder).toHaveBeenCalledWith('claude', ['max-b-1a2b', 'legacy']);
  });

  it.each([
    { name: 'Move Existing Claude account up', tooltip: 'Move up', reason: 'Already first in this list', index: 0, delta: -1 as const },
    { name: 'Move Max B down', tooltip: 'Move down', reason: 'Already last in this list', index: 1, delta: 1 as const },
  ])('explains the boundary on focus for $name and blocks activation', async ({ name, tooltip, reason, index, delta }) => {
    const fixture = await render();
    try {
      const button = claudeSection(fixture).querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
      expect(button.disabled).toBe(false);
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect(button.classList.contains('aio-reason-disabled')).toBe(true);
      const directive = fixture.debugElement.queryAll(By.directive(AioTooltipDirective))
        .find(element => element.nativeElement === button)!.injector.get(AioTooltipDirective);
      expect(directive.appTooltip()).toBe(tooltip);
      const matches = button.matches.bind(button);
      vi.spyOn(button, 'matches').mockImplementation(selector => selector === ':focus-visible' || matches(selector));
      button.focus();
      fixture.detectChanges();
      expect(document.activeElement).toBe(button);
      const tooltipElement = document.querySelector('[role="tooltip"]')!;
      expect(tooltipElement.textContent).toContain(reason);
      expect(button.getAttribute('aria-describedby')).toContain(tooltipElement.id);
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      fixture.detectChanges();
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
      button.click();
      await settle(fixture);
      expect(ipc.setPriorityOrder).not.toHaveBeenCalled();
      // The handler must also reject a boundary move independently of the directive.
      await fixture.componentInstance.move(fixture.componentInstance.accountsFor('claude')[index]!, delta);
      expect(ipc.setPriorityOrder).not.toHaveBeenCalled();
    } finally {
      fixture.destroy();
    }
  });

  it.each(['Move Existing Claude account down', 'Move Max B up'])('keeps allowed movement available for %s', async name => {
    const fixture = await render();
    try {
      const button = claudeSection(fixture).querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
      expect(button.disabled).toBe(false);
      expect(button.getAttribute('aria-disabled')).toBeNull();
      button.click();
      await settle(fixture);
      expect(ipc.setPriorityOrder).toHaveBeenCalledExactlyOnceWith('claude', ['max-b-1a2b', 'legacy']);
    } finally {
      fixture.destroy();
    }
  });

  it('keeps every move button natively disabled while refreshing accounts', async () => {
    const fixture = await render();
    let finishRefresh!: (value: Awaited<ReturnType<typeof ipc.list>>) => void;
    ipc.list.mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve; }));
    const refresh = fixture.componentInstance.refresh();
    fixture.detectChanges();
    try {
      const buttons = Array.from(claudeSection(fixture).querySelectorAll<HTMLButtonElement>('[aria-label^="Move "]'));
      expect(buttons).toHaveLength(4);
      for (const button of buttons) {
        expect(button.disabled).toBe(true);
        button.click();
      }
      expect(ipc.setPriorityOrder).not.toHaveBeenCalled();
    } finally {
      finishRefresh({ profiles: [account()], pools });
      await refresh;
      fixture.destroy();
    }
  });

  it('labels a switched-off account so a lower account holding Default makes sense', async () => {
    const cards = Array.from(claudeSection(await render()).querySelectorAll('.account-card'));
    expect(cards.map((card) => card.querySelector('.chip.off')?.textContent?.trim() ?? null)).toEqual([null, 'Switched off']);
  });

  it('keeps a second account off until ownership is confirmed, says so, and leaves its box unticked when clicked', async () => {
    const fixture = await render();
    const card = claudeSection(fixture).querySelectorAll<HTMLElement>('.account-card')[1]!;
    const toggle = card.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    // The store would refuse this change; the box must not be left looking ticked.
    toggle.click();
    await settle(fixture);
    expect(toggle.checked).toBe(false);
    expect(ipc.update).not.toHaveBeenCalled();
    expect(toggle.getAttribute('aria-disabled')).toBe('true');
    expect(card.textContent).toContain('stays switched off until you confirm below that these are your own accounts');
  });

  it('lets a switched-off account be switched on once ownership is confirmed', async () => {
    pools = { ...pools, claude: { ...pools.claude, acknowledgedOwnershipAt: 1 } };
    const fixture = await render();
    const card = claudeSection(fixture).querySelectorAll<HTMLElement>('.account-card')[1]!;
    expect(card.textContent).not.toContain('until you confirm');
    const toggle = card.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(toggle.getAttribute('aria-disabled')).toBeNull();
    toggle.click();
    await settle(fixture);
    expect(ipc.update).toHaveBeenCalledExactlyOnceWith({ provider: 'claude', profileId: 'max-b-1a2b', enabled: true });
  });

  describe('use what is left before the weekly reset', () => {
    const SWITCH_WORDS = "Use what's left before the weekly reset";
    const spareBox = (card: HTMLElement) => card.querySelector<HTMLInputElement>('.spare-usage input[type="checkbox"]')!;
    const cards = (fixture: ComponentFixture<ProviderAccountsTabComponent>, provider = 'claude') =>
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(`[data-provider="${provider}"] .account-card`));
    const named = (over: Partial<ProviderAccountView> = {}) =>
      account({ id: 'max-b-1a2b', label: 'Max B', priority: 1, isLegacy: false, enabled: false, ...over });
    const line = (card: HTMLElement) => card.querySelector('.spare-usage-line')?.textContent?.trim() ?? null;

    function status(over: Partial<Omit<SpareAccountStatusView, 'decision'>> & { decision?: Partial<SpareAccountStatusView['decision']> } = {}): SpareAccountStatusView {
      const { decision, ...rest } = over;
      return {
        provider: 'claude',
        accountProfileId: 'legacy',
        label: 'Existing Claude account',
        decision: {
          mayStart: false, reason: 'outside-window', keptBackPercent: null, usageLeftPercent: 60, windowOpensAt: null,
          estimatedStartAt: null, stop: null, ...decision,
        },
        held: null,
        noConfirmedTickets: false,
        linearProblem: null,
        noTicketStore: false,
        runningJobs: 0,
        finishedThisWeek: 0,
        ...rest,
      };
    }

    /** The original sign-in is on, with this status; renders and returns its card. */
    async function renderOn(statusOver?: SpareAccountStatusView | null, profile: Partial<ProviderAccountView> = {}) {
      ipc.list.mockResolvedValueOnce({ profiles: [account({ useSpareUsage: true, ...profile }), named()], pools });
      spareIpc.accounts.mockResolvedValue({ success: true, data: { accounts: statusOver ? [statusOver] : [] } });
      const fixture = await render();
      return { fixture, card: cards(fixture)[0]! };
    }

    it('puts the switch, off, on every Claude and ChatGPT account, the original sign-in included, with the credits promise', async () => {
      ipc.list.mockResolvedValueOnce({
        profiles: [account(), named(), account({ id: 'legacy', provider: 'codex', label: 'ChatGPT', isLegacy: true }), account({ id: 'gpt-b-1a2b', provider: 'codex', label: 'ChatGPT B', priority: 1, isLegacy: false })],
        pools,
      });
      const fixture = await render();
      for (const card of [...cards(fixture), ...cards(fixture, 'codex')]) {
        expect(card.querySelector('.spare-usage')?.textContent).toContain(SWITCH_WORDS);
        expect(card.querySelector('.spare-usage')?.textContent).toContain('Never uses paid extra credits.');
        expect(spareBox(card).checked).toBe(false);
        expect(line(card)).toBeNull();
      }
      // The sign-in approval stays off the original sign-in; this switch does not.
      expect(cards(fixture)[0]!.querySelector('.sign-in-approval')).toBeNull();
    });

    it('is not offered on MiMo accounts, which have no weekly reset', async () => {
      ipc.list.mockResolvedValueOnce({ profiles: [account({ id: 'legacy', provider: 'opencode', label: 'MiMo', isLegacy: true, region: 'ams' })], pools });
      const fixture = await render();
      expect(cards(fixture, 'opencode').length).toBe(1);
      expect(fixture.nativeElement.querySelector('[data-provider="opencode"] .spare-usage')).toBeNull();
    });

    it('saves for a pooled account, sending only that change', async () => {
      const fixture = await render();
      spareBox(cards(fixture)[1]!).click();
      await settle(fixture);
      expect(ipc.update).toHaveBeenCalledExactlyOnceWith({ provider: 'claude', profileId: 'max-b-1a2b', useSpareUsage: true });
    });

    it('saves for the original sign-in', async () => {
      const fixture = await render();
      spareBox(cards(fixture)[0]!).click();
      await settle(fixture);
      expect(ipc.update).toHaveBeenCalledExactlyOnceWith({ provider: 'claude', profileId: 'legacy', useSpareUsage: true });
    });

    it('saves for a ChatGPT account too, and switching off sends false', async () => {
      ipc.list.mockResolvedValueOnce({ profiles: [account({ id: 'legacy', provider: 'codex', label: 'ChatGPT', isLegacy: true, useSpareUsage: true })], pools });
      const fixture = await render();
      const box = spareBox(cards(fixture, 'codex')[0]!);
      expect(box.checked).toBe(true);
      box.click();
      await settle(fixture);
      expect(ipc.update).toHaveBeenCalledExactlyOnceWith({ provider: 'codex', profileId: 'legacy', useSpareUsage: false });
    });

    it('puts the box back when the change is refused, and says why', async () => {
      ipc.update.mockResolvedValueOnce({ success: false, error: { message: 'The settings file is locked.' } });
      const fixture = await render();
      const box = spareBox(cards(fixture)[0]!);
      box.click();
      await settle(fixture);
      expect(box.checked).toBe(false);
      expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('The settings file is locked.');
    });

    it('reads the statuses when the page opens, and again after the switch is saved', async () => {
      const fixture = await render();
      expect(spareIpc.accounts).toHaveBeenCalledTimes(1);
      spareBox(cards(fixture)[0]!).click();
      await settle(fixture);
      expect(spareIpc.accounts).toHaveBeenCalledTimes(2);
    });

    it('shows no status line while the switch is off, whatever the status says', async () => {
      ipc.list.mockResolvedValueOnce({ profiles: [account(), named()], pools });
      spareIpc.accounts.mockResolvedValue({ success: true, data: { accounts: [status({ runningJobs: 2 })] } });
      const fixture = await render();
      expect(line(cards(fixture)[0]!)).toBeNull();
    });

    const T = (day: number, hour: number) => new Date(2026, 11, day, hour, 0).getTime();
    const lines: [string, SpareAccountStatusView, string][] = [
      ['a start time to come', status({ decision: { reason: 'outside-window', estimatedStartAt: T(31, 14) } }), 'Can start from about Thursday 14:00'],
      ['one ticket running', status({ runningJobs: 1, decision: { mayStart: true, reason: null } }), 'Working on 1 ticket'],
      ['two tickets running', status({ runningJobs: 2, decision: { reason: 'at-capacity' } }), 'Working on 2 tickets'],
      ['the person using the account', status({ decision: { reason: 'in-use' } }), 'Waiting while you use this account'],
      ['no confirmed tickets', status({ noConfirmedTickets: true, decision: { mayStart: true, reason: null, estimatedStartAt: 0 } }), 'No confirmed tickets waiting'],
      ['the rest being held back', status({ decision: { reason: 'kept-back', estimatedStartAt: T(31, 14) } }), 'Holding the rest back until nearer the reset'],
      ['tickets finished this week', status({ finishedThisWeek: 3, decision: { reason: 'week-full' } }), 'Finished 3 tickets this week'],
      ['one ticket finished this week', status({ finishedThisWeek: 1, decision: { reason: 'too-close-to-reset' } }), 'Finished 1 ticket this week'],
      ['everything else paused', status({ held: { reason: 'Harness is busy with other work, so the job waits.' }, decision: { mayStart: true, reason: null, estimatedStartAt: 0 } }), 'Paused with everything else'],
      ['automatic use not allowed', status({ decision: { reason: 'account-not-allowed' } }), "Not running: this account's Automatic use is not set to Allowed"],
      ['paid extra credits allowed', status({ decision: { reason: 'paid-credits-on', stop: 'paid-credits' } }), 'Not running while paid extra credits are allowed'],
      ['no usage reading', status({ decision: { reason: 'no-reading' } }), 'Waiting for a usage reading'],
      ['an old usage reading', status({ decision: { reason: 'stale-reading' } }), 'Waiting for a usage reading'],
      ['a week with nothing left', status({ decision: { reason: 'week-full' } }), "This week's usage is all used"],
      ['the 5-hour limit', status({ decision: { reason: 'five-hour-full' } }), 'Waiting for the 5-hour limit to ease'],
      ['a start that would be too near the reset', status({ decision: { reason: 'too-close-to-reset' } }), 'Too close to the reset to start anything'],
    ];
    it.each(lines)('says the right thing for %s', async (_name, statusValue, expected) => {
      const { card } = await renderOn(statusValue);
      expect(line(card)).toBe(expected);
    });

    it('says "Can start now" when the account may start and tickets are waiting', async () => {
      const { card } = await renderOn(status({ decision: { mayStart: true, reason: null, estimatedStartAt: Date.now() - 1000 } }));
      expect(line(card)).toBe('Can start now');
    });

    it('matches a status to its own provider and account, not to a same-named one', async () => {
      const { card } = await renderOn(status({ provider: 'codex', runningJobs: 4 }));
      expect(line(card)).toBeNull();
    });

    it('shows nothing for an account Harness has no status for yet', async () => {
      const { card } = await renderOn(null);
      expect(line(card)).toBeNull();
    });

    it('says so when the statuses could not be read', async () => {
      spareIpc.accounts.mockResolvedValue({ success: false, error: { message: 'The Spare time service has not started.' } });
      ipc.list.mockResolvedValueOnce({ profiles: [account({ useSpareUsage: true })], pools });
      const fixture = await render();
      expect(line(cards(fixture)[0]!)).toBe("Harness could not read this account's status just now.");
    });

    it('shows a Linear problem as typed, with no markup made from it', async () => {
      const { card } = await renderOn(status({ linearProblem: 'Linear said <b>no</b> <img src=x onerror=alert(1)>', decision: { mayStart: true, reason: null, estimatedStartAt: 0 } }));
      expect(line(card)).toBe('Linear said <b>no</b> <img src=x onerror=alert(1)>');
      expect(card.querySelector('.spare-usage b, .spare-usage img')).toBeNull();
    });
  });

  describe('standing sign-in approval', () => {
    const signInBox = (card: HTMLElement) => card.querySelector<HTMLInputElement>('.sign-in-approval input[type="checkbox"]')!;
    const second = (fixture: ComponentFixture<ProviderAccountsTabComponent>) => claudeSection(fixture).querySelectorAll<HTMLElement>('.account-card')[1]!;
    const approved = (over: Partial<ProviderAccountView> = {}) =>
      account({ id: 'max-b-1a2b', label: 'Max B', priority: 1, isLegacy: false, enabled: false, signInApprovedAt: 5, ...over });

    it('offers the approval on each named account, off by default, saying what it does and does not do', async () => {
      const fixture = await render();
      const card = second(fixture);
      expect(signInBox(card).checked).toBe(false);
      expect(card.textContent).toContain('Sign this account in automatically');
      expect(card.textContent).toContain('without asking you each time');
      expect(card.textContent).toContain('never signs anything out');
      expect(card.textContent).not.toContain('Covers');
    });

    it('does not offer it on the tool\'s own existing sign-in, which Harness never signs in for', async () => {
      const fixture = await render();
      expect(claudeSection(fixture).querySelectorAll<HTMLElement>('.account-card')[0]!.querySelector('.sign-in-approval')).toBeNull();
    });

    it('gives the approval with one click and sends only that change', async () => {
      const fixture = await render();
      signInBox(second(fixture)).click();
      await settle(fixture);
      expect(ipc.update).toHaveBeenCalledExactlyOnceWith({ provider: 'claude', profileId: 'max-b-1a2b', signInApproval: true });
    });

    it('lists the tool and every connected computer that has it while approved, and withdraws it with one click', async () => {
      connectedNodesValue = [
        { id: 'pc', name: 'Windows PC', capabilities: { supportedClis: ['claude', 'codex'] } },
        { id: 'mac', name: 'Test Mac', capabilities: { supportedClis: ['codex'] } },
      ];
      ipc.list.mockResolvedValueOnce({ profiles: [account(), approved()], pools });
      const fixture = await render();
      const card = second(fixture);
      expect(signInBox(card).checked).toBe(true);
      expect(card.textContent).toContain('Covers Claude on: Windows PC.');
      signInBox(card).click();
      await settle(fixture);
      expect(ipc.update).toHaveBeenCalledExactlyOnceWith({ provider: 'claude', profileId: 'max-b-1a2b', signInApproval: false });
    });

    it('offers the one-year token switch only once a token exists, and sends only that change', async () => {
      const tokenBox = (card: HTMLElement) => card.querySelectorAll<HTMLInputElement>('.sign-in-approval input[type="checkbox"]')[1];
      ipc.list.mockResolvedValueOnce({ profiles: [account(), approved()], pools });
      let fixture = await render();
      expect(tokenBox(second(fixture))).toBeUndefined();

      ipc.list.mockResolvedValueOnce({
        profiles: [account(), approved({ claudeToken: { mintedAt: Date.UTC(2026, 11, 1), expiresAt: Date.UTC(2027, 11, 1), switchedOver: false } })],
        pools,
      });
      fixture = await render();
      const card = second(fixture);
      expect(tokenBox(card)!.checked).toBe(false);
      expect(card.textContent).toContain('made on 1 Dec 2026');
      expect(card.textContent).toContain('ends on 1 Dec 2027');
      tokenBox(card)!.click();
      await settle(fixture);
      expect(ipc.update).toHaveBeenCalledExactlyOnceWith({ provider: 'claude', profileId: 'max-b-1a2b', claudeTokenSwitchedOver: true });
    });

    it('says so when no other computer with the tool is connected', async () => {
      ipc.list.mockResolvedValueOnce({ profiles: [account(), approved()], pools });
      const fixture = await render();
      expect(second(fixture).textContent).toContain('No other computer with Claude is connected right now.');
    });
  });

  it('offers Remove on the existing sign-in once there is another account, and on no lone account', async () => {
    const original = ipc.list.getMockImplementation();
    const second = account({ id: 'max-b-1a2b', label: 'Max B', priority: 1, isLegacy: false, enabled: true });
    const hasRemove = (card: HTMLElement) =>
      Array.from(card.querySelectorAll('button')).some((button) => button.textContent?.trim() === 'Remove');
    try {
      ipc.list.mockImplementation(async () => ({ profiles: [account({ enabled: false }), second], pools }));
      const confirm = vi.spyOn(TestBed.inject(ConfirmService), 'confirm').mockResolvedValue(true);
      const fixture = await render();
      const legacyCard = claudeSection(fixture).querySelector<HTMLElement>('.account-card')!;
      expect(legacyCard.textContent).not.toContain('can’t be removed');
      expect(hasRemove(legacyCard)).toBe(true);
      Array.from(legacyCard.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Remove')!.click();
      await settle(fixture);
      expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
        message: expect.stringContaining('To use it again later, add it as a new account and sign in to it.'),
      }));
      expect(ipc.remove).toHaveBeenCalledExactlyOnceWith('claude', 'legacy');

      // The only account switched on: Remove says why it is blocked instead of failing after the dialog.
      ipc.list.mockImplementation(async () => ({ profiles: [account(), { ...second, enabled: false }], pools }));
      confirm.mockClear();
      const onlyOn = await render();
      const onlyOnRemove = Array.from(claudeSection(onlyOn).querySelector<HTMLElement>('.account-card')!.querySelectorAll('button'))
        .find((button) => button.textContent?.trim() === 'Remove')!;
      expect(onlyOnRemove.getAttribute('aria-disabled')).toBe('true');
      onlyOnRemove.click();
      await settle(onlyOn);
      expect(confirm).not.toHaveBeenCalled();

      ipc.list.mockImplementation(async () => ({ profiles: [account()], pools }));
      expect(hasRemove(claudeSection(await render()).querySelector<HTMLElement>('.account-card')!)).toBe(false);
      ipc.list.mockImplementation(async () => ({ profiles: [second], pools }));
      expect(hasRemove(claudeSection(await render()).querySelector<HTMLElement>('.account-card')!)).toBe(false);
    } finally {
      if (original) ipc.list.mockImplementation(original);
    }
  });

  it('surfaces a failed change as an error and puts the box back to the real state', async () => {
    pools = { ...pools, claude: { ...pools.claude, acknowledgedOwnershipAt: 1 } };
    ipc.update.mockResolvedValueOnce({ success: false, error: { message: 'Confirm that every Claude account is yours first.' } });
    const fixture = await render();
    const toggle = claudeSection(fixture).querySelectorAll<HTMLElement>('.account-card')[1]!
      .querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    toggle.click();
    await settle(fixture);
    expect(ipc.update).toHaveBeenCalledExactlyOnceWith({ provider: 'claude', profileId: 'max-b-1a2b', enabled: true });
    expect(fixture.nativeElement.querySelector('.error-banner')?.textContent).toContain('Confirm that every Claude account');
    expect(toggle.checked).toBe(false);
  });

  it('renames an account through the in-app modal instead of the no-op window.prompt', async () => {
    const fixture = await render();
    const target = fixture.componentInstance.accountsFor('claude')[0]!;
    fixture.componentInstance.rename(target);
    fixture.detectChanges();
    expect(fixture.componentInstance.renameModalOpen()).toBe(true);
    expect(fixture.componentInstance.renameInitial()).toBe(target.label);

    await fixture.componentInstance.onRenameSubmitted('Renamed Claude account');
    expect(ipc.update).toHaveBeenCalledWith({ provider: 'claude', profileId: target.id, label: 'Renamed Claude account' });
    expect(fixture.componentInstance.renameModalOpen()).toBe(false);
  });

  it('does not call the IPC on rename cancel or an unchanged/blank name', async () => {
    const fixture = await render();
    const target = fixture.componentInstance.accountsFor('claude')[0]!;

    fixture.componentInstance.rename(target);
    fixture.componentInstance.onRenameCancelled();
    expect(ipc.update).not.toHaveBeenCalled();

    fixture.componentInstance.rename(target);
    await fixture.componentInstance.onRenameSubmitted(target.label);
    expect(ipc.update).not.toHaveBeenCalled();
  });
});

describe('ProviderAccountsTabComponent — MiMo accounts', () => {
  function mimoAccount(overrides: Partial<ProviderAccountView> = {}): ProviderAccountView {
    return account({
      id: 'max-b-1a2b',
      provider: 'opencode',
      label: 'MiMo B',
      isLegacy: false,
      region: 'ams',
      expectedIdentity: null,
      binding: { nodeId: 'local', state: 'authenticated', checkedAt: 1 },
      ...overrides,
    });
  }

  function opencodeSection(fixture: ComponentFixture<ProviderAccountsTabComponent>): HTMLElement {
    return fixture.nativeElement.querySelector('[data-provider="opencode"]') as HTMLElement;
  }

  it('distinguishes coding sign-in from missing usage access and reports copying inside the right account', async () => {
    const original = ipc.list.getMockImplementation();
    ipc.list.mockImplementation(async () => ({ profiles: [account(), mimoAccount({ id: 'legacy', isLegacy: true })], pools }));
    let fixture: ComponentFixture<ProviderAccountsTabComponent> | undefined;
    try {
      fixture = await render();
      const card = opencodeSection(fixture).querySelector<HTMLElement>('.account-card')!;
      expect(card.textContent).toContain('Coding sign-in:');
      expect(card.textContent).toContain('No saved usage login');
      const copy = Array.from(card.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Copy coding sign-in command')!;
      expect(copy).toBeDefined();
      copy.click();
      await settle(fixture);
      expect(ipc.launchLogin).toHaveBeenCalledExactlyOnceWith('opencode', 'legacy', undefined);
      expect(ipc.quotaSession).not.toHaveBeenCalled();
      expect(card.querySelector('[role="status"]')?.textContent).toContain('Paste it in your own terminal');
      expect(claudeSection(fixture).querySelector('[role="status"]')).toBeNull();
      expect(fixture.nativeElement.querySelector('.provider-accounts-tab > [role="status"]')).toBeNull();
    } finally {
      fixture?.destroy();
      if (original) ipc.list.mockImplementation(original);
    }
  });

  it('places usage login failures in the clicked account and clears an earlier copying notice', async () => {
    const original = ipc.list.getMockImplementation();
    ipc.list.mockImplementation(async () => ({ profiles: [mimoAccount({ id: 'legacy', isLegacy: true }), mimoAccount({ priority: 1 })], pools }));
    let fixture: ComponentFixture<ProviderAccountsTabComponent> | undefined;
    try {
      fixture = await render();
      await fixture.componentInstance.signIn(fixture.componentInstance.accountsFor('opencode')[0]!);
      ipc.quotaSession.mockResolvedValueOnce({ success: false, error: { message: 'Secure session storage is unavailable.' } });
      const cards = opencodeSection(fixture).querySelectorAll<HTMLElement>('.account-card');
      Array.from(cards[1]!.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Connect usage')!.click();
      await settle(fixture);
      expect(cards[1]!.querySelector('[role="alert"]')?.textContent).toContain('Secure session storage is unavailable.');
      expect(cards[0]!.querySelector('[role="alert"]')).toBeNull();
      expect(fixture.nativeElement.querySelector('.notice-banner[role="status"]')).toBeNull();
    } finally {
      fixture?.destroy();
      if (original) ipc.list.mockImplementation(original);
    }
  });

  it('keeps Xiaomi instructions when usage sign-in follows copying a coding command', async () => {
    const fixture = await render();
    vi.useFakeTimers();
    try {
      const profile = mimoAccount();
      await fixture.componentInstance.signIn(profile);
      await fixture.componentInstance.manageUsageSession(profile, 'connect');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(ipc.verify).not.toHaveBeenCalled();
      expect(fixture.componentInstance.notice()).toContain('Xiaomi sign-in window');
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  it('ignores an older in-flight coding check without stopping the newer account’s sign-in poll', async () => {
    const fixture = await render();
    vi.useFakeTimers();
    try {
      const first = mimoAccount();
      const second = mimoAccount({ id: 'synthetic-next', label: 'Next MiMo' });
      let finishOldCheck: (result: MutationResult) => void = () => { throw new Error('Old check did not start'); };
      ipc.verify
        .mockImplementationOnce(() => new Promise(resolve => { finishOldCheck = resolve; }))
        .mockResolvedValueOnce({ success: true, data: second });
      await fixture.componentInstance.signIn(first);
      await vi.advanceTimersByTimeAsync(5_000);
      await fixture.componentInstance.signIn(second);
      finishOldCheck({ success: true, data: first });
      await Promise.resolve();
      expect(fixture.componentInstance.notice()).toContain('Sign-in command copied for "Next MiMo"');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(ipc.verify).toHaveBeenCalledTimes(2);
      expect(fixture.componentInstance.notice()).toBe('"Next MiMo" is signed in.');
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  it('connects usage independently of CLI sign-in and refreshes the saved connection state', async () => {
    const original = ipc.list.getMockImplementation();
    let connected = false;
    ipc.list.mockImplementation(async () => ({ profiles: [mimoAccount({ quotaSessionConnected: connected })], pools }));
    let fixture: ComponentFixture<ProviderAccountsTabComponent> | undefined;
    try {
      fixture = await render();
      const connect = Array.from(opencodeSection(fixture).querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Connect usage');
      expect(connect).toBeDefined();
      connect!.click();
      await settle(fixture);
      expect(ipc.quotaSession).toHaveBeenCalledExactlyOnceWith('max-b-1a2b', 'connect');
      expect(ipc.launchLogin).not.toHaveBeenCalled();
      expect(fixture.componentInstance.notice()).toContain('Xiaomi sign-in window');
      expect(fixture.componentInstance.notice()).toContain('Refresh');
      expect(opencodeSection(fixture).querySelector('.account-card [role="status"]')?.textContent).toContain('Xiaomi sign-in window');
      connected = true;
      fixture.nativeElement.querySelector('.tab-intro button').click();
      await settle(fixture);
      expect(opencodeSection(fixture).textContent).toContain('Usage session saved');
      expect(opencodeSection(fixture).textContent).toContain('Sign in to usage again');
      expect(opencodeSection(fixture).textContent).toContain('Disconnect usage');
    } finally {
      fixture?.destroy();
      if (original) ipc.list.mockImplementation(original);
    }
  });

  it('disconnects saved usage access and exposes the reconnect control', async () => {
    const original = ipc.list.getMockImplementation();
    ipc.list.mockImplementationOnce(async () => ({ profiles: [mimoAccount({ quotaSessionConnected: true })], pools }));
    ipc.list.mockImplementation(async () => ({ profiles: [mimoAccount({ quotaSessionConnected: false })], pools }));
    let fixture: ComponentFixture<ProviderAccountsTabComponent> | undefined;
    try {
      fixture = await render();
      const disconnect = Array.from(opencodeSection(fixture).querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Disconnect usage');
      expect(disconnect).toBeDefined();
      disconnect!.click();
      await settle(fixture);
      expect(ipc.quotaSession).toHaveBeenCalledExactlyOnceWith('max-b-1a2b', 'disconnect');
      expect(opencodeSection(fixture).textContent).toContain('Connect usage');
      expect(opencodeSection(fixture).textContent).not.toContain('Disconnect usage');
      expect(fixture.componentInstance.notice()).toContain('Saved usage login removed');
    } finally {
      fixture?.destroy();
      if (original) ipc.list.mockImplementation(original);
    }
  });

  it('shows usage connection failures without reporting that a sign-in window opened', async () => {
    const original = ipc.list.getMockImplementation();
    ipc.list.mockImplementation(async () => ({ profiles: [mimoAccount()], pools }));
    ipc.quotaSession.mockResolvedValueOnce({ success: false, error: { message: 'Secure session storage is unavailable.' } });
    let fixture: ComponentFixture<ProviderAccountsTabComponent> | undefined;
    try {
      fixture = await render();
      const connect = Array.from(opencodeSection(fixture).querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Connect usage');
      expect(connect).toBeDefined();
      connect!.click();
      await settle(fixture);
      expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('Secure session storage is unavailable.');
      expect(fixture.nativeElement.querySelector('.notice-banner[role="status"]')).toBeNull();
    } finally {
      fixture?.destroy();
      if (original) ipc.list.mockImplementation(original);
    }
  });

  it('describes the MiMo allowance separately and saves its rendered switching threshold', async () => {
    const original = ipc.list.getMockImplementation();
    ipc.list.mockImplementation(async () => ({
      profiles: [
        ...(['claude', 'codex'] as const).flatMap((provider) => [
          account({ provider }),
          account({ provider, id: 'synthetic-b', isLegacy: false, priority: 1 }),
        ]),
        mimoAccount({ id: 'legacy', isLegacy: true, priority: 0 }),
        mimoAccount({ priority: 1 }),
      ],
      pools,
    }));
    let fixture: ComponentFixture<ProviderAccountsTabComponent> | undefined;
    try {
      fixture = await render();
      const policy = opencodeSection(fixture).querySelector<HTMLElement>('.early-switch')!;
      expect(policy.textContent).toContain('usage allowance');
      expect(policy.textContent).not.toContain('5-hour usage');
      for (const provider of ['claude', 'codex']) {
        const otherPolicy = fixture.nativeElement.querySelector(`[data-provider="${provider}"] .early-switch`);
        expect(otherPolicy.textContent).toContain('5-hour usage');
        expect(otherPolicy.textContent).not.toContain('usage allowance');
      }
      const threshold = policy.querySelector<HTMLInputElement>('input[type="number"]')!;
      expect(threshold.value).toBe('90');
      threshold.value = '95';
      threshold.dispatchEvent(new Event('change'));
      await settle(fixture);
      expect(ipc.updatePool).toHaveBeenCalledWith({ provider: 'opencode', preemptive: { thresholdPct: 95 } });
    } finally {
      fixture?.destroy();
      if (original) ipc.list.mockImplementation(original);
    }
  });

  it('creates a MiMo account with its Token Plan region and Chrome profile', async () => {
    const fixture = await render();
    fixture.componentInstance.setNewLabel('opencode', 'MiMo B');
    fixture.componentInstance.setNewRegion('opencode', 'sgp');
    fixture.componentInstance.setNewChromeProfile('opencode', 'Profile 1');
    await fixture.componentInstance.addAccount('opencode');
    expect(ipc.create).toHaveBeenCalledWith({
      provider: 'opencode',
      label: 'MiMo B',
      region: 'sgp',
      chromeProfile: 'Profile 1',
    });
    fixture.destroy();
  });

  it('omits the Chrome profile when none is given and defaults the region to Europe', async () => {
    const fixture = await render();
    fixture.componentInstance.setNewLabel('opencode', 'MiMo C');
    await fixture.componentInstance.addAccount('opencode');
    expect(ipc.create).toHaveBeenCalledWith({ provider: 'opencode', label: 'MiMo C', region: 'ams' });
    fixture.destroy();
  });

  it('shows each machine’s MiMo sign-in and the exact command for one missing it', async () => {
    const original = ipc.list.getMockImplementation();
    ipc.list.mockImplementation(async () => ({ profiles: [mimoAccount()], pools }));
    connectedNodesValue = [
      { id: 'node-a', name: 'windows-pc', capabilities: { accountProfileIds: { opencode: ['max-b-1a2b'] } } },
      { id: 'node-b', name: 'noahlaptop', capabilities: {} },
    ];
    try {
      const fixture = await render();
      const section = opencodeSection(fixture);
      expect(section.textContent).toContain('windows-pc');
      expect(section.textContent).toContain('Signed in on that machine');
      expect(section.textContent).toContain('noahlaptop');
      expect(section.textContent).toContain('node -e');
      fixture.destroy();
    } finally {
      if (original) ipc.list.mockImplementation(original);
      connectedNodesValue = [];
    }
  });

  it.each(['missing', 'denied', 'success'] as const)(
    'reports the actual clipboard result when the remote Copy button is %s', async (mode) => {
      const original = ipc.list.getMockImplementation();
      const priorClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
      const profile = mimoAccount();
      ipc.list.mockImplementation(async () => ({ profiles: [profile], pools }));
      connectedNodesValue = [{ id: 'node-b', name: 'windows-pc', capabilities: {} }];
      let finishCopy: () => void = () => { throw new Error('Clipboard write was not started'); };
      const writeText = vi.fn(() => mode === 'denied'
        ? Promise.reject(new Error('Clipboard denied'))
        : new Promise<void>((resolve) => { finishCopy = resolve; }));
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: mode === 'missing' ? undefined : { writeText },
      });
      let fixture: ComponentFixture<ProviderAccountsTabComponent> | undefined;
      try {
        fixture = await render();
        const row = opencodeSection(fixture).querySelector<HTMLElement>('.machine-row')!;
        const command = row.querySelector('code')!.textContent!.trim();
        expect(command).toMatch(/^node -e /);
        row.querySelector<HTMLButtonElement>('button')!.click();
        await settle(fixture);
        if (mode === 'success') {
          expect(fixture.nativeElement.querySelector('.notice-banner[role="status"]')).toBeNull();
          expect(writeText).toHaveBeenCalledExactlyOnceWith(command);
          finishCopy();
          await settle(fixture);
          expect(fixture.nativeElement.querySelector('.notice-banner[role="status"]')?.textContent)
            .toContain('Copied the sign-in command. Run it in a terminal on that machine.');
        } else {
          expect(writeText).toHaveBeenCalledTimes(mode === 'missing' ? 0 : 1);
          if (mode === 'denied') expect(writeText).toHaveBeenCalledWith(command);
          expect(fixture.nativeElement.querySelector('.notice-banner[role="status"]')?.textContent)
            .toContain('Could not copy. Select the command shown beside this button and copy it yourself.');
          expect(fixture.nativeElement.querySelector('.notice-banner[role="status"]')?.textContent).not.toMatch(/^Copied /);
        }
        expect(row.querySelector('code')?.textContent?.trim()).toBe(command);
      } finally {
        fixture?.destroy();
        if (original) ipc.list.mockImplementation(original);
        if (priorClipboard) Object.defineProperty(navigator, 'clipboard', priorClipboard);
        else Reflect.deleteProperty(navigator, 'clipboard');
        connectedNodesValue = [];
      }
    },
  );

  it('derives the per-machine sign-in command from the derived provider name', async () => {
    const fixture = await render();
    const command = fixture.componentInstance.nodeLoginCommand(mimoAccount());
    expect(command).toMatch(/^node -e /);
    const script = atob(command.match(/Buffer.from\('([^']+)'/)![1]);
    expect(script).toContain('aio-mimo-max-b-1a2b');
    expect(script).toContain('OPENCODE_MODELS_PATH:file');
    // The legacy account pins its region provider; no region falls back to the picker.
    const legacy = fixture.componentInstance.nodeLoginCommand(mimoAccount({ id: 'legacy', isLegacy: true }));
    const legacyScript = atob(legacy.match(/Buffer.from\('([^']+)'/)![1]);
    expect(legacyScript).toContain('xiaomi-token-plan-ams');
    expect(legacyScript).toContain("['--version']");
    expect(legacyScript).toContain("['auth','import','--standalone']");
    const picker = fixture.componentInstance.nodeLoginCommand(mimoAccount({ id: 'legacy', isLegacy: true, region: undefined }));
    const pickerScript = atob(picker.match(/Buffer.from\('([^']+)'/)![1]);
    expect(pickerScript).toContain("['--version']");
    expect(pickerScript).toContain("chosen.major===2?['auth','login','--standalone']:['auth','login']");
    fixture.destroy();
  });

  describe('providers with no account list', () => {
    it('offers a Sign in button for each of them so a reauth banner always lands somewhere useful', async () => {
      const fixture = await render();
      const root = fixture.nativeElement as HTMLElement;
      const rows = Array.from(root.querySelectorAll<HTMLElement>('.sign-in-row'));
      expect(rows.map((row) => row.getAttribute('data-provider'))).toEqual(['gemini', 'antigravity', 'cursor', 'grok']);
      expect(rows.map((row) => row.querySelector('strong')?.textContent?.trim())).toEqual([
        'Gemini', 'Antigravity', 'Cursor', 'Grok',
      ]);
      expect(rows.every((row) => row.querySelector('button')?.textContent?.trim() === 'Sign in')).toBe(true);
      fixture.destroy();
    });

    it('opens a terminal running that provider’s sign-in command and reports where it landed', async () => {
      const fixture = await render();
      const root = fixture.nativeElement as HTMLElement;
      try {
        root.querySelector<HTMLButtonElement>('[data-testid="sign-in-grok"]')!.click();
        await settle(fixture);
        expect(providerIpc.runProviderLogin).toHaveBeenCalledExactlyOnceWith('grok');
        expect(fixture.componentInstance.notice()).toContain('Terminal');
        expect(fixture.componentInstance.notice()).toContain('grok login');
        // No account card owns this, so the feedback shows at the top of the page.
        expect(root.querySelector('.provider-accounts-tab > [role="status"]')?.textContent)
          .toContain('grok login');
      } finally {
        fixture.destroy();
      }
    });

    it('shows the launcher failure when no terminal could be opened', async () => {
      providerIpc.runProviderLogin.mockResolvedValueOnce({
        success: false,
        error: { message: 'No known sign-in command for provider "grok".' },
      });
      const fixture = await render();
      const root = fixture.nativeElement as HTMLElement;
      try {
        root.querySelector<HTMLButtonElement>('[data-testid="sign-in-grok"]')!.click();
        await settle(fixture);
        expect(root.querySelector('.provider-accounts-tab > [role="alert"]')?.textContent)
          .toContain('No known sign-in command');
      } finally {
        fixture.destroy();
      }
    });
  });
});
