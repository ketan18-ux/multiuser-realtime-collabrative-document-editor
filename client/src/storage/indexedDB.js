import { openDB } from 'idb';

export const DB_NAME = 'collab-docs-store';
export const DB_VERSION = 2;

let dbPromise = null;
let currentDbName = DB_NAME;

/**
 * Schema upgrade handler shared by production and migration tests.
 * Non-destructively upgrades v1 -> v2 while preserving all existing user data.
 */
export function upgradeSchema(db, oldVersion) {
  // v1 stores
  if (oldVersion < 1 || !db.objectStoreNames.contains('documents')) {
    if (!db.objectStoreNames.contains('documents')) {
      const docStore = db.createObjectStore('documents', { keyPath: 'id' });
      docStore.createIndex('ownerId', 'ownerId', { unique: false });
      docStore.createIndex('updatedAt', 'updatedAt', { unique: false });
    }
    if (!db.objectStoreNames.contains('preferences')) {
      db.createObjectStore('preferences', { keyPath: 'key' });
    }
  }

  // v2 stores for E2 (Offline Persistence & Queue Engine)
  if (oldVersion < 2) {
    if (!db.objectStoreNames.contains('opLog')) {
      const opStore = db.createObjectStore('opLog', { keyPath: 'opKey' });
      opStore.createIndex('byDocId', 'docId', { unique: false });
      opStore.createIndex('byDocSiteSeq', ['docId', 'site', 'seq'], { unique: true });
      opStore.createIndex('byUserId', 'userId', { unique: false });
    }

    if (!db.objectStoreNames.contains('syncState')) {
      const syncStore = db.createObjectStore('syncState', { keyPath: 'stateKey' });
      syncStore.createIndex('byDocId', 'docId', { unique: false });
      syncStore.createIndex('byServerId', 'serverId', { unique: false });
    }

    if (!db.objectStoreNames.contains('snapshots')) {
      const snapStore = db.createObjectStore('snapshots', { keyPath: 'docId' });
      snapStore.createIndex('byCreatedAt', 'createdAt', { unique: false });
    }

    if (!db.objectStoreNames.contains('metrics')) {
      const metricsStore = db.createObjectStore('metrics', {
        keyPath: 'id',
        autoIncrement: true,
      });
      metricsStore.createIndex('byDocId', 'docId', { unique: false });
      metricsStore.createIndex('byServer', 'server', { unique: false });
    }
  }
}

/**
 * Opens (or returns the cached) IndexedDB connection.
 * Passing a custom name or resetting via `resetDbForTesting` supports isolated tests.
 */
export function getDb(name = currentDbName) {
  if (!dbPromise || name !== currentDbName) {
    currentDbName = name;
    dbPromise = openDB(name, DB_VERSION, {
      upgrade(db, oldVersion) {
        upgradeSchema(db, oldVersion);
      },
    }).catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

export async function resetDbForTesting(deleteDatabase = false) {
  const nameToDelete = currentDbName;
  if (dbPromise) {
    try {
      const db = await dbPromise;
      db.close();
    } catch {
      // Ignore errors when closing a failed connection
    }
    dbPromise = null;
  }
  if (deleteDatabase && typeof indexedDB !== 'undefined') {
    await new Promise((resolve) => {
      const req = indexedDB.deleteDatabase(nameToDelete);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  }
  currentDbName = DB_NAME;
}

export async function cacheDocument(doc) {
  if (!doc?.id) return null;
  const db = await getDb();
  const existing = await db.get('documents', doc.id);
  const now = new Date().toISOString();
  const merged = {
    ...existing,
    ...doc,
    documentId: doc.id,
    cachedAt: now,
    lastAccessedAt: now,
  };
  await db.put('documents', merged);
  return merged;
}

export async function cacheDocuments(docs) {
  if (!Array.isArray(docs) || docs.length === 0) return;
  const db = await getDb();
  const tx = db.transaction('documents', 'readwrite');
  const now = new Date().toISOString();
  for (const doc of docs) {
    if (!doc?.id) continue;
    const existing = await tx.store.get(doc.id);
    await tx.store.put({
      ...existing,
      ...doc,
      documentId: doc.id,
      cachedAt: now,
      lastAccessedAt: existing?.lastAccessedAt || now,
    });
  }
  await tx.done;
}

export async function getCachedDocument(id) {
  if (!id) return null;
  const db = await getDb();
  return (await db.get('documents', id)) ?? null;
}

export async function getCachedDocuments(ownerId) {
  const db = await getDb();
  const all = ownerId
    ? await db.getAllFromIndex('documents', 'ownerId', ownerId)
    : await db.getAll('documents');
  return all.sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
}

export async function removeCachedDocument(id) {
  if (!id) return;
  const db = await getDb();
  await db.delete('documents', id);
}

export async function clearAllCachedDocuments() {
  const db = await getDb();
  await db.clear('documents');
}

export async function getPreference(key, fallback = null) {
  try {
    const db = await getDb();
    const record = await db.get('preferences', key);
    return record ? record.value : fallback;
  } catch {
    return fallback;
  }
}

export async function setPreference(key, value) {
  const db = await getDb();
  await db.put('preferences', { key, value, updatedAt: new Date().toISOString() });
}
