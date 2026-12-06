/**
 * Per-chat data (D21) and remembered dialog contents (D44).
 *
 * chatData(ext): the extension's own object in the open chat's metadata. It is saved in the
 * chat file, so it travels with exports and branches.
 *
 * Dialog memory has two layers:
 * 1. Saved per chat (the Toolbox's behaviour): fields a feature marks as per-chat are kept in
 *    the chat's data. Finishing, cancelling and Clear never touch them; only the user changing
 *    the field does.
 * 2. Unfinished dialog (RPG Kit's behaviour): other fields of a cancelled dialog come back when
 *    it's reopened, until it is run or cleared. Kept for this session only.
 * When a dialog opens, per-chat values come first.
 */
import { ctx } from '../st.js';

const ROOT = 'stFramework';

function metadata() {
    const c = ctx();
    return c.chatMetadata ?? c.chat_metadata ?? null;
}

/** Whether a chat is open (per-chat data has somewhere to go). */
export function hasChat() {
    const c = ctx();
    return !!c.getCurrentChatId?.() && !!metadata();
}

/** The extension's object in the open chat's metadata ({} with no chat open; not saved then). */
export function chatData(ext, { create = true } = {}) {
    const meta = metadata();
    if (!meta || !hasChat()) return {};
    if (!meta[ROOT] && !create) return {};
    meta[ROOT] ??= {};
    if (!meta[ROOT][ext] && !create) return {};
    meta[ROOT][ext] ??= {};
    return meta[ROOT][ext];
}

/** Saves the open chat's metadata soon. */
export function saveChatData() {
    const c = ctx();
    if (typeof c.saveMetadataDebounced === 'function') c.saveMetadataDebounced();
    else void c.saveMetadata?.();
}

/* ------------------------------------------------------------ dialog memory -- */

const unfinished = new Map();
const mkey = (ext, dialog) => `${ext}\u0000${dialog}`;

/**
 * Memory for one dialog.
 * @param {string} ext
 * @param {string} dialog A name for the dialog; add what it's about, e.g. `generate:${sheetId}`.
 * @param {{ perChat?: string[] }} [o] Fields saved per chat (layer 1).
 */
export function dialogMemory(ext, dialog, { perChat = [] } = {}) {
    const chatFields = new Set(perChat);
    const chatBag = () => {
        const d = chatData(ext);
        d.dialogs ??= {};
        d.dialogs[dialog] ??= {};
        return d.dialogs[dialog];
    };
    return {
        /** What to fill the dialog with: per-chat values, then the unfinished dialog's other fields. */
        load() {
            const out = { ...(unfinished.get(mkey(ext, dialog)) ?? {}) };
            if (chatFields.size && hasChat()) {
                const bag = chatBag();
                for (const f of chatFields) if (Object.hasOwn(bag, f)) out[f] = bag[f];
            }
            return out;
        },
        /** The user changed a field: per-chat fields are saved in the chat straight away. */
        change(field, value) {
            if (chatFields.has(field)) {
                if (!hasChat()) return;
                const bag = chatBag();
                if (value === undefined || value === '') delete bag[field];
                else bag[field] = value;
                saveChatData();
            }
        },
        /** The dialog was cancelled or closed: keep its other fields for next time. */
        cancelled(values) {
            const keep = Object.fromEntries(Object.entries(values ?? {}).filter(([f]) => !chatFields.has(f)));
            unfinished.set(mkey(ext, dialog), keep);
            for (const f of chatFields) if (values && Object.hasOwn(values, f)) this.change(f, values[f]);
        },
        /** The dialog was run, or Clear was pressed: forget the unfinished fields (never the per-chat ones). */
        finished() {
            unfinished.delete(mkey(ext, dialog));
        },
    };
}
