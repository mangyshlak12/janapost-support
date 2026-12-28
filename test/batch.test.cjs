const { test } = require('node:test');
const assert = require('node:assert/strict');
const { checkBatch } = require('../batch.js');

test('mixed separators, duplicate inputs and duplicate OIDs preserve one row per input and individual times', async () => {
  const calls = [];
  const rows = await checkBatch('JPP1\r\njpp1, JPP2; JPP3\tBAD!  ', 'track', async (identifier, inputType) => {
    calls.push([identifier, inputType]);
    return identifier === 'JPP2'
      ? { oid: 'B', mailNo: 'JPP2', createTime: 1700000000002, previewId: 'two' }
      : { oid: 'A', mailNo: identifier, createTime: 1700000000001, previewId: 'one' };
  });
  assert.deepEqual(calls, [['JPP1','track'], ['JPP2','track'], ['JPP3','track']]);
  assert.deepEqual(rows.map(row => row.state), ['ready','duplicate','ready','duplicate','error']);
  assert.deepEqual(rows.filter(row => row.state === 'ready').map(row => row.item.createTime), [1700000000001,1700000000002]);
});

test('one failed warehouse lookup does not hide the next item', async () => {
  const rows = await checkBatch('MISSING BG-2', 'oid', async identifier => {
    if (identifier === 'MISSING') throw new Error('not found');
    return { oid: identifier, mailNo: 'JPP2', createTime: 1700000000002, previewId: 'two' };
  });
  assert.equal(rows[0].state, 'error');
  assert.equal(rows[0].message, 'not found');
  assert.equal(rows[1].item.oid, 'BG-2');
});

test('stops sending lookups after session expiry', async () => {
  let calls = 0;
  const rows = await checkBatch('BG-1 BG-2', 'oid', async () => {
    calls++;
    throw Object.assign(new Error('expired'), { status: 401 });
  });
  assert.equal(calls, 1);
  assert.deepEqual(rows.map(r => r.state), ['error', 'skipped']);
});

test('1992 input codes reach ordered results and report progress through the final code', async () => {
  const codes = Array.from({length:1992}, (_, i) => 'JPP' + (100000 + i));
  let progress;
  const rows = await checkBatch(codes.join('\r\n'), 'track', async code => ({oid:code}),
    (row, n, total) => {progress = [n,total];});
  assert.deepEqual(rows.map(r => r.item.oid), codes);
  assert.deepEqual(progress, [1992,1992]);
});

test('rejects oversized batches before looking up any orders, with the actual count', async () => {
  let calls = 0;
  await assert.rejects(checkBatch('X\n'.repeat(5001), 'track', async () => { calls++; }), /5001.*5000/);
  assert.equal(calls, 0);
});

test('large lookups run in small groups while duplicates stay in input order', async () => {
  let active = 0, peak = 0;
  const codes = Array.from({length:32}, (_,i) => 'BG-' + i);
  const rows = await checkBatch(codes.join(' '), 'oid', async code => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve=>setTimeout(resolve,code==='BG-1'?10:1));
    active--;
    return {oid:code==='BG-2'?'BG-1':code};
  });
  assert.ok(peak > 1 && peak <= 3);
  assert.deepEqual(rows.map(r=>r.code),codes);
  assert.equal(rows[1].state,'ready');
  assert.equal(rows[2].state,'duplicate');
});
