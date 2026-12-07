export const blank = () => ({ version: 1, revision: 0, vehicles: [], records: [] });

export function localDate(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(part => String(part).padStart(2, '0')).join('-');
}

export function vehicleName(value) {
  const name = String(value ?? '').trim();
  if (!name || name.length > 60) throw new Error('車両名を1〜60文字で入力してください。');
  return name;
}

function number(value, label, { min = 0, max, decimals }) {
  const normalized = String(value ?? '').trim().normalize('NFKC').replace(',', '.');
  const pattern = decimals ? new RegExp('^[0-9]+(?:\\.[0-9]{1,' + decimals + '})?$') : /^[0-9]+$/;
  const parsed = Number(normalized);
  if (!pattern.test(normalized) || parsed < min || parsed > max) {
    throw new Error(label + 'は' + min + '〜' + max.toLocaleString('ja-JP') + 'の範囲で入力してください。'
      + (decimals ? '小数は' + decimals + '桁まで入力できます。' : '整数で入力してください。'));
  }
  return parsed;
}

export function validateRecord(values) {
  const date = String(values.date ?? '');
  const parsedDate = new Date(date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '0001-01-01'
    || !Number.isFinite(+parsedDate) || parsedDate.toISOString().slice(0, 10) !== date) {
    throw new Error('給油日を正しく入力してください。');
  }
  const memo = String(values.memo ?? '');
  if (memo.length > 2000) throw new Error('メモは2,000文字以内で入力してください。');
  if (typeof values.full !== 'boolean') throw new Error('満タンか部分給油かを選択してください。');
  return {
    id: values.id,
    vehicleId: values.vehicleId,
    date,
    odometer: number(values.odometer, 'オドメーター', { max: 99999999, decimals: 3 }),
    liters: number(values.liters, '給油量', { min: 0.001, max: 9999, decimals: 3 }),
    cost: number(values.cost, '給油金額', { max: 99999999, decimals: 0 }),
    full: values.full,
    memo,
    source: values.source || 'manual',
  };
}

export function summarize(records, vehicleId) {
  const ordered = records.filter(record => record.vehicleId === vehicleId)
    .sort((a, b) => a.date.localeCompare(b.date) || a.odometer - b.odometer);
  const completed = [];
  const monthly = new Map();
  let previous = null;
  let anchor = null;
  let intervalMl = 0;
  let totalDistance = 0;
  let totalCost = 0;
  let coveredDistance = 0;
  let coveredMl = 0;
  for (const record of ordered) {
    const odometer = Math.round(record.odometer * 1000);
    totalCost += record.cost;
    const month = record.date.slice(0, 7);
    monthly.set(month, (monthly.get(month) ?? 0) + record.cost);
    if (previous !== null && odometer < previous) {
      anchor = null;
      intervalMl = 0;
    } else if (previous !== null) {
      totalDistance += odometer - previous;
    }
    previous = odometer;
    if (anchor !== null) intervalMl += Math.round(record.liters * 1000);
    if (!record.full) continue;
    if (anchor !== null && odometer > anchor) {
      const distance = odometer - anchor;
      completed.push({ id: record.id, date: record.date, efficiency: distance / intervalMl });
      coveredDistance += distance;
      coveredMl += intervalMl;
    }
    anchor = odometer;
    intervalMl = 0;
  }
  return {
    ordered, completed, monthly, totalCost,
    totalDistance: totalDistance / 1000,
    average: coveredMl ? coveredDistance / coveredMl : null,
    latest: completed[completed.length - 1] ?? null,
  };
}
