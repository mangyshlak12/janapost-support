const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createOffline, SHELF, UNDELIVERED } = require('../offline.cjs');

const current = () => true;
const ok = data => ({ status: 200, data: { status: 0, data } });
const found = ok({ mailNo: 'TEST1', targetInfo: { stationCode: 'JP1234' } });
const rejected = { status: 200, data: { status: -1, message: 'Order not found' } };

test('HTTP 200 with a business error halts that order at the correct step', async () => {
  const offline = createOffline();
  const calls = [];
  let errorAt = SHELF;
  const request = async (_, route) => {
    calls.push(route);
    return route === errorAt ? rejected : found;
  };
  assert.equal((await offline('TEST1', request, current)).stage, 'shelf');
  assert.deepEqual(calls, [SHELF]);
  errorAt = UNDELIVERED;
  assert.equal((await offline('TEST1', request, current)).stage, 'offline');
  errorAt = null;
  assert.equal((await offline('TEST1', request, current)).http, 200);
  assert.deepEqual(calls, [SHELF, SHELF, '/admin/order/get', UNDELIVERED, '/admin/order/get', UNDELIVERED]);
});

test('wrong order or missing station never results in a send', async () => {
  const offline = createOffline();
  const calls = [];
  for (const data of [{ mailNo: 'OTHER', targetInfo: { stationCode: 'JP01' } },
    { mailNo: 'TEST1' }, { mailNo: 'TEST1', targetInfo: { stationCode: 'null' } }]) {
    const result = await offline('TEST1', async (_, route) => { calls.push(route); return ok(data); }, current);
    assert.equal(result.stage, 'warehouse');
    assert.equal(result.http, 422);
  }
  assert.deepEqual(calls, [SHELF, '/admin/order/get', '/admin/order/get', '/admin/order/get']);
});

test('completed or uncertain operations stay protected after restart', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jana-offline-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'journal.jsonl');
  const offline = createOffline(file);
  for (const mailNo of ['TEST1', 'TEST2', 'TEST3']) {
    const first = await offline(mailNo, async (_, route) => {
      if (mailNo === 'TEST2' && route === UNDELIVERED) throw new Error('timeout');
      if (mailNo === 'TEST3' && route === SHELF) return { status: 502 };
      return ok({ mailNo, targetInfo: { stationCode: 'JP1234' } });
    }, current);
    if (mailNo === 'TEST1') assert.equal(first.http, 200);
    else assert.equal(first.uncertain, true);
    let calls = 0;
    const result = await createOffline(file)(mailNo, async () => { calls++; }, current);
    assert.equal(calls, 0);
    assert.equal(mailNo === 'TEST1' ? result.skipped : result.uncertain, true);
  }
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /TEST|JP1234/);
});

test('concurrent tabs cannot resend a code or exceed four active orders', async () => {
  const offline = createOffline();
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const request = async () => { await wait; return rejected; };
  const active = ['A','B','C','D'].map(code => offline(code, request, current));
  assert.equal((await offline('A', request, current)).http, 409);
  assert.equal((await offline('E', request, current)).http, 429);
  release();
  await Promise.all(active);
});
