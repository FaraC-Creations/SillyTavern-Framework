/**
 * Settings (decisions D10, D17–D19).
 *
 * - Framework defaults: set in the Extension Framework drawer, used by every extension.
 * - Per-extension values: an extension's drawer shows the same settings with
 *   "Use framework default". Unticked, that extension keeps its own value.
 * - Synced settings live in settings.json (extension_settings.stFramework). Only what the
 *   user changed is stored, so improved defaults reach everyone who never changed them (D18).
 * - Per-device settings (UI size, window positions, read-aloud volume) live in this browser's
 *   localStorage (D10): a phone and a monitor need different ones.
 * - The toast duration is framework-only (D29).
 */
import { ctx } from '../st.js';
import { clamp, local } from './util.js';

const MODULE = 'stFramework';
const DEVICE_KEY = 'stFramework.device.v1';

export const SCALE_MIN = 0.5;
export const SCALE_MAX = 2;

/** Settings every extension shares, with their defaults. */
export const SHARED = Object.freeze({
    scale: { default: 1, device: true, label: 'Interface size' },
    reasoningMode: { default: 'off', label: 'Reasoning' },
    profileId: { default: '', label: 'Connection' },
    reviewBeforePosting: { default: true, label: 'Review before posting' },
    // Reasoning (framework default, or an extension's own; chat replies use the framework default).
    reasoningExtra: { default: 400, label: 'Extra tokens for reasoning' },
    reasoningContinues: { default: 0, label: 'Continue unfinished reasoning' },
    retryAfterReasoning: { default: true, label: 'Retry after failed reasoning' },
    reasoningCutoff: { default: 15, label: 'Retry when little room is left after reasoning (%)' },
});

/** The reasoning settings an extension can set for itself (besides the reasoning mode). */
export const REASONING_KEYS = Object.freeze(['reasoningExtra', 'reasoningContinues', 'retryAfterReasoning', 'reasoningCutoff']);

/** Framework-only settings. */
export const GLOBAL = Object.freeze({
    toastScale: 1,          // 0 (no toasts) … 3 × duration
    chatReasoningRetry: false, // continues, retry and cutoff (framework defaults) for ordinary chat messages (SillyTavern's own replies)
    // Stalled responses (seconds; 0 = never): no data yet, data stopped coming, no streaming.
    stallFirst: 180,
    stallQuiet: 60,
    stallTotal: 300,
    stallAction: 'retry',   // 'retry' (once, then stop) or 'stop'
    jsonUnsupported: {},    // connections that refused JSON mode: { key: true }
    dockOrder: [],          // ids of bars above the chat input, top to bottom
    dockHidden: [],         // ids of bars the user hid
    inputOrder: [],         // ids of buttons right of the wand, left to right
});

const listeners = new Set();

/** Called whenever a setting changes: fn({ ext, key }). ext is null for framework defaults. */
export function onSettingsChanged(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

function emit(ext, key) {
    for (const fn of [...listeners]) {
        try { fn({ ext, key }); } catch (error) { console.warn('[Extension Framework]', error); }
    }
    document.dispatchEvent(new CustomEvent('stframework:settings', { detail: { ext, key } }));
}

/** The synced settings object (created on first use; holds only changed values). */
function synced() {
    const all = ctx().extensionSettings;
    all[MODULE] ??= {};
    const s = all[MODULE];
    s.defaults ??= {};
    s.ext ??= {};
    return s;
}

function save() {
    ctx().saveSettingsDebounced?.();
}

let deviceCache = null;
function device() {
    if (!deviceCache) {
        deviceCache = local.get(DEVICE_KEY, {}) || {};
        deviceCache.defaults ??= {};
        deviceCache.ext ??= {};
        deviceCache.windows ??= {};
        deviceCache.flags ??= {};
    }
    return deviceCache;
}
function saveDevice() {
    local.set(DEVICE_KEY, device());
}

const storeFor = (key) => (SHARED[key]?.device ? device() : synced());

/** Normalises a value for a shared setting. */
function clean(key, value) {
    if (key === 'scale') return clamp(value, SCALE_MIN, SCALE_MAX);
    if (key === 'reasoningMode') return ['off', 'low', 'chat'].includes(value) ? value : 'off';
    if (key === 'reviewBeforePosting') return !!value;
    if (key === 'profileId') return String(value ?? '');
    if (key === 'reasoningExtra' || key === 'reasoningContinues') return Math.max(0, Math.round(Number(value) || 0));
    if (key === 'retryAfterReasoning') return value !== false;
    if (key === 'reasoningCutoff') return clamp(Math.round(Number(value) || 0), 0, 100);
    return value;
}

/** The framework default for a shared setting. */
export function getDefault(key) {
    const s = storeFor(key);
    return Object.hasOwn(s.defaults, key) ? s.defaults[key] : SHARED[key].default;
}

export function setDefault(key, value) {
    const s = storeFor(key);
    const v = clean(key, value);
    if (v === SHARED[key].default) delete s.defaults[key];
    else s.defaults[key] = v;
    if (SHARED[key].device) saveDevice(); else save();
    emit(null, key);
}

/** Whether an extension follows the framework default for a setting. */
export function usesDefault(ext, key) {
    return !Object.hasOwn(storeFor(key).ext[ext] ?? {}, key);
}

/** The value an extension uses: its own, or the framework default (no extension: the default). */
export function get(ext, key) {
    if (!SHARED[key]) throw new Error(`Extension Framework: unknown shared setting "${key}".`);
    if (ext === null || ext === undefined || ext === '') return getDefault(key);
    const own = storeFor(key).ext[ext];
    return own && Object.hasOwn(own, key) ? own[key] : getDefault(key);
}

/** Gives an extension its own value (pass undefined to follow the framework default again). */
export function set(ext, key, value) {
    const s = storeFor(key);
    if (value === undefined) {
        if (s.ext[ext]) {
            delete s.ext[ext][key];
            if (!Object.keys(s.ext[ext]).length) delete s.ext[ext];
        }
    } else {
        s.ext[ext] ??= {};
        s.ext[ext][key] = clean(key, value);
    }
    if (SHARED[key].device) saveDevice(); else save();
    emit(ext, key);
}

/** A framework-only setting. */
export function getGlobal(key) {
    const s = synced();
    return Object.hasOwn(s, key) ? s[key] : structuredClone(GLOBAL[key]);
}

export function setGlobal(key, value) {
    const s = synced();
    if (JSON.stringify(value) === JSON.stringify(GLOBAL[key])) delete s[key];
    else s[key] = value;
    save();
    emit(null, key);
}

/* ------------------------------------------------------------- per device -- */

/** Saved geometry of a window kind on this device: { x, y, w, h }. */
export function windowGeometry(id) {
    return device().windows[id] ?? {};
}

export function setWindowGeometry(id, patch) {
    const all = device().windows;
    const next = { ...(all[id] ?? {}), ...patch };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    if (Object.keys(next).length) all[id] = next;
    else delete all[id];
    saveDevice();
}

/** Forgets every saved window position and size on this device. */
export function resetWindowGeometry(prefix = '') {
    const all = device().windows;
    for (const id of Object.keys(all)) if (id.startsWith(prefix)) delete all[id];
    saveDevice();
    emit(null, 'windows');
}

/** Small per-device values for other modules (read-aloud volume and the like). */
export function deviceValue(key, fallback = null) {
    return Object.hasOwn(device().flags, key) ? device().flags[key] : fallback;
}

export function setDeviceValue(key, value) {
    device().flags[key] = value;
    saveDevice();
}
