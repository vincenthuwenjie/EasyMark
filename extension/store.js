// IndexedDB keeps the full archive off localStorage's small synchronous quota.
async function openDatabase() {
  // Existing installs keep their database and file handles across upgrades.
  const previous = 'ohc-bookmarks';
  const usePrevious = !indexedDB.databases || (await indexedDB.databases()).some(db => db.name === previous);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(usePrevious ? previous : 'easymark-bookmarks', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('library');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
const database = openDatabase();

export async function read(key, fallback) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const request = db.transaction('library').objectStore('library').get(key);
    request.onsuccess = () => resolve(request.result ?? fallback);
    request.onerror = () => reject(request.error);
  });
}

export async function writeMany(values) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('library', 'readwrite');
    for (const [key, value] of Object.entries(values)) tx.objectStore('library').put(value, key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('本地保存中断'));
  });
}

// Compute a change from the latest persisted values in one read/write transaction.
export async function update(keys, change) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('library', 'readwrite');
    const store = tx.objectStore('library');
    const values = {};
    let remaining = keys.length, next, failure;
    for (const key of keys) {
      const request = store.get(key);
      request.onsuccess = () => {
        values[key] = request.result;
        if (--remaining) return;
        try {
          next = change(values);
          for (const [name, value] of Object.entries(next)) store.put(value, name);
        } catch (error) {failure=error;tx.abort();}
      };
    }
    tx.oncomplete = () => resolve(next);
    tx.onabort = () => reject(failure || tx.error || new Error('本地更新中断'));
  });
}
