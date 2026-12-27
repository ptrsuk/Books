// A library too big for localStorage (about 5 MB, some 4,000 titles) keeps
// its last list in IndexedDB instead, so the next visit still opens on it
// while the fresh list is fetched.

const DB = "books-library";
const LISTS = "lists";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(LISTS);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(LISTS, mode);
        const request = work(transaction.objectStore(LISTS));
        transaction.oncomplete = () => {
          db.close();
          resolve(request.result);
        };
        transaction.onabort = transaction.onerror = () => {
          db.close();
          reject(transaction.error);
        };
      }),
  );
}

const usable = () => typeof indexedDB !== "undefined";

export async function readList<T>(key: string): Promise<T | null> {
  if (!usable()) return null;
  try {
    return ((await run("readonly", (store) => store.get(key))) as T | undefined) ?? null;
  } catch {
    return null;
  }
}

export async function writeList(key: string, value: unknown): Promise<void> {
  if (!usable()) return;
  try {
    await run("readwrite", (store) => store.put(value, key));
  } catch {
    // No room or private browsing: the list is fetched again next time.
  }
}

/** Forgets every list whose key begins so. */
export async function dropLists(prefix: string): Promise<void> {
  if (!usable()) return;
  try {
    await run("readwrite", (store) => store.delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`)));
  } catch {
    // Nothing kept.
  }
}

export async function dropList(key: string): Promise<void> {
  if (!usable()) return;
  try {
    await run("readwrite", (store) => store.delete(key));
  } catch {
    // Nothing kept.
  }
}
