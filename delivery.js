const $ = id => document.getElementById(id);
watchBatchSize($('codes'), $('codeCount'));
const localTime = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Etc/GMT-5', dateStyle: 'medium', timeStyle: 'medium'
});
let loggedIn = false, chinaReady = false, busy = false, results = [], batch = [];
const { updateSelection, addChoice } = createPushControls({
  getBatch: () => batch, canSend: () => !busy && loggedIn && chinaReady,
  setBusy, label: 'Тапсырып алды', statusID: 'DELIVERED',
  source: () => 'Branch Manager · opDelivery.timeStamp',
  time: item => localTime.format(item.timeStamp),
  send: body => api('delivery-push', body)
});
function resetResults() {
  results = [];
  batch = [];
  updateSelection();
  $('pushSummary').textContent = '';
  $('confirmText').textContent = '';
  $('confirmRows').replaceChildren();
  $('message').textContent = '';
  $('batchRows').replaceChildren();
  $('batchResult').hidden = true;
  $('utc').textContent = '';
  $('copy').disabled = true;
}
function setBusy(value) {
  busy = value;
  for (const field of document.querySelectorAll('form input, form button, #codes, #logout')) field.disabled = busy;
  $('check').disabled = busy || !loggedIn;
  updateSelection();
}
function session(state) {
  const user = state.branch || {};
  const account = user.jpid || state.china?.jpid || state.warehouse?.jpid || '';
  loggedIn = !!user.authenticated;
  chinaReady = !!state.china?.authenticated;
  for (const [id, label, info] of [['branchConnection', 'Branch Manager', user], ['chinaConnection', 'China Logistics', state.china]]) {
    $(id).textContent = label + ' · ' + (info?.authenticated ? info.jpid : 'кірмеген');
    $(id).classList.toggle('connected', !!info?.authenticated);
  }
  $('account').textContent = 'Логистика';
  $('login').hidden = loggedIn && chinaReady;
  $('logout').hidden = !account;
  $('jpid').value = account;
  $('jpid').readOnly = !!account;
  $('loginHint').textContent = loggedIn && chinaReady
    ? 'Екі сервис те қосылды. «Логистикадан шығу» барлық логистика сессияларын жабады.'
    : loggedIn ? 'Уақытты тексеруге болады. Трек жіберу үшін China Logistics жүйесіне кіріңіз.'
    : chinaReady ? 'Уақытты тексеру үшін Branch Manager жүйесіне кіріңіз.'
    : 'Branch Manager мен China Logistics үшін ортақ JPID мен парольді енгізіңіз. Қойма қажет емес.';
  setBusy(busy);
}
async function api(route, body) {
  const response = await fetch('/api/logistics/' + route, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok || result.status !== 0) {
    if (response.status === 401 && route !== 'session') session(await api('session'));
    throw Object.assign(new Error(result.message || 'Сұрау орындалмады.'), { status: response.status, uncertain: result.uncertain });
  }
  return result.data;
}
$('login').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  resetResults();
  setBusy(true);
  try {
    const request = api('login', { service: 'delivery', jpId: $('jpid').value.trim(), password: $('password').value });
    $('password').value = '';
    session(await request);
  } catch (error) { $('message').textContent = error.message; }
  finally { setBusy(false); }
});
$('logout').addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  try {
    await api('logout', {});
    $('lookup').reset();
    resetResults();
    session({});
  } catch (error) { $('message').textContent = error.message; }
  finally { setBusy(false); }
});
$('codes').addEventListener('input', resetResults);
function showRow(entry, current, total) {
  const { code, item } = entry;
  const row = $('batchRows').insertRow();
  if (item && !item.previewId && !item.previousPush) {
    entry.state = 'skipped';
    entry.message = item.branchStatus !== 'DELIVERED' ? 'Күйі DELIVERED емес' : 'China Logistics-ке кіріңіз';
  }
  addChoice(entry, row.insertCell());
  row.insertCell().textContent = code;
  if (item) {
    for (const value of [item.oid, item.mailNo, item.branchStatus, item.stationCode, localTime.format(item.timeStamp), item.timeStamp]) {
      row.insertCell().textContent = value || '—';
    }
  }
  entry.cell = row.insertCell();
  if (!item) entry.cell.colSpan = 7;
  entry.cell.className = entry.state;
  entry.cell.textContent = entry.message || 'Тексерілді';
  $('message').textContent = 'Тексерілуде ' + current + ' / ' + total;
}
$('lookup').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !loggedIn) return;
  resetResults();
  setBusy(true);
  $('batchResult').hidden = false;
  $('message').textContent = 'Branch Manager деректері жүктелуде…';
  try {
    const rows = await checkBatch($('codes').value, 'track', identifier => api('delivery', { identifier, preparePush: true }), showRow);
    batch = rows;
    $('pushSummary').textContent = 'Жіберуге дайын · ' + rows.filter(row => row.checkbox).length;
    results = rows.filter(row => row.item).map(row => row.item);
    $('message').textContent = 'Уақыты табылды ' + results.length + ' / ' + rows.length;
    if (results.some(item => item.branchStatus !== 'DELIVERED')) $('message').textContent += ' · Кейбір тауарлардың күйі DELIVERED емес.';
    if (rows.length === 1 && results.length) $('utc').textContent = 'UTC · ' + new Date(results[0].timeStamp).toISOString();
    $('copy').disabled = !results.length;
  } catch (error) { resetResults(); $('message').textContent = error.message; }
  finally { setBusy(false); }
});
$('copy').addEventListener('click', async () => {
  const text = results.length === 1 ? String(results[0].timeStamp) :
    results.map(item => [item.oid, item.mailNo, item.timeStamp].join('\t')).join('\n');
  try { await navigator.clipboard.writeText(text); $('message').textContent = 'Көшірілді.'; }
  catch { $('message').textContent = 'Кестеден қолмен көшіріңіз.'; }
});
api('session').then(session).catch(() => { session({}); $('message').textContent = 'Локалды серверге қосылу мүмкін болмады.'; });
