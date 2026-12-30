watchBatchSize($('warehouseIdentifier'), $('codeCount'));
let prepared = null, batch = [];
function updateControls() {
  stationOperator = branch.authenticated ? branch.jpid : '';
  updateStation();
  $('warehouseLookupButton').disabled = busy || !warehouse.authenticated;
  updateSelection();
  if (!prepared && !batch.length) $('warehouseEmpty').textContent = warehouse.authenticated
    ? 'Тауар кодтарын енгізіңіз.' : 'Warehouse-қа кіріп, тауар кодтарын енгізіңіз.';
}
function resetPage(logout) {
  resetBatch();
  if (logout) {
    $('warehouseLookupForm').reset();
    $('warehouseResult').hidden = true;
    $('warehouseEmpty').hidden = false;
    $('warehouseJson').textContent = '';
  }
}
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
