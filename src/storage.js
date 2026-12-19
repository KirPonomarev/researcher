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
