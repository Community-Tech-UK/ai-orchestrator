// @vitest-environment jsdom
/**
 * GitHub's device page, as the extension's private page code sees it. The markup copies what a signed-in tab showed on
 * 1 December 2026 (account line, one post form, nine boxes with a read-only "-", a Continue button). The approval page
 * that follows needs a real code to reach, so its markup here is an assumption; the live check proves it.
 */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
// @ts-expect-error No type declarations available for jsdom in this repo.
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

const DEVICE_URL = 'https://github.com/login/device?skip_account_picker=true';
const CONFIRMATION_URL = 'https://github.com/login/device/confirmation';

function devicePageHtml(login = 'octo-account'): string {
  const boxes = Array.from({ length: 9 }, (_, i) => i === 4
    ? '<input type="text" id="user-code-4" name="user-code-4" aria-label="User code 4" value="-" readonly>'
    : `<input type="text" id="user-code-${i}" name="user-code-${i}" maxlength="1" aria-label="User code ${i}">`).join('');
  return `<main><div><p class="m-0">
      Signed in as
      <span class="m-0 Truncate-text"><strong>${login}</strong></span>
    </p></div>
    <form action="/login/device/confirmation" method="post"><input type="hidden" name="authenticity_token" value="x">${boxes}
    <input type="submit" name="commit" value="Continue"></form></main>`;
}

const APPROVAL_HTML = `<main><form action="/login/device/authorize" method="post">
  <button type="submit" name="authorize" value="1">Authorize github</button>
  <button type="submit" name="authorize" value="0">Cancel</button></form></main>`;

function page(options: { html?: string; url?: string } = {}) {
  const dom = new JSDOM(options.html ?? devicePageHtml(), { url: options.url ?? DEVICE_URL });
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 100, height: 20 });
  const doc = dom.window.document as Document;
  const clicks: string[] = [];
  for (const form of doc.querySelectorAll('form')) {
    form.addEventListener('submit', (event) => { event.preventDefault(); });
  }
  doc.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    if (target.matches('input[type="submit"], button')) clicks.push((target.tagName === 'INPUT' ? (target as HTMLInputElement).value : target.textContent ?? '').trim());
  });
  const source = readFileSync('resources/browser-extension/codex-device-handoff.js', 'utf8');
  const run = runInNewContext(`${source}\ngithubDevicePage;`, {
    document: doc, location: dom.window.location, HTMLInputElement: dom.window.HTMLInputElement, Node: dom.window.Node,
    Event: dom.window.Event, InputEvent: dom.window.InputEvent, getComputedStyle: dom.window.getComputedStyle, URL, Date,
  }) as (action: string, identity: string, code: string, expiry: number) => Promise<unknown>;
  const inputs = [...doc.querySelectorAll<HTMLInputElement>('input[id^="user-code-"]')];
  const soon = () => Date.now() + 10_000;
  return { doc, inputs, clicks, run, soon, typed: () => inputs.map((input) => input.value).join('') };
}

describe('GitHub device page code', () => {
  it('reads the signed-in account, and only when the page names exactly one', async () => {
    expect(await page().run('identity', '', '', Date.now() + 10_000)).toEqual({ identity: 'octo-account' });
    const two = page();
    two.doc.querySelector('main')!.insertAdjacentHTML('afterbegin', '<p>Signed in as <strong>someone-else</strong></p>');
    expect(await two.run('identity', '', '', two.soon())).toBe(false);
    expect(await page({ html: '<main><p>Hello</p></main>' }).run('identity', '', '', Date.now() + 10_000)).toBe(false);
  });

  it.each([
    ['a different path', 'https://github.com/login/device/confirmation'],
    ['a code already in the address', 'https://github.com/login/device?user_code=ABCD-1234'],
    ['another website', 'https://example.invalid/login/device'],
  ])('reads nothing on %s', async (_name, url) => {
    expect(await page({ url }).run('identity', '', '', Date.now() + 10_000)).toBe(false);
  });

  it('fills the eight code boxes, leaves the dash alone and verifies every box', async () => {
    const h = page();
    expect(await h.run('fill', '', 'ABCD-1234', h.soon())).toBe(true);
    expect(h.typed()).toBe('ABCD-1234');
    expect(h.clicks).toEqual([]);
  });

  it.each(['abcd-1234', 'ABCD1234', 'ABCD-12345', 'ABCD-123', ''])('refuses a code of the wrong shape: "%s"', async (code) => {
    const h = page();
    expect(await h.run('fill', '', code, h.soon())).toBe(false);
    expect(h.typed()).toBe('-');
  });

  it.each(['expired', 'last-box-reverted', 'early-box-reverted', 'form-elsewhere', 'extra-box', 'dash-editable', 'two-forms', 'no-token', 'duplicate-box'])(
    'does not report a verified fill when the page is %s', async (kind) => {
      const h = page();
      if (kind === 'last-box-reverted') h.inputs[8].addEventListener('input', () => { h.inputs[8].value = ''; });
      if (kind === 'early-box-reverted') h.inputs[8].addEventListener('input', () => { h.inputs[0].value = ''; });
      if (kind === 'form-elsewhere') h.doc.querySelector('form')!.action = 'https://example.invalid/login/device/confirmation';
      if (kind === 'extra-box') h.doc.querySelector('form')!.insertAdjacentHTML('beforeend', '<input type="text" name="extra">');
      if (kind === 'dash-editable') h.inputs[4].readOnly = false;
      if (kind === 'two-forms') h.doc.querySelector('main')!.append(h.doc.querySelector('form')!.cloneNode(true));
      if (kind === 'no-token') h.doc.querySelector('input[name="authenticity_token"]')!.remove();
      if (kind === 'duplicate-box') h.doc.querySelector('form')!.append(h.inputs[0].cloneNode());
      expect(await h.run('fill', '', 'ABCD-1234', kind === 'expired' ? 1 : h.soon())).toBe(false);
      expect(h.clicks).toEqual([]);
    });

  it('clicks Continue once, after re-reading the account against the approved one, and only a fully filled form', async () => {
    const h = page();
    expect(await h.run('submit', 'octo-account', 'ABCD-1234', h.soon())).toBe(false);
    expect(await h.run('fill', '', 'ABCD-1234', h.soon())).toBe(true);
    expect(await h.run('submit', 'someone-else', 'ABCD-1234', h.soon())).toBe(false);
    expect(h.clicks).toEqual([]);
    expect(await h.run('submit', 'OCTO-account', 'ABCD-1234', h.soon())).toBe(true);
    expect(h.clicks).toEqual(['Continue']);
  });

  it.each(['box-changed', 'formaction', 'form-moved', 'disabled'])('refuses to click Continue when %s after the fill', async (kind) => {
    const h = page();
    expect(await h.run('fill', '', 'ABCD-1234', h.soon())).toBe(true);
    if (kind === 'box-changed') h.inputs[0].value = 'Z';
    if (kind === 'formaction') h.doc.querySelector('input[type="submit"]')!.setAttribute('formaction', 'https://example.invalid/');
    if (kind === 'form-moved') h.doc.querySelector('form')!.action = 'https://example.invalid/login/device/confirmation';
    if (kind === 'disabled') h.doc.querySelector<HTMLInputElement>('input[type="submit"]')!.disabled = true;
    expect(await h.run('submit', 'octo-account', 'ABCD-1234', h.soon())).toBe(false);
    expect(h.clicks).toEqual([]);
  });

  it('approves only on the confirmation page, pressing Authorize and never Cancel', async () => {
    const onDevicePage = page();
    expect(await onDevicePage.run('authorize', '', '', onDevicePage.soon())).toBe(false);
    const h = page({ html: APPROVAL_HTML, url: CONFIRMATION_URL });
    expect(await h.run('authorize', '', '', h.soon())).toBe(true);
    expect(h.clicks).toEqual(['Authorize github']);
  });

  it.each(['two-approve-buttons', 'two-forms', 'form-elsewhere', 'formaction', 'expired', 'disabled'])('does not press anything when the approval page has %s', async (kind) => {
    const h = page({ html: APPROVAL_HTML, url: CONFIRMATION_URL });
    const form = h.doc.querySelector('form')!;
    const approve = h.doc.querySelector<HTMLButtonElement>('button[value="1"]')!;
    if (kind === 'two-approve-buttons') form.insertAdjacentHTML('beforeend', '<button type="submit">Authorize again</button>');
    if (kind === 'two-forms') h.doc.querySelector('main')!.append(form.cloneNode(true));
    if (kind === 'form-elsewhere') form.action = 'https://example.invalid/login/device/authorize';
    if (kind === 'formaction') approve.setAttribute('formaction', 'https://example.invalid/');
    if (kind === 'disabled') approve.disabled = true;
    expect(await h.run('authorize', '', '', kind === 'expired' ? 1 : h.soon())).toBe(false);
    expect(h.clicks).toEqual([]);
  });
});
