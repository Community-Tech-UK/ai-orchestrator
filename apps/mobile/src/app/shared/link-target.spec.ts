import { describe, expect, it } from 'vitest';
import { linkTarget } from './link-target';
import { renderMobileMarkdown } from './mobile-markdown';

function renderedHref(href: string): string {
  const host = document.createElement('div');
  host.innerHTML = renderMobileMarkdown(`[label](${href})`);
  return host.querySelector('a')?.getAttribute('href') ?? '';
}

describe('link targets', () => {
  it.each([
    ['/Users/me/notes.md', '/Users/me/notes.md'],
    ['</Users/me/april farm/notes.md>', '/Users/me/april farm/notes.md'],
    ['/Users/me/april%20farm/notes.md', '/Users/me/april farm/notes.md'],
    ['/Users/me/100%.md', '/Users/me/100%.md'],
    ['file:///Users/me/my%20notes.md', '/Users/me/my notes.md'],
    ['file:///C:/work/notes.md', 'C:/work/notes.md'],
    ['C:/work/notes.md:7', 'C:/work/notes.md'],
    ['src/app/a&b.ts', 'src/app/a&b.ts'],
    ['my_file.ts:12', 'my_file.ts'],
    ['main.ts:12:4', 'main.ts'],
    ['main.ts:12-20', 'main.ts'],
    ['/work/Makefile:12', '/work/Makefile'],
    ['my-server:4200', 'my-server:4200'],
    ['docs/plan.md#L12-L20', 'docs/plan.md'],
    ['docs/plan.md#status', 'docs/plan.md#status'],
  ])('copies the path from %s after both rendering and sanitizing', (href, path) => {
    const rendered = renderedHref(href);
    expect(rendered).toMatch(/^#/);
    expect(linkTarget(rendered)).toEqual({ kind: 'file', text: path });
  });

  it.each(['https://example.com/a%20b?x=1&y=2#L3', 'mailto:me@example.com', 'tel:0123'])('keeps %s openable and exact', (href) => {
    expect(renderedHref(href)).toBe(href);
    expect(linkTarget(href)).toEqual({ kind: 'link', text: href });
  });

  it.each(['localhost:4200', '192.168.1.5:8080/status'])('keeps the port of %s', (href) => {
    expect(linkTarget(renderedHref(href))).toEqual({ kind: 'link', text: href });
  });

  it('treats an unknown app address as a link, and a heading in the message as nothing', () => {
    expect(linkTarget(renderedHref('vscode://file/a.ts'))).toEqual({ kind: 'link', text: 'vscode://file/a.ts' });
    expect(renderedHref('#section')).toBe('#section');
    expect(linkTarget('#section')).toBeNull();
    expect(linkTarget('')).toBeNull();
  });
});
