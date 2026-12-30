const { randomBytes } = require('node:crypto');
const { createOffline, offlineMultipart, SHELF, UNDELIVERED } = require('./offline.cjs');
const { MAX_BATCH_CODES } = require('./batch.js');
const STATION_CHANGE = '/manager/support/minibatch/station-code/change';
const GATEWAY = 'https://admin-api.janapost.kz';
const TRACK_PUSH_JPID = 'SJP227065';
const SCOPES = {
  warehouse: { system: 'warehouse', subSystem: 'warehouse_worker' },
  china: { system: 'china_logistics', subSystem: 'any', subSystemId: 'any' },
  branch: { system: 'branch_service', subSystem: 'branch_service_manager', subSystemId: 'any' }
};
const PREFIX = { warehouse: '/warehouse', china: '/china_logistics', branch: '/branch_service' };
const SERVICES = Object.keys(SCOPES);
const LABELS = { warehouse: 'Warehouse', china: 'China Logistics', branch: 'Branch Manager' };

async function remoteLogistics(service, route, body, accessToken) {
  const multipart = route === UNDELIVERED ? offlineMultipart(body) : null;
  const response = await fetch(GATEWAY + PREFIX[service] + route, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(route === STATION_CHANGE ? 120000 : multipart ? 60000 : 30000),
    headers: { 'Content-Type': multipart?.type || 'application/json', Accept: 'application/json', lang: 'kk',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) }, body: multipart?.body ?? JSON.stringify(body)
  });
  let data;
  try { data = await response.json(); }
  catch { data = { status: -1, message: 'Сервер вернул ответ не в JSON' }; return { status: 502, data }; }
  return { status: response.status, data };
}

function createLogisticsHandler({ requestUpstream = remoteLogistics, offlineJournal } = {}) {
  const offline = createOffline(offlineJournal);
  const sessions = new Map();
  // Cover duplicate previews, simultaneous tabs and new logins in this process.
  const dispatched = new Map();
  const ttl = 12 * 3600000;
  async function login(service, jpId, password, warehouseId) {
    const scope = service === 'warehouse' ? { ...SCOPES.warehouse, subSystemId: warehouseId } : SCOPES[service];
    let result;
    try {
      result = await requestUpstream(service, '/public/auth/login', { jpId, password, ...scope });
    } catch {
      return { service, status: 502, error: LABELS[service] + ' серверімен байланыс орнатылмады.' };
    }
    const data = result.data?.data;
    if (result.status >= 400 || result.data?.status !== 0 || !data?.accessToken) {
      return { service, status: result.status >= 400 ? result.status : 400,
        error: service === 'warehouse'
          ? 'Warehouse-қа кіру мүмкін болмады. Қойманы, JPID мен парольді және кіру құқығын тексеріңіз.'
          : LABELS[service] + ' жүйесіне кіру мүмкін болмады. JPID мен парольді және кіру құқығын тексеріңіз.' };
    }
    return { service, auth: {
      access: data.accessToken, refresh: data.refreshToken, jpid: data.jpID || data.jpId || jpId,
      scope: { system: data.system || scope.system, subSystem: data.subSystem || scope.subSystem,
        subSystemId: service === 'warehouse' ? warehouseId : data.subSystemId || scope.subSystemId }
    } };
  }
  const expire = setInterval(() => { for (const [key, value] of sessions) if (value.expires < Date.now()) sessions.delete(key); }, 60000);
  expire.unref();
  function sessionFor(req) {
    const key = /(?:^|;\s*)logistics_session=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1];
    const session = sessions.get(key);
    if (session && session.expires > Date.now()) return { key, session };
    if (key) sessions.delete(key);
    return { key: null, session: null };
  }
  async function handle({ req, pathname, body, json }) {
    if (!pathname.startsWith('/api/logistics/')) return false;
    const fail = (status, message, extra = {}) => { json(status, { status: -1, message, ...extra }); return true; };
    let { key, session } = sessionFor(req);
    function state() {
      const result = {};
      for (const name of SERVICES) result[name] = { authenticated: !!session?.auth[name], jpid: session?.auth[name]?.jpid || '' };
      if (session?.auth.warehouse) result.warehouse.warehouseId = session.auth.warehouse.scope.subSystemId;
      return result;
    }
    if (req.method === 'GET' && pathname === '/api/logistics/session') { json(200, { status: 0, data: state() }); return true; }
    if (req.method !== 'POST') return fail(405, 'Используйте POST');
    if (pathname === '/api/logistics/warehouses') {
      const result = await requestUpstream('warehouse', '/public/warehouse/list', {});
      const rows = result.data?.data?.rows;
      if (result.status !== 200 || result.data.status !== 0 || !Array.isArray(rows)) {
        return fail(502, 'Қоймалар тізімі жүктелмеді. Қойма кодын қолмен енгізіңіз.');
      }
      const data = rows.filter(row => typeof row?.id === 'string' && typeof row.name === 'string')
        .map(({ id, name }) => ({ id, name }));
      json(200, { status: 0, data });
      return true;
    }
    if (pathname === '/api/logistics/login') {
      if (body?.service !== undefined && !['warehouse','branch','delivery'].includes(body.service)) return fail(400, 'Белгісіз сервис');
      const jpId = typeof body?.jpId === 'string' ? body.jpId.trim().toUpperCase() : '';
      if (!/^[A-Z0-9_-]{1,80}$/.test(jpId) || typeof body.password !== 'string' || !body.password) return fail(400, 'JPID мен парольді енгізіңіз.');
      const requested = body.service === 'delivery' ? ['branch', 'china']
        : body.service ? [body.service] : body.includeBranch === true ? SERVICES : ['warehouse', 'china'];
      const retry = session?.jpId === jpId && requested.some(name => !session.auth[name]);
      const targets = requested.filter(name => !retry || !session.auth[name]);
      const warehouseId = typeof body.warehouseId === 'string' ? body.warehouseId.trim().toUpperCase() : '';
      if (targets.includes('warehouse') && (!/^[A-Z0-9_-]{1,80}$/.test(warehouseId) || warehouseId === 'ANY')) {
        return fail(400, 'Қойманы таңдаңыз немесе қойма кодын енгізіңіз.');
      }
      const results = await Promise.all(targets.map(name => login(name, jpId, body.password, warehouseId)));
      const errors = results.filter(result => result.error);
      const message = errors.map(result => result.error).join(' ');
      if (errors.length === results.length) return fail(errors[0].status, message);
      if (session && sessions.get(key) !== session) return fail(401, 'Сессия аяқталды. Қайта кіріңіз.');
      const auth = retry ? { ...session.auth } : {};
      for (const result of results) if (result.auth) auth[result.service] = result.auth;
      if (key) sessions.delete(key);
      key = randomBytes(32).toString('hex');
      session = { jpId, auth, previews: new Map(), expires: Date.now() + ttl };
      sessions.set(key, session);
      json(200, { status: 0, data: state(), message }, { 'Set-Cookie': `logistics_session=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200` });
      return true;
    }
    if (!session) return fail(401, 'Логистикаға қайта кіріңіз.');
    if (pathname === '/api/logistics/logout') {
      sessions.delete(key);
      json(200, { status: 0 }, { 'Set-Cookie': 'logistics_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
      return true;
    }
    async function authenticated(service, route, payload) {
      const auth = session.auth[service];
      if (!auth) return { status: 401, data: { status: -1, message: `Сначала войдите в ${service}`, service } };
      const access = auth.access;
      let result = await requestUpstream(service, route, payload, access);
      const expired = (route === SHELF || route === UNDELIVERED || route === '/admin/order/get') &&
        result.data?.status === -2 && /token.*expir/i.test(result.data.message);
      if (result.status === 401 || [401, -401].includes(Number(result.data?.status)) || expired) {
        if (auth.access !== access) return requestUpstream(service, route, payload, auth.access);
        if (!auth.refresh) { delete session.auth[service]; return { status: 401, data: { status: -1, message: `Сессия ${service} истекла`, service } }; }
        if (!auth.refreshing) auth.refreshing = requestUpstream(service, '/public/auth/refresh', { refreshToken: auth.refresh, ...auth.scope }, auth.access)
          .finally(() => { auth.refreshing = null; });
        const refreshed = await auth.refreshing;
        if (refreshed.data.status !== 0 || !refreshed.data.data?.accessToken) {
          delete session.auth[service];
          return { status: 401, data: { status: -1, message: `Сессия ${service} истекла. Войдите снова.`, service } };
        }
        auth.access = refreshed.data.data.accessToken;
        if (refreshed.data.data.refreshToken) auth.refresh = refreshed.data.data.refreshToken;
        result = await requestUpstream(service, route, payload, auth.access);
      }
      return result;
    }
    if (pathname === '/api/logistics/offline') {
      if (!session.auth.warehouse || !session.auth.branch) return fail(401, 'Warehouse және Branch Manager жүйелеріне кіріңіз.');
      const mailNo = typeof body?.mailNo === 'string' ? body.mailNo.trim().toUpperCase() : '';
      if (!/^[A-Z0-9_-]{1,120}$/.test(mailNo) || body?.confirm !== true || Object.keys(body).length !== 2) {
        return fail(400, 'Трек-кодты тексеріп, жіберуді растаңыз.');
      }
      const { http, ...result } = await offline(mailNo, authenticated,
        () => sessions.get(key) === session && session.expires > Date.now() && session.auth.branch && session.auth.warehouse);
      if (http !== 200) return fail(http, result.message, result);
      json(200, { status: 0, data: { mailNo, ...result } });
      return true;
    }
    function prepare(item, statusID, customTime) {
      const previousPush = dispatched.get(statusID + ':' + item.oid) || null;
      const previewId = randomBytes(18).toString('hex');
      const preparedAt = Date.now();
      if (!previousPush) {
        if (session.previews.size >= MAX_BATCH_CODES * 2) session.previews.delete(session.previews.keys().next().value);
        session.previews.set(previewId, { oid: item.oid, statusID, customTime, preparedAt });
      }
      return { ...item, previewId, preparedAt, customJPID: TRACK_PUSH_JPID, previousPush };
    }
    if (pathname === '/api/logistics/mini-station') {
      if (!session.auth.branch) return fail(401, 'Branch Manager жүйесіне кіріңіз.');
      const { miniBatchIds, stationCode, requestId } = body || {};
      if (!Array.isArray(miniBatchIds) || !miniBatchIds.length || miniBatchIds.length > 500 ||
          miniBatchIds.some(id => typeof id !== 'string' || !/^[A-Z0-9_-]{1,64}$/.test(id)) ||
          typeof stationCode !== 'string' || !/^JP[A-Z0-9]{2,24}$/.test(stationCode) ||
          typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(requestId)) {
        return fail(400, 'Минибатч ID тізімін және филиал кодын тексеріңіз.');
      }
      try {
        const result = await authenticated('branch', STATION_CHANGE, {
          miniBatchIds: [...new Set(miniBatchIds)], stationCode, requestId
        });
        if (result.status < 500 && (result.status >= 400 || result.data?.status !== 0)) {
          return fail(result.status === 401 ? 401 : 422, result.data?.message || 'Branch Manager сұрауды қабылдамады.');
        }
        if (result.status >= 500 || typeof result.data?.data !== 'string' || !result.data.data.trim()) {
          return fail(502, 'Тапсырманың құрылғаны расталмады.', { uncertain: true });
        }
        json(200, { status: 0, data: { taskId: result.data.data, requestId } });
        return true;
      } catch {
        return fail(502, 'Branch Manager жауабы алынбады.', { uncertain: true });
      }
    }
    if (pathname === '/api/logistics/delivery') {
      const identifier = typeof body?.identifier === 'string' ? body.identifier.trim() : '';
      if (!/^[A-Za-z0-9_-]{1,120}$/.test(identifier)) return fail(400, 'OID немесе трек-код енгізіңіз.');
      if (!session.auth.branch) return fail(401, 'Branch Manager жүйесіне кіріңіз.');
      let result;
      try {
        result = await authenticated('branch', '/manager/order/get', { traceCode: identifier });
      } catch {
        return fail(502, 'Branch Manager серверімен байланыс орнатылмады.');
      }
      if (result.status >= 400 || result.data?.status !== 0) {
        return fail(result.status >= 400 ? result.status : 422, result.data?.message || 'Branch Manager тауарды таппады.');
      }
      const order = result.data.data;
      const oid = order?.id || order?._id;
      const mailNo = typeof order?.mailNo === 'string' ? order.mailNo : '';
      if (typeof oid !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(oid) || (oid !== identifier && mailNo.toUpperCase() !== identifier.toUpperCase())) {
        return fail(422, 'Branch Manager қайтарған тауар коды сәйкес келмейді.');
      }
      const raw = order.opDelivery?.timeStamp;
      const timeStamp = typeof raw === 'string' && /^\d{13}$/.test(raw) ? Number(raw) : raw;
      if (!Number.isSafeInteger(timeStamp) || timeStamp < 1000000000000 || timeStamp > Date.now()) {
        return fail(422, 'opDelivery.timeStamp жоқ немесе жарамсыз. Статус · ' + (order.status || '—'));
      }
      let data = { oid, mailNo, branchStatus: order.status || '', timeStamp, stationCode: order.opDelivery.stationCode || '' };
      if (body.preparePush === true && order.status === 'DELIVERED') {
        const history = order.historyList?.trackList;
        const alreadyDelivered = Array.isArray(history) && history.some(track =>
          [track?.status, track?.statusID, track?.statusId].includes('DELIVERED'));
        if (alreadyDelivered) data.previousPush = 'history';
        else if (session.auth.china) data = prepare(data, 'DELIVERED', timeStamp);
      }
      json(200, { status: 0, data });
      return true;
    }
    if (pathname === '/api/logistics/lookup') {
      const identifier = String(body.identifier || '').trim();
      if (!/^[A-Za-z0-9_-]{1,120}$/.test(identifier) || !['oid', 'track'].includes(body.inputType)) return fail(400, 'Введите один OID или track-code');
      const isOid = body.inputType === 'oid';
      const result = await authenticated('warehouse', isOid ? '/admin/order/get/id' : '/admin/order/get', isOid ? { id: identifier } : { mailNo: identifier });
      if (result.status >= 400 || result.data.status !== 0) { json(result.status, result.data); return true; }
      const order = result.data.data;
      const oid = order?.id || order?._id;
      const rawTime = order?.createTime;
      const createTime = typeof rawTime === 'number' ? rawTime : /^\d{13}$/.test(String(rawTime || '')) ? Number(rawTime) : Date.parse(typeof rawTime === 'object' ? rawTime?.$date : rawTime);
      if (typeof oid !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(oid) || !Number.isSafeInteger(createTime) || createTime < 1000000000000 || createTime > Date.now()) return fail(422, 'Warehouse не вернул корректные oid/createTime. Отправка заблокирована.');
      if (isOid && String(oid) !== identifier) return fail(422, 'Warehouse вернул другой OID. Проверьте товар.');
      if (!isOid && String(order.mailNo || '').toUpperCase() !== identifier.toUpperCase()) return fail(422, 'Warehouse вернул другой track-code. Проверьте товар.');
      const prepared = prepare({ identifier, oid, mailNo: order.mailNo || '', createTime,
        warehouseStatus: order.status || '', stationCode: order.targetInfo?.stationCode || '' }, 'ARRIVAL_SORT_CENTRE', createTime);
      json(200, { status: 0, data: prepared }); return true;
    }
    const deliveryPush = pathname === '/api/logistics/delivery-push';
    if (deliveryPush || pathname === '/api/logistics/push') {
      const source = deliveryPush ? 'branch' : 'warehouse';
      if (!session.auth[source] || !session.auth.china) return fail(401, 'Екі сервиске де кіріңіз.');
      if (body?.confirm !== true || typeof body.previewId !== 'string' || Object.keys(body).length !== 2) {
        return fail(400, 'Тексерілген тауарды растаңыз.');
      }
      const item = session.previews.get(body.previewId);
      if (!item || item.statusID !== (deliveryPush ? 'DELIVERED' : 'ARRIVAL_SORT_CENTRE') || Date.now() - item.preparedAt > 30 * 60 * 1000) return fail(409, 'Тауарды қайта тексеріңіз.');
      const { oid, statusID, customTime } = item;
      const dispatchKey = statusID + ':' + oid;
      if (dispatched.has(dispatchKey)) return fail(409, 'Осы OID үшін сұрау жіберілген. Трек тарихын тексеріңіз.');
      const payload = {
        trackCodes: '', statusIDList: [statusID], isFile: 2, isCustom: 1,
        customTime, customJPID: TRACK_PUSH_JPID, oids: [oid],
        filter: { tracecode: '', cbatch: '', bbatch: '', mbatch: '', kmbatch: '', mailNos: [] }
      };
      session.previews.delete(body.previewId);
      dispatched.set(dispatchKey, 'pending');
      let result;
      try {
        result = await authenticated('china', '/admin/any/order/track/push', payload);
      } catch {
        // A lost response can still mean the upstream accepted the track.
      }
      if (!result || result.status >= 500 || result.status === 408 || !Number.isInteger(result.data?.status)) {
        dispatched.set(dispatchKey, 'unknown');
        return fail(502, 'Нәтиже белгісіз. China Logistics жүйесіндегі трек тарихын тексеріңіз.', { uncertain: true });
      }
      if (result.status < 200 || result.status >= 300 || result.data.status !== 0) {
        dispatched.delete(dispatchKey);
        const status = result.status >= 400 ? result.status : 422;
        return fail(status, String(result.data.message || 'China Logistics сұрауды қабылдамады.').slice(0, 300));
      }
      dispatched.set(dispatchKey, 'accepted');
      json(200, { status: 0, data: { oid, statusID, customTime, accepted: true, ...(deliveryPush ? {} : { createTime: customTime }) } });
      return true;
    }
    return fail(404, 'Метод не найден');
  }
  return { handle, close: () => { clearInterval(expire); sessions.clear(); dispatched.clear(); } };
}
module.exports = { createLogisticsHandler, remoteLogistics };
