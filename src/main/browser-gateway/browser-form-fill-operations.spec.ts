import { describe, expect, it, vi } from 'vitest';
import type { BrowserGatewayResult } from '@contracts/types/browser';
import {
  fillCredentialOperation,
  resolveEmailSenderDomains,
  type FillOperationDeps,
} from './browser-form-fill-operations';
import { fillHttpAuthOperation } from './browser-http-auth-fill-operation';
import { credentialFailureCode } from './browser-credential-fill-targeting';
import type { BrowserGatewayFillCredentialRequest } from './browser-gateway-service-types';
import { CredentialVaultError } from './browser-credential-vault';
import { CREDENTIAL_VAULT_ERROR_CODES } from './browser-credential-vault-codes';
import { EmailCodeReaderError, MailboxReaderError } from './browser-email-code-reader';

const loggerWarn = vi.hoisted(() => vi.fn());
vi.mock('../logging/logger', () => ({
  getLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: loggerWarn }),
}));

const ORIGIN = 'https://portal.in-tendhost.co.uk';

describe('resolveEmailSenderDomains', () => {
  it('defaults to the origin\'s registrable domain when no domains are requested', () => {
    // The common case is a noreply@ sender on the parent domain, which the
    // explicit-domain rule below already accepts; the default matches it.
    expect(resolveEmailSenderDomains(ORIGIN, undefined)).toEqual(['in-tendhost.co.uk']);
    expect(resolveEmailSenderDomains(ORIGIN, [])).toEqual(['in-tendhost.co.uk']);
  });

  it('defaults to the host itself when it has no registrable domain', () => {
    expect(resolveEmailSenderDomains('http://localhost:4567', undefined)).toEqual(['localhost']);
    expect(resolveEmailSenderDomains('http://127.0.0.1:4567', undefined)).toEqual(['127.0.0.1']);
  });

  it('never defaults to a public or platform suffix', () => {
    // A tenant of a platform suffix is its own registrable domain.
    expect(resolveEmailSenderDomains('https://foo.github.io', undefined)).toEqual(['foo.github.io']);
  });

  it('accepts the exact host, subdomains, the registrable domain, and siblings', () => {
    expect(resolveEmailSenderDomains(ORIGIN, ['portal.in-tendhost.co.uk'])).toBeTruthy();
    expect(resolveEmailSenderDomains(ORIGIN, ['mail.portal.in-tendhost.co.uk'])).toBeTruthy();
    // Registrable parent domain — the common noreply@ sender case.
    expect(resolveEmailSenderDomains(ORIGIN, ['in-tendhost.co.uk'])).toBeTruthy();
    // Sibling subdomain under the same registrable domain.
    expect(resolveEmailSenderDomains(ORIGIN, ['mailer.in-tendhost.co.uk'])).toBeTruthy();
  });

  it('rejects public suffixes — an eTLD is never "related"', () => {
    expect(resolveEmailSenderDomains(ORIGIN, ['co.uk'])).toBeNull();
    expect(resolveEmailSenderDomains(ORIGIN, ['uk'])).toBeNull();
    expect(resolveEmailSenderDomains('https://foo.github.io', ['github.io'])).toBeNull();
  });

  it('rejects unrelated domains outright', () => {
    expect(resolveEmailSenderDomains(ORIGIN, ['some-bank.com'])).toBeNull();
    expect(resolveEmailSenderDomains(ORIGIN, ['tendhost.co.uk'])).toBeNull();
    // One bad domain poisons the whole request.
    expect(resolveEmailSenderDomains(ORIGIN, ['in-tendhost.co.uk', 'evil.com'])).toBeNull();
  });

  it('fails closed to exact/subdomain matches for hosts with no registrable domain', () => {
    expect(resolveEmailSenderDomains('http://localhost:4567', ['localhost'])).toBeTruthy();
    expect(resolveEmailSenderDomains('http://localhost:4567', ['example.com'])).toBeNull();
  });

  it('normalizes case and whitespace', () => {
    expect(resolveEmailSenderDomains(ORIGIN, ['  In-TendHost.CO.UK '])).toEqual([
      'in-tendhost.co.uk',
    ]);
  });

  describe('authorization-declared senders (shared notification platforms)', () => {
    // GOV.UK services send their one-time codes through Notify, whose
    // registrable domain (service.gov.uk) differs from the service's own
    // (gca.gov.uk). Without an explicit allowance every such login is unusable.
    const GOV_ORIGIN = 'https://auth.reportmi.gca.gov.uk';
    const NOTIFY = 'notifications.service.gov.uk';

    it('rejects the unrelated sender when no authorization declares it', () => {
      expect(resolveEmailSenderDomains(GOV_ORIGIN, [NOTIFY])).toBeNull();
    });

    it('accepts it when the live authorization declares it', () => {
      expect(resolveEmailSenderDomains(GOV_ORIGIN, [NOTIFY], [NOTIFY])).toEqual([NOTIFY]);
    });

    it('includes declared senders alongside the registrable domain by default', () => {
      expect(resolveEmailSenderDomains(GOV_ORIGIN, undefined, [NOTIFY])).toEqual([
        'gca.gov.uk',
        NOTIFY,
      ]);
    });

    it('does not duplicate a declared sender that is the default domain', () => {
      expect(
        resolveEmailSenderDomains(GOV_ORIGIN, undefined, ['gca.gov.uk']),
      ).toEqual(['gca.gov.uk']);
    });

    it('defaults to the parent domain Report MI actually sends from', () => {
      // report-mi@gca.gov.uk, for a sign-in page on auth.reportmi.gca.gov.uk.
      expect(resolveEmailSenderDomains(GOV_ORIGIN, undefined)).toEqual(['gca.gov.uk']);
      expect(resolveEmailSenderDomains(GOV_ORIGIN, ['gca.gov.uk'])).toEqual(['gca.gov.uk']);
    });

    it('refuses public suffixes and other government departments', () => {
      expect(resolveEmailSenderDomains(GOV_ORIGIN, ['gov.uk'])).toBeNull();
      expect(resolveEmailSenderDomains(GOV_ORIGIN, ['service.gov.uk'])).toBeNull();
      expect(resolveEmailSenderDomains(GOV_ORIGIN, ['hmrc.gov.uk'])).toBeNull();
    });

    it('still rejects any sender the authorization did not declare', () => {
      expect(resolveEmailSenderDomains(GOV_ORIGIN, ['evil.example'], [NOTIFY])).toBeNull();
      // One undeclared domain poisons the request even beside a declared one.
      expect(
        resolveEmailSenderDomains(GOV_ORIGIN, [NOTIFY, 'evil.example'], [NOTIFY]),
      ).toBeNull();
    });

    it('normalizes declared senders for case and whitespace', () => {
      expect(
        resolveEmailSenderDomains(GOV_ORIGIN, ['NOTIFICATIONS.Service.GOV.UK'], ['  notifications.service.gov.uk ']),
      ).toEqual([NOTIFY]);
    });

    it('ignores an empty declaration list', () => {
      expect(resolveEmailSenderDomains(GOV_ORIGIN, [NOTIFY], [])).toBeNull();
      expect(resolveEmailSenderDomains(GOV_ORIGIN, [NOTIFY], ['   '])).toBeNull();
    });
  });

  it('returns null for an unparseable origin', () => {
    expect(resolveEmailSenderDomains('not a url', ['example.com'])).toBeNull();
  });
});

describe('fillCredentialOperation secure extension revalidation', () => {
  const makeRequest = (
    kind: 'password' | 'email_code',
  ): BrowserGatewayFillCredentialRequest => ({
    instanceId: 'instance-1',
    provider: 'codex',
    profileId: 'existing-tab:node-1:42',
    targetId: 'extension:node-1:42',
    vaultItemRef: 'opaque-vault-ref',
    fields: [{ selector: '#credential', kind }],
  });

  it.each(['password', 'email_code'] as const)(
    'rechecks extension compatibility after origin refresh before resolving %s',
    async (kind) => {
      let compatible = true;
      const vaultRead = vi.fn(async () => 'NON_SECRET_TEST_PLACEHOLDER');
      const mailboxRead = vi.fn(async () => ({
        code: '000000',
        messageId: 'message-1',
        matchedSender: 'no-reply@example.test',
      }));
      const deps: FillOperationDeps = {
        result: (<T>(input: unknown) => input as BrowserGatewayResult<T>) as FillOperationDeps['result'],
        hasExistingTab: () => true,
        sharedTabCredentialFillAllowed: () => true,
        sharedTabSecureCredentialFillSupported: () => compatible,
        resolveCredentialProfileScope: () => 'node-1',
        type: vi.fn(),
        select: vi.fn(),
        click: vi.fn(),
        readControl: vi.fn(),
        driverType: vi.fn(),
      httpAuthNavigate: vi.fn(),
        refreshTargetOrigin: vi.fn(async () => {
          compatible = false;
          return 'https://www.instagram.com';
        }),
        credentialVault: {
          getSecretForFill: vaultRead,
          createAgentCredential: vi.fn(),
          getGenericSecretForFill: vi.fn(),
        } as unknown as FillOperationDeps['credentialVault'],
        credentialAuthorizations: {
          check: vi.fn(() => ({ authorized: true as const })),
        } as unknown as FillOperationDeps['credentialAuthorizations'],
        emailCodeReader: { fetchCode: mailboxRead },
      };

      const result = await fillCredentialOperation(deps, makeRequest(kind));

      expect(result).toMatchObject({
        decision: 'denied',
        outcome: 'not_run',
        reason: 'shared_tab_secure_credential_fill_unavailable',
      });
      expect(vaultRead).not.toHaveBeenCalled();
      expect(mailboxRead).not.toHaveBeenCalled();
      expect(deps.driverType).not.toHaveBeenCalled();
    },
  );
});

describe('fillCredentialOperation required portal path', () => {
  const BUYER_ORIGIN = 'https://supplier.in-tend.co.uk';
  const request: BrowserGatewayFillCredentialRequest = {
    profileId: 'existing-tab:node-1:42',
    targetId: 'extension:node-1:42',
    vaultItemRef: 'opaque-vault-ref',
    fields: [{ selector: '#password', kind: 'password' }],
    requiredPortalPath: '/cpcatapult',
  };
  const makeDeps = (readTargetUrl: FillOperationDeps['readTargetUrl']) => {
    const vaultRead = vi.fn(async () => 'NON_SECRET_TEST_PLACEHOLDER');
    const deps: FillOperationDeps = {
      result: (<T>(input: unknown) => input as BrowserGatewayResult<T>) as FillOperationDeps['result'],
      hasExistingTab: () => true,
      sharedTabCredentialFillAllowed: () => true,
      sharedTabSecureCredentialFillSupported: () => true,
      resolveCredentialProfileScope: () => 'node-1',
      type: vi.fn(),
      select: vi.fn(),
      click: vi.fn(),
      readControl: vi.fn(),
      driverType: vi.fn(async () => ({ valueApplied: true })),
      httpAuthNavigate: vi.fn(),
      // Origin alone cannot tell the two buyers apart: it is the same for both.
      refreshTargetOrigin: vi.fn(async () => BUYER_ORIGIN),
      ...(readTargetUrl ? { readTargetUrl } : {}),
      credentialVault: {
        getSecretForFill: vaultRead,
        createAgentCredential: vi.fn(),
        getGenericSecretForFill: vi.fn(),
      } as unknown as FillOperationDeps['credentialVault'],
      credentialAuthorizations: {
        check: vi.fn(() => ({ authorized: true as const })),
      } as unknown as FillOperationDeps['credentialAuthorizations'],
    };
    return { deps, vaultRead };
  };

  it('types when the live page is inside the required portal', async () => {
    const { deps } = makeDeps(vi.fn(async () => `${BUYER_ORIGIN}/cpcatapult/home`));
    expect(await fillCredentialOperation(deps, request)).toMatchObject({ decision: 'allowed', outcome: 'succeeded' });
    expect(deps.driverType).toHaveBeenCalledTimes(1);
  });

  it('refuses before the vault is read when the page is already in another portal', async () => {
    const { deps, vaultRead } = makeDeps(vi.fn(async () => `${BUYER_ORIGIN}/publicagroup/home`));
    expect(await fillCredentialOperation(deps, request))
      .toMatchObject({ decision: 'denied', reason: 'portal_changed_before_fill' });
    expect(vaultRead).not.toHaveBeenCalled();
    expect(deps.driverType).not.toHaveBeenCalled();
  });

  it('refuses a same-origin redirect that lands after the first read, just before typing', async () => {
    const readTargetUrl = vi.fn()
      .mockResolvedValueOnce(`${BUYER_ORIGIN}/cpcatapult/home`)
      .mockResolvedValue(`${BUYER_ORIGIN}/publicagroup/home`);
    const { deps } = makeDeps(readTargetUrl);
    expect(await fillCredentialOperation(deps, request))
      .toMatchObject({ decision: 'denied', reason: 'portal_changed_before_fill' });
    expect(deps.driverType).not.toHaveBeenCalled();
  });

  it('hands the portal path to the type command so the extension re-checks it at the write', async () => {
    const { deps } = makeDeps(vi.fn(async () => `${BUYER_ORIGIN}/cpcatapult/home`));
    await fillCredentialOperation(deps, request);
    expect(vi.mocked(deps.driverType).mock.calls[0]?.[8]).toBe('/cpcatapult');
    const { requiredPortalPath: _omit, ...open } = request;
    const { deps: openDeps } = makeDeps(undefined);
    await fillCredentialOperation(openDeps, open);
    expect(vi.mocked(openDeps.driverType).mock.calls[0]?.[8]).toBeUndefined();
  });

  it('refuses before the vault is read when the extension cannot enforce the portal path', async () => {
    const { deps, vaultRead } = makeDeps(vi.fn(async () => `${BUYER_ORIGIN}/cpcatapult/home`));
    // An older bundle is secure for origin-only fills but cannot re-check the path.
    deps.sharedTabSecureCredentialFillSupported = vi.fn((_p, _t, requiresPortalBinding) => !requiresPortalBinding);
    expect(await fillCredentialOperation(deps, request))
      .toMatchObject({ decision: 'denied', reason: 'shared_tab_secure_credential_fill_unavailable' });
    expect(vaultRead).not.toHaveBeenCalled();
    expect(deps.driverType).not.toHaveBeenCalled();
    const { requiredPortalPath: _omit, ...open } = request;
    expect(await fillCredentialOperation(deps, open)).toMatchObject({ decision: 'allowed' });
  });

  it('fails closed when the live URL cannot be read', async () => {
    const { deps } = makeDeps(undefined);
    expect(await fillCredentialOperation(deps, request))
      .toMatchObject({ decision: 'denied', reason: 'target_unavailable' });
    expect(deps.driverType).not.toHaveBeenCalled();
  });

  it('keeps the origin-only check when no portal is required', async () => {
    const { deps } = makeDeps(undefined);
    const { requiredPortalPath: _omit, ...open } = request;
    expect(await fillCredentialOperation(deps, open)).toMatchObject({ decision: 'allowed' });
  });
});

describe('fillCredentialOperation authorization denial', () => {
  it('returns an actionable reason when the live origin is not on the standing grant', async () => {
    const NODE_ID = 'bb62e3ee-ccd7-4ea4-93f1-4ac0a0cd04be';
    const liveOrigin = 'https://education.app.jaggaer.com';
    const deps: FillOperationDeps = {
      result: (<T>(input: unknown) => input as BrowserGatewayResult<T>) as FillOperationDeps['result'],
      hasExistingTab: () => true,
      sharedTabCredentialFillAllowed: () => true,
      sharedTabSecureCredentialFillSupported: () => true,
      resolveCredentialProfileScope: () => NODE_ID,
      type: vi.fn(),
      select: vi.fn(),
      click: vi.fn(),
      readControl: vi.fn(),
      driverType: vi.fn(),
      httpAuthNavigate: vi.fn(),
      refreshTargetOrigin: vi.fn(async () => liveOrigin),
      credentialVault: {
        getSecretForFill: vi.fn(),
        createAgentCredential: vi.fn(),
        getGenericSecretForFill: vi.fn(),
      } as unknown as FillOperationDeps['credentialVault'],
      credentialAuthorizations: {
        check: vi.fn(() => ({ authorized: false as const, reason: 'origin_not_authorized' as const })),
        list: vi.fn(() => [
          {
            allowedOrigins: [
              { scheme: 'https' as const, hostPattern: 'uktrade.app.jaggaer.com', includeSubdomains: false },
            ],
          },
        ]),
      } as unknown as FillOperationDeps['credentialAuthorizations'],
    };

    const result = await fillCredentialOperation(deps, {
      instanceId: 'instance-1',
      provider: 'codex',
      profileId: `existing-tab:n.${NODE_ID}:7:42`,
      targetId: `existing-tab:n.${NODE_ID}:7:42:target`,
      vaultItemRef: 'opaque-vault-ref',
      fields: [
        { selector: '#user', kind: 'username' },
        { selector: '#pass', kind: 'password' },
      ],
    });

    expect(result.decision).toBe('denied');
    expect(result.reason).toMatch(/^credential_not_authorized:origin_not_authorized:/);
    expect(result.reason).toContain(liveOrigin);
    expect(result.reason).toContain('https://uktrade.app.jaggaer.com');
    expect(result.reason).toContain('browser.request_grant does not cover credential fill');
    expect(result.reason).toContain('browser.request_credential_access');
    expect(result.reason).toContain('Wait for its approved status');
    expect(deps.credentialVault?.getSecretForFill).not.toHaveBeenCalled();
    expect(deps.driverType).not.toHaveBeenCalled();
  });
});

describe('fillCredentialOperation fill-origin resolution (embedded cross-origin forms)', () => {
  // LCN's real shape: https://www.lcn.com/login embeds its form from
  // https://login.lcn.com through #login-iframe, so #username/#password live in
  // a frame whose origin is NOT the page origin the tab shows. The origin-bound
  // writer only types into frames of the receiving origin, so the fill must key
  // authorization, vault binding and the write on THAT origin while the page
  // origin keeps guarding against the tab navigating away.
  const PAGE_ORIGIN = 'https://www.lcn.com';
  const FORM_ORIGIN = 'https://login.lcn.com';

  function makeDeps(options: {
    frameOrigin?: string | undefined;
    driverType?: FillOperationDeps['driverType'];
  }): FillOperationDeps & {
    checked: ReturnType<typeof vi.fn>;
    vaultRead: ReturnType<typeof vi.fn>;
  } {
    const checked = vi.fn(() => ({ authorized: true as const }));
    const vaultRead = vi.fn(async () => 'TEST_ONLY_USERNAME_VALUE');
    return {
      result: (<T>(input: unknown) => input as BrowserGatewayResult<T>) as FillOperationDeps['result'],
      hasExistingTab: () => true,
      sharedTabCredentialFillAllowed: () => true,
      sharedTabSecureCredentialFillSupported: () => true,
      resolveCredentialProfileScope: () => 'n.test',
      type: vi.fn(),
      select: vi.fn(),
      click: vi.fn(),
      readControl: vi.fn(async () => ({})),
      resolveFieldFrameOrigin: vi.fn(async () => options.frameOrigin),
      driverType: options.driverType ?? vi.fn(async () => undefined),
      httpAuthNavigate: vi.fn(),
      refreshTargetOrigin: vi.fn(async () => PAGE_ORIGIN),
      credentialVault: {
        getSecretForFill: vaultRead,
        createAgentCredential: vi.fn(),
        getGenericSecretForFill: vi.fn(),
      } as unknown as FillOperationDeps['credentialVault'],
      credentialAuthorizations: { check: checked } as unknown as FillOperationDeps['credentialAuthorizations'],
      checked,
      vaultRead,
    };
  }

  const request = (fields: Array<{ selector: string; kind: 'username' | 'password' }>) => ({
    instanceId: 'instance-1',
    provider: 'codex' as const,
    profileId: 'existing-tab:n.test:7:42',
    targetId: 'existing-tab:n.test:7:42:target',
    vaultItemRef: 'opaque-vault-ref',
    fields,
  });

  it('authorizes, binds and writes against the FRAME origin while watching the page origin', async () => {
    const driverType = vi.fn(async () => undefined);
    const deps = makeDeps({ frameOrigin: FORM_ORIGIN, driverType });

    const result = await fillCredentialOperation(deps, request([
      { selector: '#username', kind: 'username' },
      { selector: '#password', kind: 'password' },
    ]));

    expect(result).toMatchObject({ decision: 'allowed', outcome: 'succeeded', data: { filled: 2 } });
    // The audit row names the origin that received the secret (LT-703 live run
    // found it empty on allowed and dispatch-failed fills).
    expect(result).toMatchObject({ origin: FORM_ORIGIN });
    // Authorization + vault binding + the receiving-origin check all name the
    // form's frame origin, never the embedding page's.
    for (const call of deps.checked.mock.calls) {
      expect(call[0]).toMatchObject({ origin: FORM_ORIGIN });
    }
    expect(deps.vaultRead.mock.calls.map(([input]) => input.origin)).toEqual([FORM_ORIGIN, FORM_ORIGIN]);
    // The write is scoped to the form's frames, with the page origin kept for
    // the navigation re-check.
    expect(driverType).toHaveBeenCalledTimes(2);
    for (const call of driverType.mock.calls) {
      expect(call).toEqual([
        'existing-tab:n.test:7:42',
        'existing-tab:n.test:7:42:target',
        expect.any(String),
        expect.any(String),
        FORM_ORIGIN,
        expect.any(String),
        expect.any(Function),
        PAGE_ORIGIN,
        undefined,
      ]);
    }
  });

  it('falls back to the page origin when the control reports no frame origin', async () => {
    const driverType = vi.fn(async (..._args: unknown[]) => undefined);
    const deps = makeDeps({ frameOrigin: undefined, driverType });

    await fillCredentialOperation(deps, request([{ selector: '#username', kind: 'username' }]));

    expect(deps.vaultRead.mock.calls.map(([input]) => input.origin)).toEqual([PAGE_ORIGIN]);
    expect(driverType.mock.calls[0]?.[4]).toBe(PAGE_ORIGIN);
  });

  it('refuses rather than guess when the secret-observation guard blocks the probe', async () => {
    const driverType = vi.fn(async (..._args: unknown[]) => undefined);
    const deps = makeDeps({ driverType });
    deps.resolveFieldFrameOrigin = vi.fn(async () => {
      throw new Error(
        'browser_secret_observation_blocked_for_tainted_origin: command not run. Secret protection is active.',
      );
    });

    const result = await fillCredentialOperation(deps, request([
      { selector: '#username', kind: 'username' },
    ]));

    // "We may not look" is not "the control is missing": with the destination
    // unknown, writing blind is exactly what the origin lock forbids.
    expect(result).toMatchObject({
      decision: 'denied',
      outcome: 'not_run',
      reason: 'resolve_field_origin:browser_secret_observation_blocked_for_tainted_origin',
      data: null,
    });
    expect(deps.vaultRead).not.toHaveBeenCalled();
    expect(driverType).not.toHaveBeenCalled();
  });

  it('does not blame a missing control on a multi-origin split', async () => {
    const driverType = vi.fn(async (..._args: unknown[]) => undefined);
    const deps = makeDeps({ driverType });
    // #typo resolves nothing at all; only #username reports a frame origin.
    deps.resolveFieldFrameOrigin = vi.fn(async (_p, _t, selector) => {
      if (selector === '#typo') throw new Error('No element matches selector: #typo');
      return FORM_ORIGIN;
    });

    const result = await fillCredentialOperation(deps, request([
      { selector: '#typo', kind: 'username' },
      { selector: '#username', kind: 'password' },
    ]));

    // A bad selector is not a multi-origin split: the fill proceeds against the
    // one resolved origin and the dispatch step reports the missing control.
    expect(result.reason ?? '').not.toContain('credential_fields_span_multiple_origins');
    expect(deps.vaultRead.mock.calls.map(([input]) => input.origin)).toEqual([FORM_ORIGIN, FORM_ORIGIN]);
    expect(driverType).toHaveBeenCalledTimes(2);
  });

  it('refuses to split one credential across frames of different origins', async () => {
    const driverType = vi.fn(async () => undefined);
    const origins = [FORM_ORIGIN, 'https://other.example'];
    const deps = makeDeps({ driverType });
    deps.resolveFieldFrameOrigin = vi.fn(async () => origins.shift() as string);

    const result = await fillCredentialOperation(deps, request([
      { selector: '#username', kind: 'username' },
      { selector: '#password', kind: 'password' },
    ]));

    expect(result).toMatchObject({
      decision: 'denied',
      outcome: 'not_run',
      reason: 'credential_fields_span_multiple_origins',
      data: null,
    });
    expect(deps.vaultRead).not.toHaveBeenCalled();
    expect(driverType).not.toHaveBeenCalled();
  });
});

describe('fillCredentialOperation failure classification (no swallowed errors)', () => {
  const PAGE_ORIGIN = 'https://www.lcn.com';

  function makeDeps(driverType: FillOperationDeps['driverType']): FillOperationDeps {
    return {
      result: (<T>(input: unknown) => input as BrowserGatewayResult<T>) as FillOperationDeps['result'],
      hasExistingTab: () => true,
      sharedTabCredentialFillAllowed: () => true,
      sharedTabSecureCredentialFillSupported: () => true,
      resolveCredentialProfileScope: () => 'n.test',
      type: vi.fn(),
      select: vi.fn(),
      click: vi.fn(),
      readControl: vi.fn(async () => ({})),
      driverType,
      httpAuthNavigate: vi.fn(),
      refreshTargetOrigin: vi.fn(async () => PAGE_ORIGIN),
      credentialVault: {
        getSecretForFill: vi.fn(async () => 'TEST_ONLY_SECRET_VALUE'),
        createAgentCredential: vi.fn(),
        getGenericSecretForFill: vi.fn(),
      } as unknown as FillOperationDeps['credentialVault'],
      credentialAuthorizations: {
        check: vi.fn(() => ({ authorized: true as const })),
      } as unknown as FillOperationDeps['credentialAuthorizations'],
    };
  }

  const request = (): BrowserGatewayFillCredentialRequest => ({
    instanceId: 'instance-1',
    provider: 'codex',
    profileId: 'existing-tab:n.test:7:42',
    targetId: 'existing-tab:n.test:7:42:target',
    vaultItemRef: 'opaque-vault-ref',
    fields: [
      { selector: '#username', kind: 'username' },
      { selector: '#password', kind: 'password' },
    ],
  });

  it('reports the exact failure step and a fixed cause code when the write is refused', async () => {
    const deps = makeDeps(vi.fn(async () => {
      throw new Error('credential_selector_outside_authorized_origin');
    }));

    const result = await fillCredentialOperation(deps, request());

    expect(result).toMatchObject({
      decision: 'denied',
      outcome: 'failed',
      reason: 'dispatch:credential_selector_outside_authorized_origin',
      origin: PAGE_ORIGIN,
      data: null,
    });
    // The audit summary names the step, the field and the count as well.
    const summary = (result as { summary?: string }).summary ?? '';
    expect(summary).toContain('failed at dispatch');
    expect(summary).toContain('#username');
    expect(summary).toContain('after filling 0 field(s)');
  });

  it('names the vault step and cause when the secret cannot be resolved', async () => {
    const deps = makeDeps(vi.fn(async () => undefined));
    (deps.credentialVault!.getSecretForFill as ReturnType<typeof vi.fn>)
      .mockRejectedValue(new CredentialVaultError('bound elsewhere', 'origin_mismatch'));

    const result = await fillCredentialOperation(deps, request());

    expect(result).toMatchObject({
      decision: 'denied',
      outcome: 'failed',
      reason: 'vault_resolve:origin_mismatch',
      data: null,
    });
  });

  it('collapses a page-derived message to the opaque fallback and never echoes it', async () => {
    const PAGE_DERIVED = 'input handler echoed TEST_ONLY_SECRET_VALUE back';
    const deps = makeDeps(vi.fn(async () => {
      throw new Error(PAGE_DERIVED);
    }));

    const result = await fillCredentialOperation(deps, request());

    expect(result).toMatchObject({
      decision: 'denied',
      outcome: 'failed',
      reason: 'dispatch:credential_fill_failed',
      data: null,
    });
    expect(JSON.stringify(result)).not.toContain('TEST_ONLY_SECRET_VALUE');
    expect(JSON.stringify(result)).not.toContain('input handler echoed');
  });

  it('collapses even an identifier-shaped message that is not a known code', async () => {
    // A generated secret is itself identifier-shaped, so "looks like a code"
    // must never be the criterion — only allowlisted codes cross.
    const CODE_SHAPED_SECRET = 'kR7xQ2mVp9LtYw4BnHs6';
    const deps = makeDeps(vi.fn(async () => {
      throw new Error(CODE_SHAPED_SECRET);
    }));

    const result = await fillCredentialOperation(deps, request());

    expect(result).toMatchObject({
      decision: 'denied',
      outcome: 'failed',
      reason: 'dispatch:credential_fill_failed',
      data: null,
    });
    expect(JSON.stringify(result)).not.toContain(CODE_SHAPED_SECRET);
  });

  it('passes only allowlisted fixed codes through to the reason', async () => {
    const deps = makeDeps(vi.fn(async () => {
      throw new Error('credential_write_dispatch_failed_or_may_have_applied_DO_NOT_retry_without_verifying_page_state');
    }));

    const result = await fillCredentialOperation(deps, request());

    expect(result.reason).toBe(
      'dispatch:credential_write_dispatch_failed_or_may_have_applied_DO_NOT_retry_without_verifying_page_state',
    );
  });

  it('does not trust a foreign error that impersonates a vault error with a dynamic code', async () => {
    // The ONLY exemption from the allowlist is CredentialVaultError's closed
    // code union. An error that merely calls itself one — with a code that is
    // really an identifier-shaped secret — must still collapse.
    const FORGED_CODE = 'kR7xQ2mVp9LtYw4BnHs6';
    const forged = Object.assign(new Error('forged'), {
      name: 'CredentialVaultError',
      code: FORGED_CODE,
    });
    const deps = makeDeps(vi.fn(async () => {
      throw forged;
    }));

    const result = await fillCredentialOperation(deps, request());

    expect(result).toMatchObject({
      decision: 'denied',
      outcome: 'failed',
      reason: 'dispatch:credential_fill_failed',
      data: null,
    });
    expect(JSON.stringify(result)).not.toContain(FORGED_CODE);
    expect(JSON.stringify(result)).not.toContain('forged');
  });

  it('passes every vault code the closed union can carry', () => {
    // The list lives in browser-credential-vault-codes.ts as
    // `satisfies Record<CredentialVaultErrorCode, true>`, so a union member
    // added without being listed there is a COMPILE error. This test pins that
    // each listed code then survives the failure boundary (and the impersonation
    // test above pins that nothing else does).
    for (const code of CREDENTIAL_VAULT_ERROR_CODES) {
      const error = Object.assign(new Error('x'), { name: 'CredentialVaultError', code });
      expect(credentialFailureCode(error, 'FALLBACK'), code).toBe(code);
    }
  });
});

describe('fillCredentialOperation vault recovery failure', () => {
  it('returns the distinct redacted re-lock reason to the browser caller', async () => {
    const driverType = vi.fn();
    const deps: FillOperationDeps = {
      result: (<T>(input: unknown) => input as BrowserGatewayResult<T>) as FillOperationDeps['result'],
      hasExistingTab: () => false,
      type: vi.fn(),
      select: vi.fn(),
      click: vi.fn(),
      readControl: vi.fn(),
      driverType,
      httpAuthNavigate: vi.fn(),
      refreshTargetOrigin: vi.fn(async () => ORIGIN),
      credentialVault: {
        getSecretForFill: vi.fn(async () => {
          throw new CredentialVaultError(
            'Credential vault re-lock recovery failed (vault_relock_failed:empty_password)',
            'vault_relock_failed:empty_password',
          );
        }),
        createAgentCredential: vi.fn(),
        getGenericSecretForFill: vi.fn(),
      },
      credentialAuthorizations: {
        check: vi.fn(() => ({ authorized: true as const })),
      },
    };

    const result = await fillCredentialOperation(deps, {
      profileId: 'managed-profile',
      targetId: 'target-1',
      vaultItemRef: 'opaque-vault-ref',
      fields: [{ selector: '#password', kind: 'password' }],
    });

    expect(result).toMatchObject({
      decision: 'denied',
      outcome: 'failed',
      reason: 'vault_resolve:vault_relock_failed:empty_password',
    });
    expect(driverType).not.toHaveBeenCalled();
  });
});

describe('fillHttpAuthOperation', () => {
  const CHALLENGE_URL = 'https://portal.in-tendhost.co.uk/admin/report';
  const CHALLENGE_ORIGIN = 'https://portal.in-tendhost.co.uk';

  function makeHttpAuthDeps(options: {
    pageOrigin?: string;
    liveUrl?: string;
    secondPageOrigin?: string;
    authorized?: boolean;
    authorizationReason?: string;
    sharedTabAllowed?: boolean;
    httpAuthSupported?: boolean;
    existingTab?: boolean;
    dispatch?: FillOperationDeps['httpAuthNavigate'];
    /** The extension refuses page reads (it cannot check Chrome's prompt page). */
    pageUnreadable?: boolean;
    /** What the extension says the waiting prompt's origin is; an Error when none is confirmed. */
    promptOrigin?: string | Error;
    /** Only this origin is approved for the saved login. */
    approvedOrigin?: string;
  } = {}) {
    const vaultRead = vi.fn(async ({ kind }: { kind: string }) =>
      kind === 'username' ? 'alice' : 'TEST_ONLY_HTTP_AUTH_PASSWORD');
    const dispatch = options.dispatch ?? vi.fn(async () => ({
      httpAuth: 'answered' as const,
      tab: { tabId: 42, windowId: 7, url: CHALLENGE_URL },
    }));
    const results: unknown[] = [];
    let pageReads = 0;
    const deps = {
      result: ((input: unknown) => {
        results.push(input);
        return input;
      }) as FillOperationDeps['result'],
      hasExistingTab: () => options.existingTab !== false,
      sharedTabCredentialFillAllowed: () => options.sharedTabAllowed !== false,
      sharedTabSecureCredentialFillSupported: () => true,
      sharedTabSecureHttpAuthSupported: () => options.httpAuthSupported !== false,
      resolveCredentialProfileScope: () => 'n.test',
      type: vi.fn(),
      select: vi.fn(),
      click: vi.fn(),
      readControl: vi.fn(),
      driverType: vi.fn(),
      httpAuthNavigate: dispatch,
      readTargetUrl: vi.fn(async () => {
        if (options.pageUnreadable) throw new Error('browser_secret_inspection_unavailable: command not run.');
        return options.liveUrl ?? CHALLENGE_URL;
      }),
      readHttpAuthChallengeOrigin: vi.fn(async () => {
        if (options.promptOrigin instanceof Error) throw options.promptOrigin;
        if (options.promptOrigin === undefined) throw new Error('http_auth_no_pending_challenge');
        return options.promptOrigin;
      }),
      refreshTargetOrigin: vi.fn(async () => {
        if (options.pageUnreadable) throw new Error('browser_secret_inspection_unavailable: command not run.');
        pageReads += 1;
        return pageReads > 1 && options.secondPageOrigin !== undefined
          ? options.secondPageOrigin
          : options.pageOrigin ?? CHALLENGE_ORIGIN;
      }),
      credentialVault: {
        getSecretForFill: vaultRead,
        createAgentCredential: vi.fn(),
        getGenericSecretForFill: vi.fn(),
      } as unknown as FillOperationDeps['credentialVault'],
      credentialAuthorizations: {
        check: vi.fn(({ origin }: { origin: string }) => (options.authorized === false
          || (options.approvedOrigin !== undefined && origin !== options.approvedOrigin)
          ? { authorized: false as const, reason: (options.authorizationReason ?? 'origin_not_authorized') as 'origin_not_authorized' }
          : { authorized: true as const })),
        list: vi.fn(() => []),
      } as unknown as FillOperationDeps['credentialAuthorizations'],
    } satisfies FillOperationDeps & Record<string, unknown>;
    return { deps: deps as FillOperationDeps, vaultRead, dispatch, results };
  }

  const request = (url?: string) => ({
    instanceId: 'instance-1',
    provider: 'codex' as const,
    profileId: 'existing-tab:7:42',
    targetId: 'existing-tab:7:42:target',
    vaultItemRef: 'opaque-vault-ref',
    ...(url ? { url } : {}),
  });

  it.each([
    ['the shared-tab opt-in is off', { sharedTabAllowed: false }, 'http_auth_shared_tab_not_allowed', CHALLENGE_URL],
    ['the target is a managed profile', { existingTab: false }, 'http_auth_managed_profiles_unsupported', CHALLENGE_URL],
    ['the extension is too old', { httpAuthSupported: false }, 'shared_tab_http_auth_unavailable', CHALLENGE_URL],
    ['the target is plain http', { pageOrigin: 'http://plain.example' }, 'http_auth_insecure_origin', 'http://plain.example/protected'],
    ['the tab is on another origin', { pageOrigin: 'https://other.example/home' }, 'http_auth_origin_mismatch', CHALLENGE_URL],
    ['there is no authorization', { authorized: false, authorizationReason: 'origin_not_authorized' }, 'credential_not_authorized', CHALLENGE_URL],
  ])('refuses before the vault read when %s', async (_label, options, reason, url) => {
    const { deps, vaultRead, dispatch } = makeHttpAuthDeps(options);

    const result = await fillHttpAuthOperation(deps, request(url));

    expect(result.decision).toBe('denied');
    expect(result.outcome).toBe('not_run');
    expect(result.reason).toContain(reason);
    expect(vaultRead).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('answers the prompt from the saved login and keeps the tab payload non-secret', async () => {
    const { deps, vaultRead, dispatch } = makeHttpAuthDeps();

    const result = await fillHttpAuthOperation(deps, request());

    expect(dispatch).toHaveBeenCalledWith(
      'existing-tab:7:42',
      'existing-tab:7:42:target',
      {
        url: CHALLENGE_URL,
        credentialOrigin: CHALLENGE_ORIGIN,
        username: 'alice',
        password: 'TEST_ONLY_HTTP_AUTH_PASSWORD',
        protection: 'password',
      },
      expect.any(Function),
    );
    expect(vaultRead).toHaveBeenCalledWith(expect.objectContaining({ kind: 'username' }));
    expect(vaultRead).toHaveBeenCalledWith(expect.objectContaining({ kind: 'password' }));
    expect(result).toMatchObject({
      decision: 'allowed',
      outcome: 'succeeded',
      data: {
        httpAuth: 'answered',
        tab: { tabId: 42, windowId: 7, url: CHALLENGE_URL },
      },
    });
    expect(JSON.stringify(result)).not.toContain('TEST_ONLY_HTTP_AUTH_PASSWORD');
    expect(JSON.stringify(result)).not.toContain('"alice"');
  });

  it('reports a refused saved password as rejected without looping', async () => {
    const { deps, results } = makeHttpAuthDeps({
      dispatch: vi.fn(async () => ({ httpAuth: 'rejected' as const, tab: null })),
    });

    const result = await fillHttpAuthOperation(deps, request());

    expect(result).toMatchObject({
      decision: 'denied',
      outcome: 'failed',
      reason: 'http_auth_rejected',
      data: { httpAuth: 'rejected' },
    });
    const [denial] = results as Array<{ summary?: string }>;
    expect(denial.summary).toContain('do not ask the user to type it');
  });

  it('reports not_challenged when the page never shows a prompt', async () => {
    const { deps } = makeHttpAuthDeps({
      dispatch: vi.fn(async () => ({
        httpAuth: 'not_challenged' as const,
        tab: { tabId: 42, windowId: 7, url: CHALLENGE_URL },
      })),
    });

    const result = await fillHttpAuthOperation(deps, request());

    expect(result).toMatchObject({
      decision: 'allowed',
      outcome: 'succeeded',
      data: { httpAuth: 'not_challenged' },
    });
  });

  it('refuses when the tab navigates away between the checks and the dispatch', async () => {
    const { deps, vaultRead, dispatch } = makeHttpAuthDeps({
      secondPageOrigin: 'https://somewhere.else/home',
    });

    const result = await fillHttpAuthOperation(deps, request(CHALLENGE_URL));

    expect(result).toMatchObject({
      decision: 'denied',
      outcome: 'not_run',
      reason: 'origin_changed_during_fill',
    });
    expect(dispatch).not.toHaveBeenCalled();
    // The secret WAS resolved (the drift is detected immediately after), but
    // never dispatched and never surfaces.
    expect(vaultRead).toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('TEST_ONLY_HTTP_AUTH_PASSWORD');
  });

  describe('on a tab whose page cannot be checked while Chrome\'s prompt waits (windows-pc, 21 Nov 2026)', () => {
    it('answers the prompt for its own site, from Chrome\'s record of the challenge', async () => {
      const { deps, dispatch, vaultRead } = makeHttpAuthDeps({
        pageUnreadable: true,
        promptOrigin: CHALLENGE_ORIGIN,
        approvedOrigin: CHALLENGE_ORIGIN,
      });

      const result = await fillHttpAuthOperation(deps, request());

      expect(result).toMatchObject({ decision: 'allowed', outcome: 'succeeded', data: { httpAuth: 'answered' } });
      // The address is hidden, so the default is the prompt site's home page.
      expect(dispatch).toHaveBeenCalledWith(
        'existing-tab:7:42',
        'existing-tab:7:42:target',
        expect.objectContaining({ url: `${CHALLENGE_ORIGIN}/`, credentialOrigin: CHALLENGE_ORIGIN }),
        expect.any(Function),
      );
      expect(vaultRead).toHaveBeenCalledWith(expect.objectContaining({ origin: CHALLENGE_ORIGIN }));
    });

    it('signs into the page the caller names on the prompt\'s site', async () => {
      const { deps, dispatch } = makeHttpAuthDeps({ pageUnreadable: true, promptOrigin: CHALLENGE_ORIGIN });

      const result = await fillHttpAuthOperation(deps, request(CHALLENGE_URL));

      expect(result).toMatchObject({ decision: 'allowed', outcome: 'succeeded' });
      expect(dispatch).toHaveBeenCalledWith(
        'existing-tab:7:42',
        'existing-tab:7:42:target',
        expect.objectContaining({ url: CHALLENGE_URL, credentialOrigin: CHALLENGE_ORIGIN }),
        expect.any(Function),
      );
    });

    it('refuses a prompt for a site the saved login is not approved for', async () => {
      const { deps, dispatch, vaultRead } = makeHttpAuthDeps({
        pageUnreadable: true,
        promptOrigin: 'https://other.example',
        approvedOrigin: CHALLENGE_ORIGIN,
      });

      const result = await fillHttpAuthOperation(deps, request());

      expect(result).toMatchObject({ decision: 'denied', outcome: 'not_run', origin: 'https://other.example' });
      expect(result.reason).toContain('credential_not_authorized');
      expect(vaultRead).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    });

    it('refuses to walk the saved login onto the approved site while the prompt is for another', async () => {
      const { deps, dispatch, vaultRead } = makeHttpAuthDeps({
        pageUnreadable: true,
        promptOrigin: 'https://other.example',
      });

      const result = await fillHttpAuthOperation(deps, request(CHALLENGE_URL));

      expect(result).toMatchObject({ decision: 'denied', outcome: 'not_run', reason: 'http_auth_origin_mismatch' });
      expect(vaultRead).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    });

    it('still refuses when no prompt is confirmed, or the tab is under secret protection', async () => {
      for (const promptOrigin of [
        new Error('http_auth_no_pending_challenge'),
        new Error('browser_secret_observation_blocked_for_tainted_origin'),
      ]) {
        const { deps, dispatch, vaultRead } = makeHttpAuthDeps({ pageUnreadable: true, promptOrigin });

        expect(await fillHttpAuthOperation(deps, request())).toMatchObject({ decision: 'denied', reason: 'invalid_url' });
        expect(await fillHttpAuthOperation(deps, request(CHALLENGE_URL)))
          .toMatchObject({ decision: 'denied', reason: 'target_unavailable' });
        expect(vaultRead).not.toHaveBeenCalled();
        expect(dispatch).not.toHaveBeenCalled();
      }
    });

    it('re-confirms the prompt\'s site immediately before answering', async () => {
      const { deps, dispatch } = makeHttpAuthDeps({ pageUnreadable: true, promptOrigin: CHALLENGE_ORIGIN });
      const promptReads = deps.readHttpAuthChallengeOrigin as ReturnType<typeof vi.fn>;
      promptReads.mockResolvedValueOnce(CHALLENGE_ORIGIN).mockResolvedValueOnce('https://somewhere.else');

      const result = await fillHttpAuthOperation(deps, request());

      expect(result).toMatchObject({ decision: 'denied', reason: 'origin_changed_during_fill' });
      expect(dispatch).not.toHaveBeenCalled();
    });
  });

  it('collapses an unknown dispatch error to the fixed fallback code', async () => {
    const { deps } = makeHttpAuthDeps({
      dispatch: vi.fn(async () => {
        throw new Error('chrome exploded quoting TEST_ONLY_HTTP_AUTH_PASSWORD');
      }),
    });

    const result = await fillHttpAuthOperation(deps, request());

    expect(result).toMatchObject({
      decision: 'denied',
      outcome: 'failed',
      reason: 'dispatch:http_auth_fill_failed',
    });
    expect(JSON.stringify(result)).not.toContain('TEST_ONLY_HTTP_AUTH_PASSWORD');
  });

  it('passes a fixed extension code through the allowlist unchanged', async () => {
    const { deps } = makeHttpAuthDeps({
      dispatch: vi.fn(async () => {
        throw new Error('shared_tab_http_auth_write_not_confirmed');
      }),
    });

    const result = await fillHttpAuthOperation(deps, request());

    expect(result).toMatchObject({
      reason: 'dispatch:shared_tab_http_auth_write_not_confirmed',
    });
    expect(credentialFailureCode(
      new Error('shared_tab_http_auth_write_not_confirmed'),
      'fallback',
    )).toBe('shared_tab_http_auth_write_not_confirmed');
    expect(credentialFailureCode(new Error('http_auth_rejected'), 'fallback'))
      .toBe('http_auth_rejected');
  });
});

describe('fillCredentialOperation one-time code fill record', () => {
  const PAGE = 'https://tap.tcsapps.com';
  const TAB = { profileId: 'existing-tab:n.node-1:7:42', targetId: 'existing-tab:n.node-1:7:42:target' };

  function makeDeps(driverType: FillOperationDeps['driverType'] = vi.fn(async () => undefined)) {
    const recordOneTimeCodeFill = vi.fn();
    const deps: FillOperationDeps = {
      result: (<T>(input: unknown) => input as BrowserGatewayResult<T>) as FillOperationDeps['result'],
      hasExistingTab: () => true,
      sharedTabCredentialFillAllowed: () => true,
      sharedTabSecureCredentialFillSupported: () => true,
      resolveCredentialProfileScope: () => 'node-1',
      type: vi.fn(),
      select: vi.fn(),
      click: vi.fn(),
      readControl: vi.fn(),
      driverType,
      httpAuthNavigate: vi.fn(),
      refreshTargetOrigin: vi.fn(async () => PAGE),
      credentialVault: {
        getSecretForFill: vi.fn(async () => 'NON_SECRET_TEST_PLACEHOLDER'),
        createAgentCredential: vi.fn(),
        getGenericSecretForFill: vi.fn(),
      } as unknown as FillOperationDeps['credentialVault'],
      credentialAuthorizations: {
        check: vi.fn(() => ({ authorized: true as const, allowedSenderDomains: ['britishcouncil.org'] })),
      } as unknown as FillOperationDeps['credentialAuthorizations'],
      emailCodeReader: {
        fetchCode: vi.fn(async () => ({ code: '000000', messageId: 'm1', matchedSender: 'noreply@britishcouncil.org' })),
      },
      recordOneTimeCodeFill,
    };
    return { deps, recordOneTimeCodeFill };
  }

  const fill = (deps: FillOperationDeps, kinds: Array<'username' | 'password' | 'totp' | 'email_code'>) =>
    fillCredentialOperation(deps, {
      instanceId: 'instance-1', provider: 'codex', ...TAB, vaultItemRef: 'opaque-vault-ref',
      fields: kinds.map((kind, index) => ({ selector: `#field-${index}`, kind })),
    });

  it.each([[['email_code']], [['totp']], [['username', 'password', 'totp']]] as const)(
    'records the tab and page origin after a successful %j fill',
    async (kinds) => {
      const { deps, recordOneTimeCodeFill } = makeDeps();

      const result = await fill(deps, [...kinds]);

      expect(result).toMatchObject({ decision: 'allowed', outcome: 'succeeded' });
      expect(recordOneTimeCodeFill).toHaveBeenCalledExactlyOnceWith({ instanceId: 'instance-1', ...TAB, origin: PAGE });
    },
  );

  it('records nothing for a login without a code field', async () => {
    const { deps, recordOneTimeCodeFill } = makeDeps();

    await fill(deps, ['username', 'password']);

    expect(recordOneTimeCodeFill).not.toHaveBeenCalled();
  });

  it('records nothing when the code could not be typed', async () => {
    const { deps, recordOneTimeCodeFill } = makeDeps(vi.fn(async () => {
      throw new Error('extension_write_failed');
    }));

    const result = await fill(deps, ['email_code']);

    expect(result).toMatchObject({ decision: 'denied', outcome: 'failed' });
    expect(recordOneTimeCodeFill).not.toHaveBeenCalled();
  });
});

describe('fillCredentialOperation email_code failures', () => {
  const PAGE = 'https://auth.reportmi.gca.gov.uk';
  const TAB = { profileId: 'existing-tab:n.node-1:7:42', targetId: 'existing-tab:n.node-1:7:42:target' };

  function makeDeps(fetchCode: NonNullable<FillOperationDeps['emailCodeReader']>['fetchCode']) {
    const driverType = vi.fn(async () => undefined);
    const deps: FillOperationDeps = {
      result: (<T>(input: unknown) => input as BrowserGatewayResult<T>) as FillOperationDeps['result'],
      hasExistingTab: () => true,
      sharedTabCredentialFillAllowed: () => true,
      sharedTabSecureCredentialFillSupported: () => true,
      resolveCredentialProfileScope: () => 'node-1',
      type: vi.fn(),
      select: vi.fn(),
      click: vi.fn(),
      readControl: vi.fn(),
      driverType,
      httpAuthNavigate: vi.fn(),
      refreshTargetOrigin: vi.fn(async () => PAGE),
      credentialVault: {
        getSecretForFill: vi.fn(),
        createAgentCredential: vi.fn(),
        getGenericSecretForFill: vi.fn(),
      } as unknown as FillOperationDeps['credentialVault'],
      credentialAuthorizations: {
        check: vi.fn(() => ({ authorized: true as const })),
      } as unknown as FillOperationDeps['credentialAuthorizations'],
      emailCodeReader: { fetchCode },
    };
    return { deps, driverType };
  }

  const fill = (deps: FillOperationDeps) =>
    fillCredentialOperation(deps, {
      instanceId: 'instance-1', ...TAB, vaultItemRef: 'opaque-vault-ref',
      fields: [{ selector: '#mfa-code', kind: 'email_code' }],
    });

  it('reads Report MI codes from the parent domain without being told the sender', async () => {
    const fetchCode = vi.fn(async () => ({ code: '604213', messageId: 'm1', matchedSender: 'report-mi@gca.gov.uk' }));
    const { deps, driverType } = makeDeps(fetchCode);

    const result = await fill(deps);

    expect(result).toMatchObject({ decision: 'allowed', outcome: 'succeeded' });
    expect(fetchCode).toHaveBeenCalledWith(expect.objectContaining({ expectedSenderDomains: ['gca.gov.uk'] }));
    expect(driverType).toHaveBeenCalledOnce();
  });

  it.each([
    [new EmailCodeReaderError('no mail', 'no_matching_message'), 'email_code_no_matching_message', undefined],
    [new EmailCodeReaderError('no code', 'code_not_found'), 'email_code_not_found_in_message', undefined],
    [new MailboxReaderError('mailbox_unavailable', 'process_error:ENOENT'), 'email_code_mailbox_unavailable', 'process_error:ENOENT'],
    [new MailboxReaderError('mailbox_timeout', 'tools/call:search_messages'), 'email_code_mailbox_timeout', 'tools/call:search_messages'],
  ])('reports %s as the fixed code %s and logs only its category', async (error, code, detail) => {
    loggerWarn.mockClear();
    const { deps, driverType } = makeDeps(vi.fn(async () => { throw error; }));

    const result = await fill(deps);

    expect(result).toMatchObject({ decision: 'denied', outcome: 'failed', reason: `vault_resolve:${code}` });
    expect(driverType).not.toHaveBeenCalled();
    expect(loggerWarn).toHaveBeenCalledExactlyOnceWith('Email code read failed', {
      failure: code,
      ...(detail ? { detail } : {}),
      senderDomains: 1,
    });
  });

  it('never passes free-form error text through, even when it quotes a code', async () => {
    loggerWarn.mockClear();
    const { deps } = makeDeps(vi.fn(async () => { throw new Error('Your MFA code is: 604213'); }));

    const result = await fill(deps);

    expect(result).toMatchObject({ reason: 'vault_resolve:credential_fill_failed' });
    expect(JSON.stringify(result)).not.toContain('604213');
    expect(JSON.stringify(loggerWarn.mock.calls)).not.toContain('604213');
  });
});

describe('fillCredentialOperation stale protected tabs', () => {
  const request: BrowserGatewayFillCredentialRequest = {
    profileId: 'existing-tab:node-1:42',
    targetId: 'existing-tab:node-1:42:target',
    vaultItemRef: 'opaque-vault-ref',
    fields: [{ selector: '#password', kind: 'password' }],
  };
  const makeDeps = (extra: Partial<FillOperationDeps>, order: string[] = []) => {
    const deps: FillOperationDeps = {
      result: (<T>(input: unknown) => input as BrowserGatewayResult<T>) as FillOperationDeps['result'],
      hasExistingTab: () => true,
      sharedTabCredentialFillAllowed: () => true,
      sharedTabSecureCredentialFillSupported: () => true,
      resolveCredentialProfileScope: () => 'node-1',
      type: vi.fn(),
      select: vi.fn(),
      click: vi.fn(),
      readControl: vi.fn(),
      driverType: vi.fn(async () => { order.push('write'); return { valueApplied: true }; }),
      httpAuthNavigate: vi.fn(),
      refreshTargetOrigin: vi.fn(async () => ORIGIN),
      credentialVault: {
        getSecretForFill: vi.fn(async () => 'NON_SECRET_TEST_PLACEHOLDER'),
        createAgentCredential: vi.fn(),
        getGenericSecretForFill: vi.fn(),
      } as unknown as FillOperationDeps['credentialVault'],
      credentialAuthorizations: {
        check: vi.fn(() => ({ authorized: true as const })),
      } as unknown as FillOperationDeps['credentialAuthorizations'],
      ...extra,
    };
    return { deps };
  };

  it('clears idle protected tabs on the site before anything is written, for the tab being filled', async () => {
    const order: string[] = [];
    const closeIdleLockHolders = vi.fn(async () => { order.push('close'); });
    const { deps } = makeDeps({ closeIdleLockHolders }, order);

    await fillCredentialOperation(deps, request);

    expect(closeIdleLockHolders).toHaveBeenCalledWith(request.profileId, request.targetId);
    expect(order).toEqual(['close', 'write']);
  });

  it('does not clear tabs when the login is refused', async () => {
    const closeIdleLockHolders = vi.fn(async () => undefined);
    const { deps } = makeDeps({
      closeIdleLockHolders,
      credentialAuthorizations: {
        check: vi.fn(() => ({ authorized: false as const, reason: 'origin_not_authorized' })),
      } as unknown as FillOperationDeps['credentialAuthorizations'],
    });

    expect(await fillCredentialOperation(deps, request)).toMatchObject({ decision: 'denied' });
    expect(closeIdleLockHolders).not.toHaveBeenCalled();
  });

  it('names the other tabs holding the lock in the result the agent reads', async () => {
    const { deps } = makeDeps({
      describeLockHolders: vi.fn(() => 'Other tabs that agents opened on this site hold the same lock: TEST_TARGET_ONE.'),
    });

    const result = await fillCredentialOperation(deps, request);

    expect(result).toMatchObject({
      decision: 'allowed',
      outcome: 'succeeded',
      reason: expect.stringContaining('TEST_TARGET_ONE'),
    });
  });

  it('adds no reason when no other tab holds the lock', async () => {
    const { deps } = makeDeps({ describeLockHolders: vi.fn(() => undefined) });

    expect(await fillCredentialOperation(deps, request)).not.toHaveProperty('reason');
  });
});
