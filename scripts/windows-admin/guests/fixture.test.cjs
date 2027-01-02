const { test } = require('node:test');
const assert = require('node:assert/strict');
const { unzipSync } = require('fflate');
const { build } = require('./fixture.cjs');
const { runInNewContext } = require('node:vm');

test('reproducible fixture binds the runtime and both source files', () => {
  const runtime = Buffer.from('inert fixture');
  const bytes = build(runtime);
  assert.deepEqual(bytes, build(runtime));
  assert.notDeepEqual(bytes, build(Buffer.from('changed')));
  const files = unzipSync(bytes);
  assert.deepEqual(Object.keys(files).sort(), ['app.js', 'dependency.js', 'node.exe']);
  assert.deepEqual(Buffer.from(files['node.exe']), runtime);
});

test('fixture health binds to guest loopback only and returns an exact challenge', () => {
  const files = unzipSync(build(Buffer.from('inert')));
  const dependency = {};
  runInNewContext(Buffer.from(files['dependency.js']).toString(), { exports: dependency });
  let handle;
  runInNewContext(Buffer.from(files['app.js']).toString(), {
    Buffer,
    require(name) {
      if (name === './dependency.js') return dependency;
      assert.equal(name, 'node:http');
      return {
        createServer(handler) {
          handle = handler;
          return { listen: (...args) => assert.deepEqual(args, [4320, '127.0.0.1']) };
        },
      };
    },
  });
  const nonce = 'a'.repeat(32);
  for (const [method, path, expected] of [['GET', nonce, 200], ['POST', nonce, 404], ['GET', 'short', 404]]) {
    const body = expected === 200 ? 'ok:' + nonce : 'missing';
    handle({ method, url: '/health/' + path }, {
      writeHead(status, headers) {
        assert.equal(status, expected);
        assert.equal(headers['Content-Length'], body.length);
      },
      end(result) { assert.equal(result, body); },
    });
  }
});
