import { blank, localDate, summarize, validateRecord, vehicleName } from './model.mjs';
import { applyImport, decodeBackup, detailKey, encodeBackup, previewImport, readPrototypeStorage } from './csv.mjs';
import { openStore } from './storage.mjs';

const $ = id => document.getElementById(id);
const screens = [...$('screens').children];
const tabs = [...document.querySelectorAll('.tabs a')];
const fuelForm = $('fuel-form');
const vehicleForm = $('vehicle-form');
const fmt = (value, digits = 0) => value == null ? '—' : value.toLocaleString('ja-JP', { maximumFractionDigits: digits });
const economy = value => value == null ? '—' : value.toLocaleString('ja-JP', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = value => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
const empty = message => '<p class="empty-message">' + esc(message) + '</p>';

let store;
let state = blank();
let selected = '';
try {
  selected = localStorage.getItem('fuel-log-selected') ?? '';
} catch { /* Selection is optional. */ }
let editing;
let editingVehicle;
let importPlan;
let fileToken = 0;
let afterEntry = 'home';
let toastTimeout;
let busy = false;
let offlineReady = false;
let offlineFailed = false;

function showMessage(id, message = '', ok = false) {
  const element = $(id);
  element.hidden = !message;
  element.textContent = message;
  element.toggleAttribute('data-ok', ok);
}

function toast(message) {
  clearTimeout(toastTimeout);
  showMessage('toast', message);
  toastTimeout = setTimeout(() => showMessage('toast'), 3800);
}

function selectVehicle(id) {
  selected = id;
  try {
    localStorage.setItem('fuel-log-selected', id);
  } catch { /* Selection is optional. */ }
}

function updateOptions(element, value) {
  element.replaceChildren(...state.vehicles.map(({ id, name }) => new Option(name, id)));
  if (state.vehicles.some(vehicle => vehicle.id === value)) element.value = value;
  element.disabled = state.vehicles.length === 0;
}

function recordRow(record, efficiency, withActions) {
  const actions = withActions ? `<div class="button-row">
    <button type="button" class="secondary" data-action="edit-record" data-id="${esc(record.id)}">編集</button>
    <button type="button" class="danger" data-action="delete-record" data-id="${esc(record.id)}">削除</button>
    </div>` : '';
  const result = efficiency == null ? '燃費 未算出' : `燃費 <strong>${economy(efficiency)} km/L</strong>`;
  return `<article class="record">
    <div class="record-top"><time datetime="${record.date}">${record.date.replaceAll('-', '/')}</time>
    <span class="badge${record.full ? '' : ' partial'}">${record.full ? '満タン' : '部分給油'}</span></div>
    <div class="record-data"><span>${fmt(record.odometer, 3)} km</span><span>${fmt(record.liters, 3)} L</span><span>${fmt(record.cost)} 円</span></div>
    <p class="hint record-economy">${result}</p>
    ${record.memo ? '<p class="hint">' + esc(record.memo) + '</p>' : ''}${actions}</article>`;
}

function drawEfficiency(completed) {
  if (!completed.length) return empty('満タン間の燃費が確定すると表示されます。');
  const points = completed.slice(-12);
  const peak = Math.max(...points.map(point => point.efficiency));
  const ceiling = Math.max(Math.ceil(peak), 1);
  const y = value => 110 - 89 * value / ceiling;
  const x = index => points.length === 1 ? 170 : 44 + index * 280 / (points.length - 1);
  const grid = [0, ceiling / 2, ceiling].map(value => `<line x1="39" x2="329" y1="${y(value)}" y2="${y(value)}"/><text x="34" y="${y(value) + 3}" text-anchor="end">${fmt(value, 1)}</text>`).join('');
  const line = points.map((point, index) => x(index) + ',' + y(point.efficiency)).join(' ');
  const dots = points.map((point, index) => `<circle cx="${x(index)}" cy="${y(point.efficiency)}" r="4"><title>${point.date} ${economy(point.efficiency)} km/L</title></circle>`).join('');
  const first = `<text x="44" y="128">${points[0].date.slice(5).replace('-', '/')}</text>`;
  const last = points.length > 1 ? `<text x="328" y="128" text-anchor="end">${points[points.length - 1].date.slice(5).replace('-', '/')}</text>` : '';
  const data = [...completed].reverse().map(point => `<li class="data-pair"><span>${point.date}</span><strong>${economy(point.efficiency)} km/L</strong></li>`).join('');
  return `<svg class="chart" viewBox="0 0 340 136" role="img" aria-label="直近${points.length}区間の燃費推移、単位 km/L">
    <text x="39" y="12">km/L</text>${grid}<polyline points="${line}"/>${dots}${first}${last}</svg>
    <details><summary>給油日と燃費（${completed.length}件）</summary><ul class="data-list">${data}</ul></details>`;
}

function drawMonthly(monthly) {
  const rows = [...monthly].reverse();
  if (!rows.length) return empty('給油を記録すると月ごとに集計します。');
  const largest = rows.reduce((max, [, cost]) => Math.max(max, cost), 1);
  const row = ([month, cost]) => `<li><div class="data-pair"><span>${month.replace('-', '年')}月</span><strong>${fmt(cost)} 円</strong></div>
    <div class="bar-track" aria-hidden="true"><span style="width:${100 * cost / largest}%"></span></div></li>`;
  const remainder = rows.slice(6);
  return `<ul class="data-list">${rows.slice(0, 6).map(row).join('')}</ul>`
    + (remainder.length ? `<details><summary>以前の月（${remainder.length}か月）</summary><ul class="data-list">${remainder.map(row).join('')}</ul></details>` : '');
}

function render() {
  if (!state.vehicles.some(vehicle => vehicle.id === selected)) selectVehicle(state.vehicles[0]?.id ?? '');
  const hasVehicles = state.vehicles.length > 0;
  $('onboarding').hidden = hasVehicles;
  $('home-content').hidden = !hasVehicles;
  $('entry-empty').hidden = hasVehicles;
  fuelForm.hidden = !hasVehicles;
  for (const id of ['home-car', 'history-car', 'reports-car']) {
    updateOptions($(id), selected);
    $(id).parentElement.hidden = !hasVehicles;
  }
  updateOptions($('entry-car'), $('entry-car').value || selected);

  const summaries = new Map(state.vehicles.map(vehicle => [vehicle.id, summarize(state.records, vehicle.id)]));
  const summary = summaries.get(selected) ?? summarize([], '');
  const { average, completed, latest, monthly, ordered, totalCost, totalDistance } = summary;
  const fuelById = new Map(completed.map(point => [point.id, point.efficiency]));
  const lastRecord = ordered[ordered.length - 1];
  $('latest-efficiency').textContent = economy(latest?.efficiency);
  $('latest-context').textContent = latest ? latest.date.replaceAll('-', '/') + ' の満タン給油で確定'
    : '満タン間の燃費が確定すると表示されます。';
  $('average').textContent = economy(average);
  $('total-cost').textContent = fmt(totalCost);
  $('recent').innerHTML = lastRecord ? recordRow(lastRecord, fuelById.get(lastRecord.id), false) : empty('まだ給油記録がありません。');
  $('history-records').innerHTML = [...ordered].reverse()
    .map(record => recordRow(record, fuelById.get(record.id), true)).join('')
    || empty(hasVehicles ? 'この車両にはまだ給油記録がありません。' : '最初に設定から車両を登録してください。');

  $('report-average').textContent = economy(average);
  $('distance').textContent = fmt(ordered.length > 1 ? totalDistance : null, 3);
  $('efficiency-chart').innerHTML = drawEfficiency(completed);
  $('monthly-cost').innerHTML = drawMonthly(monthly);
  $('vehicle-report').innerHTML = hasVehicles ? `<ul class="data-list">${state.vehicles.map(vehicle => {
    const totals = summaries.get(vehicle.id);
    return `<li><strong>${esc(vehicle.name)}</strong><p class="hint">平均 ${economy(totals.average)} km/L ・ ${fmt(totals.totalCost)} 円 ・ ${fmt(totals.ordered.length > 1 ? totals.totalDistance : null, 3)} km ・ ${totals.ordered.length} 件</p></li>`;
  }).join('')}</ul>` : empty('車両を登録すると表示されます。');
  $('vehicle-list').innerHTML = state.vehicles.map(vehicle => `<div class="vehicle-row"><strong>${esc(vehicle.name)}</strong>
    <div class="inline-actions"><button type="button" class="secondary" data-action="edit-vehicle" data-id="${esc(vehicle.id)}">編集</button>
    <button type="button" class="danger" data-action="delete-vehicle" data-id="${esc(vehicle.id)}">削除</button></div></div>`).join('');
  updateOdometerHint();
}

function route(defaultScreen = 'home', focus = false) {
  const requested = location.hash.slice(1);
  const page = screens.some(screen => screen.id === requested) ? requested : defaultScreen;
  for (const screen of screens) screen.hidden = screen.id !== page;
  for (const tab of tabs) {
    if (tab.dataset.go === page) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  if (focus) $(page + '-title').focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function go(page) {
  if (location.hash !== '#' + page) history.pushState(null, '', '#' + page);
  route(page, true);
}

function updateOdometerHint() {
  const { ordered } = summarize(state.records, $('entry-car').value);
  const previous = ordered[ordered.length - 1];
  $('odometer-hint').textContent = previous
    ? '最新の記録は ' + fmt(previous.odometer, 3) + ' km（' + previous.date.replaceAll('-', '/') + '）' : '';
}

function updateUnitPrice() {
  const liters = $('liters').value.trim().normalize('NFKC').replace(',', '.');
  const cost = $('cost').value.trim().normalize('NFKC');
  $('unit-price').textContent = /^\d+(\.\d{1,3})?$/.test(liters) && Number(liters) > 0 && /^\d+$/.test(cost)
    ? fmt(Number(cost) / Number(liters), 2) + ' 円/L' : '— 円/L';
}

function startEntry(record, back = 'home') {
  editing = record;
  afterEntry = back;
  fuelForm.reset();
  $('entry-car').value = record?.vehicleId ?? selected;
  $('date').value = record?.date ?? localDate();
  for (const field of ['odometer', 'liters', 'cost', 'memo']) $(field).value = record?.[field] ?? '';
  fuelForm.elements.full.value = record?.full === false ? 'no' : 'yes';
  $('entry-title').textContent = record ? '給油記録を編集' : '給油を記録';
  $('cancel-edit').hidden = !record;
  showMessage('entry-error');
  updateOdometerHint();
  updateUnitPrice();
}

async function write(button, change, { revision, errorTarget, success } = {}) {
  if (busy || !store) return;
  busy = true;
  if (button) button.disabled = true;
  try {
    state = await store.write(change, revision);
    if (success) success();
    render();
  } catch (error) {
    const message = '保存できませんでした。' + (error.name === 'QuotaExceededError'
      ? '端末の空き容量を確認してください。'
      : (error.message || '時間をおいて再度お試しください。'));
    if (errorTarget) showMessage(errorTarget, message);
    else toast(message);
  } finally {
    busy = false;
    if (button) button.disabled = false;
  }
}

function resetVehicleForm() {
  editingVehicle = undefined;
  vehicleForm.reset();
  $('save-vehicle').textContent = '車両を追加';
  $('cancel-vehicle').hidden = true;
  showMessage('vehicle-error');
}

function applySelection(id) {
  selectVehicle(id);
  if (!editing) $('entry-car').value = id;
  render();
}

for (const id of ['home-car', 'history-car', 'reports-car']) {
  $(id).addEventListener('change', event => applySelection(event.target.value));
}
$('entry-car').addEventListener('change', updateOdometerHint);
$('liters').addEventListener('input', updateUnitPrice);
$('cost').addEventListener('input', updateUnitPrice);
$('cancel-edit').addEventListener('click', () => {
  const back = afterEntry;
  startEntry();
  go(back);
});
$('cancel-vehicle').addEventListener('click', resetVehicleForm);
window.addEventListener('hashchange', () => route());
$('quick-start').addEventListener('click', event => write(event.currentTarget, draft => {
  if (draft.vehicles.length) throw new Error('車両はすでに登録されています。');
  draft.vehicles.push({ id: crypto.randomUUID(), name: '車1' }, { id: crypto.randomUUID(), name: '車2' });
}, { success: () => toast('車両を2台登録しました。') }));

fuelForm.addEventListener('submit', event => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(fuelForm));
  const original = editing;
  let record;
  try {
    record = validateRecord({ ...data, id: original?.id ?? crypto.randomUUID(), full: data.full === 'yes', source: original?.source });
  } catch (error) {
    showMessage('entry-error', error.message);
    return;
  }
  write($('save-record'), draft => {
    if (!draft.vehicles.some(vehicle => vehicle.id === record.vehicleId)) throw new Error('入力した車両が見つかりません。');
    const position = draft.records.findIndex(item => item.id === record.id);
    if (original && (position < 0 || detailKey(draft.records[position]) !== detailKey(original))) {
      throw new Error('記録が別の画面で変更されました。履歴から開き直してください。');
    }
    if (draft.records.some(other => other.id !== record.id && detailKey(other) === detailKey(record))) {
      throw new Error('この車両に同じ給油記録があります。');
    }
    if (position >= 0) draft.records[position] = record;
    else draft.records.push(record);
  }, {
    errorTarget: 'entry-error',
    success: () => {
      selectVehicle(record.vehicleId);
      const back = afterEntry;
      startEntry();
      go(back);
      toast('給油記録を保存しました。');
    },
  });
});

vehicleForm.addEventListener('submit', event => {
  event.preventDefault();
  let name;
  try {
    name = vehicleName($('vehicle-name').value);
  } catch (error) {
    showMessage('vehicle-error', error.message);
    return;
  }
  const original = editingVehicle;
  const id = original?.id ?? crypto.randomUUID();
  write($('save-vehicle'), draft => {
    if (!original) {
      draft.vehicles.push({ id, name });
      return;
    }
    const vehicle = draft.vehicles.find(item => item.id === id);
    if (vehicle?.name !== original.name) throw new Error('車両が別の画面で変更されました。');
    vehicle.name = name;
  }, { errorTarget: 'vehicle-error', success: () => {
    if (!selected) selectVehicle(id);
    resetVehicleForm();
    toast(original ? '車両名を更新しました。' : '車両を登録しました。');
  } });
});

document.addEventListener('click', event => {
  const target = event.target.closest('[data-go], [data-action]');
  if (!target || !store) return;
  if (target.dataset.go) {
    event.preventDefault();
    go(target.dataset.go);
    if (target.hash === '#settings' && target.closest('#onboarding') && target.tagName === 'A') {
      $('backup').scrollIntoView({ block: 'start' });
    }
    return;
  }
  const id = target.dataset.id;
  const record = state.records.find(item => item.id === id);
  const vehicle = state.vehicles.find(item => item.id === id);
  switch (target.dataset.action) {
    case 'add':
      startEntry(undefined, target.closest('#history') ? 'history' : 'home');
      go('entry');
      break;
    case 'edit-record':
      if (record) {
        startEntry(record, 'history');
        go('entry');
      }
      break;
    case 'delete-record':
      if (record && confirm(record.date + ' の給油記録を削除しますか？')) {
        write(target, draft => {
          const current = draft.records.find(item => item.id === id);
          if (!current || detailKey(current) !== detailKey(record)) throw new Error('記録が別の画面で変更されました。');
          draft.records = draft.records.filter(item => item.id !== id);
        }, { success: () => {
          if (editing?.id === id) startEntry();
          toast('給油記録を削除しました。');
        } });
      }
      break;
    case 'edit-vehicle':
      if (vehicle) {
        editingVehicle = vehicle;
        $('vehicle-name').value = vehicle.name;
        $('save-vehicle').textContent = '車両名を更新';
        $('cancel-vehicle').hidden = false;
        showMessage('vehicle-error');
        $('vehicle-name').focus();
      }
      break;
    case 'delete-vehicle': {
      if (!vehicle) break;
      const count = state.records.filter(item => item.vehicleId === id).length;
      if (confirm('「' + vehicle.name + '」を削除しますか？ この車両の給油記録 ' + count + ' 件も削除されます。')) {
        write(target, draft => {
          draft.vehicles = draft.vehicles.filter(item => item.id !== id);
          draft.records = draft.records.filter(item => item.vehicleId !== id);
        }, { revision: state.revision, success: () => {
          if (editingVehicle?.id === id) resetVehicleForm();
          if (editing?.vehicleId === id) startEntry();
          toast('車両を削除しました。');
        } });
      }
      break;
    }
  }
});

$('export').addEventListener('click', async () => {
  try {
    const latest = await store.read();
    const file = new Blob([encodeBackup(latest)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'fuel-log-' + localDate() + '.csv';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    showMessage('backup-status', '書き出したCSVを「ファイル」などに保管してください。', true);
  } catch (error) {
    showMessage('backup-status', 'CSVを書き出せませんでした。' + error.message);
  }
});

function closePreview() {
  importPlan = undefined;
  $('preview').hidden = true;
  $('preview').replaceChildren();
}

function renderPreview(plan) {
  const names = new Map(plan.vehicles.map(vehicle => [vehicle.id, vehicle.existing?.name ?? vehicle.name]));
  const labels = { new: '追加', duplicate: '重複・スキップ', possible: '要確認', 'id-conflict': '同じIDで内容が異なる・スキップ' };
  const counts = { new: 0, duplicate: 0, possible: 0, 'id-conflict': 0 };
  const rows = plan.rows.map(({ record, status, comparison }) => {
    counts[status]++;
    return `<li><div class="data-pair"><strong>${esc(names.get(record.vehicleId))}</strong><span class="badge">${labels[status]}</span></div>
      <div>${record.date} ・ ${fmt(record.odometer, 3)} km ・ ${fmt(record.liters, 3)} L ・ ${fmt(record.cost)} 円 ・ ${record.full ? '満タン' : '部分給油'}</div>
      ${record.memo ? '<div class="hint preview-note">' + esc(record.memo) + '</div>' : ''}
      ${comparison && status !== 'duplicate' ? `<p class="preview-note">比較対象　${esc(names.get(comparison.vehicleId) ?? state.vehicles.find(vehicle => vehicle.id === comparison.vehicleId)?.name ?? '')}
        ${comparison.date} ・ ${fmt(comparison.odometer, 3)} km ・ ${fmt(comparison.liters, 3)} L ・ ${fmt(comparison.cost)} 円 ・ ${comparison.full ? '満タン' : '部分給油'}${comparison.memo ? '\n' + esc(comparison.memo) : ''}</p>` : ''}
      ${status === 'possible' ? `<label><input type="checkbox" data-approve="${esc(record.id)}">この記録も追加する</label>` : ''}</li>`;
  }).join('');
  const vehicles = plan.vehicles.map(vehicle => '<li>' + esc(vehicle.name) + ' ・ '
    + (vehicle.existing ? '登録済み' + (vehicle.name !== vehicle.existing.name
      ? '（現在の車両名「' + esc(vehicle.existing.name) + '」を使用）' : '') : '新規車両') + '</li>').join('');
  $('preview').innerHTML = `<h3 tabindex="-1" id="preview-title">取り込みプレビュー</h3>
    <p>給油記録 ${counts.new} 件を追加、重複 ${counts.duplicate} 件、要確認 ${counts.possible} 件、IDの競合 ${counts['id-conflict']} 件。</p>
    <p>既存の車両名と給油記録は保持します。同じ車両・日付・オドメーターで内容が異なる記録は、確認のうえ追加できます。</p>
    ${vehicles ? '<details><summary>車両（' + plan.vehicles.length + '台）</summary><ul class="data-list">' + vehicles + '</ul></details>' : ''}
    ${counts.possible ? '<label><input type="checkbox" id="approve-all">要確認の記録をすべて選択</label>' : ''}
    ${rows ? '<ul class="data-list preview-list">' + rows + '</ul>' : '<p>CSVに給油記録はありません。</p>'}
    <div class="button-row"><button type="button" class="secondary" id="cancel-import">キャンセル</button>
    <button type="button" class="primary" id="apply-import">選択内容を取り込む</button></div>`;
  $('preview').hidden = false;
  $('preview-title').focus();
  $('approve-all')?.addEventListener('change', event => {
    for (const box of $('preview').querySelectorAll('[data-approve]')) box.checked = event.target.checked;
  });
  $('cancel-import').addEventListener('click', () => { closePreview(); $('choose-import').focus(); });
  $('apply-import').addEventListener('click', event => {
    const current = importPlan;
    if (!current) return;
    const approved = new Set([...$('preview').querySelectorAll('[data-approve]:checked')].map(box => box.dataset.approve));
    const addedVehicles = current.vehicles.filter(vehicle => !vehicle.existing).length;
    let count;
    write(event.currentTarget, draft => {
      count = applyImport(draft, current, approved);
    }, { revision: current.revision, errorTarget: 'backup-status', success: () => {
      closePreview();
      showMessage('backup-status', '車両 ' + addedVehicles + ' 台、給油記録 ' + count + ' 件を追加しました。', true);
    } });
  });
}

$('choose-import').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', async event => {
  const input = event.currentTarget;
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  const token = ++fileToken;
  closePreview();
  showMessage('backup-status');
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    const incoming = decodeBackup(text);
    const snapshot = await store.read();
    if (fileToken !== token) return;
    importPlan = previewImport(snapshot, incoming);
    renderPreview(importPlan);
  } catch (error) {
    if (fileToken === token) showMessage('backup-status', 'CSVを読み込めませんでした。' + error.message);
  }
});

function renderOffline() {
  const message = !navigator.onLine ? 'オフライン' : offlineReady ? 'オフライン利用可'
    : offlineFailed ? 'オンライン' : 'オフライン準備中';
  $('connection').textContent = message;
  $('connection').toggleAttribute('data-ready', offlineReady);
  $('offline-help').textContent = offlineReady
    ? 'この画面はオフラインで開けます。'
    : offlineFailed ? 'オフライン利用にはHTTPSで開き直してください。'
      : '初回はオンラインで開き、オフライン利用の準備ができるまでお待ちください。';
}
window.addEventListener('online', renderOffline);
window.addEventListener('offline', renderOffline);
if ('serviceWorker' in navigator) {
  const workerURL = new URL('./sw.js', import.meta.url).href;
  const controlled = () => {
    offlineReady = navigator.serviceWorker.controller?.scriptURL === workerURL;
    renderOffline();
  };
  navigator.serviceWorker.addEventListener('controllerchange', controlled);
  navigator.serviceWorker.register(workerURL).then(registration => {
    controlled();
    // An active worker may start controlling this page on the following visit.
    if (!offlineReady && registration.active) {
      $('offline-help').textContent = '次に開き直すとオフラインで利用できます。';
    }
  }).catch(() => { offlineFailed = true; renderOffline(); });
} else {
  offlineFailed = true;
  renderOffline();
}

try {
  store = await openStore();
  state = await store.read();
  if (state.revision === 0) {
    try {
      const legacy = readPrototypeStorage();
      if (legacy) {
        try {
          state = await store.write(draft => Object.assign(draft, legacy), 0);
          toast('試作版の記録を引き継ぎました。');
        } catch (error) {
          const latest = await store.read();
          if (!latest.revision) throw error;
          state = latest;
        }
      }
    } catch {
      toast('試作版の記録を自動で引き継げませんでした。試作版のCSVから復元できます。');
    }
  }
  render();
  startEntry();
  $('startup').hidden = true;
  $('screens').hidden = false;
  document.querySelector('.tabs').hidden = false;
  route();
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden || busy) return;
    try {
      const latest = await store.read();
      if (!busy && latest.revision > state.revision) {
        state = latest;
        render();
      }
    } catch {
      toast('保存済みの記録を再読み込みできませんでした。');
    }
  });
} catch {
  showMessage('startup', '端末内の保存領域を開けませんでした。Safariの設定と空き容量を確認し、ページを開き直してください。');
}
