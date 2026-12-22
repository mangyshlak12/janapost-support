const { randomBytes } = require('node:crypto');
const GATEWAY = 'https://admin-api.janapost.kz';
const SCOPES = {
  warehouse: { system: 'warehouse', subSystem: 'warehouse_worker', subSystemId: 'any' }
};
const PREFIX = { warehouse: '/warehouse' };

async function remoteLogistics(service, route, body, accessToken) {
  const response = await fetch(GATEWAY + PREFIX[service] + route, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', lang: 'kk',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) }, body: JSON.stringify(body)
  });
  let data;
  try { data = await response.json(); }
  catch { data = { status: -1, message: 'Сервер вернул ответ не в JSON' }; }
  return { status: response.status, data };
}

function createLogisticsHandler({ requestUpstream = remoteLogistics } = {}) {
  const sessions = new Map();
  const ttl = 12 * 3600000;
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
      for (const name of Object.keys(SCOPES)) result[name] = { authenticated: !!session?.auth[name], jpid: session?.auth[name]?.jpid || '' };
      return result;
    }
    if (req.method === 'GET' && pathname === '/api/logistics/session') { json(200, { status: 0, data: state() }); return true; }
    if (req.method !== 'POST') return fail(405, 'Используйте POST');
    if (pathname === '/api/logistics/login') {
      const service = body.service;
      if (!Object.hasOwn(SCOPES, service)) return fail(400, 'Выберите Warehouse или China Logistics');
      const jpId = String(body.jpId || '').trim().toUpperCase();
      if (!/^[A-Z0-9_-]{1,80}$/.test(jpId) || typeof body.password !== 'string' || !body.password) return fail(400, 'Введите JPID и пароль');
      const result = await requestUpstream(service, '/public/auth/login', { jpId, password: body.password, ...SCOPES[service] });
      if (result.data.status !== 0 || !result.data.data?.accessToken) return fail(result.status >= 400 ? result.status : 400, result.data.message || 'Вход не выполнен', { service });
      if (!session) {
        key = randomBytes(32).toString('hex');
        session = { auth: {}, previews: new Map(), expires: Date.now() + ttl };
        sessions.set(key, session);
      }
      const data = result.data.data;
      session.auth[service] = {
        access: data.accessToken, refresh: data.refreshToken, jpid: data.jpID || data.jpId || jpId,
        scope: { system: data.system || SCOPES[service].system, subSystem: data.subSystem || SCOPES[service].subSystem, subSystemId: data.subSystemId || SCOPES[service].subSystemId }
      };
      session.expires = Date.now() + ttl;
      json(200, { status: 0, data: state() }, { 'Set-Cookie': `logistics_session=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200` });
      return true;
    }
    if (!session) return fail(401, 'Сначала войдите в Warehouse', { service: 'warehouse' });
    if (pathname === '/api/logistics/logout') {
      sessions.delete(key);
      json(200, { status: 0 }, { 'Set-Cookie': 'logistics_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
      return true;
    }
    async function authenticated(service, route, payload) {
      const auth = session.auth[service];
      if (!auth) return { status: 401, data: { status: -1, message: `Сначала войдите в ${service}`, service } };
      let result = await requestUpstream(service, route, payload, auth.access);
      if (result.status === 401 || Number(result.data.status) === 401 || Number(result.data.status) === -401) {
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
      if (!oid || !Number.isSafeInteger(createTime) || createTime < 1000000000000 || createTime > Date.now()) return fail(422, 'Warehouse не вернул корректные oid/createTime. Отправка заблокирована.');
      if (isOid && String(oid) !== identifier) return fail(422, 'Warehouse вернул другой OID. Проверьте товар.');
      if (!isOid && String(order.mailNo || '').toUpperCase() !== identifier.toUpperCase()) return fail(422, 'Warehouse вернул другой track-code. Проверьте товар.');
      if (session.previews.size >= 1000) session.previews.delete(session.previews.keys().next().value);
      const previewId = randomBytes(18).toString('hex');
      const prepared = { previewId, identifier, oid: String(oid), mailNo: order.mailNo || '', createTime,
        warehouseStatus: order.status || '', stationCode: order.targetInfo?.stationCode || '', preparedAt: Date.now() };
      session.previews.set(previewId, prepared);
      json(200, { status: 0, data: prepared }); return true;
    }
    return fail(404, 'Метод не найден');
  }
  return { handle, close: () => { clearInterval(expire); sessions.clear(); } };
}
module.exports = { createLogisticsHandler, remoteLogistics };
