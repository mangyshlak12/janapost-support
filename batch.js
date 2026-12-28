const MAX_BATCH_CODES = 5000;
function splitCodes(text) {
  return text.split(/[\s,;]+/).filter(Boolean);
}
function watchBatchSize(input, hint) {
  const update = () => {
    const count = splitCodes(input.value).length;
    hint.textContent = 'Код саны · ' + count + ' / ' + MAX_BATCH_CODES;
    hint.classList.toggle('error', count > MAX_BATCH_CODES);
    input.setCustomValidity(count > MAX_BATCH_CODES ? count + ' код енгізілді. Шегі — ' + MAX_BATCH_CODES + '.' : '');
  };
  input.addEventListener('input', update);
  input.form.addEventListener('reset', () => queueMicrotask(update));
  update();
}
async function checkBatch(text, inputType, lookup, onRow = () => {}) {
  const codes = splitCodes(text);
  if (!codes.length) throw new Error('Кемінде бір тауар кодын енгізіңіз.');
  if (codes.length > MAX_BATCH_CODES) throw new Error(codes.length + ' код енгізілді. Шегі — ' + MAX_BATCH_CODES + '.');
  const seenCodes = new Set(), seenOrders = new Set(), rows = [];
  let stopped = false;
  async function read(code) {
    if (stopped) return { code, state: 'skipped', message: 'Тексерілмеді' };
    if (!/^[A-Za-z0-9_-]{1,120}$/.test(code)) return { code, state: 'error', message: 'Код форматы қате' };
    const key = inputType === 'track' ? code.toUpperCase() : code;
    if (seenCodes.has(key)) return { code, state: 'duplicate', message: 'Код қайталанған' };
    seenCodes.add(key);
    try {
      const item = await lookup(code, inputType);
      return { code, state: 'ready', item };
    } catch (error) {
      if ([401, 403, 429].includes(error.status)) stopped = true;
      return { code, state: 'error', message: error.message };
    }
  }
  // Start with one lookup to catch expired sessions. Only reads run concurrently.
  for (let i = 0; i < codes.length;) {
    const width = i === 0 || codes.length < 10 ? 1 : 3;
    const group = await Promise.all(codes.slice(i, i + width).map(read));
    for (let row of group) {
      if (row.item && seenOrders.has(row.item.oid)) {
        row = { code: row.code, state: 'duplicate', message: 'OID қайталанған' };
      }
      if (row.item) seenOrders.add(row.item.oid);
      rows.push(row);
      onRow(row, rows.length, codes.length);
    }
    i += group.length;
  }
  return rows;
}
if (typeof module !== 'undefined') module.exports = { checkBatch, MAX_BATCH_CODES };
