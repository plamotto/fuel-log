import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

test('サブディレクトリでもService Workerがキャッシュだけで起動用ファイルを返す', async () => {
  const root = new URL('../', import.meta.url);
  const scope = 'https://example.test/fuel-log/';
  const source = await readFile(new URL('sw.js', root), 'utf8');
  const handlers = new Map();
  const stored = new Map();
  const oldKey = 'fuel-log-shell:' + scope + ':0.9.0';
  const unrelatedKey = 'fuel-log-shell:https://example.test/other/:0.9.0';
  const removed = [];
  let claimed = false;
  let online = true;
  let requests = 0;
  const cache = {
    async addAll(files) {
      for (const request of files) {
        assert.equal(request.cache, 'reload');
        assert.ok(request.url.startsWith(scope));
        stored.set(request.url, await readFile(new URL(request.url.slice(scope.length), root)));
      }
    },
    match: url => stored.get(url),
  };
  runInNewContext(source, {
    self: {
      registration: { scope },
      clients: { claim: async () => { claimed = true; } },
      addEventListener: (type, handler) => handlers.set(type, handler),
    },
    caches: {
      open: () => cache,
      keys: () => ['fuel-log-shell:' + scope + ':1.0.0', oldKey, unrelatedKey],
      delete: key => { removed.push(key); },
    },
    Request, URL,
    fetch: () => {
      requests++;
      if (!online) throw new Error('Network disabled');
    },
  });

  const lifetime = type => new Promise(resolve => handlers.get(type)({ waitUntil: resolve }));
  await lifetime('install');
  await lifetime('activate');
  assert.deepEqual(removed, [oldKey]);
  assert.ok(claimed);

  online = false;
  const offlineResponse = (path, mode = 'cors') => {
    let response;
    handlers.get('fetch')({
      request: { url: new URL(path, scope).href, method: 'GET', mode },
      respondWith: promise => { response = promise; },
    });
    return response;
  };
  assert.match((await offlineResponse('./?installed=1', 'navigate')).toString(), /燃費ログ/);
  assert.match((await offlineResponse('./index.html', 'navigate')).toString(), /\.\/app.mjs/);
  for (const path of [
    'app.mjs', 'storage.mjs', 'csv.mjs', 'model.mjs', 'style.css', 'manifest.webmanifest',
    'assets/apple-touch-icon.png', 'assets/icon-192.png', 'assets/icon-512.png',
  ]) {
    assert.ok((await offlineResponse(path)).length, path);
  }
  assert.equal(offlineResponse('../outside'), undefined);
  assert.equal(requests, 0);
});
