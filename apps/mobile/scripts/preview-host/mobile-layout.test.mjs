// Run with npm run test:layout after building the phone app. Uses the local fixture only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';
import { createPreviewHost } from './server.mjs';
import { contrast } from '../check-appearance-contrast.mjs';

async function checkContrast(page, selector, minimum = 4.5) {
  const [fg, bg] = await page.$eval(selector, node => {
    const hex = value => '#' + value.match(/\d+/g).slice(0, 3).map(n => Number(n).toString(16).padStart(2, '0')).join('');
    let surface = node;
    while (getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)') surface = surface.parentElement;
    return [hex(getComputedStyle(node).color), hex(getComputedStyle(surface).backgroundColor)];
  });
  assert.ok(contrast(fg, bg) >= minimum, selector + ' on ' + bg + ' uses ' + fg);
}

test('mobile project tree, keyboard and touch navigation, and rendered contrast', async t => {
  const browser = await puppeteer.launch({ channel: 'chrome', headless: true, pipe: true, args: ['--disable-gpu'] });
  t.after(() => browser.close());
  const files = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    const file = /^\/[\w.-]+\.(js|css)$/.test(path) ? path : '/index.html';
    const type = file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html';
    response.setHeader('Content-Type', type);
    try {
      response.end(await readFile('www/browser' + file));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise(resolve => files.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => files.close(resolve)));
  const upstreamOrigin = 'http://127.0.0.1:' + files.address().port;
  const host = await createPreviewHost({ scenario: 'family', port: 0, upstreamOrigin });
  t.after(() => host.close());
  const page = await browser.newPage();
  const tabCount = () => browser.targets().filter(target => target.type() === 'page').length;
  const tabs = tabCount();
  await browser.defaultBrowserContext().overridePermissions(host.baseUrl, ['clipboard-read', 'clipboard-sanitized-write']);
  page.setDefaultTimeout(6000);
  await page.setViewport({ width: 375, height: 812, hasTouch: true });
  const { token, hostName } = await fetch(host.baseUrl + '/pair', { method: 'POST', body: host.pairingCode }).then(r => r.json());
  await page.evaluateOnNewDocument(computer => {
    localStorage.setItem('CapacitorStorage.aio.hosts', JSON.stringify([computer]));
  }, { id: 'preview', host: '127.0.0.1', port: host.port, name: hostName, addedAt: Date.now(), token });
  const later = 'dialog[open] .mobile-sheet__close';
  const more = '[aria-label="More options"]';
  const last = '.projects-menu > button:last-of-type';
  const tap = async selector => { await page.waitForSelector(selector, { visible: true }); await page.tap(selector); };
  await page.goto(host.baseUrl + '/projects');
  await page.waitForSelector(later);
  assert.match(await page.$eval('dialog[open]', n => n.innerText), /File contents weren.t supplied/);
  await tap(later);
  await page.waitForSelector('.helpers .session-row');
  const titles = await page.$$eval('.session-row__title', nodes => nodes.map(node => ({
    name: node.innerText, top: node.getBoundingClientRect().top, bottom: node.getBoundingClientRect().bottom,
  })));
  const dock = await page.$eval('.mobile-bottom-dock', n => n.getBoundingClientRect().top);
  assert.ok(titles[0].name === 'Improve mobile preview' && titles[0].top < 812 / 3, JSON.stringify(titles));
  for (const name of ['Review accessibility', 'Run regression suite']) {
    const matches = titles.filter(title => title.name === name);
    assert.equal(matches.length, 1);
    assert.ok(matches[0].bottom < dock);
  }
  await page.waitForSelector('[aria-label="Inbox, 2 items, 1 waiting, 1 finished"]');
  await tap('.disclosure');
  await tap('.urgent');
  await tap('app-session-family button');
  await page.waitForFunction(() => document.querySelector('app-session-family')?.textContent.includes('Helpers'));
  await tap('[aria-label^="Back"]');
  await page.waitForFunction(() => document.querySelector('app-session-family')?.textContent.includes('From Improve'));
  await tap('[aria-label^="Back"]');
  await page.waitForSelector('.urgent:focus');
  await tap('.projects-needs-you');
  await tap('li:has(.inbox-row__icon--completion) button');
  await tap('[aria-label="Back to inbox"]');
  await tap('[aria-label="Back to projects"]');
  await page.waitForSelector('.urgent');
  await page.type('input[type=search]', 'regression');
  await page.waitForSelector('.helpers .session-row');
  assert.equal((await page.$$('.helpers .session-row')).length, 1);
  await tap('.session-row[aria-label^="Open Run regression suite"]');
  await tap('.queue-head');
  const sendNow = '.queue-send:enabled';
  await page.waitForSelector(sendNow);
  for (const width of [320, 360, 390]) {
    await page.setViewport({ width, height: 812, hasTouch: true });
    await checkContrast(page, sendNow);
    assert.ok(await page.$$eval('.queue-actions button', buttons => buttons.length === 3 && buttons.every(button => {
      const rect = button.getBoundingClientRect();
      return rect.width >= 44 && rect.height >= 44 && rect.left >= 0 && rect.right <= innerWidth;
    })));
  }
  await page.focus('.queue-head');
  await page.keyboard.press('Tab');
  await page.waitForSelector('.queue-send:focus-visible');
  const queued = await page.$eval('.queue-text', node => node.textContent);
  await tap(sendNow);
  await page.waitForSelector('.queue-head', { hidden: true });
  await page.waitForFunction(text => document.querySelector('.transcript')?.textContent.includes(text), {}, queued);
  await tap('[aria-label="Back to projects"]');
  await page.waitForSelector('.helpers .session-row');
  for (const [width, height, theme] of [[320, 568, 'light'], [812, 375, 'dark'], [390, 844, 'system']]) {
    await page.setViewport({ width, height, hasTouch: true });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'light' }]);
    await page.evaluate(value => {
      document.documentElement.dataset.appearance = value;
      document.documentElement.style.fontSize = '130%';
    }, theme);
    await page.evaluate(async () => { await Promise.allSettled(document.getAnimations().filter(animation =>
      animation instanceof CSSTransition).map(animation => animation.finished)); });
    await checkContrast(page, '.projects-search input');
    await checkContrast(page, '.project-disclosure > app-mobile-icon', 3);
    await checkContrast(page, '.project-compose', 3);
    await tap(more);
    await page.waitForSelector('dialog[open] .projects-menu');
    await checkContrast(page, last);
    assert.ok(await page.$$eval('.projects-menu button', nodes => nodes.every(node => {
      const rect = node.getBoundingClientRect();
      return rect.width >= 44 && rect.height >= 44;
    })));
    await page.keyboard.down('Shift');
    await page.keyboard.press('Tab');
    await page.keyboard.up('Shift');
    await page.waitForSelector(last + ':focus');
    await page.keyboard.press('Escape');
    await page.waitForSelector(more + ':focus');
    await tap(more);
    await page.waitForSelector('dialog[open] ' + last);
    if (theme === 'dark') {
      await page.focus(last);
      await page.keyboard.press('Enter');
    } else await tap(last);
    await page.waitForSelector('dialog[open]', { hidden: true });
    await tap(more);
    await page.waitForFunction((selector, expected) => document.querySelector(selector)?.innerText.includes(expected),
      {}, last, theme === 'dark' ? 'Pause agents' : 'Resume agents');
    await page.keyboard.press('Escape');
  }

  await page.waitForSelector(more + ':focus');
  await page.type('input[type=search]', 'zznomatch');
  await page.waitForSelector('.projects-empty');
  await tap('.projects-empty button');
  await page.waitForSelector('.urgent');
  const scenario = async name => {
    const response = await fetch(host.baseUrl + '/__preview/scenario?scenario=' + name);
    assert.equal((await response.json()).scenario, name);
  };
  const fileLink = '.markdown-body a[href*="layout-notes"]';
  const webLink = '.markdown-body a[href^="https:"]';
  const copyButton = 'dialog[open] .link-sheet__copy';
  const hold = async (selector, milliseconds) => {
    await page.waitForSelector(selector, { visible: true });
    await page.$eval(selector, node => node.scrollIntoView({ block: 'center' }));
    const { x, y } = await (await page.$(selector)).clickablePoint();
    const touch = await page.touchscreen.touchStart(x, y);
    await new Promise(resolve => setTimeout(resolve, milliseconds));
    await touch.end();
  };
  await tap('.session-row[aria-label^="Open Improve mobile preview"]');
  const sessionUrl = await page.waitForSelector(fileLink).then(() => page.url());
  for (const [selector, target, label] of [
    [fileLink, '/preview/april farm/layout-notes.md', 'Copy path'],
    [webLink, 'https://example.com/guide', 'Copy link'],
    ['.markdown-body a[href$="myfile.md"]', 'myfile.md', 'Copy path'],
    ['.markdown-body a[href$="app.config.ts"] code', 'src/app.config.ts', 'Copy path'],
  ]) {
    await hold(selector, 650);
    await page.waitForSelector(copyButton);
    // The finger has lifted. That must neither follow the link nor close the sheet.
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(await page.$eval('dialog[open] .link-sheet__target', node => node.innerText), target);
    assert.equal(await page.$eval(copyButton, node => node.innerText.trim()), label);
    assert.equal(page.url(), sessionUrl);
    assert.equal(tabCount(), tabs);
    await checkContrast(page, 'dialog[open] .link-sheet__target');
    await checkContrast(page, copyButton);
    await tap(copyButton);
    await page.waitForSelector('dialog[open]', { hidden: true });
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), target);
  }
  await page.tap(fileLink);
  await page.waitForSelector(copyButton);
  assert.equal(page.url(), sessionUrl);
  await tap(later);
  await page.waitForSelector('dialog[open]', { hidden: true });
  await tap('[aria-label="Back to projects"]');
  await scenario('transcript-1000');
  await tap('.session-row[aria-label^="Open Improve mobile preview"]');
  await page.waitForFunction(() => document.body.innerText.includes('Preview transcript message 1000'));
  await tap('[aria-label="Back to projects"]');
  await scenario('disconnect');
  await page.reload();
  await page.waitForSelector('.projects-offline');
  await scenario('empty-inbox');
  await page.waitForSelector('.projects-new:enabled');
  await page.waitForSelector('[aria-label="Inbox, 0 items, 0 waiting, 0 finished"]');
  await scenario('401');
  await page.reload();
  await page.waitForFunction(() => document.body.innerText.includes('Pair this phone again'));
  assert.ok(await page.$('.projects-new:disabled'));
});
