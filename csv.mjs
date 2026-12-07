import { validateRecord, vehicleName } from './model.mjs';

const columns = ['version', 'type', 'id', 'vehicle_id', 'vehicle_name', 'date', 'odometer_km',
  'liters', 'cost_yen', 'full', 'memo', 'source'];

const formula = /^[\t\r\n]|^[\s]*[=+\-@＝＋－＠]/u;
const protect = value => value.startsWith("'") || formula.test(value) ? "'" + value : value;
const unprotect = value => value.startsWith("'") ? value.slice(1) : value;
const quote = value => '"' + String(value).replaceAll('"', '""') + '"';

export function encodeBackup(state) {
  const rows = state.vehicles.map(vehicle => [
    1, 'vehicle', vehicle.id, '', protect(vehicle.name), '', '', '', '', '', '', '',
  ]);
  for (const record of state.records) {
    rows.push([1, 'fuel', record.id, record.vehicleId, '', record.date, record.odometer,
      record.liters, record.cost, record.full ? 1 : 0, protect(record.memo), record.source]);
  }
  return '\uFEFF' + [columns, ...rows].map(row => row.map(quote).join(',')).join('\r\n') + '\r\n';
}

function csvRows(text) {
  const source = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let value = '';
  let quoted = false;
  let closed = false;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quoted) {
      if (char !== '"') value += char;
      else if (source[index + 1] === '"') {
        value += '"';
        index++;
      } else {
        quoted = false;
        closed = true;
      }
      continue;
    }
    if (char === ',' || char === '\n' || char === '\r') {
      row.push(value);
      value = '';
      closed = false;
      if (char !== ',') {
        rows.push(row);
        row = [];
        if (char === '\r' && source[index + 1] === '\n') index++;
      }
    } else if (char === '"' && !value && !closed) {
      quoted = true;
    } else if (char === '"' || closed) {
      throw new Error('CSVの引用符の形式を確認してください。');
    } else {
      value += char;
    }
  }
  if (quoted) throw new Error('CSVの引用符が閉じられていません。');
  if (row.length || value || closed) rows.push([...row, value]);
  return rows;
}

const validId = value => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
const legacyHeader = ['type', 'id', 'carId', 'name', 'date', 'odo', 'liters', 'cost', 'full', 'memo'];

export function migratePrototype({ cars, records }) {
  if (!Array.isArray(cars) || !Array.isArray(records)) {
    throw new Error('試作版の車両または給油記録を読み込めません。');
  }
  const ids = new Set();
  const vehicles = cars.map(({ id, name }) => {
    if (typeof id !== 'string' || !validId(id) || ids.has(id)) {
      throw new Error('試作版の車両IDを確認してください。');
    }
    ids.add(id);
    return { id, name: vehicleName(name) };
  });
  const recordIds = new Set();
  return {
    vehicles,
    records: records.map(({ id, carId, odo, ...values }) => {
      if (typeof id !== 'string' || !validId(id) || recordIds.has(id) || !ids.has(carId)) {
        throw new Error('試作版の給油記録のIDまたは車両を確認してください。');
      }
      recordIds.add(id);
      return validateRecord({ ...values, id, vehicleId: carId, odometer: odo, source: 'legacy' });
    }),
  };
}

export function readPrototypeStorage(storage = globalThis.localStorage) {
  const saved = storage.getItem('fuel-log-v1');
  return saved === null ? null : migratePrototype(JSON.parse(saved));
}

export function decodeBackup(text) {
  const [header, ...rows] = csvRows(text);
  const legacy = JSON.stringify(header) === JSON.stringify(legacyHeader);
  if (!legacy && JSON.stringify(header) !== JSON.stringify(columns)) {
    throw new Error('燃費ログのCSV形式を確認してください。');
  }
  const vehicles = [];
  const records = [];
  const vehicleIds = new Set();
  for (const [index, original] of rows.entries()) {
    if (original.length === 1 && original[0] === '') continue;
    try {
      let row = original;
      if (legacy) {
        if (original.length !== legacyHeader.length) throw new Error('試作版の列数を確認してください。');
        const [type, id, vehicleId, name, date, odometer, liters, cost, full, memo] = original;
        row = ['1', type === 'car' ? 'vehicle' : type === 'fuel' ? 'fuel' : '', id,
          vehicleId, protect(name), date, odometer, liters, cost,
          full === 'true' ? '1' : full === 'false' ? '0' : full === '' ? '' : 'invalid',
          protect(memo), type === 'fuel' ? 'legacy' : ''];
      }
      const [version, type, id, vehicleId, name, date, odometer, liters, cost, full, memo, source] = row;
      if (row.length !== columns.length || version !== '1' || !validId(id)) {
        throw new Error('形式またはバージョンが無効です。');
      }
      if (type === 'vehicle') {
        if (vehicleIds.has(id) || vehicleId || date || odometer || liters || cost || full || memo || source) {
          throw new Error('車両行の項目またはIDを確認してください。');
        }
        vehicles.push({ id, name: vehicleName(unprotect(name)) });
        vehicleIds.add(id);
      } else if (type === 'fuel' && validId(vehicleId) && !name
        && /^(0|1)$/.test(full) && /^[a-z][a-z0-9_-]{0,39}$/.test(source)) {
        records.push(validateRecord({ id, vehicleId, date, odometer, liters, cost,
          full: full === '1', memo: unprotect(memo), source }));
      } else {
        throw new Error('給油行の項目を確認してください。');
      }
    } catch (error) {
      throw new Error('CSVの' + (index + 2) + '行目（論理行）: ' + error.message);
    }
  }
  if (records.some(record => !vehicleIds.has(record.vehicleId))) {
    throw new Error('CSVに対応する車両情報がない給油記録があります。');
  }
  return { vehicles, records };
}

const locationKey = record => JSON.stringify([record.vehicleId, record.date, record.odometer]);
export const detailKey = record => JSON.stringify([
  record.vehicleId, record.date, record.odometer, record.liters, record.cost, record.full, record.memo,
]);

// Image-derived records can use this same preview after their vehicle and fields are confirmed.
export function previewImport(state, incoming) {
  const existingVehicles = new Map(state.vehicles.map(vehicle => [vehicle.id, vehicle]));
  const vehicles = incoming.vehicles.map(vehicle => ({ ...vehicle, existing: existingVehicles.get(vehicle.id) }));
  const ids = new Map(state.records.map(record => [record.id, record]));
  const details = new Map(state.records.map(record => [detailKey(record), record]));
  const locations = new Map(state.records.map(record => [locationKey(record), record]));
  const rows = incoming.records.map(record => {
    const detail = detailKey(record);
    const location = locationKey(record);
    if (ids.has(record.id)) {
      const comparison = ids.get(record.id);
      return { record, status: detailKey(comparison) === detail ? 'duplicate' : 'id-conflict', comparison };
    }
    if (details.has(detail)) {
      ids.set(record.id, record);
      return { record, status: 'duplicate', comparison: details.get(detail) };
    }
    const comparison = locations.get(location);
    const status = comparison ? 'possible' : 'new';
    ids.set(record.id, record);
    details.set(detail, record);
    if (!comparison) locations.set(location, record);
    return { record, status, comparison };
  });
  return { revision: state.revision, vehicles, rows };
}

export function applyImport(state, preview, approved = new Set()) {
  for (const { id, name, existing } of preview.vehicles) {
    if (!existing) state.vehicles.push({ id, name });
  }
  const records = preview.rows
    .filter(({ status, record }) => status === 'new' || (status === 'possible' && approved.has(record.id)))
    .map(({ record }) => record);
  state.records.push(...records);
  return records.length;
}
