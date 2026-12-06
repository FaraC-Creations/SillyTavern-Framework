/**
 * Storage that survives SillyTavern being open on several devices (decision D20).
 *
 * SillyTavern's settings file is saved whole by whichever browser saves last, so data kept
 * there can be overwritten by another device's older copy. A store is a separate file in the
 * user's files folder (data/<user>/user/files/<file>). Every save reads the server's copy
 * first and merges record by record:
 * - only records changed on this device are written; the newest change wins;
 * - deletions are remembered (for 60 days), so an older copy elsewhere can't bring a record back;
 * - a save that overwrites a record another device changed after this one last saw it keeps
 *   that version as a backup, which the extension can offer to restore (RPG Kit's approach).
 * If the file can't be read, a copy kept in settings.json is used until it can.
 *
 * Records are grouped in collections: store.set('drafts', id, value).
 */
import { ctx } from '../st.js';
import { LOG, toBase64, local } from './util.js';

const TOMBSTONE_MS = 60 * 864e5;
const BACKUP_KEY = 'stFramework';

const now = () => Date.now();
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

/** This browser, so a device doesn't treat its own saves as someone else's. */
export const DEVICE = (() => {
    let id = local.get('stFramework.deviceId');
    if (!id) {
        id = `${now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        local.set('stFramework.deviceId', id);
    }
    const ua = globalThis.navigator?.userAgent ?? '';
    const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iOS/i.test(ua) ? 'iOS' : /Mac/i.test(ua) ? 'Mac' : /Windows/i.test(ua) ? 'Windows' : /Linux/i.test(ua) ? 'Linux' : 'device';
    const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'browser';
    return Object.freeze({ id, label: `${browser} on ${os}` });
})();

export const emptyStore = () => ({ version: 2, collections: {}, deleted: {}, backups: {} });

/** Normalises a store read from the server (or anywhere else). */
export function sanitizeStore(raw) {
    const out = emptyStore();
    if (!raw || typeof raw !== 'object') return out;
    for (const [c, recs] of Object.entries(raw.collections ?? {})) {
        for (const [id, r] of Object.entries(recs ?? {})) {
            if (r && typeof r === 'object' && 'value' in r) (out.collections[c] ??= {})[id] = { value: r.value, at: Number(r.at) || 0, device: r.device ?? null };
        }
    }
    for (const [c, recs] of Object.entries(raw.deleted ?? {})) {
        for (const [id, d] of Object.entries(recs ?? {})) {
            if (d && typeof d === 'object') (out.deleted[c] ??= {})[id] = { at: Number(d.at) || 0, device: d.device ?? null };
        }
    }
    for (const [c, recs] of Object.entries(raw.backups ?? {})) {
        for (const [id, b] of Object.entries(recs ?? {})) {
            if (b && typeof b === 'object' && 'value' in b) (out.backups[c] ??= {})[id] = { value: b.value, at: Number(b.at) || 0, device: b.device ?? null, overwrittenAt: Number(b.overwrittenAt) || 0, overwrittenBy: b.overwrittenBy ?? null };
        }
    }
    return out;
}

const key = (c, id) => `${c}\u0000${id}`;
const split = (k) => k.split('\u0000');

/**
 * Merges this device's changes into the server's copy (pure).
 * @param {object} server @param {object} mine
 * @param {string[]} changed keys (collection\0id) changed on this device
 * @param {{id:string,label:string}} me @param {Record<string, number>} seenAt @param {number} at
 */
export function mergeStores(server, mine, changed, me, seenAt = {}, at = now()) {
    const out = sanitizeStore(server);
    const local = sanitizeStore(mine);
    for (const [c, recs] of Object.entries(local.backups)) {
        for (const [id, b] of Object.entries(recs)) {
            const theirs = out.backups[c]?.[id];
            if (!theirs || b.overwrittenAt > theirs.overwrittenAt) (out.backups[c] ??= {})[id] = b;
        }
    }
    for (const k of changed) {
        const [c, id] = split(k);
        const theirs = out.collections[c]?.[id];
        if (theirs && theirs.device?.id && theirs.device.id !== me.id && theirs.at > (seenAt[k] ?? 0)) {
            (out.backups[c] ??= {})[id] = { value: theirs.value, at: theirs.at, device: theirs.device, overwrittenAt: at, overwrittenBy: me };
        }
        const record = local.collections[c]?.[id];
        if (record) {
            (out.collections[c] ??= {})[id] = { value: record.value, at, device: me };
            if (out.deleted[c]) delete out.deleted[c][id];
        } else {
            if (out.collections[c]) delete out.collections[c][id];
            (out.deleted[c] ??= {})[id] = { at, device: me };
        }
    }
    for (const [c, recs] of Object.entries(out.deleted)) {
        for (const [id, d] of Object.entries(recs)) {
            if (at - d.at > TOMBSTONE_MS) { delete recs[id]; continue; }
            const r = out.collections[c]?.[id];
            if (r && r.at <= d.at) delete out.collections[c][id];
        }
    }
    return out;
}

const stores = new Map();

/**
 * Opens a store (once per file).
 * @param {object} o
 * @param {string} o.file File name in the user's files folder, e.g. 'myextension-store.json'.
 * @param {string} o.ext The extension (for messages).
 * @param {() => Promise<object|null>|object|null} [o.seed] Data to start from when there is no file yet:
 *   { collectionName: { id: value } }. Use it to move data from an older format.
 */
export function openStore({ file, ext, seed = null }) {
    if (stores.has(file)) return stores.get(file);
    const url = `/user/files/${file}`;
    let data = emptyStore();
    const seen = {};
    const dirty = new Set();
    const listeners = new Set();
    let saveTimer = null;
    let saving = Promise.resolve();
    let loaded = false;

    const backupSettings = () => {
        const all = ctx().extensionSettings;
        all[BACKUP_KEY] ??= {};
        all[BACKUP_KEY].storeBackups ??= {};
        return all[BACKUP_KEY].storeBackups;
    };
    const keepBackup = () => {
        try {
            backupSettings()[file] = data;
            ctx().saveSettingsDebounced?.();
        } catch { /* settings not ready */ }
    };
    const markSeen = () => {
        for (const [c, recs] of Object.entries(data.collections)) for (const [id, r] of Object.entries(recs)) seen[key(c, id)] = r.at;
    };
    const emit = () => {
        for (const fn of [...listeners]) {
            try { fn(); } catch (error) { console.warn(LOG, error); }
        }
    };

    async function readServer() {
        const response = await fetch(`${url}?t=${now()}`, { cache: 'no-store' });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`Reading ${file} failed (${response.status})`);
        return sanitizeStore(await response.json());
    }

    async function writeServer(store) {
        const response = await fetch('/api/files/upload', {
            method: 'POST',
            headers: ctx().getRequestHeaders(),
            body: JSON.stringify({ name: file, data: toBase64(JSON.stringify(store)) }),
        });
        if (!response.ok) throw new Error(`Saving ${file} failed (${response.status})`);
    }

    async function load() {
        try {
            const server = await readServer();
            if (server) {
                data = mergeStores(server, data, [...dirty], DEVICE, seen);
            } else {
                const initial = (await seed?.()) ?? {};
                const at = now();
                for (const [c, recs] of Object.entries(initial)) {
                    for (const [id, value] of Object.entries(recs ?? {})) {
                        if (value === undefined || value === null) continue;
                        (data.collections[c] ??= {})[id] = { value: clone(value), at, device: DEVICE };
                        dirty.add(key(c, id));
                    }
                }
                if (dirty.size) await flush();
            }
            loaded = true;
            markSeen();
            keepBackup();
        } catch (error) {
            console.warn(LOG, `${ext}: could not read ${file}; using the copy kept in settings for now.`, error);
            const copy = backupSettings()[file];
            if (copy) data = mergeStores(copy, data, [...dirty], DEVICE, seen);
        }
        emit();
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void refresh(); });
        window.addEventListener('focus', () => void refresh());
        window.addEventListener('pagehide', () => { if (saveTimer) void flush(); });
    }

    /** Takes in what other devices saved. Resolves to true when something changed. */
    async function refresh() {
        if (!loaded) return false;
        try {
            await saving;
            const server = await readServer();
            if (!server) return false;
            const before = JSON.stringify(data);
            for (const [c, recs] of Object.entries(server.collections)) {
                for (const [id, r] of Object.entries(recs)) {
                    if (dirty.has(key(c, id))) continue;
                    const mine = data.collections[c]?.[id];
                    if (!mine || mine.at < r.at) (data.collections[c] ??= {})[id] = r;
                }
            }
            for (const [c, recs] of Object.entries(data.collections)) {
                for (const id of Object.keys(recs)) {
                    if (dirty.has(key(c, id))) continue;
                    if (!server.collections[c]?.[id] && (server.deleted[c]?.[id]?.at ?? 0) >= (recs[id].at ?? 0)) delete recs[id];
                }
            }
            for (const [c, recs] of Object.entries(server.deleted)) data.deleted[c] = { ...(data.deleted[c] ?? {}), ...recs };
            data.backups = server.backups;
            markSeen();
            const changed = JSON.stringify(data) !== before;
            if (changed) { keepBackup(); emit(); }
            return changed;
        } catch (error) {
            console.warn(LOG, `${ext}: could not re-read ${file}`, error);
            return false;
        }
    }

    /** Saves now: read the server's copy, merge, write. Saves run one at a time. */
    function flush() {
        clearTimeout(saveTimer);
        saveTimer = null;
        saving = saving.then(async () => {
            if (!dirty.size) return;
            const keys = [...dirty];
            dirty.clear();
            try {
                const server = (await readServer()) ?? emptyStore();
                const merged = mergeStores(server, data, keys, DEVICE, seen);
                await writeServer(merged);
                data = merged;
                markSeen();
            } catch (error) {
                for (const k of keys) dirty.add(k);
                console.warn(LOG, `${ext}: could not save ${file}; it will be retried with the next change.`, error);
            }
            keepBackup();
        });
        return saving;
    }

    const schedule = () => {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => void flush(), 300);
    };

    const store = {
        file,
        ready: null,
        isReady: () => loaded,
        /** Every record of a collection: { id: value } (a copy). */
        all(c) {
            return Object.fromEntries(Object.entries(data.collections[c] ?? {}).map(([id, r]) => [id, r.value]));
        },
        get(c, id) {
            return data.collections[c]?.[id]?.value;
        },
        /** When a record last changed, and on which device: { at, device } or null. */
        info(c, id) {
            const r = data.collections[c]?.[id];
            return r ? { at: r.at, device: r.device } : null;
        },
        set(c, id, value) {
            (data.collections[c] ??= {})[id] = { value: clone(value), at: now(), device: DEVICE };
            if (data.deleted[c]) delete data.deleted[c][id];
            dirty.add(key(c, id));
            schedule();
        },
        remove(c, id) {
            if (!data.collections[c]?.[id]) return;
            delete data.collections[c][id];
            (data.deleted[c] ??= {})[id] = { at: now(), device: DEVICE };
            dirty.add(key(c, id));
            schedule();
        },
        /** Whether a record was deleted (and when). */
        deletedAt(c, id) {
            return data.deleted[c]?.[id]?.at ?? 0;
        },
        /** Deleted ids of a collection: { id: time }. */
        deletedAll(c) {
            return Object.fromEntries(Object.entries(data.deleted[c] ?? {}).map(([id, d]) => [id, d.at]));
        },
        /** Another device's version that a save from here overwrote, or null. */
        backup(c, id) {
            const b = data.backups[c]?.[id];
            const current = data.collections[c]?.[id];
            if (!b) return null;
            if (current?.device?.id && b.device?.id === current.device.id) return null;
            return { value: b.value, at: b.at, device: b.device, overwrittenAt: b.overwrittenAt, overwrittenBy: b.overwrittenBy };
        },
        /** Restores the backup; the version it replaces becomes the backup (so it can be undone). */
        async restoreBackup(c, id) {
            const b = store.backup(c, id);
            if (!b) return null;
            const current = data.collections[c]?.[id];
            if (current) (data.backups[c] ??= {})[id] = { value: current.value, at: current.at, device: current.device, overwrittenAt: now(), overwrittenBy: DEVICE };
            else delete data.backups[c]?.[id];
            store.set(c, id, b.value);
            seen[key(c, id)] = Number.MAX_SAFE_INTEGER; // this device's own doing: no new backup
            await flush();
            return b.value;
        },
        refresh,
        flush,
        /** Called after another device's changes arrive. Returns an unsubscribe function. */
        onChanged(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
    };
    store.ready = load();
    stores.set(file, store);
    return store;
}
