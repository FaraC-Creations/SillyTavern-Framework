/**
 * Small helpers with no user interface.
 */

export const LOG = '[Extension Framework]';

let idCounter = 0;

/** A unique id for an element (labels, aria-describedby). */
export function domId(prefix = 'stf') {
    idCounter += 1;
    return `${prefix}_${Date.now().toString(36)}_${idCounter}`;
}

/** A random id for records. */
export function uid() {
    if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
    return 'id' + Date.now().toString(36) + Math.random().toString(36).slice(2);
}

/** Calls fn once calls have stopped for `ms`. Has flush(), cancel() and pending(). */
export function debounce(fn, ms) {
    let timer = null;
    const wrapped = (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => { timer = null; fn(...args); }, ms);
    };
    wrapped.flush = (...args) => {
        clearTimeout(timer);
        timer = null;
        return fn(...args);
    };
    wrapped.cancel = () => { clearTimeout(timer); timer = null; };
    wrapped.pending = () => timer !== null;
    return wrapped;
}

/** At most one call every `ms`; flush() applies the latest value now. */
export function throttle(fn, ms = 100) {
    let last = 0;
    let timer = null;
    let pending;
    const run = () => { timer = null; last = Date.now(); fn(pending); };
    const call = (value) => {
        pending = value;
        if (!timer) timer = setTimeout(run, Math.max(0, ms - (Date.now() - last)));
    };
    call.flush = () => { if (timer) { clearTimeout(timer); run(); } };
    call.cancel = () => { clearTimeout(timer); timer = null; };
    return call;
}

export function clamp(n, min, max) {
    const v = Number(n);
    if (!Number.isFinite(v)) return min;
    return Math.min(max, Math.max(min, v));
}

export function countWords(text) {
    const t = String(text ?? '').trim();
    if (!t) return 0;
    return t.split(/\s+/).length;
}

export function formatNumber(n) {
    return Number(n || 0).toLocaleString();
}

export function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** Splits "a, b,  c" into ['a','b','c'] without empty or duplicate items. */
export function splitList(text) {
    const seen = new Set();
    const out = [];
    for (const raw of String(text ?? '').split(/[,\n]/)) {
        const item = raw.trim();
        if (!item) continue;
        const key = item.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
    }
    return out;
}

/** UTF-8 safe base64, for SillyTavern's files API. */
export function toBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

export function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
    });
}

export function readFileAsText(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(file);
    });
}

export async function dataUrlToBlob(dataUrl) {
    return await (await fetch(dataUrl)).blob();
}

/** Major version number of "3.1.0" → 3. */
export const majorOf = (v) => Number(String(v ?? '0').split('.')[0]) || 0;

/** Whether version a is newer than b. */
export function newer(a, b) {
    const pa = String(a).split('.').map(Number);
    const pb = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i++) {
        if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
    }
    return false;
}

/** localStorage that never throws (private windows, tests). */
export const local = {
    get(key, fallback = null) {
        try {
            const raw = globalThis.localStorage?.getItem(key);
            return raw === null || raw === undefined ? fallback : JSON.parse(raw);
        } catch {
            return fallback;
        }
    },
    set(key, value) {
        try { globalThis.localStorage?.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
    },
};
