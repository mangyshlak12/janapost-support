const fs = require('node:fs');
const { createHash, randomBytes } = require('node:crypto');

const SHELF = '/worker/order/shelf/recommend';
const UNDELIVERED = '/manager/order/undelivered';
const PARALLEL = 4;

// send_undelivered.sh sends a text part, not a file or an application/json part.
function offlineMultipart(payload) {
  const boundary = 'jana-' + randomBytes(18).toString('hex');
  return {
    type: 'multipart/form-data; boundary=' + boundary,
    body: '--' + boundary + '\r\nContent-Disposition: form-data; name="undeliveredOrder"\r\n' +
      'Content-Type: text/plain\r\n\r\n' + JSON.stringify(payload) + '\r\n--' + boundary + '--\r\n'
  };
}

// Persist a checkpoint BEFORE each write. A lost response or process exit must
// never turn an ambiguous write into an automatic second submission.
function createOffline(journal) {
  const states = new Map();
  const active = new Set();
  if (journal && fs.existsSync(journal)) {
    for (const line of fs.readFileSync(journal, 'utf8').split('\n')) {
      if (!line) continue;
      const { key, state } = JSON.parse(line);
      states.set(key, state);
    }
  }
  function save(key, state) {
    if (journal) fs.appendFileSync(journal, JSON.stringify({ key, state }) + '\n', { mode: 0o600 });
    states.set(key, state);
  }
  return async function processOrder(mailNo, request, current) {
    const key = createHash('sha256').update(mailNo).digest('hex');
    let stage = 'shelf', stationCode = '';
    const fail = (http, message, uncertain = false) => ({ http, stage, stationCode, message, uncertain });
    const unknown = () => fail(409, 'Нәтиже белгісіз. Branch Manager журналынан тексеріңіз.', true);
    if (active.has(key)) return fail(409, 'Осы тауар өңделіп жатыр.');
    const state = states.get(key);
    if (state === 'done') return { http: 200, skipped: true };
    if (state === 'sending' || state === 'shelving') {
      stage = state === 'sending' ? 'offline' : 'shelf';
      return unknown();
    }
    if (active.size >= PARALLEL) return fail(429, 'Қатар өңдеу шегіне жетті.');
    active.add(key);
    async function call(service, route, payload) {
      if (!current()) throw fail(401, 'Сессия аяқталды. Қайта кіріңіз.');
      const write = service === 'branch';
      const previous = states.get(key) || 'new';
      if (write) save(key, stage === 'shelf' ? 'shelving' : 'sending');
      let response;
      try { response = await request(service, route, payload); }
      catch {
        throw write ? unknown() : fail(502, 'Warehouse жауабы алынбады.');
      }
      const { status, data } = response || {};
      if (status === 200 && data?.status === 0) return data.data;
      const rejected = [401, 403, 429].includes(status) ||
        (status < 500 && status !== 408 && Number.isInteger(data?.status) && data.status !== 0);
      if (write && !rejected) throw unknown();
      if (write) save(key, previous);
      const http = [401, 403, 429].includes(status) ? status
        : [-401, 401, -2].includes(data?.status) ? 401 : rejected ? 422 : 502;
      throw fail(http, String(data?.message || 'Сұрау қабылданбады.').slice(0, 240));
    }
    try {
      if (state !== 'shelved') {
        await call('branch', SHELF, { mailno: mailNo, shelfType: 'shelf' });
        save(key, 'shelved');
      }
      stage = 'warehouse';
      const order = await call('warehouse', '/admin/order/get', { mailNo });
      if (typeof order?.mailNo !== 'string' || order.mailNo.toUpperCase() !== mailNo) {
        return fail(422, 'Warehouse қайтарған трек-код сәйкес келмейді.');
      }
      const code = order.targetInfo?.stationCode;
      if (typeof code !== 'string' || !/^JP[A-Z0-9]{2,24}$/.test(code.trim().toUpperCase())) {
        return fail(422, 'Warehouse-та бөлімше коды жоқ немесе жарамсыз.');
      }
      stationCode = code.trim().toUpperCase();
      stage = 'offline';
      await call('branch', UNDELIVERED, { type: 'TEXT', mailNo, opStationCode: stationCode });
      save(key, 'done');
      return { http: 200, stationCode, skipped: false };
    } catch (error) {
      if (error?.http) return error;
      return fail(503, 'Операция журналын тексеріңіз. Өңдеу тоқтады.', true);
    } finally {
      active.delete(key);
    }
  };
}
module.exports = { createOffline, offlineMultipart, SHELF, UNDELIVERED };
