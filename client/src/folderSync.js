import { api } from './api';

const IDB_NAME = 'av_advertising_folder_sync';
const IDB_STORE = 'handles';
const IDB_KEY = 'monitored_folder';
const META_KEY = 'av_synced_folder_meta';
const SUPPORTED_EXT_RE = /\.(pdf|cdr|jpe?g|png|tiff?|psd|ai|eps|svg)$/i;

function openSyncDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      return reject(new Error('IndexedDB is unavailable'));
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed opening IndexedDB'));
  });
}

export async function saveDirectoryHandle(handle) {
  try {
    const db = await openSyncDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(handle, IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return true;
  } catch {
    return false;
  }
}

export async function loadDirectoryHandle() {
  try {
    const db = await openSyncDb();
    const handle = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return handle || null;
  } catch {
    return null;
  }
}

export function getSavedFolderMeta() {
  try {
    const raw = localStorage.getItem(META_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveFolderMeta(meta) {
  try {
    localStorage.setItem(META_KEY, JSON.stringify({ ...meta, updatedAt: Date.now() }));
  } catch {
    // ignore storage errors
  }
}

export async function clearSavedSyncedFolder() {
  try {
    localStorage.removeItem(META_KEY);
  } catch {
    // ignore storage errors
  }
  try {
    const db = await openSyncDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore IndexedDB errors
  }
}

export function resolveWatchLabel(preferredWatchFolder, folderName) {
  const trimmed = String(preferredWatchFolder || '').trim().replace(/[\\/]+$/, '');
  const base = trimmed.split(/[\\/]+/).pop() || '';
  if (trimmed && folderName && base.toLowerCase() === folderName.toLowerCase()) {
    return trimmed;
  }
  return folderName || trimmed || 'Selected Folder';
}

export async function collectFilesFromDirectoryHandle(dirHandle) {
  const files = [];
  const directories = [];

  async function walk(handle, prefix) {
    for await (const [name, entry] of handle.entries()) {
      if (!name || name.startsWith('.') || name.startsWith('~$')) continue;
      const rel = `${prefix}/${name}`;
      if (entry.kind === 'directory') {
        directories.push(rel);
        await walk(entry, rel);
      } else if (entry.kind === 'file' && SUPPORTED_EXT_RE.test(name)) {
        try {
          const file = await entry.getFile();
          files.push({
            relativePath: rel,
            size: file.size || 0,
            lastModified: file.lastModified || 0,
          });
        } catch {
          // Skip unreadable entry
        }
      }
    }
  }

  await walk(dirHandle, dirHandle.name);
  return { folderName: dirHandle.name, files, directories };
}

export async function pickDirectoryHandle() {
  if (typeof window === 'undefined' || typeof window.showDirectoryPicker !== 'function') {
    return { status: 'unsupported' };
  }
  try {
    const handle = await window.showDirectoryPicker({
      id: 'av-monitored-folder',
      mode: 'read',
    });
    return { status: 'ok', handle };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      return { status: 'cancelled' };
    }
    return { status: 'unsupported', error: err };
  }
}

export async function syncDirectoryHandleToServer(dirHandle, preferredWatchFolder = '') {
  const collected = await collectFilesFromDirectoryHandle(dirHandle);
  const watchLabel = resolveWatchLabel(preferredWatchFolder, collected.folderName);

  const res = await api.syncBrowserFiles({
    folderName: collected.folderName,
    watch_folder: watchLabel,
    files: collected.files,
    directories: collected.directories,
    allowEmpty: true,
  });

  await saveDirectoryHandle(dirHandle);
  const savedWatch = res.watchFolder || watchLabel;
  saveFolderMeta({
    folderName: collected.folderName,
    watchFolder: savedWatch,
    handlePersisted: true,
    lastSummary: res.summary,
  });

  return {
    synced: true,
    handlePersisted: true,
    folderName: collected.folderName,
    watchFolder: savedWatch,
    summary: res.summary,
  };
}

export async function syncInputFileListToServer(fileList, preferredWatchFolder = '') {
  const items = Array.from(fileList || []);
  if (items.length === 0) {
    return { synced: false, empty: true };
  }

  const firstRel = items[0].webkitRelativePath || items[0].name || '';
  const folderName = firstRel.includes('/') ? firstRel.split('/')[0] : 'Selected Folder';
  const watchLabel = resolveWatchLabel(preferredWatchFolder, folderName);

  const dirSet = new Set();
  const files = items.map((file) => {
    const rel = file.webkitRelativePath || file.name;
    const parts = rel.split('/');
    for (let i = 2; i < parts.length; i += 1) {
      dirSet.add(parts.slice(0, i).join('/'));
    }
    return {
      relativePath: rel,
      size: file.size || 0,
      lastModified: file.lastModified || 0,
    };
  });

  const res = await api.syncBrowserFiles({
    folderName,
    watch_folder: watchLabel,
    files,
    directories: Array.from(dirSet),
    allowEmpty: false,
  });

  const savedWatch = res.watchFolder || watchLabel;
  saveFolderMeta({
    folderName,
    watchFolder: savedWatch,
    handlePersisted: false,
    lastSummary: res.summary,
  });

  return {
    synced: true,
    handlePersisted: false,
    folderName,
    watchFolder: savedWatch,
    summary: res.summary,
  };
}

export async function resyncSavedFolder({ interactive = false, preferredWatchFolder = '' } = {}) {
  const handle = await loadDirectoryHandle();
  const meta = getSavedFolderMeta();
  if (!handle) {
    return { hasHandle: false, synced: false, meta };
  }

  try {
    let perm = typeof handle.queryPermission === 'function'
      ? await handle.queryPermission({ mode: 'read' })
      : 'granted';

    if (perm !== 'granted') {
      if (!interactive) {
        return {
          hasHandle: true,
          needsPermission: true,
          synced: false,
          folderName: handle.name,
          watchFolder: resolveWatchLabel(preferredWatchFolder || meta?.watchFolder, handle.name),
          meta,
        };
      }
      perm = typeof handle.requestPermission === 'function'
        ? await handle.requestPermission({ mode: 'read' })
        : 'denied';
      if (perm !== 'granted') {
        return {
          hasHandle: true,
          needsPermission: true,
          synced: false,
          folderName: handle.name,
          watchFolder: resolveWatchLabel(preferredWatchFolder || meta?.watchFolder, handle.name),
          meta,
        };
      }
    }

    const result = await syncDirectoryHandleToServer(
      handle,
      preferredWatchFolder || meta?.watchFolder || handle.name
    );
    return { hasHandle: true, needsPermission: false, ...result };
  } catch (err) {
    return {
      hasHandle: true,
      synced: false,
      folderName: handle.name,
      watchFolder: preferredWatchFolder || meta?.watchFolder || handle.name,
      error: err?.message || 'Unable to read saved folder on this PC.',
    };
  }
}
