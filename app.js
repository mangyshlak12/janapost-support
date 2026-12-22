const $ = id => document.getElementById(id);
let username = '', busy = false, offset = 0, total = 0, search = null, noticeTimer;
function notice(message, error = false) { $('notice').textContent = message; $('notice').className = error ? 'error' : ''; $('notice').hidden = false; clearTimeout(noticeTimer); noticeTimer = setTimeout(() => $('notice').hidden = true, 9000); }
function showSession(name) { username = name || ''; $('username').textContent = username; $('loginView').hidden = !!name; $('workspace').hidden = !name; $('logout').hidden = !name; }
function setBusy(value) { busy = value; document.querySelectorAll('form button, #rows button, #logout').forEach(button => button.disabled = value); $('previous').disabled = value || !search || offset === 0; $('next').disabled = value || !search || offset + 50 >= total; }
async function api(route, body) {
  const response = await fetch(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  if (response.status === 401) showSession('');
  if (!response.ok || (data.result_code !== undefined && data.result_code !== 0)) {
    const error = new Error(data.result_msg || data.message || `HTTP ${response.status}`); error.data = data; throw error;
  }
  return data;
}
$('loginForm').addEventListener('submit', async event => {
  event.preventDefault(); if (busy) return; setBusy(true); $('loginButton').textContent = 'Входим…';
  try { const data = await api('/api/login', { username: $('loginName').value.trim(), password: $('password').value }); $('password').value = ''; showSession(data.username); notice('Вы вошли. Токен обновляется автоматически.'); }
  catch (error) { notice(error.message, true); }
  finally { setBusy(false); $('loginButton').textContent = 'Войти'; }
});
$('logout').addEventListener('click', async () => { if (busy) return; try { await api('/api/logout', {}); showSession(''); $('rows').replaceChildren(); $('response').textContent = 'Здесь появится ответ проверки платежа.'; } catch (error) { notice(error.message, true); } });
function cell(row, text, className = '') { const node = document.createElement('td'); node.textContent = text ?? '—'; node.className = className; row.append(node); return node; }
function date(value) { if (value && typeof value === 'object') value = value.$date; const d = new Date(value); return value && !Number.isNaN(d.valueOf()) ? new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Almaty', dateStyle: 'short', timeStyle: 'short' }).format(d) : '—'; }
function amount(value) { return value === null || value === undefined ? '—' : new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value); }
function render(rows) {
  $('rows').replaceChildren(); $('empty').hidden = rows.length > 0;
  $('empty').textContent = 'Платежи Freedom KZ для этого JPID не найдены.';
  for (const payment of rows) {
    const row = document.createElement('tr'); cell(row, date(payment.createTime)); cell(row, payment.jpid); cell(row, payment.paymentCode, 'code'); cell(row, amount(payment.amountKZT)); cell(row, amount(payment.amountUSD));
    const status = cell(row, ''); const badge = document.createElement('span'); badge.className = 'badge ' + (['UNPAID','PAID','EXPIRED','REJECTED','CANCEL'].includes(payment.paymentStatus) ? payment.paymentStatus : ''); badge.textContent = payment.paymentStatus || '—'; status.append(badge);
    const action = cell(row, ''); const button = document.createElement('button'); button.textContent = 'Проверить'; button.disabled = !payment.paymentCode || busy; button.addEventListener('click', () => { $('paymentCode').value = payment.paymentCode; check(payment.paymentCode); }); action.append(button); $('rows').append(row);
  }
  $('count').textContent = `${search.jpid} · ${total}`; $('pageInfo').textContent = total ? `${offset + 1}–${offset + rows.length} из ${total}` : '0 платежей';
}
async function loadPayments() {
  const result = await api('/api/payments', { ...search, start: offset });
  if (!Array.isArray(result.data?.rows)) throw new Error('Неожиданный формат списка платежей');
  total = Number(result.data.recordcount || 0); render(result.data.rows);
}
$('searchForm').addEventListener('submit', async event => { event.preventDefault(); if (busy) return; search = { jpid: $('jpid').value.trim().toUpperCase(), paymentStatus: $('paymentStatus').value }; $('jpid').value = search.jpid; offset = 0; setBusy(true); $('searchButton').textContent = 'Поиск…'; try { await loadPayments(); } catch (error) { notice(error.message, true); } finally { setBusy(false); $('searchButton').textContent = 'Найти платежи'; } });
async function check(code) {
  if (busy) return; code = String(code).trim(); if (!code) return;
  setBusy(true); $('checkButton').textContent = 'Проверяем…'; $('responseCode').textContent = code; $('response').textContent = 'Ожидаем ответ Jana Pay…';
  try { const data = await api('/api/check', { paymentCode: code }); $('response').textContent = JSON.stringify(data, null, 2); notice(`paymentCode ${code}: API_OK`); if (search) { try { await loadPayments(); } catch (error) { notice('Проверка выполнена, но список не обновился: ' + error.message, true); } } }
  catch (error) { $('response').textContent = JSON.stringify(error.data || { message: error.message }, null, 2); notice(error.message, true); }
  finally { setBusy(false); $('checkButton').textContent = 'Проверить'; }
}
$('checkForm').addEventListener('submit', event => { event.preventDefault(); check($('paymentCode').value); });
for (const [id, step] of [['previous', -50], ['next', 50]]) $(id).addEventListener('click', async () => { if (busy || !search) return; const before = offset; offset = Math.max(0, offset + step); setBusy(true); try { await loadPayments(); } catch (error) { offset = before; notice(error.message, true); } finally { setBusy(false); } });
$('copyResponse').addEventListener('click', async () => { try { await navigator.clipboard.writeText($('response').textContent); notice('JSON скопирован'); } catch { notice('Не удалось скопировать. Выделите JSON вручную.', true); } });
fetch('/api/session').then(response => response.json()).then(data => showSession(data.authenticated ? data.username : '')).catch(() => notice('Локальный сервер недоступен', true));
