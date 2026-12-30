import assert from 'node:assert';
import { createRequire } from 'node:module';
import { inspect, stripVTControlCharacters } from 'node:util';
import { describe, expect, it } from 'vitest';

const { redactAsItArrives, redactOutput } = createRequire(import.meta.url)('./redact-output.js') as {
  redactOutput(text: string): string;
  redactAsItArrives(write: (text: string) => void): { add(text: string): void; end(): void };
};

// Put together here, so that no whole key is in this file.
const key = (start: string, length = 40) => `${start}${'a1'.repeat(length / 2)}`;
/** What `node:assert` says of two values that differ. */
function difference(actual: unknown, expected: unknown): string {
  try { assert.deepStrictEqual(actual, expected); } catch (error) { return (error as Error).message; }
  throw new Error('they are the same');
}
const notIndented = (object: object): string => JSON.stringify(object, null, 1).replace(/^ +/gm, '');
const request = {
  request: { headers: { authorization: 'Bearer placeholder', cookie: 'sid=placeholder; b=placeholder', 'set-cookie': ['a=placeholder'], 'X-Api-Key': 'placeholder' } },
  cookies: { session: 'placeholder' }, password: 'placeholder', status: 401, inputTokens: 512, url: '/kept',
};

describe('hiding credentials in what a check printed', () => {
  it.each([
    ['as an object', inspect(request, { depth: 5 })],
    ['on one line', inspect(request, { depth: 5, breakLength: Infinity })],
    ['as JSON', JSON.stringify(request)],
    ['as JSON in JSON', JSON.stringify({ body: JSON.stringify(request) })],
    ['in a saved error', inspect(request, { depth: 5 }).replace(/^/gm, '|')],
  ])('hides a request\'s, printed %s, and keeps the rest', (_how, text) => {
    const shown = redactOutput(text);

    expect(shown).not.toContain('placeholder');
    for (const kept of ['authorization', 'set-cookie', 'session', '401', '512', '/kept']) expect(shown).toContain(kept);
  });

  it.each([
    ['a list of names and values', inspect({ rawHeaders: ['Host', 'kept', 'Authorization', 'placeholder', 'Cookie', 'placeholder'] })],
    ['named values', inspect([{ name: 'Authorization', value: 'placeholder' }, { name: 'host', value: 'kept' }])],
    ['a map', inspect(new Map<string, unknown>([['host', 'kept'], ['authorization', 'placeholder'], ['cookie', ['placeholder']]]))],
    ['a request as text', inspect('GET / HTTP/1.1\r\nAuthorization: Digest placeholder, x="placeholder"\r\nCookie: a=placeholder; b=placeholder\r\nHost: kept')],
    ['a request as text in JSON', JSON.stringify({ raw: 'GET /kept HTTP/1.1\r\nCookie: theme=dark; session=placeholder\r\nAuthorization: Digest a="b", response="placeholder"\r\n\r\n' })],
    ['indented JSON over several lines', inspect({ body: JSON.stringify({ cookies: { a: 'x', session: 'placeholder' }, list: { 'set-cookie': ['a=placeholder', 'b=placeholder'] }, headers: [{ name: 'Authorization', value: 'placeholder' }], credentials: { user: 'u', pass: 'placeholder' }, host: 'kept' }, null, 2) })],
    ['a difference in indented JSON', difference({ body: JSON.stringify({ cookies: { a: 'x', session: 'placeholder' }, 'set-cookie': ['a=placeholder', 'b=placeholder'], host: 'kept' }, null, 2) }, {})],
    ['a value that ends in a backslash', inspect({ password: 'a\\', token: 'placeholder', host: 'kept' })],
    ['a value with quotes in it', inspect({ data: JSON.stringify({ headers: { authorization: 'Digest username="u", response="placeholder"' }, host: 'kept' }) })],
    ['lists as Java and PHP print them', '{Set-Cookie=[session=placeholder; Path=/], Host=[kept]}\n[password] => placeholder'],
    ['a long value over several lines', inspect({ authorization: 'placeholder \n'.repeat(20), host: 'kept' })],
    ['a difference', '-     "cookies": Array [\n-       "placeholder",\n+     "cookies": Object {\n+       "sid": "placeholder",\n      },\n      "host": "kept",'],
    ['a value over two lines', '|    "cookie": "placeholder\n|placeholder",\n|    "host": "kept",'],
    ['an address', 'https://user:placeholder@host/kept?access_token=placeholder&z=kept'],
    ['settings', 'API_KEY=placeholder kept\n--password=placeholder'],
    ['a cut value', "kept { token: 'placeholder"],
    ['a private key that was cut, over several lines', "'-----BEGIN PRIVATE KEY-----\\n' +\n+     'placeholder\\n' +\n+     'placeholder',\nx: 'kept'"],
    ['a private key', '-----BEGIN PRIVATE KEY-----\nplaceholder\n-----END PRIVATE KEY-----\nkept'],
  ])('hides those in %s', (_what, text) => {
    const shown = redactOutput(text);

    expect(shown).not.toContain('placeholder');
    expect(shown).toContain('kept');
    // A saved report is gone over again when Harness stores it.
    expect(redactOutput(shown)).toBe(shown);
  });

  it.each(['', '|', '  | ', '+ ', '  + ', '|+ ', '  | + ', '    + ', '|  | ', '#   ', 'E  +  '])('hides those over several lines that each start with %j', (start) => {
    const headers = { 'set-cookie': ['a=placeholder; Path=/', 'session=placeholder; Path=/'], cookies: { session: 'placeholder' }, host: 'kept' };
    const long = '-'.repeat(80);
    for (const printed of [
      inspect({ headers, long }, { depth: 5, breakLength: 20, compact: false }),
      JSON.stringify({ headers }, null, 2),
      inspect({ body: JSON.stringify({ headers, long }, null, 2) }),
      "cookies:\n  0: 'placeholder'\n  1: 'placeholder'\nhost: 'kept'",
    ]) {
      const shown = redactOutput(printed.replace(/^/gm, start));

      expect(shown).not.toContain('placeholder');
      expect(shown).toContain('kept');
      expect(redactOutput(shown)).toBe(shown);
    }
  });

  // The name decides, not the kind of value: by name, by value and by the way it is printed.
  const underItsName: [string, (value: unknown) => object][] = [
    ['otp', value => ({ otp: value })],
    ['password', value => ({ password: value })],
    ['accessToken', value => ({ accessToken: value })],
    ['credentials: { otp }', value => ({ credentials: { otp: value } })],
    ['credentials: [{ pin }]', value => ({ credentials: [{ pin: value }] })],
    ['request.credentials.otp', value => ({ request: { credentials: { otp: value } } })],
    ['cookie', value => ({ headers: { cookie: value } })],
    ['tokens: { otp }', value => ({ tokens: { input: 12, otp: value } })],
    ['tokens: { credentials }', value => ({ tokens: { credentials: { all: [value] } } })],
  ];
  const values: [string, string | number, string][] = [
    ['a text', 'placeholder', 'placeholder'], ['a whole number', 7654321, '7654321'], ['a decimal', 7654.321, '7654'], ['a negative number', -7654321, '7654321'],
  ];
  const ways: [string, (object: object) => string][] = [
    ['by inspect', object => inspect(object, { depth: 9 })],
    ['by inspect on one line', object => inspect(object, { depth: 9, breakLength: Infinity })],
    ['by inspect over many lines', object => inspect(object, { depth: 9, breakLength: 5, compact: false })],
    ['as JSON', object => JSON.stringify(object)],
    ['as indented JSON', object => JSON.stringify(object, null, 2)],
    ['as JSON over several lines with no indent', notIndented],
    ['as that in a saved error', object => `Error: refused ${notIndented(object)}`.replace(/^/gm, '|')],
    ['as that in a short list', object => `    Error: refused ${notIndented(object)}`.replaceAll('\n', '\n  | ')],
    ['as that with empty lines, from Windows', object => notIndented(object).replaceAll('\n', '\r\n\r\n')],
    ['as JSON in JSON', object => JSON.stringify({ body: JSON.stringify(object) })],
    ['as indented JSON in an object', object => inspect({ body: JSON.stringify(object, null, 2) })],
    ['in a saved error', object => inspect(object, { depth: 9, breakLength: 5 }).replace(/^/gm, '|')],
    ['in a difference', object => difference(object, {})],
  ];
  describe.each(underItsName)('under %s', (_name, make) => {
    it.each(ways)('hides every kind of value printed %s', (_way, print) => {
      for (const [kind, value, secret] of values) {
        const shown = redactOutput(print({ ...make(value), status: 401, inputTokens: 512 }));

        expect(shown, kind).not.toContain(secret);
        expect(shown, kind).toContain('[hidden]');
        for (const name of JSON.stringify(make(value)).match(/(?<=")\w+(?=":)/g)!) expect(shown, kind).toContain(name);
        expect(shown, kind).toContain('401');
        expect(shown, kind).toContain('512');
        expect(redactOutput(shown), kind).toBe(shown);
      }
    });
  });

  it.each(['otp', 'OTP', 'password', 'accessToken', 'API_KEY', 'request.credentials.otp'])('hides every kind of value in a setting %s=', (name) => {
    for (const [kind, value] of values) {
      expect(redactOutput(`${name}=${value} kept`), kind).toBe(`${name}=[hidden] kept`);
      expect(redactOutput(`${name}: ${value}, kept`), kind).toBe(`${name}: [hidden], kept`);
      expect(redactOutput(`{${name}=${value}, host=kept}`), kind).toBe(`{${name}=[hidden], host=kept}`);
    }
  });

  it.each([
    ['a big whole number', inspect({ otp: 7654321n, credentials: { pin: 7654321n } })],
    ['a named value', inspect([{ name: 'otp', value: 7654321 }])],
    ['a header in a list', inspect(['Cookie', 7654321, 'Host', 'x'])],
    ['a map', inspect(new Map([['tokens', new Map([['otp', 7654321]])]]), { depth: 5 })],
    ['the key of a map', inspect({ sessionTokens: new Map([['7654321', { user: 'x' }]]), apiKeys: new Map([['token-7654321', 'x']]), cookies: new Map([[7654321, 'x']]) }, { depth: 5 })],
    ['a list with no brackets', 'tokens:\n  credentials:\n    all: 7654321\nhost: x'],
    ['unquoted text', 'credentials:\n  pin: 7654321 7654321\n  - 7654321\nhost: x'],
    ['a header that starts with a number', 'Cookie: 1; sid=7654321'],
  ])('hides a number in %s', (_what, text) => {
    const shown = redactOutput(text);

    expect(shown).not.toContain('7654321');
    expect(redactOutput(shown)).toBe(shown);
  });

  // By `inspect` when it is told to be compact, and by any JSON that has a line break after each colon.
  it.each([
    ['by inspect', (object: object) => inspect(object, { compact: true, breakLength: 5, depth: 9 })],
    ['as JSON', (object: object) => notIndented(object).replaceAll('": ', '":\n')],
    ['as indented JSON', (object: object) => JSON.stringify(object, null, 2).replace(/^( *)(".*":) /gm, '$1$2\n$1    ')],
    ['as JSON whose next name is on the same line', (object: object) => JSON.stringify(object).replaceAll('":', '":\n')],
  ])('hides a number on the line after its name, printed %s', (_way, print) => {
    for (const secret of [7654321, 7654.321, -7654321]) {
      const text = print({ request: { credentials: { otp: secret }, otp: secret, cookie: secret }, field: { name: 'otp', value: secret }, status: 401, inputTokens: 512, token: 5, password: null });
      expect(text).toMatch(/otp"?:\r?\n/);
      for (const printed of [text, text.replace(/^/gm, '|'), text.replaceAll('\n', '\r\n'), JSON.stringify({ body: text }), inspect({ body: text })]) {
        const shown = redactOutput(printed);
        expect(shown).not.toMatch(/7654/);
        expect(shown.match(/\[hidden\]/g)).toHaveLength(4);
        expect(shown.replaceAll('[hidden]', String(secret))).toBe(printed);
        expect(redactOutput(shown)).toBe(shown);
      }
    }
  });

  it.each([
    ['a word', 'password:\n  placeholder\nhost: kept', 'password:\n  [hidden]\nhost: kept'],
    ['a Buffer', inspect({ token: Buffer.from('placeholder'), status: 401 }, { compact: true, breakLength: 5 }), '{ token:\n   [hidden],\n  status: 401 }'],
    ['a number with another object after it', '[{"otp":\n7654321},{"status":\n401}]', '[{"otp":\n[hidden]},{"status":\n401}]'],
    ['a number with any other name after it', '{"cookie":\n7654321, "user \\"name\\".x":\n1}', '{"cookie":\n[hidden], "user \\"name\\".x":\n1}'],
    ['a number that ends a text', '{"body":"{\\"otp\\":\\n7654321}"}', '{"body":"{\\"otp\\":\\n[hidden]}"}'],
  ])('hides the one value on the line after its name: %s', (_what, text, shown) => {
    expect(redactOutput(text)).toBe(shown);
  });

  it.each([
    '|Error: wrong token:\n|the run was stopped after 3 tries',
    '|Error: wrong token:\n|    at send (/repo/src/a.ts:3:14)',
    '|Error: wrong token:\n7654321',
    "|Error: wrong token:\n|can't read the file",
    '|Error: wrong password:\n|1) first try',
    "|Error: wrong token:\n|expected 'a' to be 'b'",
    ' FAIL  a.spec.ts > rejects a bad token:\nexpected "a" to be "b"',
    '{"message":"wrong token:\\ngot \\"a\\" not \\"b\\""}',
    'token:\nhost: kept',
    'token:\nhost:\n  kept',
    'token:\n⎯⎯⎯⎯⎯⎯\n',
    'token:\n\nkept',
    'API_KEY=\nkept',
  ])('keeps an ordinary line after a name with no value: %j', (text) => {
    expect(redactOutput(text)).toBe(text);
  });

  it.each([
    ['texts', { consent: 'yes', lang: 'en', locale: 'gb', region: 'gb', seen: 'no', screen: 'big', session: 'placeholder', visit: 7654321 }, { session: 'other', visit: 1 }],
    ['a list', [1, 2, 3, 4, 5, 6, 7, 8, 7654321], { 8: 9 }],
  ])('hides %s after the lines a difference leaves out', (_what, credentials, changed) => {
    const expected = Object.assign(structuredClone(credentials), changed);
    const text = difference({ status: 401, credentials }, { status: 401, credentials: expected });
    expect(text).toMatch(/^\.\.\.$/m);

    for (const printed of [text, text.replace(/^/gm, '|'), text.replace(/^\.\.\.$/m, '@@ -9,3 +9,3 @@')]) {
      const shown = redactOutput(printed);
      expect(shown).not.toMatch(/placeholder|7654321|other/);
      expect(shown).toContain('401');
      expect(redactOutput(shown)).toBe(shown);
    }
  });

  it.each(['credentials', 'cookies'])('hides the fields of any object directly under %s', (name) => {
    class lower { pin = 7654321; text = 'placeholder'; }
    const fields = { pin: 7654321, text: 'placeholder' };
    const circular: Record<string, unknown> = { ...fields };
    circular['self'] = circular;
    const unnamed = Object.assign(new Error('refused, again'), fields);
    unnamed.stack = undefined;
    const caused = Object.assign(new Error('first\nsecond', { cause: new Error('7654321') }), fields);
    for (const object of [new lower(), circular, Object.assign(new Error('refused'), fields), caused, unnamed, Object.assign(new Date(0), fields), Object.assign(() => 1, fields)]) {
      for (const breakLength of [80, 5, Infinity]) {
        const shown = redactOutput(inspect({ [name]: object, status: 401 }, { breakLength }));
        expect(shown).not.toMatch(/placeholder|7654321/);
        expect(shown).toContain(name);
        // The value of a header is the rest of its line.
        if (breakLength === 80 && name !== 'cookies') expect(shown).toContain('401');
        expect(redactOutput(shown)).toBe(shown);
      }
    }
  });

  it.each([
    ['whose first value is on the line of its bracket', '{"credentials": {"user": "placeholder",\n"all": [{"pin": 7654321\n},\n{"pin": 7654321\n}],\n"pass": "placeholder"\n},\n"host": "kept"}'],
    ['whose names have no quotes', "credentials: {\nuser: 'placeholder',\npin: 7654321\n}\nhost: 'kept'"],
    ['with its commas first', '{"credentials": {"user": "placeholder"\n, "pin": 7654321\n}\n, "host": "kept"}'],
    ['but for its first line', '{"credentials": {\n  "user": "placeholder",\n"pin": 7654321\n}, "host": "kept"}'],
    ['with the kind of each object', '"credentials": Array [\nObject {\n"user": "placeholder",\n"pin": 7654321,\n},\n],\n"host": "kept"'],
    ['after many empty lines', `{"credentials": {${'\n'.repeat(50)}"pin": 7654321}, "host": "kept"}`],
    ['that is a list', '"cookies": [\n"placeholder",\n7654321\n],\n"host": "kept"'],
    ['that was cut in a list', '"host": "kept",\n"credentials": {\n"all": [\n7654321,\n7654321,\n"placeholder"'],
    ['that was cut', '"host": "kept",\n"credentials": {\n"user": "x",\n"pass": "placeholder'],
  ])('hides all of an object that is not indented, %s', (_what, text) => {
    for (const printed of [text, text.replace(/^/gm, '|')]) {
      const shown = redactOutput(printed);
      expect(shown).not.toMatch(/placeholder|7654321/);
      expect(shown).toContain('kept');
      expect(redactOutput(shown)).toBe(shown);
    }
  });

  it.each([
    ['a difference where only the kind of object changed', '-   "credentials": Old {\n+   "credentials": New {\n      "user": "placeholder",\n    },\n    "host": "kept",'],
    ['source code that was cut', '     11|   const credentials = {\n     12|     user: name,\n       |     ^\n     13|     kept,'],
    ['a list with no brackets', 'credentials:\nhost: kept'],
    ['an object that never closes', "credentials: {\n\nThe rest of it was kept."],
    ['a message that Vitest shortened', `AssertionError: expected '{"credentials":{"user":"placeholder"…' to be 'x'\n\nExpected: "{"kept":1}"\nReceived: "x"`],
    ['a message with JSON that is not indented that Vitest shortened', `AssertionError: expected '{\n"credentials": {\n"user": "placeh…' to be 'x'\n\nExpected: "{"kept":1}"\nReceived: "x"`],
    ['such a message with its difference', `expected '{\n"credentials": {\n"n": 7654321,\n"user": "placeh…' to be 'x' // Object.is equality\n\n- Expected\n+ Received\n\n  {\n- "status": 200,\n+ "status": "kept"`],
    ['a difference with a renamed object inside', `  {\n    "cookies": {\n-     "old": {\n+     "new": {\n        "user": "placeholder",\n      },\n    },\n-   "status": 200,\n+   "status": "kept"\n  }`],
    ['an opening bracket that was expected', "expected 'x' to contain 'cookies: {'\n\n- Expected\n+ Received\n\n- cookies: {\n+ kept"],
    ['an opening bracket in a log', 'credentials: {\nInfo: kept'],
  ])('ends before what follows %s', (_what, text) => {
    const shown = redactOutput(text);
    expect(shown).not.toContain('placeholder');
    expect(shown).toContain('kept');
  });

  it('hides them in a Vitest log as it arrives, whatever the pieces, and keeps nothing back for longer than a block', () => {
    const log = ` RUN  v5\n ✓ src/a.spec.ts (2 tests)\nstdout | src/b.spec.ts > sends\n${inspect(request, { depth: 5, colors: true })}\n\n ✗ src/b.spec.ts (1 test)\n FAIL  src/b.spec.ts > sends\nError: refused ${JSON.stringify(request, null, 2)}\nlast line`;
    for (const size of [1, 7, 100, log.length]) {
      let written = '';
      const hiding = redactAsItArrives((text) => { written += text; });
      for (let at = 0; at < log.length; at += size) {
        hiding.add(log.slice(at, at + size));
        if (size === 1 && log.slice(0, at + 1).endsWith('> sends\n') && !log.slice(0, at).includes('FAIL')) expect(written).toContain('src/a.spec.ts');
      }
      hiding.end();

      expect(written).toBe(redactOutput(stripVTControlCharacters(log)));
      expect(written).not.toContain('placeholder');
      expect(written.endsWith('\nlast line')).toBe(true);
    }
  });

  it('keeps the code after a parameter named like a credential', () => {
    const code = 'function send(token: string) {\n  const other = 5;\n  return "kept";\n}\nsend(password: string) { return 5; }';

    expect(redactOutput(code)).toBe(code);
  });

  it('keeps the lines of a stack after something named like a credential', () => {
    expect(redactOutput('|Error: wrong credentials:\n|  code: 7654321\n|    at send (/repo/src/a.ts:3:14)\n|    at async Promise.all (index 0)\n|    at /repo/b.ts:5:6 {\n|  pin: 7654321'))
      .toBe('|Error: wrong credentials:\n|  code: [hidden]\n|    at send (/repo/src/a.ts:3:14)\n|    at async Promise.all (index 0)\n|    at /repo/b.ts:5:6 {\n|  pin: [hidden]');
  });

  it('hides what is plainly a key, whatever it is called', () => {
    for (const secret of [key('sk-'), key('ghp_'), key('github_pat_'), key('npm_'), key('xoxb-'), key('AKIA', 16).toUpperCase(), `${key('eyJ')}.${key('eyJ')}.${key('x')}`]) {
      expect(redactOutput(`  ✗ a.spec.ts › sends ${secret} on`)).toBe('  ✗ a.spec.ts › sends [hidden] on');
    }
  });

  it.each([
    ['JSON', JSON.stringify(request)],
    ['an object as Vitest shortens it', "{ password: 'placeholder', …(3) }"],
    ['an object over several lines', `credentials: ${inspect({ user: 'placeholder', otp: 7654321, longer: 'placeholder'.repeat(9) })}`],
    ['an object with fields named like errors', `credentials: ${inspect({ lastError: null, user: 'placeholder', LoginError: 'none', otp: 7654321, longer: 'placeholder'.repeat(9) })}`],
    ['an object with a date', `credentials: ${inspect({ LoginError: null, user: 'placeholder', expires: new Date(0), longer: 'placeholder'.repeat(9), LastError: 'placeholder' })}`],
    ['a value after its name', 'password: placeholder'],
    ['a setting', 'API_KEY=placeholder'],
    ['a header', 'Cookie: sid=placeholder; b=placeholder'],
  ])('hides them in the name of a failed test that holds %s, and keeps its error and the next test', (_what, value) => {
    for (const heading of ['  ✗ a.spec.ts › ', '   × ', '       × ', ' FAIL  |main| a.spec.ts > ', '  ● ', 'not ok 1 - ']) {
      for (const error of ['|Error: first', 'AssertionError: first', '    TypeError: first', '|first']) {
        const shown = redactOutput(`${heading}sends ${value}\n${error}\n${heading}next test\n`);
        expect(shown).not.toMatch(/placeholder|7654321/);
        expect(shown.startsWith(`${heading}sends `)).toBe(true);
        expect(shown.endsWith(`\n${error}\n${heading}next test\n`)).toBe(true);
        expect(redactOutput(shown)).toBe(shown);
      }
    }
  });

  it.each(['cookie:', 'password =', 'token: [', 'credentials: {', 'token: "'])('keeps the error under a failed test whose name ends in %s', (end) => {
    for (const text of [`  ✗ a.spec.ts › rejects ${end}\n|Error: first "\n|  second\n`, ` FAIL  a.spec.ts > rejects ${end}\nError: first "\n`, `  ✗ a.spec.ts › rejects ${end}\n  ✗ b.spec.ts › one\n`,
      `   ❯ rejects ${end}\n     ✓ reads "one" name 0ms\n`, `   × rejects ${end}\n     → expected "a" to be "b"\n`]) {
      expect(redactOutput(text)).toBe(text);
    }
  });

  it.each([
    "src/a.ts(1,2): error TS2322: Type '{ token: string; authorization: string; id: number; }' is not assignable to type 'X'.",
    `SyntaxError: Unexpected token 'a', "abc" is not valid JSON`,
    '  ✗ src/token.spec.ts › keeps the token when the cookie is gone',
    ' FAIL  src/cookie.spec.ts > cookies > are sent {"status":401,"inputTokens":512}',
    'AIO_TEST_MACHINE={"host":"far","needsMac":{"files":["src/token.spec.ts","src/cookie.spec.ts"]}}',
    "AssertionError [ERR_ASSERTION]: 'user not found' == 'ok'",
    "tokenUsage: { model: 'opus' }",
    'npm_lifecycle_event tokens: 12, cookies: undefined, password: null',
    '{ inputTokens: 512, token: 5, tokens: { input: 12, cached: -1.5, byDay: [ 1, 2 ] }, status: 401 }',
    '{"inputTokens":512,"tokens":{"input":12},"credentials":null,"status":401}',
    "Type '{ credentials: { user: string; pass?: number | undefined; }; id: number; }' is missing",
  ])('leaves as it is: %s', (text) => {
    expect(redactOutput(text)).toBe(text);
  });

  it.each([
    ['backslashes in an object', `token: {${'\\'.repeat(1_300_000)}`],
    ['keys that never end', '"-----BEGIN PRIVATE KEY-----";\n'.repeat(43_000)],
    ['names with no value', 'token '.repeat(216_000)],
    ['objects that never close', 'token: ['.repeat(162_000)],
    ['one long word', 'token'.repeat(260_000)],
    ['marks on the line after a name', `token:\n${'#'.repeat(1_300_000)}`],
    ['a failed test whose name has values that never close', ` FAIL  a.spec.ts > ${'token: <a '.repeat(130_000)}`],
    ['lines under a failed test', ` FAIL  a.spec.ts > token: {\n${'A.'.repeat(300_000)}\n${' a: 1,\n'.repeat(100_000)}`],
    ['stack lines that each name one', '    at f (a.js?token=Error:1:2)\n'.repeat(40_000)],
    ['spaces in a stack line', `credentials: Error: x\n    at ${' '.repeat(1_300_000)}`],
    ['errors with no stack', 'token: Error: x\n'.repeat(80_000)],
    ['a long text that never closes', `credentials: { body: '${"a\\n' +\n    '".repeat(100_000)}`],
    ['one long word in an object', `token: {${'a'.repeat(1_300_000)}`],
    ['numbers in an object', `credentials: [${'1, '.repeat(200_000)}`],
    ['names in an object', `credentials: {${'otp: '.repeat(130_000)}`],
    ['objects that never close and are not indented', 'token: {\n'.repeat(144_000)],
    ['quoted objects that never close', '"token": {\n  "a": 1,\n'.repeat(60_000)],
    ['a long text in an object that is not indented', `"token": {\n"a": "${'x'.repeat(1_300_000)}"\n}`],
    ['empty lines in an object', `token: {${'\n'.repeat(1_300_000)}`],
    ['objects with empty lines', `token: {${'\n'.repeat(18)}`.repeat(50_000)],
  ])('is not held up by a long output of %s', (_what, text) => {
    const started = performance.now();
    redactOutput(text);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it('keeps the errors after a line whose quoted text never closes', () => {
    expect(redactOutput('const token = "placeholder\n\nsrc/b.ts:9:1 - error TS2304: Cannot find name "x".'))
      .toBe('const token = "[hidden]\n\nsrc/b.ts:9:1 - error TS2304: Cannot find name "x".');
  });

  it('does not take the failed tests after an object that never closes', () => {
    const text = "|cookies: {\n|  a: 'placeholder',\n  ✗ a.spec.ts › one: 'x'\n|token: 'placeholder\n  ✗ a.spec.ts › two: 'y'";

    expect(redactOutput(text)).toBe("|cookies: {\n|  a: '[hidden]',\n  ✗ a.spec.ts › one: 'x'\n|token: '[hidden]\n  ✗ a.spec.ts › two: 'y'");
  });
});
