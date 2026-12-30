const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { createLogisticsHandler } = require('./logistics.cjs');
const API = 'https://janapay.kz/pay';

async function remote(route, body, accessToken) {
  const response = await fetch(API + route, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
    body: JSON.stringify(body)
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); }
  catch { data = { result_code: -1, result_msg: 'Сервер вернул ответ не в JSON', response: text.slice(0, 4000) }; }
  return { status: response.status, data };
}

function createPanelServer({ requestUpstream = remote, requestLogisticsUpstream, offlineJournal } = {}) {
  const sessions = new Map();
  const logistics = createLogisticsHandler({ requestUpstream: requestLogisticsUpstream, offlineJournal });
  const assets = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] };
  Object.assign(assets, { '/track-push': ['track.html', 'text/html; charset=utf-8'], '/track.js': ['track.js', 'text/javascript; charset=utf-8'] });
  assets['/offline'] = ['offline.html', 'text/html; charset=utf-8'];
  assets['/offline.js'] = ['offline.js', 'text/javascript; charset=utf-8'];
  assets['/logistics-ui.js'] = ['logistics-ui.js', 'text/javascript; charset=utf-8'];
  assets['/delivery'] = ['delivery.html', 'text/html; charset=utf-8'];
  assets['/delivery.js'] = ['delivery.js', 'text/javascript; charset=utf-8'];
  assets['/push.js'] = ['push.js', 'text/javascript; charset=utf-8'];
  assets['/batch.js'] = ['batch.js', 'text/javascript; charset=utf-8'];
  assets['/panel.css'] = ['panel.css', 'text/css; charset=utf-8'];
  const server = http.createServer(async (req, res) => {
    const address = server.address();
    const origin = `http://127.0.0.1:${address.port}`;
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'" };
    function json(status, value, extra = {}) { res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8', ...extra }); res.end(JSON.stringify(value)); }
    function fail(status, message) { json(status, { result_code: status, result_msg: message }); }
    try {
      if (req.headers.host !== `127.0.0.1:${address.port}`) return fail(403, 'Неверный локальный адрес');
      const url = new URL(req.url, origin);
      if (req.method === 'GET' && assets[url.pathname]) {
        const [file, type] = assets[url.pathname];
        res.writeHead(200, { ...headers, 'Content-Type': type });
        const content = fs.readFileSync(path.join(__dirname, file), 'utf8');
        return res.end(content.includes('<!-- logistics-login -->')
          ? content.replace('<!-- logistics-login -->', fs.readFileSync(path.join(__dirname, 'logistics-login.html'), 'utf8'))
          : content);
      }
      const sid = /(?:^|;\s*)freedom_session=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1];
      let session = sessions.get(sid);
      if (session && session.expires < Date.now()) { sessions.delete(sid); session = null; }
      if (req.method === 'GET' && url.pathname === '/api/session') return json(200, { authenticated: !!session, username: session?.username || '' });
      if (req.method === 'GET' && url.pathname === '/api/logistics/session') {
        await logistics.handle({ req, pathname: url.pathname, json }); return;
      }
      if (req.method !== 'POST') return fail(404, 'Страница не найдена');
      if (req.headers.origin !== origin) return fail(403, 'Откройте локальную панель в браузере');
      if (!(req.headers['content-type'] || '').startsWith('application/json')) return fail(415, 'Ожидается JSON');
      let raw = '';
      for await (const chunk of req) { raw += chunk; if (raw.length > (url.pathname === '/api/logistics/mini-station' ? 36000 : 16384)) return fail(413, 'Слишком большой запрос'); }
      let body;
      try { body = JSON.parse(raw || '{}'); } catch { return fail(400, 'Некорректный JSON'); }
      if (url.pathname.startsWith('/api/logistics/')) {
        await logistics.handle({ req, pathname: url.pathname, body, json }); return;
      }
      if (url.pathname === '/api/login') {
        if (!body.username?.trim() || !body.password) return fail(400, 'Введите логин и пароль');
        const result = await requestUpstream('/admin/auth/login', { username: body.username.trim(), password: body.password });
        if (result.data.result_code !== 0 || !result.data.data?.access_token) return json(result.status >= 400 ? result.status : 400, result.data);
        if (sid) sessions.delete(sid);
        const key = randomBytes(32).toString('hex');
        sessions.set(key, { access: result.data.data.access_token, refresh: result.data.data.refresh_token,
          username: result.data.data.username || body.username.trim(), expires: Date.now() + 12 * 3600000, checking: false });
        return json(200, { result_code: 0, username: result.data.data.username || body.username.trim() },
          { 'Set-Cookie': `freedom_session=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200` });
      }
      if (!session) return fail(401, 'Войдите в аккаунт');
      if (url.pathname === '/api/logout') {
        sessions.delete(sid);
        return json(200, { result_code: 0 }, { 'Set-Cookie': 'freedom_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
      }
      async function authenticated(route, payload) {
        let result = await requestUpstream(route, payload, session.access);
        if (result.status === 401 || Number(result.data.result_code) === 401) {
          if (!session.refresh) { sessions.delete(sid); return { status: 401, data: { result_code: 401, result_msg: 'Сессия истекла. Войдите снова.' } }; }
          if (!session.refreshing) session.refreshing = requestUpstream('/admin/auth/refresh_token', { refresh_token: session.refresh }, session.access)
            .finally(() => { session.refreshing = null; });
          const refreshed = await session.refreshing;
          if (refreshed.data.result_code !== 0 || !refreshed.data.data?.access_token) {
            sessions.delete(sid); return { status: 401, data: { result_code: 401, result_msg: 'Сессия истекла. Войдите снова.' } };
          }
          session.access = refreshed.data.data.access_token;
          if (refreshed.data.data.refresh_token) session.refresh = refreshed.data.data.refresh_token;
          result = await requestUpstream(route, payload, session.access);
        }
        return result;
      }
      if (url.pathname === '/api/payments') {
        const jpid = String(body.jpid || '').trim().toUpperCase();
        if (!/^[A-Z0-9_-]{1,80}$/.test(jpid)) return fail(400, 'Введите корректный JPID');
        const filter = { sourceType: 'freedom_kz', jpid };
        if (['UNPAID', 'PAID', 'EXPIRED', 'REJECTED', 'CANCEL'].includes(body.paymentStatus)) filter.paymentStatus = body.paymentStatus;
        const start = Math.max(0, Math.min(1000000, Number.parseInt(body.start, 10) || 0));
        const result = await authenticated('/admin/pay_record/list', { start, length: 50, sort: [{ key: 'createTime', isAsc: 0 }], filter });
        return json(result.status, result.data);
      }
      if (url.pathname === '/api/check') {
        const paymentCode = String(body.paymentCode || '').trim();
        if (!/^[A-Za-z0-9_-]{1,100}$/.test(paymentCode)) return fail(400, 'Введите один paymentCode');
        if (session.checking) return fail(409, 'Дождитесь завершения предыдущей проверки');
        session.checking = true;
        try {
          const result = await authenticated('/admin/pay_record/check_freedom_kz', { paymentCode });
          return json(result.status, result.data);
        } finally { session.checking = false; }
      }
      return fail(404, 'Метод не найден');
    } catch (error) {
      const timedOut = error.name === 'TimeoutError' || error.name === 'AbortError';
      const warehouseRequest = req.url?.startsWith('/api/logistics/');
      if (warehouseRequest) return fail(502, timedOut ? 'Warehouse не ответил за 30 секунд. Попробуйте поиск позже.' : 'Не удалось связаться с Warehouse API. Проверьте интернет или VPN.');
      return fail(502, timedOut ? 'Сервер не ответил за 30 секунд. Результат неизвестен; автоматического повтора нет.' : 'Не удалось связаться с janapay.kz. Проверьте интернет или VPN.');
    }
  });
  const cleanup = setInterval(() => { for (const [key, value] of sessions) if (value.expires < Date.now()) sessions.delete(key); }, 60000);
  cleanup.unref(); server.on('close', () => { clearInterval(cleanup); logistics.close(); });
  return server;
}
module.exports = { createPanelServer };
if (require.main === module) {
  const port = Number(process.env.PORT || 18765);
  const server = createPanelServer({ offlineJournal: path.join(__dirname, 'offline-state.jsonl') });
  server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? `Панель уже открыта: http://127.0.0.1:${port}` : error.message); process.exitCode = 1; });
  server.listen(port, '127.0.0.1', () => console.log(`Freedom KZ: http://127.0.0.1:${port}`));
}
