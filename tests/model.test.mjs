import assert from 'node:assert/strict';
import test from 'node:test';
import { blank, localDate, summarize, validateRecord } from '../model.mjs';
import { applyImport, decodeBackup, encodeBackup, previewImport, readPrototypeStorage } from '../csv.mjs';

const cars = [{ id: 'a', name: '旅の車' }, { id: 'b', name: '通勤車' }];
function fuel(id, date, odometer, liters, full = true, vehicleId = 'a', extras = {}) {
  return validateRecord({ id, date, odometer, liters, full, vehicleId, cost: 5000, ...extras });
}
const mixed = [
  fuel('lead', '2026-01-01', 90, 4, false),
  fuel('first', '2026-01-02', 100, 9),
  fuel('part', '2026-01-03', 160, 10, false),
  fuel('second', '2026-02-01', 300, 15),
  fuel('third', '2026-02-02', 600, 25),
  fuel('tail', '2026-02-04', 620, 22, false),
];

test('満タン法は開始点と末尾の未確定区間を除き、部分給油を合算する', () => {
  const result = summarize([...mixed].reverse(), 'a');
  assert.deepEqual(result.completed.map(item => [item.id, item.efficiency]), [['second', 8], ['third', 12]]);
  assert.equal(result.latest.id, 'third');
  assert.equal(result.average, 10);
  assert.equal(result.totalDistance, 530);
  assert.equal(result.totalCost, 30000);
  assert.deepEqual([...result.monthly], [['2026-01', 15000], ['2026-02', 15000]]);
  assert.equal(summarize(mixed.slice(0, 3), 'a').average, null);
});

test('複数車両は独立し、同じ給油日でもオドメーター順で計算する', () => {
  const other = [
    fuel('b2', '2026-01-03', 2050, 5, true, 'b'),
    fuel('b1', '2026-01-03', 2000, 15, true, 'b'),
  ];
  const result = summarize([...mixed, ...other], 'b');
  assert.equal(result.average, 10);
  assert.equal(result.totalDistance, 50);
  assert.deepEqual(result.ordered.map(item => item.id), ['b1', 'b2']);
  assert.equal(summarize([...mixed, ...other], 'a').totalDistance, 530);
});

test('区間距離と給油量で加重平均し、走行距離計の逆転をまたがない', () => {
  const records = [
    fuel('a1', '2026-01-01', 100, 50),
    fuel('a2', '2026-01-02', 200, 10),
    fuel('p', '2026-01-03', 220, 2, false),
    fuel('r', '2026-01-04', 10, 11, false),
    fuel('b1', '2026-01-05', 20, 15),
    fuel('b2', '2026-01-06', 320, 20),
  ];
  const result = summarize(records, 'a');
  assert.deepEqual(result.completed.map(item => item.efficiency), [10, 15]);
  assert.equal(result.average, 400 / 30);
  assert.equal(result.totalDistance, 430);
});

test('過去の部分給油を追加・編集・削除すると確定区間を再計算する', () => {
  const initial = [mixed[1], mixed[3]];
  assert.equal(summarize(initial, 'a').latest.efficiency, 200 / 15);
  assert.equal(summarize([...initial, mixed[2]], 'a').latest.efficiency, 8);
  assert.equal(summarize([...initial, { ...mixed[2], liters: 5 }], 'a').latest.efficiency, 10);
  assert.equal(summarize([mixed[3], mixed[2]], 'a').latest, null);
});

test('UTF-8 CSVを往復し、日本語・引用符・改行・空の車両・入力元を保持する', () => {
  const vehicleList = [...cars, { id: 'c', name: "'=予備車" }];
  const records = [
    { ...mixed[1], memo: '新宿,「セルフ」"特売"\r\nレシートあり', source: 'image' },
    { ...mixed[2], memo: '=メモ' },
    { ...mixed[3], memo: "'メモ" },
  ];
  const first = { ...blank(), vehicles: vehicleList, records };
  const encoded = encodeBackup(first);
  assert.ok(encoded.startsWith('\uFEFF'));
  assert.ok(encoded.includes('"' + "'=メモ" + '"'));
  const decoded = decodeBackup(encoded);
  assert.deepEqual(decoded, { vehicles: vehicleList, records });
  const restored = blank();
  assert.equal(applyImport(restored, previewImport(restored, decoded)), records.length);
  assert.deepEqual(restored, first);
  const second = previewImport(restored, decoded);
  assert.ok(second.rows.every(row => row.status === 'duplicate'));
  assert.equal(applyImport(restored, second), 0);
});

test('既存の記録を保持し、競合はスキップ、同日・同距離の候補は承認して追加', () => {
  const original = { ...blank(), vehicles: cars, records: [mixed[1], mixed[2]] };
  const collision = { ...mixed[1], cost: 6000 };
  const possible = { ...mixed[1], id: 'different', cost: 5500 };
  const sameCarDuplicate = { ...mixed[2], id: 'different2' };
  const otherCar = { ...mixed[2], id: 'other', vehicleId: 'b' };
  const plan = previewImport(original, {
    vehicles: [{ id: 'a', name: '古い名前' }, cars[1]],
    records: [collision, possible, sameCarDuplicate, otherCar],
  });
  assert.equal(plan.vehicles[0].existing.name, '旅の車');
  assert.deepEqual(plan.rows.map(row => row.status), ['id-conflict', 'possible', 'duplicate', 'new']);
  const withoutApproval = structuredClone(original);
  assert.equal(applyImport(withoutApproval, plan), 1);
  assert.deepEqual(withoutApproval.records, [mixed[1], mixed[2], otherCar]);
  assert.equal(applyImport(original, plan, new Set(['different'])), 2);
  assert.deepEqual(original.records, [mixed[1], mixed[2], possible, otherCar]);
});

test('試作版のCSVと保存キーから車両ID・給油情報を引き継ぐ', () => {
  const csv = '\uFEFFtype,id,carId,name,date,odo,liters,cost,full,memo\r\n'
    + 'car,car-1,,通勤車,,,,,,\r\ncar,car-2,,予備車,,,,,,\r\n'
    + 'fuel,1796650000000-0.23,car-1,,2026-12-07,1000.5,10.543,1700,false,"=メモ,改行\nあり"';
  const legacy = {
    cars: [{ id: 'car-1', name: '通勤車' }, { id: 'car-2', name: '予備車' }],
    records: [{ id: '1796650000000-0.23', carId: 'car-1', date: '2026-12-07',
      odo: 1000.5, liters: 10.543, cost: 1700, full: false, memo: '=メモ,改行\nあり' }],
  };
  const decoded = decodeBackup(csv);
  assert.deepEqual(decoded, readPrototypeStorage({ getItem(key) {
    assert.equal(key, 'fuel-log-v1');
    return JSON.stringify(legacy);
  } }));
  assert.equal(decoded.records[0].source, 'legacy');
  assert.equal(decoded.records[0].liters, 10.543);
});

test('無効な日付・数量、壊れたCSV、欠けた車両の参照を拒否する', () => {
  assert.throws(() => fuel('a', '2026-02-30', 100, 15), /給油日/);
  assert.throws(() => fuel('a', '2026-02-27', 100, 0), /給油量/);
  assert.equal(fuel('a', '2026-02-27', '１００', '1,5').liters, 1.5);
  assert.equal(localDate(new Date(2026, 0, 2)), '2026-01-02');
  assert.throws(() => decodeBackup('abc,"壊れたCSV'), /引用符/);
  assert.throws(() => decodeBackup(encodeBackup({ vehicles: [], records: mixed })), /車両情報/);
});
