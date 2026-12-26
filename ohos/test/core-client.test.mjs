import assert from 'node:assert/strict';
import test from 'node:test';
import { compile } from './ets.mjs';

const loadClient = compile('extension/CoreClient');

function setup(reply) {
  const events = [];
  const requests = [];
  let closeCalls = 0;
  const unexpected = name => () => { throw new Error(`Unexpected NAPI call: ${name}`); };
  const session = {
    closed: false,
    request(message) {
      assert.equal(session.closed, false);
      const frame = JSON.parse(message);
      requests.push(frame);
      events.push('request');
      return reply(frame);
    },
    prepareLoopback: unexpected('prepareLoopback'),
    checkLoopback: unexpected('checkLoopback'),
    prepareProxy: unexpected('prepareProxy'),
    checkProxy: unexpected('checkProxy'),
    adoptTunnel: unexpected('adoptTunnel'),
    route() {
      assert.equal(session.closed, false);
      events.push('route');
      return 'original';
    },
    openSocket: unexpected('openSocket'),
    checkProtection: unexpected('checkProtection'),
    close() {
      assert.equal(session.closed, false, 'physical session closed more than once');
      session.closed = true;
      closeCalls++;
      events.push('close');
    },
  };
  const bridge = {
    version: 'test',
    open() {
      events.push('open');
      return session;
    },
  };
  const exports = {};
  loadClient(exports, key => {
    assert.equal(key, 'libflclash_bridge.so');
    return { default: bridge };
  });
  return {
    client: new exports.CoreClient(),
    events,
    requests,
    session,
    get closeCalls() { return closeCalls; },
  };
}

test('RPC loss keeps the physical session and original route baseline until final close', async () => {
  const x = setup(() => Promise.reject(new Error('transport lost')));
  assert.equal(x.client.disconnected, false);
  await assert.rejects(x.client.call('core.init', { home: '/cache' }), {
    message: 'Invalid or incomplete Concord response',
  });
  assert.equal(x.client.disconnected, true);
  assert.equal(x.session.closed, false);
  assert.deepEqual(x.requests.map(({ id, method }) => [id, method]), [[1, 'core.init']]);
  assert.deepEqual(x.events, ['open', 'request']);

  assert.equal(x.client.route(), 'original');
  assert.deepEqual(x.events, ['open', 'request', 'route']);
  assert.equal(x.session.closed, false);

  await assert.rejects(x.client.call('engine.stop'), { message: 'Closed session' });
  assert.deepEqual(x.requests.map(({ id, method }) => [id, method]), [[1, 'core.init']]);
  assert.deepEqual(x.events, ['open', 'request', 'route']);

  x.client.close();
  assert.equal(x.client.disconnected, true);
  assert.equal(x.session.closed, true);
  assert.equal(x.closeCalls, 1);
  assert.deepEqual(x.events, ['open', 'request', 'route', 'close']);

  x.client.close();
  assert.equal(x.closeCalls, 1);
  assert.deepEqual(x.events, ['open', 'request', 'route', 'close']);
});

test('malformed or mismatched RPC replies retain the session until one final close', async () => {
  const replies = [
    ['malformed JSON', () => '{'],
    ['mismatched id', frame => JSON.stringify({ jsonrpc: '2.0', id: frame.id + 1, result: {} })],
  ];
  for (const [label, reply] of replies) {
    const x = setup(reply);
    await assert.rejects(x.client.call('core.init'), {
      message: 'Invalid or incomplete Concord response',
    }, label);
    assert.equal(x.client.disconnected, true, label);
    assert.equal(x.session.closed, false, label);
    assert.equal(x.client.route(), 'original', label);
    await assert.rejects(x.client.call('engine.stop'), { message: 'Closed session' }, label);
    assert.equal(x.requests.length, 1, label);
    x.client.close();
    x.client.close();
    assert.equal(x.closeCalls, 1, label);
    assert.equal(x.session.closed, true, label);
  }
});