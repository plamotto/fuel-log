import { blank } from './model.mjs';

export function openStore(factory = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    const request = factory.open('fuel-log-v1', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('data');
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('別の画面を閉じてから再読み込みしてください。'));
    request.onsuccess = () => {
      const db = request.result;
      const update = (change, revision) => new Promise((finish, fail) => {
        const transaction = db.transaction('data', change ? 'readwrite' : 'readonly');
        const store = transaction.objectStore('data');
        const read = store.get('state');
        let state;
        let updateError;
        transaction.oncomplete = () => finish(state);
        transaction.onabort = () => fail(updateError || transaction.error || new Error('保存が中断されました。'));
        read.onsuccess = () => {
          try {
            state = read.result ?? blank();
            if (!change) return;
            if (revision !== undefined && state.revision !== revision) {
              throw new Error('別の操作で記録が更新されました。画面を開き直して内容を確認してください。');
            }
            change(state);
            state.revision++;
            store.put(state, 'state');
          } catch (error) {
            updateError = error;
            transaction.abort();
          }
        };
      });
      resolve({
        read: () => update(),
        write: (change, revision) => update(change, revision),
      });
    };
  });
}
