const input = $('mailNos');
let stopped = false;

function readList() {
  const tokens = splitCodes(input.value.trim().replace(/^mailno\s*(?:\r?\n|$)/i, ''));
  const codes = [...new Set(tokens.map(code => code.toUpperCase()))];
  const invalid = codes.find(code => !/^[A-Z0-9_-]{1,120}$/.test(code) || /^(MAILNO|STATIONCODE)$/.test(code));
  return { codes, duplicates: tokens.length - codes.length, invalid };
}
function updateControls() {
  const { codes, duplicates, invalid } = readList();
  const connected = warehouse.authenticated && branch.authenticated;
  $('count').textContent = codes.length + ' / ' + MAX_BATCH_CODES + ' · Қайталанды ' + duplicates;
  $('inputHint').textContent = invalid ? 'Кодты тексеріңіз · ' + invalid.slice(0, 50)
    : codes.length > MAX_BATCH_CODES ? 'Бір жолы 5 000 тауарға дейін.'
    : !connected ? 'Warehouse және Branch Manager жүйелеріне кіріңіз.'
    : 'Тек mailNo енгізіңіз. Бөлімшені панель табады.';
  $('start').disabled = busy || !connected || !!invalid || !codes.length || codes.length > MAX_BATCH_CODES;
}
function resetPage(logout) {
  if (logout) $('offlineForm').reset();
  $('batchResult').hidden = true;
  $('batchRows').replaceChildren();
  updateControls();
}
input.oninput = () => resetPage(false);
$('importCodes').onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = '';
  if (file.size > 1024 * 1024) return notice('Файл 1 МБ-тан аспауы керек.', true);
  setBusy(true);
  try {
    const text = await file.text();
    if (/\.csv$/i.test(file.name) && /[,;\t]/.test(text)) {
      return notice('CSV файлында тек mailNo бағанын қалдырыңыз.', true);
    }
    input.value = text;
    resetPage(false);
  } catch { notice('Файл оқылмады.', true); }
  finally { setBusy(false); }
};

$('stop').onclick = () => {
  stopped = true;
  $('stop').disabled = true;
  $('status').textContent = 'Басталған сұраулар аяқталуда…';
};
$('copy').onclick = async () => {
  const table = $('batchRows').closest('table');
  const text = Array.from(table.rows, row => Array.from(row.cells, cell =>
    cell.textContent.replace(/[\t\r\n]/g, ' ')).join('\t')).join('\n');
  try { await navigator.clipboard.writeText(text); notice('Нәтиже көшірілді.'); }
  catch { notice('Көшіру мүмкін болмады.', true); }
};

function makeRow(mailNo, index) {
  const row = $('batchRows').insertRow();
  for (const value of [index + 1, mailNo, '—', '—', 'Кезекте']) row.insertCell().textContent = value;
  return row.cells;
}
async function sendList(codes) {
  const rows = codes.map(makeRow);
  let next = 0, done = 0, skipped = 0, failed = 0;
  function progress() {
    $('progress').value = done + skipped + failed;
    $('summary').textContent = 'Жіберілді ' + done + ' · Бұрын жіберілген ' + skipped +
      ' · Қате ' + failed + ' · Қалды ' + (codes.length - done - skipped - failed);
  }
  $('batchResult').hidden = false;
  $('progress').max = codes.length;
  $('status').textContent = 'Бір уақытта 4 тауарға дейін өңделеді. Бетті жаппаңыз.';
  $('stop').hidden = false;
  $('stop').disabled = false;
  stopped = false;
  progress();
  async function worker() {
    while (!stopped && next < codes.length) {
      const index = next++;
      const [, , shelf, station, result] = rows[index];
      result.textContent = 'Өңделуде…';
      try {
        const { data } = await api('offline', { mailNo: codes[index], confirm: true });
        if (data.skipped) {
          skipped++;
          result.textContent = 'Бұрын жіберілген';
          result.className = 'duplicate';
        } else {
          done++;
          shelf.textContent = 'OK';
          station.textContent = data.stationCode;
          result.textContent = 'Жіберілді';
          result.className = 'accepted';
        }
      } catch (error) {
        failed++;
        const labels = { shelf: 'Shelf', warehouse: 'Warehouse', offline: 'Офлайн' };
        if (['warehouse', 'offline'].includes(error.stage)) shelf.textContent = 'OK';
        if (error.stationCode) station.textContent = error.stationCode;
        result.className = 'error';
        result.textContent = (error.stage === 'warehouse' ? '' : (labels[error.stage] || 'Сұрау') + ' · ') +
          (error.status ? error.message : 'Байланыс үзілді. Нәтижені тексеріңіз.');
        if (error.uncertain || !error.status || [401, 403, 429].includes(error.status) || error.status >= 500) stopped = true;
      }
      progress();
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, codes.length) }, worker));
  for (let i = next; i < rows.length; i++) rows[i][4].textContent = 'Жіберілмеді';
  $('status').textContent = stopped ? 'Өңдеу тоқтады. Қате жолдарын тексеріңіз.' : 'Өңдеу аяқталды.';
}
$('offlineForm').onsubmit = async event => {
  event.preventDefault();
  updateControls();
  if ($('start').disabled) return;
  const { codes } = readList();
  if (!confirm('PROD · ' + branch.jpid + ' · ' + warehouse.warehouseId + '\n' +
      codes.length + ' тауарға Shelf сұрауын жіберіп, Warehouse көрсеткен бөлімшеге офлайн жібересіз бе?')) return;
  resetPage(false);
  setBusy(true);
  try { await sendList(codes); }
  finally { $('stop').hidden = true; setBusy(false); }
};
refreshSession();
loadWarehouses();
