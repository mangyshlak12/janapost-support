const $ = id => document.getElementById(id);
watchBatchSize($('warehouseIdentifier'), $('codeCount'));
let warehouse = { authenticated: false }, busy = false, prepared = null, noticeTimer;
let warehouses = [], batch = [], china = {};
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
  const branch = state.branch || { authenticated: false };
  stationOperator = branch.authenticated ? branch.jpid : "";
  updateStation();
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
  $('warehouseLookupButton').disabled = busy || !warehouse.authenticated;
  updateSelection();
  if (!prepared && !batch.length) $('warehouseEmpty').textContent = warehouse.authenticated
    ? 'Тауар кодтарын енгізіңіз.' : 'Warehouse-қа кіріп, тауар кодтарын енгізіңіз.';
}
function setBusy(value) {
  busy = value;
  document.querySelectorAll('form input, form textarea, form select, form button, #warehouseLogout').forEach(node => node.disabled = value);
  $('warehouseLookupButton').disabled = value || !warehouse.authenticated;
  updateSelection();
  updateStation();
}
async function refreshSession() { try { const response = await fetch('/api/logistics/session'); const result = await response.json(); showSession(result.data || {}); } catch { showSession({}); notice('Локалды серверге қосылу мүмкін болмады.', true); } }
async function api(route, body) {
  const response = await fetch('/api/logistics/' + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok || result.status !== 0) { if (response.status === 401) await refreshSession(); throw Object.assign(new Error(result.message || result.result_msg || 'Сұрау қатесі'), { status: response.status, uncertain: result.uncertain }); }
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
    resetBatch();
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
    resetBatch();
    $('warehouseLoginForm').reset();
    $('warehouseLookupForm').reset();
    $('warehouseResult').hidden = true;
    $('warehouseEmpty').hidden = false;
    $('warehouseJson').textContent = '';
    showSession({});
    notice('Логистика сессиясы жабылды.');
  } catch (error) { notice(error.message, true); }
  finally { setBusy(false); }
});
const localTime = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Etc/GMT-5', dateStyle: 'medium', timeStyle: 'medium' });
function resetBatch() {
  batch = [];
  prepared = null;
  $('batchRows').replaceChildren();
  $('batchSummary').textContent = '';
  $('pushSummary').textContent = '';
  $('confirmRows').replaceChildren();
  $('confirmText').textContent = '';
  updateSelection();
  $('batchResult').hidden = true;
  $('copyBatch').disabled = true;
  $('warehouseResult').hidden = true;
  $('warehouseEmpty').hidden = false;
  $('warehouseEmpty').textContent = warehouse.authenticated ? 'Тауар кодтарын енгізіңіз.' : 'Алдымен Warehouse-қа кіріңіз.';
}
function displayRow(row, count, total) {
  const item = row.item;
  const tr = $('batchRows').insertRow();
  addChoice(row, tr.insertCell());
  const values = [row.code, item?.oid, item?.mailNo, item?.warehouseStatus,
    item && localTime.format(item.createTime), row.message || 'Тексерілді'];
  for (const value of values) tr.insertCell().textContent = value || '—';
  tr.lastElementChild.className = row.state;
  row.cell = tr.lastElementChild;
  $('batchSummary').textContent = count + ' / ' + total;
}
function showDetails(item) {
  prepared = item;
  $('resultOid').textContent = item.oid;
  $('resultMailNo').textContent = item.mailNo || '—';
  $('resultWarehouseStatus').textContent = item.warehouseStatus || '—';
  $('resultTimestamp').textContent = String(item.createTime);
  $('resultLocalTime').textContent = localTime.format(item.createTime);
  $('resultUtcTime').textContent = new Date(item.createTime).toISOString();
  $('warehouseJson').textContent = JSON.stringify({ oid: item.oid, mailNo: item.mailNo, createTime: item.createTime,
    customTime: item.createTime, customJPID: item.customJPID, source: 'Warehouse createTime', statusIDList: ['ARRIVAL_SORT_CENTRE'] }, null, 2);
  $('warehouseResult').hidden = false;
}
$('warehouseIdentifier').addEventListener('input', resetBatch);
$('warehouseInputType').addEventListener('change', resetBatch);
$('warehouseLookupForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !warehouse.authenticated) return;
  resetBatch();
  setBusy(true);
  $('warehouseEmpty').hidden = true;
  $('batchResult').hidden = false;
  $('warehouseLookupButton').textContent = 'Тексерілуде…';
  try {
    batch = await checkBatch($('warehouseIdentifier').value, $('warehouseInputType').value,
      async (identifier, inputType) => (await api('lookup', { identifier, inputType })).data, displayRow);
    const ready = batch.filter(row => row.item).length;
    const duplicates = batch.filter(row => row.state === 'duplicate').length;
    $('batchSummary').textContent = 'Тексерілді ' + ready + ' · Қайталанды ' + duplicates + ' · Өтпеді ' + (batch.length - ready - duplicates);
    $('copyBatch').disabled = !ready;
    $('pushSummary').textContent = !china.authenticated ? 'Жіберу үшін China Logistics жүйесіне кіріңіз.'
      : batch.some(row => row.state === 'ready') ? 'Қажетті тауарларды таңдаңыз.' : 'Жіберуге болатын тауар жоқ.';
    if (batch.length === 1 && ready) showDetails(batch[0].item);
  } catch (error) {
    resetBatch();
    notice(error.message, true);
  } finally {
    setBusy(false);
    $('warehouseLookupButton').textContent = 'Тексеру';
  }
});
$('copyBatch').addEventListener('click', async () => {
  const rows = batch.filter(row => row.item).map(({ item }) => [item.oid, item.mailNo, item.createTime].join('\t'));
  try {
    await navigator.clipboard.writeText(['OID\tTrack code\tcreateTime', ...rows].join('\n'));
    notice('Тізім көшірілді.');
  } catch { notice('Тізімді көшіру мүмкін болмады.', true); }
});
$('copyWarehouseTime').addEventListener('click', async () => { if (!prepared) return; try { await navigator.clipboard.writeText(String(prepared.createTime)); notice('Timestamp көшірілді'); } catch { notice('Timestamp-ты қолмен көшіріңіз.', true); } });

const { updateSelection, addChoice } = createPushControls({
  getBatch: () => batch, canSend: () => !busy && warehouse.authenticated && china.authenticated,
  setBusy, label: 'Сұрыптау орталығына жетті', statusID: 'ARRIVAL_SORT_CENTRE',
  source: () => 'Warehouse createTime · Қойма ' + warehouse.warehouseId,
  time: item => localTime.format(item.createTime),
  send: async body => (await api('push', body)).data
});
refreshSession();
loadWarehouses();

let stationOperator = '';
function stationInput() {
  const miniBatchIds = [...new Set($('stationIds').value.toUpperCase().split(/[\s,;]+/).filter(Boolean))];
  const stationCode = $('stationTarget').value.trim().toUpperCase();
  return { miniBatchIds, stationCode };
}
function updateStation() {
  const { miniBatchIds, stationCode } = stationInput();
  const valid = miniBatchIds.length > 0 && miniBatchIds.length <= 500 &&
    miniBatchIds.every(id => /^[A-Z0-9_-]{1,64}$/.test(id)) && /^JP[A-Z0-9]{2,24}$/.test(stationCode);
  $('stationCount').textContent = miniBatchIds.length + ' / 500 бірегей ID' +
    (!stationOperator ? ' · Branch Manager-ге кіріңіз' : !valid ? ' · ID мен филиал кодын тексеріңіз' : '');
  $('stationSend').disabled = busy || !stationOperator || !valid;
}
$('stationForm').addEventListener('input', updateStation);
$('stationPreset').onclick = () => {
  if ($('stationIds').value.trim() && !confirm('Енгізілген тізімді 12 ID-мен ауыстырасыз ба?')) return;
  $('stationIds').value = 'PKZQ4XGQN PKZKKH9KP PKZV92BGJ PKZGUMP5T PKZGLL3UP PKZL345VP MKKN3935951 PKZFWE9CV PKZDTKLTD PKZS2NC6S PKZY6MDBB MKKN6018480'.split(' ').join('\n');
  updateStation();
  $('stationTarget').focus();
};
$('stationForm').onsubmit = async event => {
  event.preventDefault();
  updateStation();
  if ($('stationSend').disabled) return;
  const payload = stationInput();
  const key = JSON.stringify([stationOperator, payload.stationCode, [...payload.miniBatchIds].sort()]);
  const previous = JSON.parse(sessionStorage.getItem('miniStationRequest') || 'null');
  const requestId = previous?.key === key ? previous.requestId : crypto.randomUUID();
  const summary = payload.miniBatchIds.length + ' минибатч → ' + payload.stationCode;
  if (!confirm('PROD · ' + stationOperator + '\n' + summary + '\nТауарларымен бірге ауыстыруды растайсыз ба?')) return;
  sessionStorage.setItem('miniStationRequest', JSON.stringify({ key, requestId }));
  const output = $('stationResult');
  output.className = 'hint';
  output.textContent = summary + ' · Жіберілуде… requestId: ' + requestId;
  setBusy(true);
  try {
    const { data } = await api('mini-station', { ...payload, requestId });
    output.className = 'ready';
    output.textContent = summary + ' · Тапсырма қабылданды. Ауыстыру әлі расталған жоқ. taskId: ' + data.taskId + ' · requestId: ' + requestId;
  } catch (error) {
    output.className = 'error';
    output.textContent = summary + ' · ' + error.message + ' · requestId: ' + requestId +
      (error.uncertain || !error.status ? ' · Қайта жібермес бұрын тапсырманы тексеріңіз.' : '');
  } finally { setBusy(false); }
};
