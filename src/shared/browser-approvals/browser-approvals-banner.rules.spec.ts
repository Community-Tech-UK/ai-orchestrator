import { describe, expect, it } from 'vitest';
import type { BrowserApprovalRequest } from '@contracts/types/browser';
import { BrowserApproveRequestPayloadSchema } from '@contracts/schemas/browser';
import { PERMISSION_SCOPE_WORDS } from '../permissions/permission-scope-presentation';
import { buildBrowserGrantProposal } from '../../renderer/app/features/browser/browser-page-view.utils';
import {
  CREDENTIAL_ACCESS_DURATIONS,
  bannerCanQuickApprove,
  bannerConfirmationPhrase,
  bannerGrantModes,
  bannerGrantRequiresConfirmation,
  bannerModeChoice,
  bannerModeLabel,
  buildBannerGrant,
  credentialAccessChoice,
  credentialAccessErrorText,
  credentialAccessLasts,
  credentialAccessMovement,
  credentialAccessPurpose,
  credentialAccessWords,
  isNewLoginRequest,
} from './browser-approvals-banner.rules';

function makeApproval(overrides: Partial<BrowserApprovalRequest> = {}): BrowserApprovalRequest {
  return {
    id: 'row-1',
    requestId: 'request-1',
    instanceId: 'instance-1',
    provider: 'claude',
    profileId: 'existing-tab:7:42',
    targetId: 'existing-tab:7:42:target',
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
    status: 'pending',
    createdAt: 1_000,
    expiresAt: 2_000,
    ...overrides,
  };
}

describe('browser-approvals-banner.rules', () => {
  it('withholds all generic grant modes for a saved-login access request', () => {
    const approval = makeApproval({ credentialAccess: {
      taskScope: 'conversation:placeholder-task', sessionName: 'Example session', reason: 'Sign in',
      origin: 'https://example.com', computerName: 'windows-pc', computerId: 'placeholder-computer', scope: 'placeholder-scope',
      vaultItemRef: 'placeholder-item', itemTitle: 'Example login', vaultFolder: 'AgentVault',
      moveIntoFolder: false, purposes: ['login'], permission: 'task',
    } });
    expect(bannerCanQuickApprove(approval)).toBe(true);
    expect(bannerGrantModes(approval)).toEqual([]);
    for (const mode of ['per_action', 'session', 'autonomous', 'persistent'] as const) {
      expect(buildBannerGrant(approval, mode)).toBeNull();
      expect(buildBrowserGrantProposal(approval, mode, true, true)).toBeNull();
    }
    expect(credentialAccessChoice('task')).toEqual({ permission: 'task' });
    expect(credentialAccessChoice('7d')).toEqual({ permission: 'remember', rememberForMs: 604_800_000 });
    expect(credentialAccessChoice('30d')).toEqual({ permission: 'remember', rememberForMs: 2_592_000_000 });
    expect(credentialAccessChoice('90d')).toEqual({ permission: 'remember', rememberForMs: 7_776_000_000 });
    expect(credentialAccessChoice('365d')).toEqual({ permission: 'remember', rememberForMs: 31_536_000_000 });
  });
  it('offers all durations for a request_grant that includes submit', () => {
    const approval = makeApproval();
    expect(bannerCanQuickApprove(approval)).toBe(true);
    expect(bannerGrantModes(approval)).toEqual(['per_action', 'session', 'autonomous', 'persistent']);
    expect(bannerModeLabel('per_action')).toBe('Allow this once');
    expect(bannerModeLabel('session')).toBe('Allow for this session');
    expect(bannerModeLabel('autonomous')).toBe('Allow without asking (this session)');
    expect(bannerModeLabel('persistent')).toBe('Always allow on this website');
    expect(buildBannerGrant(approval, 'session')).toEqual({
      mode: 'session',
      allowedOrigins: approval.proposedGrant.allowedOrigins,
      allowedActionClasses: ['read', 'navigate', 'input', 'submit'],
      allowExternalNavigation: false,
      autonomous: false,
    });
  });

  it('words every browser permission length with the scope phrases the other cards use', () => {
    expect(bannerModeLabel('per_action')).toBe(PERMISSION_SCOPE_WORDS.once.allow);
    expect(bannerModeLabel('session')).toBe(PERMISSION_SCOPE_WORDS.session.allow);
    expect(bannerModeLabel('autonomous')).toBe(PERMISSION_SCOPE_WORDS['without-asking'].allow);
    expect(bannerModeLabel('persistent')).toBe(`${PERMISSION_SCOPE_WORDS.always.allow} on this website`);
  });

  it('names a grant length in the short shared words, for lists of active grants', () => {
    expect(bannerModeChoice('per_action')).toBe('Once');
    expect(bannerModeChoice('session')).toBe('This session');
    expect(bannerModeChoice('autonomous')).toBe('Without asking (this session)');
    expect(bannerModeChoice('persistent')).toBe('Always');
  });

  it('words the saved-login lengths as this session or a fixed time, and never calls it a task', () => {
    expect(CREDENTIAL_ACCESS_DURATIONS.map((duration) => [duration.value, duration.label])).toEqual([
      ['task', 'This session'],
      ['1h', 'For 1 hour'],
      ['24h', 'For 24 hours'],
      ['7d', 'For 7 days'],
      ['30d', 'For 30 days'],
      ['90d', 'For 90 days'],
      ['365d', 'For 1 year'],
    ]);
    for (const duration of CREDENTIAL_ACCESS_DURATIONS) {
      expect(duration.label.toLowerCase()).not.toContain('task');
    }
    expect(credentialAccessWords('task').allow).toBe('Allow for this session');
    expect(credentialAccessWords('7d').allow).toBe('Allow for 7 days');
    expect(credentialAccessWords('7d').lasts).toBe('for 7 days');
  });

  it('keeps the full proposed classes on Allow this once for request_grant', () => {
    const approval = makeApproval();
    expect(buildBannerGrant(approval, 'per_action')?.allowedActionClasses).toEqual([
      'read',
      'navigate',
      'input',
      'submit',
    ]);
  });

  it('offers unattended and forever for ordinary browsing proposals', () => {
    const approval = makeApproval({
      actionClass: 'input',
      proposedGrant: {
        mode: 'autonomous',
        allowedOrigins: [],
        allowedActionClasses: ['read', 'navigate', 'input'],
        allowExternalNavigation: false,
        autonomous: true,
      },
    });
    expect(bannerGrantModes(approval)).toEqual(['per_action', 'session', 'autonomous', 'persistent']);
    expect(buildBannerGrant(approval, 'autonomous')).toMatchObject({
      mode: 'autonomous',
      allowedActionClasses: ['read', 'navigate', 'input'],
      autonomous: true,
    });
  });

  it('narrows Allow once on a mutation to the classified action', () => {
    const approval = makeApproval({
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
    });
    expect(buildBannerGrant(approval, 'per_action')).toMatchObject({
      mode: 'per_action',
      allowedActionClasses: ['input'],
      autonomous: false,
    });
  });

  it('offers reusable credential approvals scoped to the proposed classes', () => {
    const approval = makeApproval({
      toolName: 'browser.click',
      action: 'click',
      actionClass: 'credential',
      proposedGrant: {
        mode: 'autonomous',
        allowedOrigins: [],
        allowedActionClasses: ['credential'],
        allowExternalNavigation: false,
        autonomous: true,
      },
    });
    expect(bannerGrantModes(approval)).toEqual(['per_action', 'session', 'autonomous', 'persistent']);
    expect(buildBannerGrant(approval, 'persistent')).toMatchObject({
      mode: 'persistent',
      allowedActionClasses: ['credential'],
      autonomous: true,
    });
  });

  it('keeps unclassified actions once-only', () => {
    const approval = makeApproval({
      actionClass: 'unknown',
      proposedGrant: {
        ...makeApproval().proposedGrant,
        allowedActionClasses: ['input', 'unknown'],
      },
    });
    expect(bannerGrantModes(approval)).toEqual(['per_action']);
    expect(buildBannerGrant(approval, 'session')).toBeNull();
    expect(buildBannerGrant(approval, 'autonomous')).toBeNull();
    expect(buildBannerGrant(approval, 'persistent')).toBeNull();
    expect(buildBannerGrant(approval, 'per_action')?.allowedActionClasses).toEqual(['unknown']);
    expect(buildBrowserGrantProposal(approval, 'per_action', true, true)?.allowedActionClasses)
      .toEqual(['unknown']);
    for (const mode of ['session', 'autonomous', 'persistent'] as const) {
      expect(buildBrowserGrantProposal(approval, mode, true, true)).toBeNull();
    }
  });

  it.each(['per_action', 'session', 'autonomous', 'persistent'] as const)(
    'uses the same eligible action classes in both surfaces for %s', (mode) => {
      const approval = makeApproval({
        actionClass: 'input',
        proposedGrant: {
          ...makeApproval().proposedGrant,
          allowedActionClasses: ['input', 'unknown'],
        },
      });
      const banner = buildBannerGrant(approval, mode);
      const page = buildBrowserGrantProposal(approval, mode, false, false);
      expect(page).toEqual(banner);
      expect(page?.allowedActionClasses).toEqual(mode === 'per_action' ? ['input', 'unknown'] : ['input']);
      expect(BrowserApproveRequestPayloadSchema.safeParse({ requestId: approval.requestId, grant: page }).success)
        .toBe(true);

      const mutation = { ...approval, toolName: 'browser.click', action: 'click' };
      expect(buildBrowserGrantProposal(mutation, mode, false, false))
        .toEqual(buildBannerGrant(mutation, mode));
      expect(buildBrowserGrantProposal(mutation, mode, false, false)?.allowedActionClasses).toEqual(['input']);
    },
  );

  it.each(['banner', 'page'] as const)(
    '%s forever approvals narrow wildcard and multi-site proposals before IPC validation', (surface) => {
      const approval = makeApproval({
        origin: 'https://login.example.com:8443',
        proposedGrant: {
          ...makeApproval().proposedGrant,
          allowedOrigins: [
            { scheme: 'https', hostPattern: 'example.com', includeSubdomains: true },
            { scheme: 'https', hostPattern: 'second.example.net', includeSubdomains: false },
          ],
        },
      });
      const grant = surface === 'banner'
        ? buildBannerGrant(approval, 'persistent')
        : buildBrowserGrantProposal(approval, 'persistent', false, false);

      expect(grant?.allowedOrigins).toEqual([
        { scheme: 'https', hostPattern: 'login.example.com', port: 8443, includeSubdomains: false },
      ]);
      expect(BrowserApproveRequestPayloadSchema.safeParse({
        requestId: approval.requestId, grant,
      }).success).toBe(true);
      expect(approval.proposedGrant.allowedOrigins).toHaveLength(2);
      expect(approval.proposedGrant.allowedOrigins[0]?.includeSubdomains).toBe(true);
      expect(buildBannerGrant(approval, 'autonomous')?.allowedOrigins)
        .toEqual(approval.proposedGrant.allowedOrigins);
      expect(buildBrowserGrantProposal(approval, 'autonomous', false, false)?.allowedOrigins)
        .toEqual(approval.proposedGrant.allowedOrigins);
    },
  );

  it('uses the displayed URL when no origin was supplied and omits default ports', () => {
    const approval = makeApproval({ origin: undefined, url: 'https://login.example.com:443/login' });
    const expected = [{ scheme: 'https', hostPattern: 'login.example.com', includeSubdomains: false }];
    expect(buildBannerGrant(approval, 'persistent')?.allowedOrigins).toEqual(expected);
    expect(buildBrowserGrantProposal(approval, 'persistent', false, false)?.allowedOrigins).toEqual(expected);
  });

  it.each([undefined, '', 'invalid', 'file:///tmp/page.html', 'https://*.example.com'])(
    'withholds forever without an exact HTTP site (%s)', (origin) => {
      const approval = makeApproval({ origin, url: undefined });
      expect(bannerGrantModes(approval)).toEqual(['per_action', 'session', 'autonomous']);
      expect(buildBannerGrant(approval, 'persistent')).toBeNull();
      expect(buildBrowserGrantProposal(approval, 'persistent', false, false)).toBeNull();
    },
  );

  it.each(['payment', 'financial_identity', 'sensitive_identity'] as const)(
    'withholds banner approval for %s proposals',
    (actionClass) => {
      const approval = makeApproval({
        actionClass,
        proposedGrant: {
          mode: 'per_action',
          allowedOrigins: [],
          allowedActionClasses: [actionClass],
          allowExternalNavigation: false,
          autonomous: false,
        },
      });
      expect(bannerCanQuickApprove(approval)).toBe(false);
      expect(buildBannerGrant(approval, 'per_action')).toBeNull();
      for (const mode of ['per_action', 'session', 'autonomous', 'persistent'] as const) {
        expect(buildBrowserGrantProposal(approval, mode, true, true)).toBeNull();
      }
    },
  );

  it('withholds banner approval when a never-grantable class is mixed into the proposal', () => {
    const approval = makeApproval({
      actionClass: 'input',
      proposedGrant: {
        mode: 'session',
        allowedOrigins: [],
        allowedActionClasses: ['read', 'input', 'payment'],
        allowExternalNavigation: false,
        autonomous: false,
      },
    });
    expect(bannerCanQuickApprove(approval)).toBe(false);
    expect(buildBannerGrant(approval, 'session')).toBeNull();
    expect(buildBrowserGrantProposal(approval, 'session', false, false)).toBeNull();
    expect(buildBrowserGrantProposal(approval, 'persistent', true, true)).toBeNull();
  });

  it('offers unattended and forever for file-upload and file-download', () => {
    for (const actionClass of ['file-upload', 'file-download'] as const) {
      const approval = makeApproval({
        toolName: actionClass === 'file-upload' ? 'browser.upload_file' : 'browser.download_file',
        action: actionClass === 'file-upload' ? 'upload_file' : 'download_file',
        actionClass,
        proposedGrant: {
          mode: 'session',
          allowedOrigins: [],
          allowedActionClasses: [actionClass],
          allowExternalNavigation: false,
          autonomous: false,
        },
      });
      expect(bannerGrantModes(approval)).toEqual(['per_action', 'session', 'autonomous', 'persistent']);
    }
  });

  it('requires the host phrase before minting submit or destructive classes', () => {
    const submitGrant = buildBannerGrant(makeApproval(), 'session');
    expect(submitGrant).not.toBeNull();
    expect(bannerGrantRequiresConfirmation(submitGrant!)).toBe(true);
    expect(bannerConfirmationPhrase(makeApproval())).toBe('education.app.jaggaer.com');

    const destructive = makeApproval({
      actionClass: 'destructive',
      proposedGrant: {
        mode: 'session',
        allowedOrigins: [],
        allowedActionClasses: ['read', 'destructive'],
        allowExternalNavigation: false,
        autonomous: false,
      },
    });
    expect(bannerGrantModes(destructive)).toEqual(['per_action', 'session', 'autonomous', 'persistent']);
    expect(bannerGrantRequiresConfirmation(buildBannerGrant(destructive, 'per_action')!)).toBe(true);
    expect(bannerGrantRequiresConfirmation(buildBannerGrant(destructive, 'autonomous')!)).toBe(true);
    expect(bannerGrantRequiresConfirmation(buildBannerGrant(destructive, 'persistent')!)).toBe(true);
  });

  it('explains saved-login approval failures in plain language', () => {
    expect(credentialAccessErrorText('vault_locked')).toBe('The password vault is locked. Unlock it, then approve again.');
    expect(credentialAccessErrorText('authenticator_code_not_set_up')).toContain('no authenticator code set up');
    expect(credentialAccessErrorText('target_closed')).toContain('open a fresh sign-in tab');
    expect(credentialAccessErrorText('vault_relock_failed:placeholder_reason')).toContain('could not be unlocked again');
    expect(credentialAccessErrorText('placeholder_unknown_reason')).toBe("The saved login couldn't be prepared. Check Details, then try again.");
  });
});

describe('credentialAccessPurpose', () => {
  const access = (purposes: ('login' | 'totp' | 'email_code')[], senderDomains?: string[]) => makeApproval({ credentialAccess: {
    taskScope: 'conversation:placeholder-task', sessionName: 'Example session', reason: 'Register',
    origin: 'https://tap.tcsapps.com', computerName: 'windows-pc', computerId: 'placeholder-computer', scope: 'placeholder-scope',
    vaultItemRef: 'placeholder-item', itemTitle: 'Example login', vaultFolder: 'AgentVault',
    moveIntoFolder: false, purposes, ...(senderDomains ? { senderDomains } : {}), permission: 'task',
  } });

  it('names the senders whose emailed codes the agent may read', () => {
    expect(credentialAccessPurpose(access(['email_code', 'login'], ['britishcouncil.org'])))
      .toBe('read sign-in codes emailed from britishcouncil.org and sign in with this saved login');
  });

  it('says the website itself sends the codes when no sender is declared', () => {
    expect(credentialAccessPurpose(access(['email_code']))).toBe('read sign-in codes this website emails');
  });
});

describe('a request to create a new agent-owned login', () => {
  const newLogin = makeApproval({ credentialAccess: {
    taskScope: 'conversation:placeholder-task', sessionName: 'Example session', reason: 'Create a monitoring account',
    origin: 'https://dashboard.example.com', computerName: 'windows-pc', computerId: 'placeholder-computer', scope: 'placeholder-scope',
    vaultFolder: 'AIO-Agent', moveIntoFolder: false, purposes: ['register'], permission: 'task',
  } });

  it('says what it allows and where the new login goes, with no saved login to name', () => {
    expect(isNewLoginRequest(newLogin)).toBe(true);
    expect(credentialAccessPurpose(newLogin)).toBe('create a new agent-owned login');
    expect(credentialAccessMovement(newLogin)).toBe('The new login will be saved in the AIO-Agent agent vault folder.');
  });

  it('says what a longer choice lets other sessions do', () => {
    expect(credentialAccessLasts(newLogin, 'task')).toBe('Access ends with this session.');
    expect(credentialAccessLasts(newLogin, '7d')).toBe(`Any session can create new logins on this website without asking again ${credentialAccessWords('7d').lasts}.`);
  });
});
