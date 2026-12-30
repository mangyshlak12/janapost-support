const $ = id => document.getElementById(id);
let warehouse = { authenticated: false }, busy = false, noticeTimer;
let warehouses = [], china = {}, branch = {};
async function loadWarehouses() {
  try {
    const result = await api('warehouses', {});
    warehouses = result.data;
    for (const { id, name } of warehouses) {
      const option = document.createElement('option');
      option.value = id;
      option.label = name;
      $('warehouses').append(option);
    }
  } catch { warehouses = []; }
  $('warehouseListHint').hidden = warehouse.authenticated || warehouses.length > 0;
}
function selectedWarehouse() {
  const value = $('warehouseId').value.trim().toUpperCase();
  const byCode = warehouses.find(item => item.id.toUpperCase() === value);
  if (byCode) return byCode.id;
  const matches = warehouses.filter(item => item.name.toUpperCase() === value);
  if (matches.length === 1) return matches[0].id;
  if (!warehouses.length && /^[A-Z0-9_-]+$/.test(value) && value !== 'ANY') return value;
  return '';
}
function notice(message, error = false) { $('notice').textContent = message; $('notice').className = error ? 'error' : ''; $('notice').hidden = false; clearTimeout(noticeTimer); noticeTimer = setTimeout(() => $('notice').hidden = true, 12000); }
function showSession(state) {
  warehouse = state.warehouse || { authenticated: false };
  china = state.china || { authenticated: false };
  branch = state.branch || { authenticated: false };
  const accounts = [
    ['warehouseConnection', 'Warehouse', warehouse],
    ['chinaConnection', 'China Logistics', china],
    ['branchConnection', 'Branch Manager', branch]
  ];
  const missing = accounts.filter(([, , account]) => !account.authenticated).map(([, label]) => label);
  const connected = missing.length < accounts.length;
  const complete = !missing.length;
  const retryHint = 'Қосылмаған сервистер · ' + missing.join(', ') + '. Қайта кіру үшін парольді енгізіңіз.';
  for (const [id, label, account] of accounts) {
    $(id).textContent = label + ' · ' + (account.authenticated ? account.jpid : 'кірмеген');
    $(id).classList.toggle('connected', account.authenticated);
  }
  $('warehouseLogout').hidden = !connected;
  if (warehouse.authenticated) {
    $('warehouseConnection').textContent += ' · ' + warehouse.warehouseId;
    $('warehouseId').value = warehouse.warehouseId;
  }
  $('warehouseField').hidden = warehouse.authenticated;
  $('warehouseId').required = !warehouse.authenticated;
  if (warehouse.authenticated) $('warehouseListHint').hidden = true;
  $('warehouseLoginForm').hidden = complete;
  $('warehouseJpid').readOnly = connected;
  if (connected) $('warehouseJpid').value = warehouse.jpid || china.jpid || branch.jpid;
  $('loginHint').textContent = complete
    ? 'Үш сервиске де кірдіңіз. «Шығу» барлық логистика сессияларын жабады. JanaPay бөлек жұмыс істейді.'
    : connected
      ? retryHint + ' Басқа аккаунтқа ауысу үшін алдымен шығыңыз.'
      : 'Қойманы тізімнен таңдаңыз немесе кодын жазыңыз. Үш сервиске де бір JPID мен пароль қолданылады. Пароль сақталмайды.';
  $('warehouseLoginButton').textContent = connected && !complete ? 'Қайта кіру' : 'Кіру';
  $('warehouseLoginButton').disabled = busy;
  updateControls();
}
function setBusy(value) {
  busy = value;
  document.querySelectorAll('form input, form textarea, form select, form button, #warehouseLogout').forEach(node => node.disabled = value);
  updateControls();
}
async function refreshSession() { try { const response = await fetch('/api/logistics/session'); const result = await response.json(); showSession(result.data || {}); } catch { showSession({}); notice('Локалды серверге қосылу мүмкін болмады.', true); } }
async function api(route, body) {
  const response = await fetch('/api/logistics/' + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok || result.status !== 0) { if (response.status === 401) await refreshSession(); throw Object.assign(new Error(result.message || result.result_msg || 'Сұрау қатесі'), { status: response.status, uncertain: result.uncertain, stage: result.stage, stationCode: result.stationCode }); }
  return result;
}
$('warehouseLoginForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  const warehouseId = warehouse.authenticated ? undefined : selectedWarehouse();
  if (!warehouse.authenticated && !warehouseId) {
    notice('Қойманы тізімнен таңдаңыз немесе дұрыс кодын енгізіңіз.', true);
    $('warehouseId').focus();
    return;
  }
  setBusy(true);
  const button = $('warehouseLoginButton');
  const previous = button.textContent;
  button.textContent = 'Кіруде…';
  try {
    const request = api('login', { includeBranch: true, jpId: $('warehouseJpid').value.trim(), warehouseId, password: $('warehousePassword').value });
    $('warehousePassword').value = '';
    const { data, message } = await request;
    resetPage(false);
    showSession(data);
    if (message) notice(message, true);
    else notice('Логистика сервистеріне кірдіңіз.');
  } catch (error) {
    if (button.textContent === 'Кіруде…') button.textContent = previous;
    notice(error.message, true);
  } finally { setBusy(false); }
});
$('warehouseLogout').addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  try {
    await api('logout', {});
    resetPage(true);
    $('warehouseLoginForm').reset();
    showSession({});
    notice('Логистика сессиясы жабылды.');
  } catch (error) { notice(error.message, true); }
  finally { setBusy(false); }
});
