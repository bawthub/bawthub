/** Local-only reference-image storage. File/Blob survives reload; object URLs and data URIs do not. */
const DB_NAME = "bawthub-studio-reference-images";
const STORE = "images";
const pendingWrites = new Map<string, Promise<void>>();

function openImages(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function loadStudioReference(scope: string): Promise<File | null> {
  await pendingWrites.get(scope)?.catch(() => undefined);
  const db = await openImages();
  try {
    return await new Promise<File | null>((resolve, reject) => {
      const request = db.transaction(STORE, "readonly").objectStore(STORE).get(scope);
      request.onsuccess = () => resolve(request.result instanceof File ? request.result : null);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export function saveStudioReference(scope: string, file: File | null): Promise<void> {
  const previous = pendingWrites.get(scope);
  const write = (previous?.catch(() => undefined) ?? Promise.resolve()).then(async () => {
    const db = await openImages();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE, "readwrite");
        if (file) transaction.objectStore(STORE).put(file, scope);
        else transaction.objectStore(STORE).delete(scope);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        // A quota-exceeded commit aborts without an error event; settle anyway
        // so loadStudioReference isn't left waiting on this write.
        transaction.onabort = () => reject(transaction.error ?? new DOMException("Transaction aborted", "AbortError"));
      });
    } finally {
      db.close();
    }
  });
  pendingWrites.set(scope, write);
  void write.finally(() => {
    if (pendingWrites.get(scope) === write) pendingWrites.delete(scope);
  }).catch(() => undefined);
  return write;
}
