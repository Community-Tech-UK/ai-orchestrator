import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserApprovalRequest } from '@contracts/types/browser';
import { BrowserApprovalsBannerComponent } from './browser-approvals-banner.component';
import { BrowserApprovalsStore } from './browser-approvals.store';
import { InstanceStateService } from './instance/instance-state.service';
import type { Instance } from './instance/instance.types';
import { BrowserGatewayIpcService } from '../services/ipc/browser-gateway-ipc.service';

function makeApproval(overrides: Partial<BrowserApprovalRequest> = {}): BrowserApprovalRequest {
  return {
    id: 'row-1',
    requestId: 'request-1',
    instanceId: 'instance-1',
    provider: 'claude',
    profileId: 'existing-tab:7:42',
    targetId: 'existing-tab:7:42:target',
    toolName: 'browser.upload_file',
    action: 'upload_file',
    actionClass: 'file-upload',
    origin: 'https://instagram.com',
    filePath: '/tmp/rosette.jpg',
    proposedGrant: {
      mode: 'per_action',
      allowedOrigins: [
        { scheme: 'https', hostPattern: 'instagram.com', includeSubdomains: false },
      ],
      allowedActionClasses: ['file-upload'],
      allowExternalNavigation: false,
      autonomous: false,
    },
    status: 'pending',
    createdAt: 1_000,
    expiresAt: 2_000,
    ...overrides,
  };
}

function gatewayResponse(requests: BrowserApprovalRequest[]) {
  return {
    success: true as const,
    data: {
      decision: 'allowed' as const,
      outcome: 'succeeded' as const,
      data: requests,
      auditId: 'audit-1',
    },
  };
}

function makeGateway(requests: BrowserApprovalRequest[]) {
  return {
    listApprovalRequests: vi.fn(async () => gatewayResponse(requests)),
    approveRequest: vi.fn(async () => gatewayResponse([])),
    denyRequest: vi.fn(async () => gatewayResponse([])),
  };
}

describe('BrowserApprovalsBannerComponent', () => {
  let gateway: ReturnType<typeof makeGateway>;
  const router = { navigate: vi.fn(async () => true) };

  function setup(requests: BrowserApprovalRequest[]) {
    TestBed.resetTestingModule();
    gateway = makeGateway(requests);
    TestBed.configureTestingModule({
      imports: [BrowserApprovalsBannerComponent],
      providers: [
        { provide: BrowserGatewayIpcService, useValue: gateway },
        { provide: Router, useValue: router },
      ],
    });
    const fixture = TestBed.createComponent(BrowserApprovalsBannerComponent);
    fixture.detectChanges();
    return fixture;
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('words the saved-login lengths as this session or a fixed time, and says who else can use a longer one', async () => {
    const fixture = setup([makeApproval({ credentialAccess: savedLoginAccess() })]);
    await fixture.whenStable();
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    const duration = element.querySelector<HTMLSelectElement>('.credential-access-duration')!;
    expect(Array.from(duration.options).map((option) => option.textContent?.trim())).toEqual([
      'This session', 'For 1 hour', 'For 24 hours', 'For 7 days', 'For 30 days', 'For 90 days', 'For 1 year',
    ]);
    const note = () => element.querySelector('.banner-duration')?.textContent?.trim();
    expect(note()).toBe('Only this website, computer, saved login and sign-in purpose. Access ends with this session.');
    expect(element.textContent?.toLowerCase()).not.toContain('task');

    duration.value = '7d';
    duration.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(note()).toBe(
      'Only this website, computer, saved login and sign-in purpose. '
      + 'Any session can use this saved login without asking again for 7 days.',
    );
  });

  it('shows one vault field with its exact box, offers no length, and approves it for this session', async () => {
    const pending = makeApproval({ credentialAccess: {
      ...savedLoginAccess(), purposes: ['secret_fill'], secretField: { name: 'Portal recovery phrase', selector: '#userIdentificationAnswer' },
    } });
    const fixture = setup([pending]);
    await fixture.whenStable();
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    for (const expected of ['https://login.example.com', 'windows-pc', 'Example saved login', 'Portal recovery phrase', '#userIdentificationAnswer', '8 hours at most']) {
      expect(element.textContent).toContain(expected);
    }
    expect(element.textContent).not.toContain('undefined');
    expect(element.querySelector('.credential-access-duration')).toBeNull();
    element.querySelector<HTMLButtonElement>('.banner-btn.primary')?.click();
    await fixture.whenStable();
    expect(gateway.approveRequest).toHaveBeenCalledWith(expect.objectContaining({
      requestId: pending.requestId, credentialAccess: { permission: 'task' },
    }));
  });

  it('shows a new-login request with its website, computer and reason, and approves it in one click', async () => {
    const { vaultItemRef: _ref, itemTitle: _title, ...access } = savedLoginAccess();
    const pending = makeApproval({ credentialAccess: { ...access, purposes: ['register'], moveIntoFolder: false, vaultFolder: 'AIO-Agent' } });
    const fixture = setup([pending]);
    await fixture.whenStable();
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.textContent).toContain('New-login permission requested');
    expect(element.textContent).toContain('asks to create a new agent-owned login on https://login.example.com using windows-pc');
    expect(element.textContent).toContain('Reason: Complete the requested sign-in');
    expect(element.textContent).not.toContain('Saved login:');
    expect(element.textContent).not.toContain('undefined');
    expect(element.textContent).toContain('The new login will be saved in the AIO-Agent agent vault folder.');
    expect(element.querySelector('.banner-duration')?.textContent?.trim()).toBe('Only this website and computer. Access ends with this session.');
    expect(element.querySelector('.credential-access-duration')?.getAttribute('aria-label')).toBe('How long to allow creating logins');
    element.querySelector<HTMLButtonElement>('.banner-btn.primary')?.click();
    await fixture.whenStable();
    expect(gateway.approveRequest).toHaveBeenCalledWith(expect.objectContaining({
      requestId: pending.requestId, credentialAccess: { permission: 'task' },
    }));
  });

  describe('restoring access to a protected site', () => {
    const site = 'https://login.example.com';
    const pending = makeApproval({
      toolName: 'browser.recover_secret_observation', action: 'recover_secret_observation', actionClass: 'credential',
      origin: site, filePath: undefined, requestReason: 'Finish the requested report',
      secretRecovery: {
        operationId: '00000000-0000-4000-8000-000000000001', ownerSessionId: 'instance-1', nodeId: 'node-win',
        computerName: 'Windows PC', targetId: 'target-1', origins: [site],
        affectedTabCount: 1, writeGeneration: 'generation-test-only', expiresAt: 2_000,
      },
      proposedGrant: {
        ...makeApproval().proposedGrant, allowedActionClasses: ['read'],
        allowedOrigins: [{ scheme: 'https', hostPattern: 'login.example.com', includeSubdomains: false }],
      },
    });
    const button = (element: HTMLElement, label: string) => Array.from(element.querySelectorAll<HTMLButtonElement>('.banner-btn'))
      .find((candidate) => candidate.textContent?.trim() === label);

    async function show(): Promise<{ fixture: ReturnType<typeof setup>; element: HTMLElement }> {
      const fixture = setup([pending]);
      await fixture.whenStable();
      fixture.detectChanges();
      return { fixture, element: fixture.nativeElement };
    }

    it('recovers access in one click, sending the unchanged proposal and the exact recovery choice', async () => {
      const { fixture, element } = await show();
      button(element, 'Recover access')!.click();
      await fixture.whenStable();
      expect(gateway.approveRequest).toHaveBeenCalledExactlyOnceWith({
        requestId: pending.requestId, grant: pending.proposedGrant,
        reason: 'Approved restoring browser access from permission banner',
        secretRecovery: { permission: 'operation' },
      });
    });

    it('says who asks, what happened, what is allowed and the risk beside the button, with no length to pick', async () => {
      const { fixture, element } = await show();
      TestBed.inject(InstanceStateService).setInstances(new Map([
        ['instance-1', { id: 'instance-1', displayName: 'Monthly report' } as Instance],
      ]));
      fixture.detectChanges();
      const text = element.querySelector('.banner-copy')?.textContent ?? '';
      expect(text).toContain('Resume browser access for login.example.com on Windows PC');
      expect(text).toContain('Session: Monthly report');
      expect(text).toContain('Reason: Finish the requested report');
      expect(text).toContain('What happened: A saved password was entered on this site');
      expect(text).toContain('Reply before:');
      expect(text).toContain('If you allow it: Harness stops protecting this site');
      expect(text).toContain('Risk: The site may still hold the password');
      expect(text).toContain('This does not allow sending, paying or submitting anything else.');
      expect(element.querySelector('.banner-scope')).toBeNull();
      expect(button(element, 'More options')).toBeTruthy();
    });

    it('calls refusing "Keep protected", as the session page does', async () => {
      const { fixture, element } = await show();
      const keep = button(element, 'Keep protected')!;
      expect(keep.hasAttribute('aria-label')).toBe(false);
      expect(keep.classList.contains('danger')).toBe(false);
      keep.click();
      await fixture.whenStable();
      expect(gateway.denyRequest).toHaveBeenCalledWith(expect.objectContaining({ requestId: pending.requestId }));
      expect(gateway.approveRequest).not.toHaveBeenCalled();
    });

    it('keeps the request waiting with a plain sentence when the recovery is refused', async () => {
      const { fixture, element } = await show();
      gateway.approveRequest.mockResolvedValueOnce({ success: true, data: {
        decision: 'denied', outcome: 'not_run', reason: 'secret_recovery_approval_not_applied', auditId: 'placeholder-audit',
      } } as never);
      button(element, 'Recover access')!.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(element.querySelector('.banner-error')?.textContent).toContain("Harness couldn't record this decision.");
      expect(element.querySelector('.banner-details')?.textContent).toContain('secret_recovery_approval_not_applied');
      expect(button(element, 'Recover access')).toBeTruthy();
    });
  });

  describe('signing in an AI tool', () => {
    const signIn = (origin: 'https://auth.openai.com' | 'https://github.com', expectedIdentity: string) => makeApproval({
      toolName: 'browser.fill_device_login', action: 'fill_device_login', actionClass: 'credential', origin, filePath: undefined,
      proposedGrant: {
        ...makeApproval().proposedGrant, allowedActionClasses: ['credential'],
        allowedOrigins: [{ scheme: 'https', hostPattern: new URL(origin).hostname, includeSubdomains: false }],
      },
      deviceLogin: {
        operationHandle: 'operation-placeholder', ownerSessionId: 'instance-1', ownerGeneration: 'generation-placeholder',
        nativeNodeId: 'native-node', nativeProfileId: 'native-profile', nativeComputerName: 'Test Mac',
        browserNodeId: 'browser-node', browserProfileId: 'browser-profile', browserComputerName: 'Test PC', targetId: 'target-1',
        origin, expectedIdentity, sessionName: 'Name when asked',
        extensionInstanceId: 'extension-placeholder', extensionGeneration: 'extension-generation', documentId: 'document-placeholder',
        expiresAt: 2_000,
      },
    });

    it.each([
      ['Codex', 'https://auth.openai.com', 'account@example.test'],
      ['Copilot', 'https://github.com', 'octo-account'],
    ] as const)('allows one %s sign-in with its account and computers shown beside the button', async (tool, origin, account) => {
      const pending = signIn(origin, account);
      const fixture = setup([pending]);
      TestBed.inject(InstanceStateService).setInstances(new Map([
        ['instance-1', { id: 'instance-1', displayName: 'Monthly report' } as Instance],
      ]));
      await fixture.whenStable();
      fixture.detectChanges();
      const element: HTMLElement = fixture.nativeElement;
      const text = element.querySelector('.banner-copy')?.textContent ?? '';
      expect(text).toContain(`Sign in to ${tool} as ${account}`);
      expect(text).toContain('Session: Monthly report');
      expect(text.match(/Session:/g)).toHaveLength(1);
      expect(text).toContain(`Account: ${account}`);
      expect(text).toContain(`${tool} computer: Test Mac`);
      expect(text).toContain(`${tool} profile: native-profile`);
      expect(text).toContain('Browser computer: Test PC');
      expect(text).toContain(`Website: ${new URL(origin).hostname}`);
      expect(text).toContain('Only this sign-in is allowed.');
      expect(element.querySelector('.banner-scope')).toBeNull();
      expect(element.querySelector('.banner-btn.danger')?.textContent?.trim()).toBe('Deny');

      const allow = element.querySelector<HTMLButtonElement>('.banner-btn.primary')!;
      expect(allow.textContent?.trim()).toBe('Allow this sign-in');
      allow.click();
      await fixture.whenStable();
      expect(gateway.approveRequest).toHaveBeenCalledExactlyOnceWith({
        requestId: pending.requestId, grant: pending.proposedGrant,
        reason: 'Approved one AI tool sign-in from permission banner',
        deviceLogin: { permission: 'operation' },
      });
    });
  });

  it('shows the complete saved-login request with this-session permission selected', async () => {
    const pending = makeApproval({ credentialAccess: savedLoginAccess() });
    const fixture = setup([pending]);
    await fixture.whenStable();
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.textContent).toContain('12steps');
    expect(element.textContent).toContain('Complete the requested sign-in');
    expect(element.textContent).toContain('https://login.example.com');
    expect(element.textContent).toContain('windows-pc');
    expect(element.textContent).toContain('Example saved login');
    expect(element.textContent).toContain('Approval will move this login into the AgentVault agent vault folder.');
    const duration = element.querySelector<HTMLSelectElement>('.credential-access-duration');
    expect(duration?.value).toBe('task');
    expect(Array.from(duration?.options ?? []).map((option) => option.value))
      .toEqual(['task', '1h', '24h', '7d', '30d', '90d', '365d']);
    expect(element.textContent).not.toContain('Always allow on this website');
    element.querySelector<HTMLButtonElement>('.banner-btn.primary')?.click();
    await fixture.whenStable();
    expect(gateway.approveRequest).toHaveBeenCalledWith(expect.objectContaining({
      requestId: pending.requestId, credentialAccess: { permission: 'task' },
    }));
  });

  it.each([
    ['1h', 3_600_000], ['24h', 86_400_000], ['7d', 604_800_000],
    ['30d', 2_592_000_000], ['90d', 7_776_000_000], ['365d', 31_536_000_000],
  ] as const)(
    'remembers saved-login permission for %s only when selected', async (duration, rememberForMs) => {
      const fixture = setup([makeApproval({ credentialAccess: savedLoginAccess() })]);
      await fixture.whenStable();
      fixture.detectChanges();
      const element: HTMLElement = fixture.nativeElement;
      const select = element.querySelector<HTMLSelectElement>('.credential-access-duration')!;
      select.value = duration;
      select.dispatchEvent(new Event('change'));
      fixture.detectChanges();
      element.querySelector<HTMLButtonElement>('.banner-btn.primary')?.click();
      await fixture.whenStable();
      expect(gateway.approveRequest).toHaveBeenCalledWith(expect.objectContaining({
        credentialAccess: { permission: 'remember', rememberForMs },
      }));
    },
  );

  it.each([
    { decision: 'denied', outcome: 'not_run', reason: 'vault_locked', message: 'The password vault is locked. Unlock it, then approve again.' },
    { decision: 'allowed', outcome: 'failed', reason: 'worker_disconnected', message: "The saved login couldn't be prepared. Check Details, then try again." },
  ])('retains a failed credential request without treating IPC delivery as approval', async (failure) => {
    const fixture = setup([makeApproval({ credentialAccess: savedLoginAccess() })]);
    await fixture.whenStable();
    fixture.detectChanges();
    gateway.approveRequest.mockResolvedValueOnce({ success: true, data: { decision: failure.decision, outcome: failure.outcome, reason: failure.reason, auditId: 'placeholder-audit' } } as never);
    const store = TestBed.inject(BrowserApprovalsStore);
    const removeRequest = vi.spyOn(store, 'removeRequest');
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.banner-btn.primary')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(removeRequest).not.toHaveBeenCalled();
    expect(store.pendingRequests()).toHaveLength(1);
    expect(fixture.componentInstance.errorMessage()).toBe(failure.message);
    // The raw code is behind Details, never in the sentence, and Details sits outside the clickable copy.
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('.banner-error')?.textContent).not.toContain(failure.reason);
    expect(element.querySelector('.banner-actions .banner-details')?.textContent).toContain(failure.reason);
    expect(element.querySelector('.banner-main .banner-details')).toBeNull();
  });

  it('keeps the raw code of a stored saved-login failure behind Details, and shows no Details when nothing failed', async () => {
    const fixture = setup([makeApproval({ credentialAccess: { ...savedLoginAccess(), operationError: 'worker_disconnected' } })]);
    await fixture.whenStable();
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('.banner-error')?.textContent?.trim())
      .toBe("The saved login couldn't be prepared. Check Details, then try again.");
    expect(element.querySelector('.banner-details summary')?.textContent?.trim()).toBe('Details');
    expect(element.querySelector('.banner-details .banner-raw')?.textContent?.trim()).toBe('worker_disconnected');

    const calm = setup([makeApproval({ credentialAccess: savedLoginAccess() })]);
    await calm.whenStable();
    calm.detectChanges();
    expect((calm.nativeElement as HTMLElement).querySelector('.banner-details')).toBeNull();
  });

  it('shows one plain-language saved-login error after a failed approval', async () => {
    const fixture = setup([makeApproval({ credentialAccess: { ...savedLoginAccess(), operationError: 'vault_locked' } })]);
    await fixture.whenStable();
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    const errors = () => Array.from(element.querySelectorAll('.banner-error')).map((node) => node.textContent?.trim());
    expect(errors()).toEqual(['The password vault is locked. Unlock it, then approve again.']);
    gateway.approveRequest.mockResolvedValueOnce({ success: true, data: { decision: 'denied', outcome: 'not_run', reason: 'vault_locked', auditId: 'placeholder-audit' } } as never);
    element.querySelector<HTMLButtonElement>('.banner-btn.primary')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(errors()).toEqual(['The password vault is locked. Unlock it, then approve again.']);
  });

  it('clears an approval error when the banner moves to the next request', async () => {
    const first = makeApproval({ credentialAccess: savedLoginAccess() });
    const second = makeApproval({ id: 'row-2', requestId: 'request-2', createdAt: 1_500, credentialAccess: savedLoginAccess() });
    const fixture = setup([first, second]);
    await fixture.whenStable();
    fixture.detectChanges();
    gateway.approveRequest.mockResolvedValueOnce({ success: true, data: { decision: 'denied', outcome: 'not_run', reason: 'vault_locked', auditId: 'placeholder-audit' } } as never);
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.banner-btn.primary')?.click();
    await fixture.whenStable();
    expect(fixture.componentInstance.errorMessage()).not.toBeNull();
    TestBed.inject(BrowserApprovalsStore).removeRequest(first.requestId);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.oldestPending()?.requestId).toBe(second.requestId);
    expect(fixture.componentInstance.errorMessage()).toBeNull();
  });

  it('stays hidden when no approvals are pending', async () => {
    const fixture = setup([]);
    await fixture.whenStable();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.approvals-banner')).toBeNull();
  });

  it('shows the oldest pending request from ANY instance with quick actions', async () => {
    const fixture = setup([
      makeApproval({ requestId: 'newer', instanceId: 'instance-2', createdAt: 5_000 }),
      makeApproval({ requestId: 'older', instanceId: 'instance-1', createdAt: 1_000 }),
    ]);
    await fixture.whenStable();
    fixture.detectChanges();

    const element: HTMLElement = fixture.nativeElement;
    const banner = element.querySelector('.approvals-banner');
    expect(banner?.getAttribute('role')).toBe('status');
    expect(banner?.textContent).toContain('2 browser permissions requested');
    // Oldest first: the request that has been blocking its agent longest.
    expect(banner?.textContent).toContain('session instance-1');
    expect(banner?.textContent).toContain('Request 1 of 2');
    expect(banner?.textContent).toContain('#older');
    // The global poll must not be scoped to one instance.
    expect(gateway.listApprovalRequests).toHaveBeenCalledWith({ status: 'pending', limit: 25 });

    const select = element.querySelector<HTMLSelectElement>('.banner-scope');
    expect(Array.from(select?.options ?? []).map((option) => option.textContent?.trim())).toEqual([
      'Allow this once',
      'Allow for this session',
      'Allow without asking (this session)',
      'Always allow on this website',
    ]);

    element.querySelector<HTMLButtonElement>('.banner-btn.primary')?.click();
    await fixture.whenStable();
    expect(gateway.approveRequest).toHaveBeenCalledWith(expect.objectContaining({
      requestId: 'older',
    }));
  });

  it('minimizes to a compact reminder and expands when the pending set changes', async () => {
    const fixture = setup([makeApproval()]);
    await fixture.whenStable();
    fixture.detectChanges();
    const store = TestBed.inject(BrowserApprovalsStore);

    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('[aria-label="Minimize browser approval banner"]')
      ?.click();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.approvals-banner.compact')).not.toBeNull();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('1 browser approval waiting');

    store.pendingRequests.set([makeApproval(), makeApproval({ requestId: 'request-2' })]);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.approvals-banner.compact')).toBeNull();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('2 browser permissions requested');
  });

  it('opens the exact approval on the Permissions view when the banner is clicked', async () => {
    const fixture = setup([makeApproval({ requestId: 'request-focus' })]);
    await fixture.whenStable();
    fixture.detectChanges();

    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.banner-main')?.click();

    expect(router.navigate).toHaveBeenCalledWith(['/browser'], {
      queryParams: { view: 'permissions', requestId: 'request-focus' },
    });
  });

  it('denies the oldest pending request on Deny', async () => {
    const fixture = setup([makeApproval()]);
    await fixture.whenStable();
    fixture.detectChanges();

    const buttons = (fixture.nativeElement as HTMLElement)
      .querySelectorAll<HTMLButtonElement>('.banner-btn');
    const denyButton = Array.from(buttons).find((btn) => btn.textContent?.trim() === 'Deny');
    denyButton?.click();
    await fixture.whenStable();

    expect(gateway.denyRequest).toHaveBeenCalledWith(expect.objectContaining({
      requestId: 'request-1',
    }));
  });

  it('offers narrow in-place choices for a low-risk autonomous proposal', async () => {
    const fixture = setup([
      makeApproval({
        toolName: 'browser.type',
        action: 'type',
        actionClass: 'input',
        proposedGrant: {
          mode: 'autonomous',
          allowedOrigins: [
            { scheme: 'https', hostPattern: 'instagram.com', includeSubdomains: false },
          ],
          allowedActionClasses: ['read', 'navigate', 'input'],
          allowExternalNavigation: false,
          autonomous: true,
        },
      }),
    ]);
    await fixture.whenStable();
    fixture.detectChanges();

    const element: HTMLElement = fixture.nativeElement;
    expect(element.textContent).toContain('type on instagram.com');
    const select = element.querySelector<HTMLSelectElement>('.banner-scope');
    expect(Array.from(select?.options ?? []).map((option) => option.textContent?.trim())).toEqual([
      'Allow this once',
      'Allow for this session',
      'Allow without asking (this session)',
      'Always allow on this website',
    ]);
    const buttons = Array.from(element.querySelectorAll<HTMLButtonElement>('.banner-btn'));
    expect(buttons.map((button) => button.textContent?.trim())).toEqual([
      'Approve',
      'Deny',
      'More options',
    ]);

    select!.value = 'session';
    select!.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    buttons.find((button) => button.textContent?.trim() === 'Approve')?.click();
    await fixture.whenStable();
    expect(gateway.approveRequest).toHaveBeenCalledWith({
      requestId: 'request-1',
      grant: {
        mode: 'session',
        allowedOrigins: [
          { scheme: 'https', hostPattern: 'instagram.com', includeSubdomains: false },
        ],
        allowedActionClasses: ['read', 'navigate', 'input'],
        allowExternalNavigation: false,
        autonomous: false,
      },
      reason: 'Allowed for session from browser permission bar',
    });
  });

  it('narrows Allow this once to the current classified action', async () => {
    const fixture = setup([
      makeApproval({
        toolName: 'browser.type',
        action: 'type',
        actionClass: 'input',
        proposedGrant: {
          mode: 'autonomous',
          allowedOrigins: [],
          allowedActionClasses: ['read', 'navigate', 'input'],
          allowExternalNavigation: false,
          autonomous: true,
        },
      }),
    ]);
    await fixture.whenStable();
    fixture.detectChanges();

    const button = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('.banner-btn'),
    ).find((candidate) => candidate.textContent?.trim() === 'Approve');
    button?.click();
    await fixture.whenStable();

    expect(gateway.approveRequest).toHaveBeenCalledWith(expect.objectContaining({
      grant: expect.objectContaining({
        mode: 'per_action',
        allowedActionClasses: ['input'],
        autonomous: false,
      }),
    }));
  });

  it.each(['session', 'autonomous', 'persistent'] as const)(
    'requires confirmation for a submit request with %s duration', async (mode) => {
      const fixture = setup([
        makeApproval({
          toolName: 'browser.request_grant',
          action: 'request_grant',
          actionClass: 'submit',
          origin: 'https://education.app.jaggaer.com',
          proposedGrant: {
            mode: 'session',
            allowedOrigins: [
              { scheme: 'https', hostPattern: 'education.app.jaggaer.com', includeSubdomains: false },
            ],
            allowedActionClasses: ['read', 'navigate', 'input', 'submit'],
            allowExternalNavigation: false,
            autonomous: false,
          },
        }),
      ]);
      await fixture.whenStable();
      fixture.detectChanges();

      const element: HTMLElement = fixture.nativeElement;
      const select = element.querySelector<HTMLSelectElement>('.banner-scope');
      expect(Array.from(select?.options ?? []).map((option) => option.textContent?.trim())).toEqual([
        'Allow this once',
        'Allow for this session',
        'Allow without asking (this session)',
        'Always allow on this website',
      ]);
      expect(element.querySelector('.banner-btn.primary')?.textContent?.trim()).toBe('Approve');
      expect(element.textContent).toContain('Type education.app.jaggaer.com to allow publishing or deleting');

      select!.value = mode;
      select!.dispatchEvent(new Event('change'));
      fixture.detectChanges();
      element.querySelector<HTMLButtonElement>('.banner-btn.primary')?.click();
      await fixture.whenStable();
      expect(gateway.approveRequest).not.toHaveBeenCalled();
      expect(element.textContent).toContain('Type education.app.jaggaer.com');

      const confirm = element.querySelector<HTMLInputElement>('.banner-confirm input');
      confirm!.value = 'education.app.jaggaer.com';
      confirm!.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      element.querySelector<HTMLButtonElement>('.banner-btn.primary')?.click();
      await fixture.whenStable();

      expect(gateway.approveRequest).toHaveBeenCalledWith(expect.objectContaining({
        grant: expect.objectContaining({
          mode,
          allowedActionClasses: ['read', 'navigate', 'input', 'submit'],
          autonomous: mode !== 'session',
        }),
      }));
    },
  );

  it.each(['session', 'autonomous', 'persistent'] as const)(
    'keeps %s selected and the typed host across a pending-request poll', async (mode) => {
      const pending = makeApproval({
        toolName: 'browser.request_grant',
        action: 'request_grant',
        actionClass: 'submit',
        origin: 'https://education.app.jaggaer.com',
        proposedGrant: {
          mode: 'session',
          allowedOrigins: [
            { scheme: 'https', hostPattern: 'education.app.jaggaer.com', includeSubdomains: false },
          ],
          allowedActionClasses: ['read', 'navigate', 'input', 'submit'],
          allowExternalNavigation: false,
          autonomous: false,
        },
      });
      const fixture = setup([pending]);
      await fixture.whenStable();
      fixture.detectChanges();

      const element: HTMLElement = fixture.nativeElement;
      const select = element.querySelector<HTMLSelectElement>('.banner-scope');
      select!.value = mode;
      select!.dispatchEvent(new Event('change'));
      const confirm = element.querySelector<HTMLInputElement>('.banner-confirm input');
      confirm!.value = 'education.app.jaggaer.com';
      confirm!.dispatchEvent(new Event('input'));
      fixture.detectChanges();

      TestBed.inject(BrowserApprovalsStore).pendingRequests.set([{ ...pending }]);
      fixture.detectChanges();

      expect(element.querySelector<HTMLSelectElement>('.banner-scope')?.value).toBe(mode);
      expect(element.querySelector<HTMLInputElement>('.banner-confirm input')?.value)
        .toBe('education.app.jaggaer.com');

      element.querySelector<HTMLButtonElement>('.banner-btn.primary')?.click();
      await fixture.whenStable();
      expect(gateway.approveRequest).toHaveBeenCalledWith(expect.objectContaining({
        grant: expect.objectContaining({ mode, autonomous: mode !== 'session' }),
      }));
    },
  );

  it('requires the host phrase for a destructive proposal too', async () => {
    const fixture = setup([
      makeApproval({
        toolName: 'browser.request_grant',
        action: 'request_grant',
        actionClass: 'destructive',
        origin: 'https://education.app.jaggaer.com',
        proposedGrant: {
          mode: 'session',
          allowedOrigins: [],
          allowedActionClasses: ['read', 'destructive'],
          allowExternalNavigation: false,
          autonomous: false,
        },
      }),
    ]);
    await fixture.whenStable();
    fixture.detectChanges();

    const element: HTMLElement = fixture.nativeElement;
    expect(Array.from(element.querySelectorAll<HTMLOptionElement>('.banner-scope option'))
      .map((option) => option.textContent?.trim())).toEqual([
      'Allow this once',
      'Allow for this session',
      'Allow without asking (this session)',
      'Always allow on this website',
    ]);
    element.querySelector<HTMLButtonElement>('.banner-btn.primary')?.click();
    await fixture.whenStable();
    expect(gateway.approveRequest).not.toHaveBeenCalled();

    const confirm = element.querySelector<HTMLInputElement>('.banner-confirm input');
    confirm!.value = 'education.app.jaggaer.com';
    confirm!.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    element.querySelector<HTMLButtonElement>('.banner-btn.primary')?.click();
    await fixture.whenStable();
    expect(gateway.approveRequest).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['credential', 'persistent'],
    ['credential', 'autonomous'],
    ['file-upload', 'autonomous'],
  ] as const)('approves %s with the selected %s duration', async (actionClass, mode) => {
    const pending = makeApproval({
      toolName: actionClass === 'credential' ? 'browser.click' : 'browser.upload_file',
      action: actionClass === 'credential' ? 'click' : 'upload_file',
      actionClass,
      proposedGrant: {
        ...makeApproval().proposedGrant,
        allowedActionClasses: [actionClass],
      },
    });
    const fixture = setup([pending]);
    await fixture.whenStable();
    fixture.detectChanges();

    const element: HTMLElement = fixture.nativeElement;
    const select = element.querySelector<HTMLSelectElement>('.banner-scope');
    expect(Array.from(select?.options ?? []).map((option) => option.textContent?.trim())).toEqual([
      'Allow this once', 'Allow for this session', 'Allow without asking (this session)', 'Always allow on this website',
    ]);
    select!.value = mode;
    select!.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    if (mode === 'persistent') {
      expect(element.textContent).toContain('This site and computer, across sessions, until revoked.');
    }
    element.querySelector<HTMLButtonElement>('.banner-btn.primary')?.click();
    await fixture.whenStable();

    expect(gateway.approveRequest).toHaveBeenCalledWith({
      requestId: pending.requestId,
      grant: {
        ...pending.proposedGrant,
        mode,
        autonomous: true,
      },
      reason: mode === 'persistent'
        ? 'Allowed until revoked from browser permission bar'
        : 'Allowed without asking from browser permission bar',
    });
  });

  it.each(['unknown'] as const)(
    'exposes Allow this once and Deny for %s hard stops',
    async (actionClass) => {
      const fixture = setup([
        makeApproval({
          actionClass,
          proposedGrant: {
            mode: 'autonomous',
            allowedOrigins: [],
            allowedActionClasses: [actionClass],
            allowExternalNavigation: false,
            autonomous: true,
          },
        }),
      ]);
      await fixture.whenStable();
      fixture.detectChanges();

      const element: HTMLElement = fixture.nativeElement;
      expect(element.querySelector('.banner-scope')).toBeNull();
      const buttons = Array.from(element.querySelectorAll<HTMLButtonElement>('.banner-btn'));
      expect(buttons.map((button) => button.textContent?.trim())).toEqual([
        'Allow this once',
        'Deny',
        'More options',
      ]);
    },
  );

  it.each(['payment', 'financial_identity', 'sensitive_identity'] as const)(
    'keeps Deny available while withholding quick approval for %s proposals',
    async (actionClass) => {
    const fixture = setup([
      makeApproval({
        actionClass,
        proposedGrant: {
          mode: 'autonomous',
          allowedOrigins: [],
          allowedActionClasses: [actionClass],
          allowExternalNavigation: false,
          autonomous: true,
        },
      }),
    ]);
    await fixture.whenStable();
    fixture.detectChanges();

    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('.banner-btn.primary')).toBeNull();
    const buttons = Array.from(element.querySelectorAll<HTMLButtonElement>('.banner-btn'));
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['Deny', 'More options']);
    const review = buttons.find((btn) => btn.textContent?.trim() === 'More options');
    expect(review).toBeDefined();

    review?.click();
    expect(router.navigate).toHaveBeenCalledWith(['/browser'], {
      queryParams: { view: 'permissions', requestId: 'request-1' },
    });
    },
  );
});

function savedLoginAccess(): NonNullable<BrowserApprovalRequest['credentialAccess']> {
  return {
    taskScope: 'conversation:placeholder-task', sessionName: '12steps',
    reason: 'Complete the requested sign-in', origin: 'https://login.example.com',
    computerName: 'windows-pc', computerId: 'placeholder-computer', scope: 'placeholder-scope',
    vaultItemRef: 'placeholder-item', itemTitle: 'Example saved login',
    vaultFolder: 'AgentVault', moveIntoFolder: true, purposes: ['login'], permission: 'task',
  };
}
