/** One IndexedDB database holding one object store of `T`, keyed by `keyPath`. */
export interface IdbStore<T> {
  load(): Promise<T[]>;
  get(key: string): Promise<T | undefined>;
  put(row: T): Promise<void>;
  remove(key: string): Promise<void>;
}

/** Every call rejects when the browser has no usable IndexedDB, or it is full. */
export function idbStore<T>(dbName: string, storeName: string, keyPath: string): IdbStore<T> {
  const open = () => new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(dbName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const run = async <R>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<R>): Promise<R> => {
    const db = await open();
    try {
      return await new Promise<R>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const request = op(tx.objectStore(storeName));
        tx.oncomplete = () => resolve(request.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new DOMException("Transaction aborted", "AbortError"));
      });
    } finally {
      db.close();
    }
  };
  return {
    load: () => run("readonly", (store) => store.getAll() as IDBRequest<T[]>),
    get: (key) => run("readonly", (store) => store.get(key) as IDBRequest<T | undefined>),
    put: async (row) => { await run("readwrite", (store) => store.put(row)); },
    remove: async (key) => { await run("readwrite", (store) => store.delete(key)); },
  };
}
