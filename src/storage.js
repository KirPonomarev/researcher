const stores = ['imports', 'workspace'];

export function openStorage() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('researcher-v1', 1);
    request.onupgradeneeded = () => {
      for (const name of stores) request.result.createObjectStore(name);
    };
    request.onsuccess = () => {
      const db = request.result;
      resolve({
        get: (store, key) => transact(db, store, 'readonly', entries => entries.get(key)),
        all: store => transact(db, store, 'readonly', entries => entries.getAll()),
        update: (store, key, reduce) => update(db, store, key, reduce),
        put: (store, key, value) => transact(db, store, 'readwrite', entries => entries.put(value, key))
      });
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Хранилище занято другой вкладкой.'));
  });
}

function transact(db, store, mode, action) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const request = action(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error ?? new Error('Запись прервана.'));
    transaction.onerror = () => reject(transaction.error);
  });
}

// Keep the read and write inside one transaction, including across tabs.
function update(db, store, key, reduce) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, 'readwrite');
    const entries = transaction.objectStore(store);
    const read = entries.get(key);
    let next;
    read.onsuccess = () => {
      try {
        next = reduce(read.result);
        entries.put(next,key);
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    };
    transaction.oncomplete = () => resolve(next);
    transaction.onabort = () => reject(transaction.error ?? new Error('История не сохранена.'));
  });
}
