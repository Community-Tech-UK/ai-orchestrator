import { renderMobileMarkdown } from './mobile-markdown';

describe('renderMobileMarkdown', () => {
  it('renders common assistant markdown into html', () => {
    const html = renderMobileMarkdown([
      '## Plan',
      '',
      '- **Ship** `code`',
      '',
      '> quoted note',
      '',
      '| Name | Value |',
      '| --- | --- |',
      '| A | 1 |',
      '',
      '![Diagram](https://example.com/diagram.png)',
      '',
      '```ts',
      'const ok = true;',
      '```',
    ].join('\n'));

    expect(html).toContain('<h2>Plan</h2>');
    expect(html).toContain('<li><strong>Ship</strong> <code>code</code></li>');
    expect(html).toContain('<blockquote>');
    expect(html).toContain('<table>');
    expect(html).toContain('<img src="https://example.com/diagram.png" alt="Diagram">');
    expect(html).toContain('<code class="language-ts">const ok = true;');
  });

  it('wraps fenced code blocks with a language bar and copy chip', () => {
    const html = renderMobileMarkdown('```ts\nconst ok = true;\n```');

    expect(html).toContain('<div class="md-code">');
    expect(html).toContain('<span class="md-code-lang">ts</span>');
    expect(html).toContain('class="md-code-copy"');
    expect(html).toContain('role="button"');
    expect(html).toContain('<pre><code class="language-ts">const ok = true;');
  });

  it('labels language-less code blocks generically and escapes their content', () => {
    const html = renderMobileMarkdown('```\n<script>alert(1)</script>\n```');

    expect(html).toContain('<span class="md-code-lang">code</span>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
  });

  function links(content: string): (string | null)[][] {
    const host = document.createElement('div');
    host.innerHTML = renderMobileMarkdown(content);
    return [...host.querySelectorAll('a')].map(link => [link.textContent, link.getAttribute('href')]);
  }

  it.each([
    ['See myfile.md.', 'myfile.md'],
    ['See `myfile.md`', 'myfile.md'],
    ['**Changed:** my_file.md, then stop', 'my_file.md'],
    ['- (vitest.config.ts:12)', 'vitest.config.ts:12'],
    ['Open ~/work/a-b/notes.md now', '~/work/a-b/notes.md'],
    ['Saved /Users/me/Report.pdf!', '/Users/me/Report.pdf'],
    ['`C:\\work\\notes.md`', 'C:\\work\\notes.md'],
    ['In ../docs/notes.md', '../docs/notes.md'],
    ['In next.js/packages/a.ts', 'next.js/packages/a.ts'],
    ['Look in `server.js`', 'server.js'],
    ['Look in src/server.js or', 'src/server.js'],
    ['It is in server.js.', 'server.js'],
    ['See my\\_file.md', 'my_file.md'],
    ['It is "myfile.md".', 'myfile.md'],
    ["Read myfile.md's end", 'myfile.md'],
    ['Work is in /Users/me/work. See myfile.md', 'myfile.md'],
    ['Run /compact then read myfile.md', 'myfile.md'],
    ['**Notes:** `myfile.md`, done', 'myfile.md'],
    ['**`myfile.md`**: changed', 'myfile.md'],
    ['| A | B |\n| --- | --- |\n| one | `myfile.md` |', 'myfile.md'],
    ['one<br>myfile.md<br>two', 'myfile.md'],
    ['- myfile.md\n  - nested', 'myfile.md'],
    ['| File |\n| --- |\n| myfile.md |', 'myfile.md'],
    ['| File |\n| --- |\n| `myfile.md` |', 'myfile.md'],
  ])('links the file mentioned in %s', (content, name) => {
    expect(links(content)).toEqual([[name, `#target:${name}`]]);
  });

  it.each([
    'Uses Node.js and version 1.2.3, e.g. a .md file or *.md', '`npm run build`', '`/compact`', '`foo.bar()`', '`console.log`',
    'and/or', 'TypeScript/Node.js and Node.js/Express.js', 'app/[id]/page.tsx and app/(group)/page.tsx',
    '(group)/page.tsx', 'docs/&lt;name&gt;_plan.md', '**my**file.md', '`docs/`file.md',
    // Only the end of a longer name: copying it would copy a wrong path.
    'Saved to /Users/me/april farm/notes.md', 'Saved to /Users/me/my long notes.md', 'C:\\Users\\me\\My Docs\\a.md',
    'file:///Users/me/april farm/notes.md', '[x](C:/a b/n.md)', 'Open "my file.md" now', "O'Brien.pdf", "/Users/me/James's/notes.md",
    '`package.json/package-lock.json`', 'AGENTS.md/CLAUDE.md', 'the plan and ..._history.md', '.../plans/notes.md',
    'report,v2.md', 'docs/`file.md`', 'docs/**file.md**', 'src/_file.md_', '**docs/**`file.md`', '`file.md`.bak',
 '```\nmyfile.md\n```',
  ])('leaves %s alone', (content) => {
    expect(links(content)).toEqual([]);
  });

  it('does not link a file name inside a real link or web address twice', () => {
    expect(links('[myfile.md](/Users/me/myfile.md)')).toEqual([['myfile.md', '#target:/Users/me/myfile.md']]);
    expect(links('https://example.com/myfile.md')).toEqual([['https://example.com/myfile.md', 'https://example.com/myfile.md']]);
  });

  it('links every file in a list', () => {
    expect(links('`a.md`, `b.md`,`c.md` and (d.md, e.md)').map(([name]) => name)).toEqual(['a.md', 'b.md', 'c.md', 'd.md', 'e.md']);
  });

  it.each(['myfile.md', '`myfile.md`'])('keeps a link written as HTML around %s', (name) => {
    expect(links(`<a href="https://example.com">${name}</a>`)).toEqual([['myfile.md', 'https://example.com']]);
  });

  it.each(['AT&amp;T &copy; a&nbsp;b &lt;tag&gt; myfile.md', '| A |\n| --- |\n| AT&amp;T &copy; a&nbsp;b &lt;tag&gt; myfile.md |'])(
    'shows character codes as characters in %s', (content) => {
      const host = document.createElement('div');
      host.innerHTML = renderMobileMarkdown(content);
      expect(host.textContent).toContain('AT&T © a\u00a0b <tag> myfile.md');
      expect(host.querySelectorAll('a')).toHaveLength(1);
    });

  it('keeps the text around a file name escaped, and renders links in tables', () => {
    expect(renderMobileMarkdown('a & "b" myfile.md')).toBe('<p>a &amp; "b" <a href="#target:myfile.md">myfile.md</a></p>\n');
    expect(links('| A |\n| --- |\n| [guide](https://example.com) |')).toEqual([['guide', 'https://example.com']]);
  });

  it('removes unsafe html before Angular binds it into the transcript', () => {
    const html = renderMobileMarkdown([
      '<script>alert("x")</script>',
      '<img src="x" onerror="alert(1)">',
      '<a href="javascript:alert(1)">bad</a>',
      '[bad](javascript:alert(1))',
    ].join('\n'));

    expect(html).not.toContain('<script');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('href="javascript:');
  });
});
