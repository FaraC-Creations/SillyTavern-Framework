/**
 * Undo (decision D45).
 *
 * Each extension that can undo its last create or save registers a provider. The framework's
 * /ext-undo (and the Undo button on the toast shown after a create) undoes the most recent
 * action of any extension. An extension can keep its own command too (UniversalGenerator's
 * /ug-undo).
 */
import { toast } from './toast.js';
import { explainError } from './errors.js';

const providers = new Map(); // ext → { describe, undo, at }

/**
 * @param {string} ext
 * @param {{ describe: () => string|null, at: () => number, undo: () => Promise<boolean|void> }} p
 *   describe: what would be undone ("the lorebook Gullhaven"), or null; at: when it happened (ms).
 */
export function registerUndo(ext, p) {
    providers.set(ext, p);
}

/** The most recent undoable action: { ext, label, at } or null. */
export function lastAction() {
    let best = null;
    for (const [ext, p] of providers) {
        let label = null;
        let at = 0;
        try { label = p.describe(); at = Number(p.at()) || 0; } catch { /* provider not ready */ }
        if (label && (!best || at > best.at)) best = { ext, label, at };
    }
    return best;
}

/** Undoes the most recent action (or one extension's). */
export async function undoLast(ext = null) {
    const target = ext ? (providers.get(ext)?.describe() ? { ext } : null) : lastAction();
    if (!target) {
        toast(ext, 'info', 'There is nothing to undo.', { title: 'Undo' });
        return false;
    }
    try {
        return (await providers.get(target.ext).undo()) !== false;
    } catch (error) {
        toast(target.ext, 'error', explainError(error), { title: 'Undo failed' });
        return false;
    }
}

/** A success toast with an Undo button, after a create or save. */
export function offerUndo(ext, message) {
    return toast(ext, 'success', message, { button: { label: 'Undo', onClick: () => void undoLast(ext) } });
}
