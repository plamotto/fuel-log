import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { once } from 'node:events';
import { decodeBackup, encodeBackup } from '../csv.mjs';

const require = createRequire(import.meta.url);
const { chromium, webkit, devices } = require(process.env.FUEL_PLAYWRIGHT_MODULE || 'playwright');
const browserType = process.env.FUEL_TEST_BROWSER === 'webkit' ? webkit : chromium;
const media = { '.html': 'text/html', '.css': 'text/css', '.mjs': 'text/javascript',
  '.js': 'text/javascript', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname.replace(/^\/fuel-log\//, '');
  const file = path || 'index.html';
  try {
    const contentType = media[extname(file)];
    if (!contentType || !/^[a-z0-9./-]+$/.test(file) || file.includes('..')) throw new Error('Not found');
    const body = await readFile(new URL('../' + file, import.meta.url));
    response.writeHead(200, { 'Content-Type': contentType });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = 'http://127.0.0.1:' + server.address().port + '/fuel-log/';
let browser;
try {
  browser = await browserType.launch({ executablePath: process.env.FUEL_BROWSER_PATH || undefined });
  const options = { ...devices['iPhone 13'], defaultBrowserType: undefined };
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const nav = name => page.getByRole('navigation').getByRole('link', { name, exact: true });
  const status = text => page.getByText(text, { exact: true }).first().waitFor();
  const newRecord = async ({ date, odometer, liters, cost, partial, memo }) => {
    const form = page.locator('#fuel-form');
    await form.locator('#date').fill(date);
    await form.locator('#odometer').fill(odometer);
    await form.locator('#liters').fill(liters);
    await form.locator('#cost').fill(cost);
    if (partial) await form.getByText('部分給油', { exact: true }).click();
    if (memo) await form.locator('#memo').fill(memo);
    assert.match(await form.locator('#unit-price').innerText(), /[0-9]+ 円\/L/);
    await form.getByRole('button', { name: '保存する' }).click();
    await form.waitFor({ state: 'hidden' });
  };

  await page.goto(address);
  await status('オフライン利用可');
  await page.getByRole('button', { name: '「車1」「車2」で始める' }).click();
  await page.getByRole('button', { name: '給油を記録', exact: true }).click();
  await newRecord({ date: '2026-11-01', odometer: '100', liters: '10', cost: '1700', memo: '東京,"満タン"\nレシート' });
  await page.getByRole('button', { name: '給油を記録', exact: true }).click();
  await newRecord({ date: '2026-11-20', odometer: '300', liters: '15', cost: '2550' });
  await nav('履歴').click();
  await page.getByRole('button', { name: '＋ 過去の記録' }).click();
  await newRecord({ date: '2026-11-10', odometer: '150', liters: '10', cost: '1700', partial: true });
  await status('8.00 km/L');
  assert.equal(await page.locator('#history-records article').count(), 3);

  await nav('レポート').click();
  assert.equal(await page.locator('#report-average').innerText(), '8.00');
  assert.equal(await page.locator('#distance').innerText(), '200');
  assert.match(await page.locator('#monthly-cost').innerText(), /5,950 円/);
  assert.equal(await page.locator('#efficiency-chart svg').count(), 1);
  await page.locator('#reports-car').selectOption({ label: '車2' });
  assert.equal(await page.locator('#report-average').innerText(), '—');
  await page.locator('#reports-car').selectOption({ label: '車1' });

  await nav('設定').click();
  const pendingDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'CSVを書き出す' }).click();
  const download = await pendingDownload;
  const bytes = await readFile(await download.path());
  const exported = decodeBackup(bytes.toString('utf8'));
  assert.equal(exported.vehicles.length, 2);
  assert.equal(exported.records.length, 3);
  assert.ok(exported.records.some(record => record.memo === '東京,"満タン"\nレシート'));
  const upload = buffer => page.locator('#import-file').setInputFiles({ name: 'backup.csv', mimeType: 'text/csv', buffer });
  await upload(bytes);
  await status('給油記録 0 件を追加、重複 3 件、要確認 0 件、IDの競合 0 件。');
  await page.getByRole('button', { name: 'キャンセル', exact: true }).click();
  assert.ok(await page.locator('#preview').isHidden());

  // Simulate a conflicting write after the import screen was rendered.
  const incoming = Buffer.from(encodeBackup({
    vehicles: exported.vehicles,
    records: [{ ...exported.records[0], id: 'older-test', date: '2026-10-11', odometer: 30 }],
  }));
  await upload(incoming);
  await status('給油記録 1 件を追加、重複 0 件、要確認 0 件、IDの競合 0 件。');
  await page.evaluate(async () => {
    const { openStore } = await import('./storage.mjs');
    const store = await openStore();
    await store.write(state => state.vehicles.push({ id: 'another-tab', name: '予備車' }));
  });
  await page.getByRole('button', { name: '選択内容を取り込む' }).click();
  await page.getByRole('alert').filter({ hasText: '別の操作で記録が更新' }).waitFor();
  await upload(incoming);
  await page.getByRole('button', { name: '選択内容を取り込む' }).click();
  await status('車両 0 台、給油記録 1 件を追加しました。');

  // An aborted IndexedDB write must neither redirect nor alter saved records.
  await nav('履歴').click();
  await page.locator('#history-records article').first().getByRole('button', { name: '編集' }).click();
  await page.locator('#cost').fill('2800');
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      IDBObjectStore.prototype.put = put;
      throw new DOMException('Simulated quota', 'QuotaExceededError');
    };
  });
  await page.getByRole('button', { name: '保存する' }).click();
  await page.getByRole('alert').filter({ hasText: '端末の空き容量' }).waitFor();
  assert.equal(await page.locator('#cost').inputValue(), '2800');
  await page.getByRole('button', { name: '保存する' }).click();
  await status('8.00 km/L');

  await context.setOffline(true);
  await page.reload();
  await status('オフライン');
  assert.equal(await page.locator('#history-records article').count(), 4);
  await nav('給油').click();
  await newRecord({ date: '2026-11-25', odometer: '400', liters: '10', cost: '1750' });
  await page.reload();
  await status('オフライン');
  assert.equal(await page.locator('#latest-efficiency').innerText(), '10.00');
  const widths = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  assert.ok(widths[0] <= widths[1], '360〜390px相当で横スクロールが発生しない');
  assert.deepEqual(errors, []);
  if (process.env.FUEL_SCREENSHOT) await page.screenshot({ path: process.env.FUEL_SCREENSHOT });

  const secondContext = await browser.newContext(options);
  const restoredPage = await secondContext.newPage();
  await restoredPage.addInitScript(() => localStorage.setItem('fuel-log-v1', JSON.stringify({
    cars: [{ id: 'legacy', name: '試作版の車' }],
    records: [{ id: 'old', carId: 'legacy', date: '2026-07-01', odo: 170, liters: 3, cost: 510, full: true, memo: '試作版' }],
  })));
  await restoredPage.goto(address);
  await restoredPage.getByText('試作版の記録を引き継ぎました。', { exact: true }).waitFor();
  assert.equal(await restoredPage.locator('#total-cost').innerText(), '510');
  await restoredPage.locator('.tabs a[data-go="settings"]').click();
  await restoredPage.locator('#import-file').setInputFiles({ name: 'backup.csv', mimeType: 'text/csv', buffer: bytes });
  await restoredPage.getByRole('button', { name: '選択内容を取り込む' }).click();
  await restoredPage.getByText('車両 2 台、給油記録 3 件を追加しました。', { exact: true }).waitFor();
  await restoredPage.locator('.tabs a[data-go="history"]').click();
  await restoredPage.locator('#history-car').selectOption({ label: '車1' });
  assert.equal(await restoredPage.locator('#history-records article').count(), 3);
  await restoredPage.locator('#history-car').selectOption({ label: '試作版の車' });
  assert.equal(await restoredPage.locator('#history-records article').count(), 1);
  await secondContext.close();
  console.log('ブラウザー検証成功（給油・編集・複数車両・CSV復元・保存失敗・試作版移行・オフライン再起動）');
} finally {
  await browser?.close();
  server.close();
}
