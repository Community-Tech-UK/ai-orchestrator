import { isFileName, transcriptHref } from './link-target';

const WORD = /[^\s|—]+/g;
const OPENING = `([{<"'“‘`;
const CLOSING = `)]}>"'”’`;
const CLOSING_OR_PAUSE = `${CLOSING}.,;:!?…`;

/** What may stand directly before and after a whole name. Anything else means it is part of a longer one. */
const CLEAR_BEFORE = /(?:^|[\s|—([{<"'“‘,;:])$/;
const CLEAR_AFTER = /^(?:$|[\s|—)\]}>"'”’,;:!?…]|\.(?!\w))/;

/** A full path that stops before any file name, usually because a folder in it has a space. */
const UNFINISHED_PATH = /(?:^|[([{<"'“‘])(?:~\/|\/[^\\/]+\/|[a-z]:[\\/]|file:\/)/i;

const BLOCKS = 'br, p, div, ul, ol, li, blockquote, table, thead, tbody, tr, th, td, h1, h2, h3, h4, h5, h6, hr, pre';

/**
 * Makes each file a message only mentions, such as `myfile.md`, a link as well,
 * so it can be held and copied. A doubtful name is left as text, because copying
 * half a path is worse than not offering it. Works on the finished, sanitized
 * content, where existing links and code blocks can be left alone.
 */
export function linkFileNames(root: HTMLElement): void {
  root.normalize();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    const parent = text.parentElement;
    if (!parent || parent.closest('a, pre')) continue;
    if (parent.localName === 'code') linkCode(parent);
    else linkWords(text, root);
  }

  function linkCode(code: HTMLElement): void {
    const name = code.textContent ?? '';
    if (!isFileName(name) || !standsAlone(adjoining(code, 'previousSibling', root), adjoining(code, 'nextSibling', root))) return;
    const link = fileLink(name);
    code.replaceWith(link);
    link.append(code);
  }
}

function linkWords(text: Text, root: HTMLElement): void {
  const pieces: (string | Node)[] = [];
  let end = 0;
  let inUnfinishedPath = false;
  for (const match of text.data.matchAll(WORD)) {
    const { before, name, after } = trim(match[0]);
    const wordEnd = match.index + match[0].length;
    const isFile = isFileName(name);
    const mayLink = isFile && !inUnfinishedPath &&
      // A quote that closes here but opened earlier holds a name with a space in it.
      (!/["'”’]/.test(after[0] ?? '') || /["'“‘]/.test(before)) &&
      standsAlone(
        (match.index ? ' ' : adjoining(text, 'previousSibling', root)) + before,
        after + (wordEnd < text.length ? ' ' : adjoining(text, 'nextSibling', root)),
      );
    inUnfinishedPath = !after && (inUnfinishedPath || (!isFile && UNFINISHED_PATH.test(match[0])));
    if (!mayLink) continue;
    const start = match.index + before.length;
    const link = fileLink(name);
    link.append(name);
    pieces.push(text.data.slice(end, start), link);
    end = start + name.length;
  }
  if (pieces.length) text.replaceWith(...pieces, text.data.slice(end));
}

/** Splits a word from the brackets, quotes and punctuation around it, and from a possessive 's. */
function trim(word: string): { before: string; name: string; after: string } {
  let start = 0;
  let end = word.length;
  while (start < end && OPENING.includes(word[start])) start++;
  while (end > start && CLOSING_OR_PAUSE.includes(word[end - 1])) end--;
  const name = word.slice(start, end);
  const owner = name.replace(/['’]s$/, '');
  if (owner !== name) return { before: word.slice(0, start), name: owner, after: '' };
  return { before: word.slice(0, start), name, after: word.slice(end) };
}

function standsAlone(before: string, after: string): boolean {
  return CLEAR_BEFORE.test(before) && CLEAR_AFTER.test(after);
}

/** The text that touches this node on one side, across bold, italics and code, within the same line. */
function adjoining(node: Node, side: 'previousSibling' | 'nextSibling', root: HTMLElement): string {
  let at: Node = node;
  while (!at[side]) {
    const parent = at.parentElement;
    if (!parent || parent === root || parent.matches(BLOCKS)) return '';
    at = parent;
  }
  const sibling = at[side];
  if (sibling instanceof Element && (sibling.matches(BLOCKS) || sibling.querySelector(BLOCKS))) return '';
  return sibling?.textContent ?? '';
}

function fileLink(name: string): HTMLAnchorElement {
  const link = document.createElement('a');
  link.setAttribute('href', transcriptHref(name));
  return link;
}
