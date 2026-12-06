/**
 * Toasts (decisions D28, D29).
 *
 * - Use a status line when the user is looking at the window that is working; a toast when
 *   the window is closed or the work runs in the background. Errors are always toasts too.
 * - The title is the extension's display name.
 * - Durations: info 3 s, success 2 s, warning 5 s, error 8 s, scaled by one framework-only
 *   slider from 0 (no toasts) to 3×. Errors always show for at least 8 s.
 * - Progress toasts stay until the work ends; the slider doesn't affect them.
 */
import { getGlobal } from './settings.js';

export const BASE_SECONDS = Object.freeze({ info: 3, success: 2, warning: 5, error: 8 });

const names = new Map();

/** The display name used as the title of an extension's toasts. */
export function setDisplayName(ext, name) {
    names.set(ext, name);
}

const titleFor = (ext, title) => title ?? names.get(ext) ?? ext ?? 'Extension Framework';

/** How long a toast of this type stays, in ms (0: not shown). */
export function durationFor(type) {
    const scale = Math.max(0, Math.min(3, Number(getGlobal('toastScale')) || 0));
    const base = BASE_SECONDS[type] ?? BASE_SECONDS.info;
    if (type === 'error') return Math.max(BASE_SECONDS.error, base * scale) * 1000;
    return base * scale * 1000;
}

/**
 * Shows a toast.
 * @param {string} ext The extension it comes from.
 * @param {'info'|'success'|'warning'|'error'} type
 * @param {string} message
 * @param {{ title?: string, onClick?: () => void, button?: { label: string, onClick: () => void } }} [o]
 * @returns {any} The toastr element, or null when not shown.
 */
export function toast(ext, type, message, { title = null, onClick = null, button = null } = {}) {
    const t = globalThis.toastr;
    const ms = durationFor(type);
    if (!ms) return null;
    if (!t || typeof t[type] !== 'function') {
        console.log(`[${titleFor(ext, title)}]`, type, message);
        return null;
    }
    const options = { timeOut: ms, extendedTimeOut: Math.min(ms, 2000), toastClass: 'toast stf-toast', escapeHtml: true };
    if (onClick) options.onclick = onClick;
    const node = t[type](String(message ?? ''), titleFor(ext, title), options);
    if (button && node?.[0]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'menu_button stf-toast-button';
        b.textContent = button.label;
        b.addEventListener('click', (event) => {
            event.stopPropagation();
            t.clear(node, { force: true });
            button.onClick();
        });
        node[0].append(b);
    }
    return node;
}

/**
 * A toast that stays until the work ends: call done() (and optionally show a result toast).
 * @returns {{ update: (message: string) => void, done: () => void }}
 */
export function progress(ext, message, { title = null } = {}) {
    const t = globalThis.toastr;
    if (!t?.info) return { update() {}, done() {} };
    const node = t.info(String(message ?? ''), titleFor(ext, title), { timeOut: 0, extendedTimeOut: 0, tapToDismiss: false, toastClass: 'toast stf-toast', escapeHtml: true });
    return {
        update(text) {
            const body = node?.[0]?.querySelector('.toast-message');
            if (body) body.textContent = String(text ?? '');
        },
        done() {
            try { t.clear(node, { force: true }); } catch { /* already gone */ }
        },
    };
}

/** toast() bound to one extension: notify.info(msg), notify.error(msg), … */
export function notifier(ext) {
    return Object.fromEntries(['info', 'success', 'warning', 'error'].map((type) => [type, (message, o) => toast(ext, type, message, o)]));
}
