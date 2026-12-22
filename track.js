const $ = id => document.getElementById(id);
let warehouse = { authenticated: false }, busy = false, prepared = null, noticeTimer;
function notice(message, error = false) { $('notice').textContent = message; $('notice').className = error ? 'error' : ''; $('notice').hidden = false; clearTimeout(noticeTimer); noticeTimer = setTimeout(() => $('notice').hidden = true, 12000); }
function showSession(state) {
  warehouse = state.warehouse || { authenticated: false };
  $('warehouseConnection').textContent = warehouse.authenticated ? 'Warehouse · ' + warehouse.jpid : 'Warehouse · кірмеген';
  $('warehouseConnection').className = 'connection' + (warehouse.authenticated ? ' connected' : '');
  $('warehouseLogout').hidden = !warehouse.authenticated;
  $('warehouseLoginForm').hidden = warehouse.authenticated;
  $('warehouseLookupButton').disabled = busy || !warehouse.authenticated;
}
function setBusy(value) {
  busy = value;
  document.querySelectorAll('form input, form select, form button, #warehouseLogout').forEach(node => node.disabled = value);
  $('warehouseLookupButton').disabled = value || !warehouse.authenticated;
}
async function refreshSession() { try { const response = await fetch('/api/logistics/session'); const result = await response.json(); showSession(result.data || {}); } catch { notice('Локальный сервер недоступен', true); } }
async function api(route, body) {
  const response = await fetch('/api/logistics/' + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok || result.status !== 0) { if (response.status === 401) await refreshSession(); throw new Error(result.message || 'Сұрау қатесі'); }
  return result.data;
}
$('warehouseLoginForm').addEventListener('submit', async event => {
  event.preventDefault(); if (busy) return; setBusy(true); $('warehouseLoginButton').textContent = 'Кіруде…';
  try { const data = await api('login', { service: 'warehouse', jpId: $('warehouseJpid').value.trim(), password: $('warehousePassword').value }); $('warehousePassword').value = ''; showSession(data); notice('Warehouse сессиясы ашылды.'); }
  catch (error) { notice(error.message, true); }
  finally { setBusy(false); $('warehouseLoginButton').textContent = 'Кіру'; }
});
$('warehouseLogout').addEventListener('click', async () => { if (busy) return; try { await api('logout', {}); prepared = null; showSession({}); $('warehouseResult').hidden = true; $('warehouseEmpty').hidden = false; $('warehouseJson').textContent = ''; } catch (error) { notice(error.message, true); } });
$('warehouseLookupForm').addEventListener('submit', async event => {
  event.preventDefault(); if (busy) return;
  prepared = null; $('warehouseResult').hidden = true; $('warehouseEmpty').hidden = false; $('warehouseEmpty').textContent = 'Warehouse-тан деректер алынуда…';
  setBusy(true); $('warehouseLookupButton').textContent = 'Іздеуде…';
  try {
    prepared = await api('lookup', { identifier: $('warehouseIdentifier').value.trim(), inputType: $('warehouseInputType').value });
    $('resultOid').textContent = prepared.oid; $('resultMailNo').textContent = prepared.mailNo || '—'; $('resultWarehouseStatus').textContent = prepared.warehouseStatus || '—';
    $('resultTimestamp').textContent = String(prepared.createTime);
    $('resultLocalTime').textContent = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Almaty', dateStyle: 'full', timeStyle: 'medium' }).format(new Date(prepared.createTime));
    $('resultUtcTime').textContent = new Date(prepared.createTime).toISOString();
    $('warehouseJson').textContent = JSON.stringify({ oid: prepared.oid, mailNo: prepared.mailNo, createTime: prepared.createTime, customTime: prepared.createTime, source: 'Warehouse createTime', statusID: 'ARRIVAL_SORT_CENTRE' }, null, 2);
    $('warehouseResult').hidden = false; $('warehouseEmpty').hidden = true; notice('createTime Warehouse-тан алынды. Уақытты тексеріп көріңіз.');
  } catch (error) { $('warehouseEmpty').textContent = error.message; notice(error.message, true); }
  finally { setBusy(false); $('warehouseLookupButton').textContent = 'createTime алу'; }
});
$('copyWarehouseTime').addEventListener('click', async () => { if (!prepared) return; try { await navigator.clipboard.writeText(String(prepared.createTime)); notice('Timestamp көшірілді'); } catch { notice('Timestamp-ты қолмен көшіріңіз.', true); } });
refreshSession();
