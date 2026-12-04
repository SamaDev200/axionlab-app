const DB_NAME = 'tactical_field_command_db';
const DB_VERSION = 1;
const MAX_RECORDS_PER_TYPE = 50000;
export const DEFAULT_AZURE_CLIENT_ID = '9a9abc53-de0f-4906-b8ec-cdb166467af6';

export function createId(prefix = 'id') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

export function sanitizeText(value, maxLen = 500) {
  if (value === null || value === undefined) {
    return '';
  }
  const str = String(value).replace(/\r\n/g, '\n').trim();
  return str.length > maxLen ? str.slice(0, maxLen) : str;
}

function sanitizeId(value) {
  if (typeof value !== 'string') {
    return '';
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128) {
    return '';
  }
  if (trimmed === '__proto__' || trimmed === 'constructor' || trimmed === 'prototype') {
    return '';
  }
  return trimmed;
}

function toTimestamp(value, fallback = 0) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return fallback;
}

function toNullableTimestamp(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return null;
}

export function normalizeDistrict(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const id = sanitizeId(raw.id);
  if (!id) {
    return null;
  }
  const updatedAt = toTimestamp(raw.updatedAt, -1);
  if (updatedAt < 0) {
    return null;
  }
  return {
    id,
    name: sanitizeText(raw.name, 160) || 'Nomsiz Tuman',
    updatedAt,
    deletedAt: toNullableTimestamp(raw.deletedAt)
  };
}

export function normalizePost(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const id = sanitizeId(raw.id);
  const districtId = sanitizeId(raw.districtId);
  if (!id || !districtId) {
    return null;
  }
  const updatedAt = toTimestamp(raw.updatedAt, -1);
  if (updatedAt < 0) {
    return null;
  }
  return {
    id,
    districtId,
    name: sanitizeText(raw.name, 180) || 'Nomsiz Post',
    location: sanitizeText(raw.location, 300),
    coordinates: sanitizeText(raw.coordinates, 120),
    updatedAt,
    deletedAt: toNullableTimestamp(raw.deletedAt)
  };
}

export function normalizeDevice(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const id = sanitizeId(raw.id);
  const postId = sanitizeId(raw.postId);
  if (!id || !postId) {
    return null;
  }
  const updatedAt = toTimestamp(raw.updatedAt, -1);
  if (updatedAt < 0) {
    return null;
  }
  const sortOrder =
    typeof raw.sortOrder === 'number' && Number.isFinite(raw.sortOrder)
      ? Math.floor(raw.sortOrder)
      : 0;

  return {
    id,
    postId,
    sortOrder,
    name: sanitizeText(raw.name, 160) || 'Qurilma',
    ip: sanitizeText(raw.ip, 120),
    note: sanitizeText(raw.note, 2000),
    updatedAt,
    deletedAt: toNullableTimestamp(raw.deletedAt)
  };
}

export function validateRemotePayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error("OneDrive ma'lumot formati noto'g'ri (obyekt kutilgan).");
  }
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) {
    throw new Error(`Qo'llab-quvvatlanmaydigan schema versiyasi: ${String(raw.schemaVersion)}`);
  }
  if (!Array.isArray(raw.districts) || !Array.isArray(raw.posts) || !Array.isArray(raw.devices)) {
    throw new Error("OneDrive JSON faylida districts/posts/devices massivlari topilmadi.");
  }
  if (
    raw.districts.length > MAX_RECORDS_PER_TYPE ||
    raw.posts.length > MAX_RECORDS_PER_TYPE ||
    raw.devices.length > MAX_RECORDS_PER_TYPE
  ) {
    throw new Error("OneDrive faylidagi yozuvlar soni ruxsat etilgan chegaradan oshib ketgan.");
  }

  const districts = [];
  for (const item of raw.districts) {
    const normalized = normalizeDistrict(item);
    if (!normalized) {
      throw new Error("OneDrive faylida noto'g'ri district yozuvi aniqlandi.");
    }
    districts.push(normalized);
  }

  const posts = [];
  for (const item of raw.posts) {
    const normalized = normalizePost(item);
    if (!normalized) {
      throw new Error("OneDrive faylida noto'g'ri post yozuvi aniqlandi.");
    }
    posts.push(normalized);
  }

  const devices = [];
  for (const item of raw.devices) {
    const normalized = normalizeDevice(item);
    if (!normalized) {
      throw new Error("OneDrive faylida noto'g'ri device yozuvi aniqlandi.");
    }
    devices.push(normalized);
  }

  return {
    schemaVersion: 1,
    exportedAt: toTimestamp(raw.exportedAt, Date.now()),
    districts,
    posts,
    devices
  };
}

function pickLwwWinner(a, b) {
  if (a.updatedAt !== b.updatedAt) {
    return a.updatedAt > b.updatedAt ? a : b;
  }
  const aDel = a.deletedAt ?? 0;
  const bDel = b.deletedAt ?? 0;
  if (aDel !== bDel) {
    return aDel > bDel ? a : b;
  }
  const aCanon = JSON.stringify(a);
  const bCanon = JSON.stringify(b);
  return aCanon >= bCanon ? a : b;
}

export function mergeRecordLists(localList, remoteList, normalizer) {
  const byId = new Map();

  for (const raw of localList || []) {
    const item = normalizer(raw);
    if (!item) continue;
    const prev = byId.get(item.id);
    byId.set(item.id, prev ? pickLwwWinner(prev, item) : item);
  }

  for (const raw of remoteList || []) {
    const item = normalizer(raw);
    if (!item) continue;
    const prev = byId.get(item.id);
    byId.set(item.id, prev ? pickLwwWinner(prev, item) : item);
  }

  return Array.from(byId.values()).sort((x, y) => x.id.localeCompare(y.id));
}

export function getActiveHierarchyCounts(dataset) {
  const districts = (dataset?.districts || []).filter((d) => d.deletedAt === null);
  const activeDistrictIds = new Set(districts.map((d) => d.id));
  const posts = (dataset?.posts || []).filter(
    (p) => p.deletedAt === null && activeDistrictIds.has(p.districtId)
  );
  const activePostIds = new Set(posts.map((p) => p.id));
  const devices = (dataset?.devices || []).filter(
    (dev) => dev.deletedAt === null && activePostIds.has(dev.postId)
  );
  return {
    districts: districts.length,
    posts: posts.length,
    devices: devices.length
  };
}

export function mergeDatasets(localDataset, remoteDataset) {
  const local = localDataset || { districts: [], posts: [], devices: [] };
  const remote = remoteDataset || { districts: [], posts: [], devices: [] };

  return {
    schemaVersion: 1,
    exportedAt: Date.now(),
    districts: mergeRecordLists(local.districts, remote.districts, normalizeDistrict),
    posts: mergeRecordLists(local.posts, remote.posts, normalizePost),
    devices: mergeRecordLists(local.devices, remote.devices, normalizeDevice)
  };
}

/* ---------------- IndexedDB Persistence ---------------- */

let dbPromise = null;

export function openDatabase() {
  if (dbPromise) {
    return dbPromise;
  }
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('districts')) {
        db.createObjectStore('districts', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('posts')) {
        const postStore = db.createObjectStore('posts', { keyPath: 'id' });
        postStore.createIndex('by_districtId', 'districtId', { unique: false });
      }
      if (!db.objectStoreNames.contains('devices')) {
        const devStore = db.createObjectStore('devices', { keyPath: 'id' });
        devStore.createIndex('by_postId', 'postId', { unique: false });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB ochilmadi.'));
  });
  return dbPromise;
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB so‘rov xatosi.'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB tranzaksiya xatosi.'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB tranzaksiya bekor qilindi.'));
  });
}

async function bumpPendingInTx(metaStore, delta = 1) {
  const [existingPending, existingRev] = await Promise.all([
    reqToPromise(metaStore.get('pendingChanges')),
    reqToPromise(metaStore.get('localRev'))
  ]);
  const currentPending =
    existingPending && typeof existingPending.value === 'number' ? existingPending.value : 0;
  const currentRev =
    existingRev && typeof existingRev.value === 'number' ? existingRev.value : 0;
  await Promise.all([
    reqToPromise(metaStore.put({ key: 'pendingChanges', value: currentPending + delta })),
    reqToPromise(metaStore.put({ key: 'localRev', value: currentRev + 1 }))
  ]);
}

export async function getMeta(key, defaultValue = null) {
  const db = await openDatabase();
  const tx = db.transaction('meta', 'readonly');
  const rec = await reqToPromise(tx.objectStore('meta').get(key));
  return rec ? rec.value : defaultValue;
}

export async function setMeta(key, value) {
  const db = await openDatabase();
  const tx = db.transaction('meta', 'readwrite');
  tx.objectStore('meta').put({ key, value });
  await txDone(tx);
}

export async function getAppMeta() {
  const db = await openDatabase();
  const tx = db.transaction('meta', 'readonly');
  const store = tx.objectStore('meta');
  const all = await reqToPromise(store.getAll());
  const map = Object.create(null);
  for (const item of all) {
    map[item.key] = item.value;
  }
  return {
    clientId:
      typeof map.clientId === 'string' && map.clientId.trim()
        ? map.clientId.trim()
        : DEFAULT_AZURE_CLIENT_ID,
    syncPassphrase: typeof map.syncPassphrase === 'string' ? map.syncPassphrase : '',
    lastSyncedAt: typeof map.lastSyncedAt === 'number' ? map.lastSyncedAt : null,
    pendingChanges: typeof map.pendingChanges === 'number' ? map.pendingChanges : 0,
    localRev: typeof map.localRev === 'number' ? map.localRev : 0,
    authState: map.authState && typeof map.authState === 'object' ? map.authState : null
  };
}

export async function resetSyncState(syncedAt = Date.now()) {
  const db = await openDatabase();
  const tx = db.transaction('meta', 'readwrite');
  const store = tx.objectStore('meta');
  store.put({ key: 'pendingChanges', value: 0 });
  store.put({ key: 'lastSyncedAt', value: syncedAt });
  await txDone(tx);
}

export async function getAllData() {
  const db = await openDatabase();
  const tx = db.transaction(['districts', 'posts', 'devices'], 'readonly');
  const [districts, posts, devices] = await Promise.all([
    reqToPromise(tx.objectStore('districts').getAll()),
    reqToPromise(tx.objectStore('posts').getAll()),
    reqToPromise(tx.objectStore('devices').getAll())
  ]);
  return {
    schemaVersion: 1,
    exportedAt: Date.now(),
    districts,
    posts,
    devices
  };
}

export async function saveDistrict({ id = null, name }) {
  const cleanName = sanitizeText(name, 160);
  if (!cleanName) {
    throw new Error('Tuman nomi bo‘sh bo‘lishi mumkin emas.');
  }
  const db = await openDatabase();
  const tx = db.transaction(['districts', 'meta'], 'readwrite');
  const store = tx.objectStore('districts');
  const now = Date.now();
  const record = {
    id: id || createId('dist'),
    name: cleanName,
    updatedAt: now,
    deletedAt: null
  };
  store.put(record);
  await bumpPendingInTx(tx.objectStore('meta'), 1);
  await txDone(tx);
  return record;
}

export async function softDeleteDistrict(districtId) {
  const db = await openDatabase();
  const tx = db.transaction(['districts', 'posts', 'devices', 'meta'], 'readwrite');
  const distStore = tx.objectStore('districts');
  const postStore = tx.objectStore('posts');
  const devStore = tx.objectStore('devices');
  const now = Date.now();

  const dist = await reqToPromise(distStore.get(districtId));
  if (dist && dist.deletedAt === null) {
    distStore.put({ ...dist, updatedAt: now, deletedAt: now });
  }

  const posts = await reqToPromise(postStore.index('by_districtId').getAll(districtId));
  for (const post of posts) {
    if (post.deletedAt === null) {
      postStore.put({ ...post, updatedAt: now, deletedAt: now });
    }
    const devs = await reqToPromise(devStore.index('by_postId').getAll(post.id));
    for (const dev of devs) {
      if (dev.deletedAt === null) {
        devStore.put({ ...dev, updatedAt: now, deletedAt: now });
      }
    }
  }

  await bumpPendingInTx(tx.objectStore('meta'), 1);
  await txDone(tx);
}

export async function savePostWithDevices(postInput, deviceDrafts = null) {
  const cleanName = sanitizeText(postInput.name, 180);
  if (!cleanName) {
    throw new Error('Post nomi bo‘sh bo‘lishi mumkin emas.');
  }
  if (!postInput.districtId) {
    throw new Error('Tuman tanlanmagan.');
  }

  const db = await openDatabase();
  const tx = db.transaction(['posts', 'devices', 'meta'], 'readwrite');
  const postStore = tx.objectStore('posts');
  const devStore = tx.objectStore('devices');
  const now = Date.now();

  const postId = postInput.id || createId('post');
  const postRecord = {
    id: postId,
    districtId: postInput.districtId,
    name: cleanName,
    location: sanitizeText(postInput.location, 300),
    coordinates: sanitizeText(postInput.coordinates, 120),
    updatedAt: now,
    deletedAt: null
  };
  postStore.put(postRecord);

  if (Array.isArray(deviceDrafts)) {
    deviceDrafts.forEach((draft, idx) => {
      const devName = sanitizeText(draft.name, 160) || `Qurilma ${idx + 1}`;
      const devIp = sanitizeText(draft.ip, 120);
      const devNote = sanitizeText(draft.note, 2000);
      const devRecord = {
        id: draft.id || createId('dev'),
        postId,
        sortOrder: typeof draft.sortOrder === 'number' ? draft.sortOrder : idx,
        name: devName,
        ip: devIp,
        note: devNote,
        updatedAt: now,
        deletedAt: null
      };
      devStore.put(devRecord);
    });
  }

  await bumpPendingInTx(tx.objectStore('meta'), 1);
  await txDone(tx);
  return postRecord;
}

export async function softDeletePost(postId) {
  const db = await openDatabase();
  const tx = db.transaction(['posts', 'devices', 'meta'], 'readwrite');
  const postStore = tx.objectStore('posts');
  const devStore = tx.objectStore('devices');
  const now = Date.now();

  const post = await reqToPromise(postStore.get(postId));
  if (post && post.deletedAt === null) {
    postStore.put({ ...post, updatedAt: now, deletedAt: now });
  }
  const devs = await reqToPromise(devStore.index('by_postId').getAll(postId));
  for (const dev of devs) {
    if (dev.deletedAt === null) {
      devStore.put({ ...dev, updatedAt: now, deletedAt: now });
    }
  }

  await bumpPendingInTx(tx.objectStore('meta'), 1);
  await txDone(tx);
}

export async function saveDevice(deviceInput) {
  const cleanName = sanitizeText(deviceInput.name, 160);
  if (!cleanName) {
    throw new Error('Qurilma nomi bo‘sh bo‘lishi mumkin emas.');
  }
  if (!deviceInput.postId) {
    throw new Error('Post tanlanmagan.');
  }

  const db = await openDatabase();
  const tx = db.transaction(['devices', 'meta'], 'readwrite');
  const devStore = tx.objectStore('devices');
  const now = Date.now();

  let sortOrder = deviceInput.sortOrder;
  if (typeof sortOrder !== 'number') {
    const existingForPost = await reqToPromise(devStore.index('by_postId').getAll(deviceInput.postId));
    sortOrder = existingForPost.length;
  }

  const record = {
    id: deviceInput.id || createId('dev'),
    postId: deviceInput.postId,
    sortOrder,
    name: cleanName,
    ip: sanitizeText(deviceInput.ip, 120),
    note: sanitizeText(deviceInput.note, 2000),
    updatedAt: now,
    deletedAt: null
  };
  devStore.put(record);
  await bumpPendingInTx(tx.objectStore('meta'), 1);
  await txDone(tx);
  return record;
}

export async function updateDeviceNote(deviceId, noteText) {
  const cleanNote = sanitizeText(noteText, 2000);
  const db = await openDatabase();
  const tx = db.transaction(['devices', 'meta'], 'readwrite');
  const devStore = tx.objectStore('devices');
  const existing = await reqToPromise(devStore.get(deviceId));
  if (!existing || existing.deletedAt !== null) {
    await txDone(tx);
    return null;
  }
  if (existing.note === cleanNote) {
    await txDone(tx);
    return existing;
  }
  const updated = {
    ...existing,
    note: cleanNote,
    updatedAt: Date.now()
  };
  devStore.put(updated);
  await bumpPendingInTx(tx.objectStore('meta'), 1);
  await txDone(tx);
  return updated;
}

export async function softDeleteDevice(deviceId) {
  const db = await openDatabase();
  const tx = db.transaction(['devices', 'meta'], 'readwrite');
  const devStore = tx.objectStore('devices');
  const existing = await reqToPromise(devStore.get(deviceId));
  if (existing && existing.deletedAt === null) {
    const now = Date.now();
    devStore.put({ ...existing, updatedAt: now, deletedAt: now });
    await bumpPendingInTx(tx.objectStore('meta'), 1);
  }
  await txDone(tx);
}

export async function importParsedInventory(parsed) {
  const db = await openDatabase();
  const tx = db.transaction(['districts', 'posts', 'devices', 'meta'], 'readwrite');
  const distStore = tx.objectStore('districts');
  const postStore = tx.objectStore('posts');
  const devStore = tx.objectStore('devices');
  const existingDistricts = await reqToPromise(distStore.getAll());

  const activeDistByName = new Map();
  for (const d of existingDistricts) {
    if (d.deletedAt === null) {
      activeDistByName.set(d.name.toLowerCase(), d);
    }
  }

  const now = Date.now();
  const districtIdRemap = new Map();
  let addedCount = 0;

  for (const d of parsed.districts) {
    const existing = activeDistByName.get(d.name.toLowerCase());
    if (existing) {
      districtIdRemap.set(d.id, existing.id);
    } else {
      const newId = createId('dist');
      districtIdRemap.set(d.id, newId);
      const rec = { id: newId, name: sanitizeText(d.name, 160), updatedAt: now, deletedAt: null };
      distStore.put(rec);
      activeDistByName.set(rec.name.toLowerCase(), rec);
      addedCount += 1;
    }
  }

  const postIdRemap = new Map();
  for (const p of parsed.posts) {
    const mappedDistrictId = districtIdRemap.get(p.districtId);
    if (!mappedDistrictId) continue;
    const newPostId = createId('post');
    postIdRemap.set(p.id, newPostId);
    postStore.put({
      id: newPostId,
      districtId: mappedDistrictId,
      name: sanitizeText(p.name, 180),
      location: sanitizeText(p.location, 300),
      coordinates: sanitizeText(p.coordinates, 120),
      updatedAt: now,
      deletedAt: null
    });
    addedCount += 1;
  }

  for (const dev of parsed.devices) {
    const mappedPostId = postIdRemap.get(dev.postId);
    if (!mappedPostId) continue;
    devStore.put({
      id: createId('dev'),
      postId: mappedPostId,
      sortOrder: dev.sortOrder,
      name: sanitizeText(dev.name, 160),
      ip: sanitizeText(dev.ip, 120),
      note: sanitizeText(dev.note, 2000),
      updatedAt: now,
      deletedAt: null
    });
    addedCount += 1;
  }

  if (addedCount > 0) {
    await bumpPendingInTx(tx.objectStore('meta'), addedCount);
  }
  await txDone(tx);
  return { addedCount };
}

export async function commitSyncMerge(syncStartRev, dataset) {
  const validated = validateRemotePayload(dataset);
  const db = await openDatabase();
  const tx = db.transaction(['districts', 'posts', 'devices', 'meta'], 'readwrite');
  const distStore = tx.objectStore('districts');
  const postStore = tx.objectStore('posts');
  const devStore = tx.objectStore('devices');
  const metaStore = tx.objectStore('meta');

  const [revRec, pendingRec] = await Promise.all([
    reqToPromise(metaStore.get('localRev')),
    reqToPromise(metaStore.get('pendingChanges'))
  ]);
  const currentRev = revRec && typeof revRec.value === 'number' ? revRec.value : 0;
  const currentPending =
    pendingRec && typeof pendingRec.value === 'number' ? pendingRec.value : 0;

  let finalDataset = validated;
  let hadConcurrentLocalEdits = false;

  if (currentRev !== syncStartRev) {
    hadConcurrentLocalEdits = true;
    const [curDist, curPosts, curDevs] = await Promise.all([
      reqToPromise(distStore.getAll()),
      reqToPromise(postStore.getAll()),
      reqToPromise(devStore.getAll())
    ]);
    finalDataset = mergeDatasets(
      { districts: curDist, posts: curPosts, devices: curDevs },
      validated
    );
  }

  distStore.clear();
  postStore.clear();
  devStore.clear();

  for (const d of finalDataset.districts) distStore.put(d);
  for (const p of finalDataset.posts) postStore.put(p);
  for (const dev of finalDataset.devices) devStore.put(dev);

  metaStore.put({
    key: 'pendingChanges',
    value: hadConcurrentLocalEdits ? Math.max(1, currentPending) : 0
  });
  metaStore.put({ key: 'lastSyncedAt', value: Date.now() });

  await txDone(tx);
  return { dataset: finalDataset, hadConcurrentLocalEdits };
}

export async function replaceAllFromSync(dataset) {
  const validated = validateRemotePayload(dataset);
  const db = await openDatabase();
  const tx = db.transaction(['districts', 'posts', 'devices', 'meta'], 'readwrite');
  const distStore = tx.objectStore('districts');
  const postStore = tx.objectStore('posts');
  const devStore = tx.objectStore('devices');
  const metaStore = tx.objectStore('meta');

  distStore.clear();
  postStore.clear();
  devStore.clear();

  for (const d of validated.districts) distStore.put(d);
  for (const p of validated.posts) postStore.put(p);
  for (const dev of validated.devices) devStore.put(dev);

  metaStore.put({ key: 'pendingChanges', value: 0 });
  metaStore.put({ key: 'lastSyncedAt', value: Date.now() });

  await txDone(tx);
  return validated;
}
