function createPushControls({ getBatch, canSend, setBusy, label, statusID, source, time, send }) {
  const $ = id => document.getElementById(id);
  let stopRequested = false;
  function addChoice(row, choice) {
    const item = row.item;
    if (item?.previousPush) {
      row.state = 'skipped';
      row.message = item.previousPush === 'history' ? 'Трек тарихында бар'
        : item.previousPush === 'accepted' ? 'Бұрын қабылданды' : 'Трек тарихын тексеріңіз';
    } else if (item?.previewId) {
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.disabled = true;
      checkbox.setAttribute('aria-label', item.oid + ' таңдау');
      checkbox.addEventListener('change', updateSelection);
      choice.append(checkbox);
      row.checkbox = checkbox;
    }
  }
  function selectedRows() {
    return getBatch().filter(row => row.state === 'ready' && row.checkbox?.checked);
  }
  function updateSelection() {
    const available = getBatch().filter(row => row.state === 'ready' && row.checkbox);
    const selected = selectedRows().length;
    const disabled = !canSend();
    for (const row of getBatch()) if (row.checkbox) row.checkbox.disabled = disabled || row.state !== 'ready';
    $('selectAll').disabled = disabled || !available.length;
    $('selectAll').checked = selected > 0 && selected === available.length;
    $('selectAll').indeterminate = selected > 0 && selected < available.length;
    $('pushSelected').disabled = disabled || !selected;
    $('pushSelected').textContent = 'Трек жіберу (' + selected + ')';
  }
  $('selectAll').addEventListener('change', () => {
    for (const row of getBatch()) if (row.state === 'ready' && row.checkbox) row.checkbox.checked = $('selectAll').checked;
    updateSelection();
  });
  $('stopPush').addEventListener('click', () => {
    stopRequested = true;
    $('stopPush').disabled = true;
    $('pushSummary').textContent = 'Ағымдағы сұраудан кейін тоқтайды…';
  });
  $('pushSelected').addEventListener('click', () => {
    const rows = selectedRows();
    if (!rows.length || !canSend()) return;
    $('confirmText').textContent = rows.length + ' тауарға «' + label + '» (' + statusID + ') трегі жіберіледі. ' +
      'Уақыт көзі · ' + source() + ' · Track Push JPID · ' + rows[0].item.customJPID;
    $('confirmRows').replaceChildren();
    for (const { item } of rows) {
      const tr = $('confirmRows').insertRow();
      tr.insertCell().textContent = item.oid;
      tr.insertCell().textContent = time(item);
    }
    const dialog = $('pushDialog');
    dialog.returnValue = 'cancel';
    dialog.onclose = () => {
      dialog.onclose = null;
      if (dialog.returnValue === 'send') sendSelected(rows);
    };
    dialog.showModal();
  });
  async function sendSelected(rows) {
    if (!canSend()) return;
    setBusy(true);
    stopRequested = false;
    $('stopPush').hidden = false;
    $('stopPush').disabled = false;
    let accepted = 0, rejected = 0, uncertain = 0;
    try {
      for (const row of rows) {
        if (stopRequested) break;
        $('pushSummary').textContent = 'Жіберілуде ' + (accepted + rejected + 1) + ' / ' + rows.length;
        row.cell.textContent = 'Жіберілуде…';
        try {
          const data = await send({ previewId: row.item.previewId, confirm: true });
          if (!data?.accepted || data.oid !== row.item.oid || data.statusID !== statusID) throw new Error('Нәтиже расталмады');
          row.cell.textContent = 'API қабылдады';
          row.state = 'accepted';
          accepted++;
        } catch (error) {
          row.state = 'error';
          if (!error.status || error.uncertain || error.status >= 500) {
            uncertain++;
            row.cell.textContent = 'Нәтиже белгісіз. Трек тарихын тексеріңіз.';
            stopRequested = true;
          } else {
            rejected++;
            row.cell.textContent = error.message;
            if (error.status !== 422 && error.status !== 409) stopRequested = true;
          }
        }
        row.cell.className = row.state;
        row.checkbox.checked = false;
      }
    } finally {
      $('stopPush').hidden = true;
      $('pushSummary').textContent = 'Қабылданды ' + accepted + ' · Қате ' + rejected + ' · Белгісіз ' +
        uncertain + ' · Жіберілмеді ' + (rows.length - accepted - rejected - uncertain);
      setBusy(false);
    }
  }
  return { updateSelection, addChoice };
}
