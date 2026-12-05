const DB_NAME = "musicHistoryDB";
const STORE_NAME = "persistStore";
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function getDB(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return dbPromise;
}

const putEntries = async (
  entries: Record<string, unknown>,
): Promise<void> => {
  const db = await getDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);

    try {
      for (const [key, value] of Object.entries(entries)) {
        store.put(value, key);
      }
    } catch (error) {
      // A synchronous failure (typically structured clone) after some puts
      // were already queued must not commit a partial write.
      tx.abort();
      reject(error);
    }
  });
};

export const indexedDbStorage = {
  async getItem<T = unknown>(key: string): Promise<T | null> {
    const db = await getDB();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);

      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  },

  async setItem(key: string, value: unknown): Promise<void> {
    await putEntries({ [key]: value });
  },

  async setItems(entries: Record<string, unknown>): Promise<void> {
    await putEntries(entries);
  },

  async removeItem(key: string): Promise<void> {
    const db = await getDB();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(key);

      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  },
};
