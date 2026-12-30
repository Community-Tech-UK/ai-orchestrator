'use strict';
/**
 * Takes credentials out of what a check printed, before Harness saves it, sends it to another computer or gives it to a
 * model. A failed test prints whatever its error holds, which can be a whole request: a value is hidden for its name
 * (`authorization: '...'`, `"cookies": {...}`, `Set-Cookie: ...`, `API_KEY=...`), whichever way it was printed, and what
 * is plainly a key or token is hidden wherever it is. The name decides, not the kind of value: a number is hidden too
 * (`otp: 123456`), unless its name is one for a count of tokens.
 *
 * Run as a program, it passes on what it reads. A test machine does that with a run whose output Harness saves.
 */

const { stripVTControlCharacters } = require('util');

const HIDDEN = '[hidden]';

const SECRET_NAME = /authorization|cookie|token(?!i[sz]|usage|count|limit|budget)|secret|passw(?:or)?d|passphrase|passcode|credential|(?:api|access|private|signing|encryption|subscription|servicerole)key|sessionid|codeverifier|jwt|bearer|[cx]srf|auth$|^(?:pwd|sid|otp|(?:ssh)?pass|(?:client)?assertion)$/;
/** Headers whose value can hold spaces. */
const SECRET_HEADER = /^(?:(?:proxy)?authorization|(?:set)?cookies?2?|x.*(?:auth|token|apikey|accesskey|secret|csrf|xsrf).*)$/;
/** With those, the headers a list gives as name, value, name, value. */
const LISTED_HEADER = /^(?:apikey|privatetoken)$/;
/** Numbers with these names are counts, as in `inputTokens: 512`, and so are those in an object with one. */
const COUNT_NAME = /^token$|tokens$/;
const NUMBER = String.raw`[-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?n?`;
const VALUE_END = String.raw`(?=[ \t]*(?:[;,|&)}\]"'\x60]|$))`;
/** Unquoted, these are a type or nothing, not a credential. */
const NOT_A_VALUE = new RegExp(`^(?:string|number|boolean|undefined|null|true|false|unknown|any|never|void)${VALUE_END}`);
const COUNT = new RegExp(`^${NUMBER}${VALUE_END}`);

/** A name at the start of a line can follow a line break that is printed as `\n`. */
const WORD = /(?:(?<=\\[nrt])|(?<![\w$-]|\\(?=[nrt])))[\w$-]{3,100}(?![\w$-])/g;
const QUOTE = String.raw`(\\*)(["'\x60])`;
/** What a line can start with: the marks of a saved error (`|`), a difference (`-`, `+`), TAP (`#`) and pytest (`E`), indented or not. */
const LINE_START = String.raw`[ \t]*(?:(?:[|#]|[-+E](?=[ \t]))[ \t]*)*`;
/** Where `inspect` breaks a long text into several, joined with `+`. */
const JOIN = String.raw`["'\x60][ \t]*\+[ \t]*\r?\n${LINE_START}["'\x60]`;
/** A line break before a value, also one that is printed as `\n`. A quote that is part of a `JOIN` after it starts no value. */
const LINE_BREAK = String.raw`(?:(?:\\+r)?\\+n(?:\\*${JOIN}|(?!\\*${JOIN}))[ \t]*|\r?\n${LINE_START})`;
/** Space before a value, which can be on the next line. */
const GAP = `[ \\t]*${LINE_BREAK}?`;
/** From the end of a name to the start of its value. */
const NAMED = new RegExp(String.raw`(\\*["'\x60])?\)?(\])?(\\*["'\x60])?[ \t]*(=>|[:=](?![=>]))`, 'y');
/** `'authorization', 'Bearer ...'` and `{ name: 'authorization', value: '...' }`. */
const NEXT_IN_LIST = new RegExp(String.raw`\\*["'\x60][ \t]*,${GAP}(\\*["'\x60]?value\\*["'\x60]?[ \t]*:)?`, 'y');
const QUOTED = new RegExp(`${GAP}${QUOTE}`, 'y');
const JOINED = new RegExp(String.raw`\\*${JOIN}`, 'y');
const ANY_QUOTE = new RegExp(QUOTE, 'y');
const CLOSING_QUOTE = /\\*["'`]([ \t]*(?::|=>))?/y;
/** What was hidden before: a saved report is gone over again when Harness stores it. */
const ALREADY_HIDDEN = new RegExp(String.raw`${GAP}\[hidden\]`, 'y');
/** `{` or `[`, and after a colon also `Object {`, `Map(2) {`, `<ref *1> {` or `[Object: null prototype] {`. */
const OPENING = new RegExp(String.raw`${GAP}[{[]`, 'y');
const OBJECT = String.raw`(?:<ref \*\d+>[ \t]+)?(?:[A-Z][\w$]{0,60}(?:\(\d+\))?[ \t]+)?(?:\[[\w$ :.]{1,80}\][ \t]+)?[{[]`;
const NAMED_OPENING = new RegExp(`${GAP}${OBJECT}`, 'y');
const OPENING_INSIDE = new RegExp(OBJECT, 'y');
/** An object after another word or after a list: `session {`, `[Error: ...] {`. */
const AFTER_WORD = new RegExp(String.raw`([ \t]*(?:<ref \*\d+>[ \t]+)?)([^\s"'\x60(){}[\],;]{1,100})[ \t]+${OBJECT}`, 'y');
const AFTER_LIST = new RegExp(String.raw`(?<=\])[ \t]+${OBJECT}`, 'y');
/** In an object or list: an unquoted name (`otp: `, `otp=`), what separates values, and an unquoted value or a part of one. */
const NAME_INSIDE = /([\w$-]+)\??[ \t]*(?::(?=[\s"'`\\{[]|$)|=(?=[^\s=>,;}\]]))/y;
const BETWEEN = /(?:[^\S\n]|[,;|&])+/y;
const VALUE_INSIDE = /([^\s"'`\\,;|&{}[\]]+)/y;
/** A line of a stack, which an error in an object has. */
const STACK_LINE = /at [^\r\n=]*(?::\d+:\d+\)?|\((?:index \d+|<anonymous>|native)\))(?=[ \t]*(?:\{[ \t]*)?\r?(?:\n|$))/y;
const ERROR = /[ \t]*(?:<ref \*\d+>[ \t]+)?([\w$.]*(?:Error|Exception)\b[^\r\n]{0,1000})(?=\r?\n)/y;
const ERROR_STACK = new RegExp(String.raw`${LINE_START}(?:at |\.\.\. \d+ lines )[^\r\n]{0,1000}`, 'y');
const ERROR_MESSAGE = new RegExp(String.raw`${LINE_START}([^\r\n]{0,1000})`, 'y');
/** What a difference has in place of lines that are the same. */
const LEFT_OUT = new RegExp(String.raw`${LINE_START}(?:\.\.\.|@@[^\r\n@]*@@)(?=[ \t]*\r?(?:\n|$))`, 'y');
const LINE_ENDS = /[ \t]*\r?\n/y;
const NOTHING_MORE_ON_LINE = /[ \t]*(?:[\r\n]|\\+[rn]|$)/y;
/** A list with neither, only further in than its name, as in TAP. */
const INDENTED = new RegExp(String.raw`[ \t]*(?=\r?\n${LINE_START}["'\x60]?[\w$-]+["'\x60]?:[ \t])`, 'y');
const INDENT = new RegExp(LINE_START, 'y');
const MARKED = /[ \t]*\|/y;
const CLOSING = new RegExp(`${LINE_START}[}\\]]`, 'y');
/** A line of JSON, but for one with a closing bracket. */
const JSON_LINE = new RegExp(String.raw`${LINE_START}(?:["'{[]|(?:${NUMBER}|true|false|null)[ \t]*,?[ \t]*\r?(?:\n|$))`, 'y');
/** What an object or list is made of, but for its brackets: what is between values, texts, names, plain values and `Object {`. */
const PART = new RegExp(String.raw`(?:[ \t\r,:]|=>)+|\n${LINE_START}|\[hidden\]|"[^"\\\n]*(?:\\.[^"\\\n]*)*"|'[^'\\\n]*(?:\\.[^'\\\n]*)*'`
  + String.raw`|[\w$-]+\??(?=[ \t]*:)|(?:${NUMBER}|true|false|null|undefined)(?![\w$.])|[A-Z][\w$]*(?=[ \t]+[{[])`, 'y');
/** `Cookie=[a=b; c=d]`, as Java prints a list. */
const PLAIN_LIST = /[ \t]*\[([^\s"'`{}[\]][^"'`{}[\]\r\n]*=[^"'`{}[\]\r\n]*)\]/y;
/** Up to a line break, also one printed as `\r` or `\n`. */
const REST_OF_LINE = /[ \t]*((?:(?!\\[rn])[^\r\n])+)/y;
/** For a header, whose value is otherwise the rest of its line: a number that an object ends or goes on after. */
const NUMBER_IN_OBJECT = new RegExp(String.raw`[ \t]*(${NUMBER})(?=[ \t]*(?:[)}\]]|,[ \t]*[\\"'\x60]*[\w$-]+[\\"'\x60]*:))`, 'y');
/** The one value that a line has, up to its end or that of the text it is in. Another name is none, nor are signs alone, and a `#` is a mark of the line. */
const ALONE_ON_LINE = String.raw`(?!#)(?=[^\s"'\x60;,{}[\]\\|]*[^\W_])(?:<[^>\r\n]{0,1000}>|[^\s"'\x60;,{}[\]\\|]+(?<!:))`
  + String.raw`(?=[ \t;,}\]]*(?:\r?\n|\\+[rn]|$)|(?:[ \t]*[;,}\]][ \t;,}\]]*)?\\*["'\x60](?!\w))`;
/** On the line after a name and its colon: that, or a number that an object ends or goes on after, whatever its next name is. */
const ON_NEXT_LINE = new RegExp(String.raw`(?<=:)[ \t]*${LINE_BREAK}(${NUMBER}(?=[ \t]*(?:[}\]]|,[ \t]*(?:\\*["'\x60]|[\w$-]+:)))|${ALONE_ON_LINE})`, 'y');
const ONE_NUMBER = new RegExp(String.raw`[ \t]*(${NUMBER})(?![\w.])`, 'y');
const ONE_VALUE = /[ \t]*(<[^>\r\n]{0,1000}>|(?:(?:bearer|basic|digest)[ \t]+)?[^\s"'`&;,{}[\]\\|]+)/iy;

/** A line that names a failed test. The test's name can hold a value too, as Vitest puts one in the name of an `it.each` case. */
const HEADING = /[ \t]*(?:[✗×❯✖✕●]|FAIL\b|not ok\b)/y;
/**
 * What a runner prints under such a line, and is no part of the name: its error, or another test. `lastError: null,` is a field
 * of an object in the name, as is a `LoginError` whose line ends as a field's does.
 */
const AFTER_HEADING = /[ \t]*(?:[|✓✔√↓○→]|(?:[\w$]+\.)*(?:[A-Z][\w$]*)?(?:Error|Exception)\b(?!:[^\r\n]{0,1000}(?:[,{[+]\r?\n|\r?\n[ \t]*[}\]])))/y;

/** The start of a word, also after a line break that is printed as `\n`. */
const anywhere = (pattern, shown = HIDDEN) => [new RegExp(String.raw`(?:(?<=\\[nrt])|\b)${pattern.source}`, `g${pattern.flags}`), shown];
const KEYS_ANYWHERE = [
  [new RegExp(String.raw`-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----(?:(?:(?!-----BEGIN )[\s\S]){0,20000}?-----END (?:[A-Z]+ )*PRIVATE KEY-----|(?:[\w+/=\s|\\:,-]|${JOIN})*)`, 'g'), HIDDEN],
  anywhere(/(?:AKIA|ASIA)[0-9A-Z]{16}\b/),
  anywhere(/AIza[\w-]{35}/),
  anywhere(/[sr]k[-_][\w-]{16,}/),
  anywhere(/gh[pousr]_\w{16,}/),
  anywhere(/(?:github_pat_|glpat-)[\w-]{16,}/),
  anywhere(/xox[a-z]-[\w-]{10,}/),
  anywhere(/npm_[A-Za-z0-9]{30,}/),
  anywhere(/eyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]*)?/),
  anywhere(/(Bearer[ \t]+)[\w.~+/=-]{8,}/i, `$1${HIDDEN}`),
  anywhere(/(Basic[ \t]+)(?=[A-Za-z+/]*[\d=])[\w+/-]{8,}={0,2}/, `$1${HIDDEN}`),
  // The password in an address.
  anywhere(/([a-z][a-z\d+.-]{1,20}:\/\/[^\s:/@"'`]{0,200}:)[^\s/@"'`]{1,500}@/i, `$1${HIDDEN}@`),
];

const matchAt = (pattern, text, at) => {
  pattern.lastIndex = at;
  return pattern.exec(text);
};

const lineEnd = (text, at) => {
  const end = text.indexOf('\n', at);
  return end < 0 ? text.length : end;
};

/** Whether a value can go on in the line at `next`. Every line of a saved error is marked, but for the first in a short list. */
function goesOn(text, lineStart, next) {
  if (matchAt(HEADING, text, next)) return false;
  if (matchAt(HEADING, text, lineStart)) return !matchAt(AFTER_HEADING, text, next);
  return !matchAt(MARKED, text, lineStart) || Boolean(matchAt(MARKED, text, next));
}

/**
 * Where a quoted text ends, before its closing quote (`slashes` backslashes and `quote`). A quote with more backslashes
 * belongs to a text inside it, except that `inspect` never puts a text in single quotes inside another without an odd
 * number of them. One that never closes ends with its line, or that of its last part when `inspect` broke it into several.
 */
function endOfQuoted(text, at, slashes, quote, lineStart) {
  let onOneLine = true;
  let lastPart = at;
  for (let i = at; i < text.length; i++) {
    const char = text[i];
    if (char === '\n') {
      // Only these are printed with a line break in them.
      if (quote === "'" || !goesOn(text, lineStart, i + 1)) break;
      onOneLine = false;
    } else if (char === '\\' || char === '"' || char === "'" || char === '`') {
      const joined = matchAt(JOINED, text, i);
      const run = joined ? 0 : matchAt(/\\*/y, text, i)[0].length;
      if (joined) {
        i += joined[0].length - 1;
        if (onOneLine) lastPart = i;
      } else if (text[i + run] !== quote) {
        i += Math.max(run - 1, 0);
      } else if (run > slashes && !(quote === "'" && !slashes && run % 2 === 0)) {
        i += run;
      } else {
        // On a later line this can be the start of another text, after one that never closed.
        if (onOneLine || matchAt(/[ \t]*(?:[,;)}\]\\]|\r?$)/my, text, i + run + 1)) return i;
        break;
      }
    }
  }
  return lineEnd(text, lastPart);
}

/** A name as `SECRET_NAME` and the others have it. */
const plainName = name => name.replace(/[-_$]/g, '').toLowerCase();

/** Hides the unquoted value `pattern` finds at `at`, unless it is one that stays. Returns where it ends; null when none is there. */
function hideUnquoted(text, at, pattern, isCount, edits) {
  const found = matchAt(pattern, text, at);
  if (!found) return null;
  const end = at + found[0].length;
  const start = end - found[1].length;
  const stays = NOT_A_VALUE.exec(found[1]) ?? (isCount ? COUNT.exec(found[1]) : null);
  if (stays) return start + stays[0].length;
  edits.push([start, end]);
  return end;
}

/** Whether both lines are of one side of a difference, or of both. */
function sameSide(marks, others) {
  const [side, other] = [marks, others].map(each => /[-+]/.exec(each)?.[0]);
  return !side || !other || side === other;
}

/**
 * Finds how far the object or list whose bracket is at a place in `text` is sound: to the bracket that closes it (`closed`),
 * or to where it is cut or has something else in it. A bracket in a difference can belong to one side of it, so with lines of
 * both sides inside, none is taken to close it. Each part of the text is gone through once, however many are asked about.
 */
function soundParts(text) {
  let closedBy = new Map();
  let from = 0;
  let to = 0;
  return (at) => {
    if (at < from || at >= to) {
      const open = [];
      const lastOf = { '-': -1, '+': -1 };
      closedBy = new Map();
      from = at;
      to = at;
      do {
        const part = matchAt(PART, text, to)?.[0];
        if (part) {
          const side = part[0] === '\n' && /[-+]/.exec(part)?.[0];
          if (side) lastOf[side] = to;
          to += part.length;
          continue;
        }
        const char = text[to];
        if (char === '{' || char === '[') open.push(to);
        else if ((char === '}' || char === ']') && text[open.at(-1)] === (char === '}' ? '{' : '[')) {
          const start = open.pop();
          if (lastOf['-'] < start || lastOf['+'] < start) closedBy.set(start, to);
        } else break;
        to += 1;
      } while (open.length);
    }
    const end = closedBy.get(at);
    return { closed: end !== undefined, end: end ?? to };
  };
}

/** Hides each value in an object or list, from just after its opening bracket. Returns where it ends. */
function hideInside(text, at, { lineStart, soundPart, isCount }, edits) {
  // The later lines of a test's name start at the left edge, however far in its first one is.
  const nameMarks = matchAt(HEADING, text, lineStart) ? '' : matchAt(INDENT, text, lineStart)[0];
  const indent = nameMarks.length;
  let sound;
  let isIndented = false;
  // Whether numbers are counts: in each object that is open, and after the last name when that is a credential's.
  const open = [isCount];
  let named = null;
  const readName = (name, end) => {
    const plain = plainName(name);
    named = SECRET_NAME.test(plain) ? COUNT_NAME.test(plain) : null;
    // What it holds can be a list with no brackets, whose end is not looked for.
    if (named === false && matchAt(NOTHING_MORE_ON_LINE, text, end)) open[open.length - 1] = false;
  };
  let i = at;
  while (i < text.length && open.length > 0) {
    const char = text[i];
    if (char === '\\' || char === '"' || char === "'" || char === '`') {
      const joined = matchAt(JOINED, text, i);
      const quoted = joined ? null : matchAt(ANY_QUOTE, text, i);
      if (!quoted) {
        i += (joined ?? matchAt(/\\+[nrt]?/y, text, i))[0].length;
        continue;
      }
      const start = i + quoted[0].length;
      const end = endOfQuoted(text, start, quoted[1].length, quoted[2], lineStart);
      const closing = matchAt(CLOSING_QUOTE, text, end);
      i = end + (closing?.[0].length ?? 0);
      if (closing?.[1]) readName(text.slice(start, end), i);
      // A name stays, to show what was there. The key of a Map can be the credential itself.
      if (!closing?.[1]?.endsWith(':')) edits.push([start, end]);
    } else if (char === '\n') {
      // The brackets in a difference need not match, and one can be cut, so it also ends where the text is no further in than
      // the name. That is unless it is sound to its closing bracket, or is JSON that is not indented, as far as that is sound.
      const next = i + 1;
      const leftOut = matchAt(LEFT_OUT, text, next);
      if (leftOut) {
        i = next + leftOut[0].length;
        continue;
      }
      const [marks] = matchAt(INDENT, text, next);
      if (!goesOn(text, lineStart, next)) return i;
      if (!matchAt(CLOSING, text, next)) {
        if (marks.length > indent) isIndented = true;
        else {
          sound ??= soundPart(at - 1);
          if (next >= sound.end || !sameSide(nameMarks, marks) || !(sound.closed || (!isIndented && matchAt(JSON_LINE, text, next)))) return i;
        }
      }
      i = next + marks.length;
      i += matchAt(STACK_LINE, text, i)?.[0].length ?? 0;
    } else if (text.startsWith(HIDDEN, i)) {
      i += HIDDEN.length;
    } else if (char === '}' || char === ']') {
      open.pop();
      named = null;
      i += 1;
    } else {
      const between = matchAt(BETWEEN, text, i);
      if (between) {
        i += between[0].length;
        continue;
      }
      const opening = matchAt(OPENING_INSIDE, text, i);
      const name = opening ? null : matchAt(NAME_INSIDE, text, i);
      if (opening) {
        open.push(named ?? open.at(-1));
        named = null;
        i += opening[0].length;
      } else if (name) {
        i += name[0].length;
        readName(name[1], i);
      } else {
        const [value] = matchAt(VALUE_INSIDE, text, i);
        // Signs alone, such as `=` and `...`, are no value.
        if (/[^\W_]|[^\0-\x7f]/.test(value)) i = hideUnquoted(text, i, VALUE_INSIDE, named ?? open.at(-1), edits);
        else i += value.length;
      }
    }
  }
  return i;
}

/**
 * Where the fields of an error at `at` begin, after its stack (`Error: ...`, then `at ...:3:4) {`), with its message hidden.
 * Null when it has no fields: most of those are what went wrong in a sentence that ends in such a name.
 */
function errorFields(text, at, lineStart, edits) {
  const first = matchAt(ERROR, text, at);
  if (!first) return null;
  let end = at + first[0].length;
  const message = [[end - first[1].length, end]];
  for (let stackLines = 0; stackLines < 100;) {
    const next = lineEnd(text, end) + 1;
    if (next >= text.length || !goesOn(text, lineStart, next)) return null;
    const stack = matchAt(ERROR_STACK, text, next);
    if (stack) {
      stackLines += 1;
      end = next + stack[0].length;
      if (!text.startsWith(' {', end - 2)) continue;
      edits.push(...message);
      return end;
    }
    if (stackLines || message.length >= 20) return null;
    const line = matchAt(ERROR_MESSAGE, text, next);
    end = next + line[0].length;
    message.push([end - line[1].length, end]);
  }
  return null;
}

/** Hides the value at `at`, and returns where it ends; null when none is there. */
function hideValue(text, at, how, edits) {
  const { lineStart, opening, unquoted, isCount } = how;
  const already = matchAt(ALREADY_HIDDEN, text, at);
  if (already) return at + already[0].length;
  const quoted = matchAt(QUOTED, text, at);
  if (quoted) {
    const start = at + quoted[0].length;
    const end = endOfQuoted(text, start, quoted[1].length, quoted[2], lineStart);
    edits.push([start, end]);
    return end + (matchAt(CLOSING_QUOTE, text, end)?.[0].length ?? 0);
  }
  const list = matchAt(PLAIN_LIST, text, at);
  if (list) {
    const end = at + list[0].length - 1;
    edits.push([end - list[1].length, end]);
    return end;
  }
  const opened = matchAt(opening, text, at) ?? matchAt(INDENTED, text, at);
  if (opened) {
    const end = hideInside(text, at + opened[0].length, how, edits);
    const another = matchAt(AFTER_LIST, text, end);
    return another ? hideInside(text, end + another[0].length, how, edits) : end;
  }
  const fields = errorFields(text, at, lineStart, edits);
  if (fields !== null) return hideInside(text, fields, how, edits);
  const word = matchAt(AFTER_WORD, text, at);
  // A header can have a bracket in the rest of its line.
  if (word && (unquoted !== REST_OF_LINE || matchAt(NOTHING_MORE_ON_LINE, text, at + word[0].length))) {
    const start = at + word[1].length;
    edits.push([start, start + word[2].length]);
    return hideInside(text, at + word[0].length, how, edits);
  }
  return hideUnquoted(text, at, ON_NEXT_LINE, isCount, edits)
    ?? hideUnquoted(text, at, NUMBER_IN_OBJECT, isCount, edits)
    ?? hideUnquoted(text, at, unquoted, isCount, edits);
}

/** Where in `text` the value of something named like a credential is, in order. */
function namedSecrets(text) {
  const edits = [];
  const soundPart = soundParts(text);
  let done = 0;
  let lineStart = 0;
  let nextLine = lineEnd(text, 0) + 1;
  for (const { 0: word, index } of text.matchAll(WORD)) {
    if (index < done) continue;
    while (nextLine <= index) {
      lineStart = nextLine;
      nextLine = lineEnd(text, lineStart) + 1;
    }
    const name = plainName(word);
    if (!SECRET_NAME.test(name)) continue;
    const after = index + word.length;
    const isHeader = SECRET_HEADER.test(name);
    const isCount = COUNT_NAME.test(name);
    const named = matchAt(NAMED, text, after);
    if (named) {
      const [found, quote, bracket, outerQuote, sign] = named;
      // Without any of these it is a function.
      if (sign === '=>' && !quote && !bracket && !outerQuote) continue;
      if (matchAt(LINE_ENDS, text, after + found.length) && !goesOn(text, lineStart, nextLine)) continue;
      const how = { lineStart, soundPart, opening: sign === '=' ? OPENING : NAMED_OPENING, unquoted: isHeader ? REST_OF_LINE : ONE_VALUE, isCount };
      done = hideValue(text, after + found.length, how, edits) ?? done;
      continue;
    }
    const inList = matchAt(NEXT_IN_LIST, text, after);
    if (inList && (isHeader || LISTED_HEADER.test(name) || inList[1])) {
      const how = { lineStart, soundPart, opening: NAMED_OPENING, unquoted: inList[1] ? ONE_VALUE : ONE_NUMBER, isCount };
      done = hideValue(text, after + inList[0].length, how, edits) ?? done;
    }
  }
  return edits;
}

function redactOutput(text) {
  const parts = [];
  let kept = 0;
  for (const [start, end] of namedSecrets(text)) {
    if (end <= start) continue;
    parts.push(text.slice(kept, start), HIDDEN);
    kept = end;
  }
  parts.push(text.slice(kept));
  return KEYS_ANYWHERE.reduce((result, [pattern, shown]) => result.replace(pattern, shown), parts.join(''));
}

/** Vitest starts these with a line of their own: a finished file, what a test printed, a failure. */
const NEW_BLOCK = /^[ \t]*(?:[✓↓✗×❯]|FAIL\b|(?:stdout|stderr) \|)/gm;

/**
 * For a Vitest log as it is written: gives `write` the text without credentials or colour codes, a block at a time, since
 * what is hidden can depend on the lines before it.
 */
function redactAsItArrives(write) {
  let held = '';
  let line = '';
  return {
    add(text) {
      const lines = text.lastIndexOf('\n') + 1;
      if (!lines) {
        line += text;
        return;
      }
      const whole = stripVTControlCharacters(line + text.slice(0, lines));
      line = text.slice(lines);
      const block = [...whole.matchAll(NEW_BLOCK)].at(-1)?.index;
      if (block === undefined) {
        held += whole;
        return;
      }
      write(redactOutput(held + whole.slice(0, block)));
      held = whole.slice(block);
    },
    end() {
      write(redactOutput(held + stripVTControlCharacters(line)));
    },
  };
}

if (require.main === module) {
  const log = redactAsItArrives(text => process.stdout.write(text));
  process.stdin.setEncoding('utf8').on('data', log.add).on('end', log.end);
}

module.exports = { redactAsItArrives, redactOutput };
