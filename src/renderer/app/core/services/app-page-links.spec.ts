import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MarkdownService } from './markdown.service';
import type { Lexer, Token } from 'marked';
import { appPageLinkExtension, isAppPageRoute } from './app-page-links';
import { CLIPBOARD_SERVICE, type ClipboardCopyResult } from './clipboard.service';

describe('Harness page links in rendered messages', () => {
  let service: MarkdownService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [{
        provide: CLIPBOARD_SERVICE,
        useValue: {
          lastResult: signal<ClipboardCopyResult | null>(null).asReadonly(),
          copyText: vi.fn(), copyJSON: vi.fn(), copyImage: vi.fn(), copyMessage: vi.fn(),
        },
      }],
    });
    service = TestBed.inject(MarkdownService);
  });

  function links(markdown: string): { text: string; route: string | null }[] {
    const container = document.createElement('div');
    container.innerHTML = service.renderSync(markdown);
    return [...container.querySelectorAll<HTMLAnchorElement>('a.app-page-link')]
      .map((link) => ({ text: link.textContent ?? '', route: link.getAttribute('data-app-route') }));
  }

  it('links the Plan Queue page as written in the reported reply', () => {
    expect(links('The other 35 questions are on the Plan Queue page.'))
      .toEqual([{ text: 'Plan Queue page', route: '/plan-queue' }]);
  });

  it('links Settings sections by their label, an alias, and each arrow form', () => {
    expect(links('Sign in again in Settings → Accounts, then check Settings > Connectors and Settings -> Display.')).toEqual([
      { text: 'Settings → Accounts', route: '/settings#provider-accounts' },
      { text: 'Settings > Connectors', route: '/settings#mcp' },
      { text: 'Settings -> Display', route: '/settings#display' },
    ]);
  });

  it('links pages inside bold text and list items, and other named pages', () => {
    expect(links('- **the Settings page**\n- the Automations page\n- The Costs page')).toEqual([
      { text: 'Settings page', route: '/settings' },
      { text: 'Automations page', route: '/automations' },
      { text: 'Costs page', route: '/cost' },
    ]);
  });

  it('leaves names that are not Harness screens as plain text', () => {
    expect(links([
      'Open System Settings > Privacy & Security on the Mac, then System Settings > Keyboard.',
      'In the GitHub Settings → General tab, and in Chrome Settings > Advanced.',
      'The plan queue page and the Vercel Deploys page are elsewhere.',
      'SubPlan Queue page, the Plan Queue pages, Settings → Accountsy, bathe Plan Queue page.',
      'Open the GitHub Settings page, check the Google Accounts page and see the Vercel Logs page.',
      'In Xcode, open Settings → Accounts. Cursor Settings > Models. Then open System Settings > General.',
      'Your Plan Queue page has a filter (no "the" before it).',
      'In macOS Settings > Keyboard, turn it off. On the iPhone, go to Settings → General → VPN & Device Management.',
      'In Vercel, open the Logs page.',
      'WordPress lists them on the Plugins page. GitHub shows the deploy key on the Settings page.',
      '- WordPress: open the Plugins page and deactivate it.',
      'Open Settings → Display & Brightness. Turn it off in Settings → Mobile Data.',
      'In the Firebase console, open the Remote Config page. On Vercel.com, open the Logs page.',
      "Turn on auto-merge in the repository's Settings → General. Go to your site's Settings → General.",
      'Change it in its Settings → General, or in the Settings → Display panel.',
      '- iPhone: Settings → General\n- Cursor: Settings > Models\n- WordPress dashboard → Settings → General',
      'Vercel project Settings → General. Xcode then Settings → Accounts. Open Settings → General → About.',
    ].join('\n\n'))).toEqual([]);
  });

  it('does not link inside code, code blocks or authored links', () => {
    expect(links('`the Plan Queue page`\n\n```\nthe Plan Queue page\n```\n\n[the Plan Queue page](https://example.com)')).toEqual([]);
  });

  it('keeps "the" outside the link and opens a section after a plain lead word', () => {
    const container = document.createElement('div');
    container.innerHTML = service.renderSync('Open Settings → Accounts, or see the Plan Queue page.');
    expect(container.querySelector('p')?.innerHTML).toBe('Open <a href="/settings#provider-accounts" class="app-page-link" data-app-route="/settings#provider-accounts">Settings → Accounts</a>, or see the <a href="/plan-queue" class="app-page-link" data-app-route="/plan-queue">Plan Queue page</a>.');
  });

  it('refuses a Settings reference joined to the word before it', () => {
    const tokenizer = appPageLinkExtension.tokenizer;
    const lexer = { state: { inLink: false } } as unknown as Lexer;
    const after = (raw: string) => tokenizer.call({ lexer }, 'Settings → Accounts', [{ type: 'text', raw, text: raw } as Token]);
    expect(after('in')).toBeUndefined();
    expect(after('go to ')).toMatchObject({ route: '/settings#provider-accounts' });
  });

  it('accepts only routes it produces', () => {
    expect(isAppPageRoute('/plan-queue')).toBe(true);
    expect(isAppPageRoute('/settings#provider-accounts')).toBe(true);
    expect(isAppPageRoute('/campaigns')).toBe(false);
    expect(isAppPageRoute('https://example.com')).toBe(false);
  });
});
